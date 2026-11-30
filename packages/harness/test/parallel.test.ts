import type { Message } from "@earendil-works/pi-ai";
import { projectPaths } from "@eisler/contracts";
import type { CheckDefinition, RunEvent, StageRequirement } from "@eisler/contracts";
import { afterEach, expect, test } from "vitest";
import type { EislerHarness } from "../src/index.js";
import { call, fauxModels, freshWorkspace, git, makeHarness, removeWorkspaces, say, simpleStage, stageKeyOf } from "./helpers.js";
import type { Brain } from "./helpers.js";

let harness: EislerHarness | undefined;
afterEach(async () => {
	await harness?.close();
	harness = undefined;
	await removeWorkspaces();
});

const FEATURES = [
	{ id: "f1", title: "F1", summary: "first" },
	{ id: "f2", title: "F2", summary: "second" },
	{ id: "f3", title: "F3", summary: "third, needs f1", dependsOn: ["f1"] },
];

const STAGES: StageRequirement[] = [
	simpleStage("intake", "spec/features.json"),
	simpleStage("concept", "concept/{item}/proposal.md", { perFeature: true, checks: ["harness.artifacts", "test.f2"] }),
	simpleStage("concept-integration", "concept/summary.md"),
];

/** While set, the check cannot run for feature f2: three such rounds escalate it (rounds never run out otherwise). */
let f2Broken = false;
const f2Check: CheckDefinition = {
	id: "test.f2",
	title: "f2 tool",
	description: "a check whose tool is broken for f2 until the owner answers",
	run: async (context) => {
		const status = context.stageKey === "concept:f2" && f2Broken ? "error" : "pass";
		const issues = status === "pass" ? [] : [{ code: "check-error", severity: "error" as const, message: "the tool did not start" }];
		return { checkId: "test.f2", title: "f2 tool", status, summary: status, issues, counts: { error: issues.length, warning: 0, info: 0, excluded: 0 }, startedAt: new Date().toISOString(), durationMs: 1 };
	},
};

const sleep = (ms: number) => new Promise((wake) => setTimeout(wake, ms));

function firstUserText(messages: readonly Message[]): string {
	const first = messages.find((message) => message.role === "user") as { content?: unknown } | undefined;
	const content = first?.content;
	if (typeof content === "string") return content;
	return Array.isArray(content) ? content.map((part: { type?: string; text?: string }) => (part.type === "text" ? (part.text ?? "") : "")).join("\n") : "";
}

interface Script {
	/** f2's first attempt writes nothing and its check cannot run, so after three rounds it escalates. */
	escalateF2?: boolean;
	/** Called before f2 answers its first request (after writing a draft file). */
	holdF2?: () => Promise<void>;
}

function generator(script: Script): Brain {
	return async (turn) => {
		const brief = firstUserText(turn.messages);
		const key = stageKeyOf(brief);
		const answered = turn.last.role === "toolResult";
		if (key === "intake") return answered ? say("done") : call(["write_file", { path: "spec/features.json", content: JSON.stringify(FEATURES) }]);
		if (key === "concept-integration") return answered ? say("done") : call(["write_file", { path: "concept/summary.md", content: "# Summary\n" }]);
		const item = key.slice("concept:".length);
		if (answered) {
			if (item === "f2" && script.holdF2 !== undefined && turn.text.includes("wip.md")) {
				await script.holdF2();
				return call(["write_file", { path: "concept/f2/proposal.md", content: "# f2\n" }]);
			}
			return say("done");
		}
		if (item === "f1") await sleep(400);
		if (item === "f2" && script.escalateF2 === true && !brief.includes("Owner's note")) return say("I skipped the proposal");
		if (item === "f2" && script.holdF2 !== undefined) return call(["write_file", { path: "concept/f2/wip.md", content: "half done\n" }]);
		return call(["write_file", { path: `concept/${item}/proposal.md`, content: `# ${item}\n` }]);
	};
}

/** `start:<key>` when a stage first starts generating, `end:<key>` when it passes, `escalated:<key>`, from stage events. */
function timeline(events: readonly RunEvent[]): string[] {
	const out: string[] = [];
	const last = new Map<string, string>();
	for (const event of events) {
		if (event.type !== "stage") continue;
		const { key, status } = event.stage;
		const before = last.get(key);
		last.set(key, status);
		if (before === status) continue;
		if (status === "generating" && (before === undefined || before === "pending" || before === "escalated")) out.push(`start:${key}`);
		if (status === "passed") out.push(`end:${key}`);
		if (status === "escalated") out.push(`escalated:${key}`);
	}
	return out;
}

/** Most concept stages working (not pending, passed or escalated) at the same time. */
function peakConcurrency(events: readonly RunEvent[]): number {
	const status = new Map<string, string>();
	let peak = 0;
	for (const event of events) {
		if (event.type !== "stage" || event.stage.stage !== "concept") continue;
		status.set(event.stage.key, event.stage.status);
		peak = Math.max(peak, [...status.values()].filter((s) => s === "generating" || s === "checking" || s === "reviewing").length);
	}
	return peak;
}

async function runToEnd(maxParallelAgents: number, script: Script, onEscalation?: (h: EislerHarness, slug: string, id: string) => Promise<void>) {
	const workspace = await freshWorkspace(`parallel-${maxParallelAgents}`);
	f2Broken = script.escalateF2 === true;
	harness = await makeHarness(workspace, fauxModels({ generator: generator(script) }), { stages: STAGES, checks: [f2Check], maxParallelAgents });
	const project = await harness.createProject({ name: `Parallel ${maxParallelAgents}`, brief: "b" });
	const events: RunEvent[] = [];
	harness.subscribe(project.slug, (event) => events.push(event));
	await harness.startRun(project.slug);
	const deadline = Date.now() + 30_000;
	const answered = new Set<string>();
	for (;;) {
		const state = await harness.getRun(project.slug);
		if (state.status === "completed" || state.status === "failed") return { state, events, workspace, slug: project.slug };
		if (state.escalation !== undefined && !answered.has(state.escalation.id) && onEscalation !== undefined) {
			answered.add(state.escalation.id);
			await onEscalation(harness, project.slug, state.escalation.id);
		}
		if (Date.now() > deadline) throw new Error(`run did not end: ${JSON.stringify(state)}`);
		await sleep(50);
	}
}

test("N = 2: features run two at a time, a dependency waits, an escalated feature does not stop the others, integration waits for all", async () => {
	const { state, events } = await runToEnd(2, { escalateF2: true }, async (h, slug, id) => {
		// Answer only once f3 (which needs f1) has passed: the others went on while f2 waited for the owner.
		for (let i = 0; i < 200 && !(await h.getRun(slug)).stages.some((s) => s.key === "concept:f3" && s.status === "passed"); i++) await sleep(50);
		f2Broken = false;
		expect(await h.resolveEscalation(slug, { escalationId: id, action: "retry", note: "write it" })).toEqual({ accepted: true });
	});
	expect(state.status).toBe("completed");
	const order = timeline(events);
	const at = (entry: string) => order.indexOf(entry);
	expect(peakConcurrency(events)).toBe(2);
	// f1 and f2 start together; f3 only after f1 passed.
	expect(at("start:concept:f2")).toBeLessThan(at("end:concept:f1"));
	expect(at("start:concept:f3")).toBeGreaterThan(at("end:concept:f1"));
	// f2 escalated before f3 started, and f3 passed while f2 waited.
	expect(at("escalated:concept:f2")).toBeLessThan(at("start:concept:f3"));
	expect(at("end:concept:f3")).toBeLessThan(at("end:concept:f2"));
	expect(at("start:concept-integration")).toBeGreaterThan(Math.max(at("end:concept:f1"), at("end:concept:f2"), at("end:concept:f3")));
	expect(state.stages.map((s) => [s.key, s.status])).toEqual([
		["intake", "passed"],
		["concept:f1", "passed"],
		["concept:f2", "passed"],
		["concept:f3", "passed"],
		["concept-integration", "passed"],
	]);
	expect(state.escalation).toBeUndefined();
}, 60_000);

test("N = 1 runs the features one after the other, in the order of spec/features.json", async () => {
	const { state, events } = await runToEnd(1, {});
	expect(state.status).toBe("completed");
	expect(peakConcurrency(events)).toBe(1);
	expect(timeline(events)).toEqual([
		"start:intake",
		"end:intake",
		"start:concept:f1",
		"end:concept:f1",
		"start:concept:f2",
		"end:concept:f2",
		"start:concept:f3",
		"end:concept:f3",
		"start:concept-integration",
		"end:concept-integration",
	]);
}, 60_000);

test("a feature's commits hold its own files only: another feature's half-written file stays out", async () => {
	let release: () => void = () => undefined;
	const f1Passed = new Promise<void>((resolve) => {
		release = resolve;
	});
	let holding = false;
	const script: Script = {
		holdF2: async () => {
			holding = true;
			await f1Passed;
		},
	};
	const workspace = await freshWorkspace("scoped-commit");
	f2Broken = false;
	harness = await makeHarness(workspace, fauxModels({ generator: generator(script) }), { stages: STAGES, checks: [f2Check], maxParallelAgents: 2 });
	const project = await harness.createProject({ name: "Scoped", brief: "b" });
	const root = projectPaths(workspace, project.slug).root;
	await harness.startRun(project.slug);
	for (let i = 0; i < 400; i++) {
		const state = await harness.getRun(project.slug);
		if (state.stages.some((s) => s.key === "concept:f1" && s.status === "passed")) break;
		await sleep(50);
	}
	try {
		expect(holding).toBe(true);
		// Every commit of f1's stage was made while concept/f2/wip.md existed uncommitted.
		const files = await git(root, "log", "--format=", "--name-only", "--grep", "stage(concept:f1)", "--fixed-strings");
		expect(files.split("\n")).toContain("concept/f1/proposal.md");
		expect(files).not.toContain("concept/f2/");
		expect(await git(root, "status", "--porcelain", "--untracked-files=all", "--", "concept/f2")).toContain("concept/f2/wip.md");
	} finally {
		release();
	}
	for (let i = 0; i < 400 && (await harness.getRun(project.slug)).status === "running"; i++) await sleep(50);
	expect((await harness.getRun(project.slug)).status).toBe("completed");
	// f2's own commit then took its files.
	const f2Files = await git(root, "log", "--format=", "--name-only", "--grep", "stage(concept:f2) i1: checks pass", "--fixed-strings");
	expect(f2Files.split("\n")).toEqual(expect.arrayContaining(["concept/f2/wip.md", "concept/f2/proposal.md"]));
}, 60_000);
