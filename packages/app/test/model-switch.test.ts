import { mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { AGENT_ROLES, projectPaths, workspacePaths } from "@eisler/contracts";
import type { AgentRole, DecisionEntry, RunState, StageMetrics } from "@eisler/contracts";
import { createHarness } from "@eisler/harness";
import type { EislerHarness } from "@eisler/harness";
import { readJsonl } from "@eisler/store";
import { afterAll, expect, test } from "vitest";
import { createModelSetup } from "../src/index.js";
import type { ConfiguredRoles, ModelSetup } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const TMP = resolve(here, "..", ".tmp", "test-model-switch");
const LIMIT_ERROR = '429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit. Please try again later."}}';

afterAll(async () => {
	await rm(TMP, { recursive: true, force: true });
});

interface Seen {
	readonly who: "generator" | "critic";
	readonly last: Message;
}

/**
 * A provider whose answers come from `answer`; it records who asked. The critic is told apart by its brief,
 * which is the first user message of its conversation.
 */
function scriptedProvider(id: string, answer: (seen: Seen, count: number) => AssistantMessage) {
	const seen: Seen[] = [];
	const handle = fauxProvider({ provider: id, models: [{ id: `${id}-1`, name: `${id} model` }] });
	const step = (context: { messages: Message[] }): AssistantMessage => {
		handle.appendResponses([step]);
		const first = context.messages.find((message) => message.role === "user");
		const brief = JSON.stringify(first?.content ?? "");
		const entry: Seen = { who: brief.includes("You are reviewing blind") ? "critic" : "generator", last: context.messages.at(-1) as Message };
		seen.push(entry);
		return answer(entry, seen.filter((s) => s.who === entry.who).length);
	};
	handle.setResponses([step]);
	return { provider: handle.provider, seen };
}

const call = (name: string, args: Record<string, unknown>): AssistantMessage => fauxAssistantMessage([fauxToolCall(name, args as never)], { stopReason: "toolUse" });

test("a role switch mid-stage moves the held request, the running generator and new critics to the new model", async () => {
	// Old: the generator writes the artifact, then its next request is refused for the subscription limit.
	const old = scriptedProvider("old", (seen, count) => {
		if (seen.who === "generator" && count === 1) return call("write_file", { path: "spec/spec.md", content: "# Spec\n" });
		return fauxAssistantMessage([], { stopReason: "error", errorMessage: LIMIT_ERROR });
	});
	// New: the generator finishes; the blind critic accepts.
	const fresh = scriptedProvider("new", (seen) =>
		seen.who === "critic"
			? call("submit_review", { verdict: "accept", summary: "Fine.", findings: [] })
			: seen.last.role === "toolResult"
				? fauxAssistantMessage([fauxText("Done.")])
				: fauxAssistantMessage([fauxText("The spec is written.")]),
	);
	const onModel = (provider: string): ConfiguredRoles =>
		Object.fromEntries(AGENT_ROLES.map((role) => [role, { provider, modelId: `${provider}-1` }])) as ConfiguredRoles;

	const workspace = workspacePaths(join(TMP, "workspace"));
	await mkdir(workspace.root, { recursive: true });
	const log: string[] = [];
	let setup: ModelSetup | undefined;
	let harness: EislerHarness | undefined;
	try {
		// A held request is tried again only after a minute: whatever moves it sooner is the switch.
		setup = await createModelSetup(onModel("old"), { providers: [old.provider, fresh.provider], limits: { delaysMs: [60_000] }, log: (line) => void log.push(line) });
		harness = await createHarness({
			workspace,
			models: setup.models,
			roles: setup.roles,
			toolPackages: [],
			checks: [],
			storage: "memory",
			stages: [
				{ stage: "intake", title: "Intake", artifacts: [{ pattern: "spec/spec.md", kind: "other", description: "spec" }], checks: ["harness.artifacts"], critics: ["blind"], maxIterations: 3 },
			],
		});
		const running = harness;
		setup.onRolesChanged((changes) => running.rolesChanged(changes));
		const { slug } = await harness.createProject({ name: "Switch", brief: "A board." });
		await harness.startRun(slug);
		await expect.poll(() => setup?.service.status().then((status) => status.waiting.length), { timeout: 30_000 }).toBe(1);
		const waiting = (await setup.service.status()).waiting[0];
		expect(waiting).toMatchObject({ provider: "old", modelId: "old-1" });

		// The owner switches every role, as on the Models page.
		await setup.service.setRoles(Object.fromEntries(AGENT_ROLES.map((role) => [role, { provider: "new", modelId: "new-1" }])) as Record<AgentRole, { provider: string; modelId: string }>);
		await expect.poll(async () => (await running.getRun(slug)).status, { timeout: 30_000 }).toBe("completed" satisfies RunState["status"]);

		// Old saw the first generator request and the limited one; everything after the switch went to new.
		expect(old.seen.map((s) => s.who)).toEqual(["generator", "generator"]);
		expect(fresh.seen.filter((s) => s.who === "generator").length).toBeGreaterThanOrEqual(1);
		expect(fresh.seen.some((s) => s.who === "critic")).toBe(true);
		expect((await setup.service.status()).waiting).toEqual([]);
		expect(log.join("\n")).toMatch(/sent again because its role moved to another model/);

		const project = projectPaths(workspace, slug);
		const [metrics] = await readJsonl<StageMetrics>(project.metrics);
		const used = (metrics?.usage ?? []).map((u) => `${u.role} ${u.model}`).sort();
		expect(used).toEqual(["blind-critic new/new-1", "generator new/new-1", "generator old/old-1"]);
		const decisions = await readJsonl<DecisionEntry>(project.decisionLog);
		const switched = decisions.find((d) => d.kind === "human" && d.title === "generator switched from old/old-1 to new/new-1");
		expect(switched).toMatchObject({ stageKey: "intake", decision: "generator switched from old/old-1 to new/new-1 at stage intake", author: { role: "human" } });
		expect(decisions.filter((d) => d.title.includes("switched from")).length).toBe(AGENT_ROLES.length);
	} finally {
		await harness?.close();
		setup?.close();
	}
}, 90_000);

test("a request whose model was fixed before the switch (a compaction's) goes to the new model", async () => {
	// pi durable's compaction keeps the model it started with in its checkpoint and retries on it.
	const old = scriptedProvider("old", () => fauxAssistantMessage([], { stopReason: "error", errorMessage: LIMIT_ERROR }));
	const fresh = scriptedProvider("new", () => fauxAssistantMessage([fauxText("## Goal\nsummary")]));
	const onModel = (provider: string): ConfiguredRoles =>
		Object.fromEntries(AGENT_ROLES.map((role) => [role, { provider, modelId: `${provider}-1` }])) as ConfiguredRoles;
	const log: string[] = [];
	const setup = await createModelSetup(onModel("old"), { providers: [old.provider, fresh.provider], limits: { delaysMs: [60_000] }, log: (line) => void log.push(line) });
	try {
		const fixed = setup.models.getModel("old", "old-1");
		if (fixed === undefined) throw new Error("faux model old/old-1 is not registered");
		const summarize = () => setup.models.completeSimple(fixed, { messages: [{ role: "user", content: "summarize", timestamp: Date.now() }] });
		const held = summarize();
		await expect.poll(() => setup.service.status().then((status) => status.waiting.length), { timeout: 10_000 }).toBe(1);
		await setup.service.setRoles(Object.fromEntries(AGENT_ROLES.map((role) => [role, { provider: "new", modelId: "new-1" }])) as Record<AgentRole, { provider: string; modelId: string }>);
		// The released hold answers with a retryable error; the retry names the old model again.
		expect((await held).stopReason).toBe("error");
		const retried = await summarize();
		expect(retried).toMatchObject({ stopReason: "stop", provider: "new", model: "new-1" });
		expect(old.seen.length).toBe(1);
		expect(log.join("\n")).toMatch(/old\/old-1, which no role uses any more, is sent to new\/new-1/);
	} finally {
		setup.close();
	}
}, 30_000);
