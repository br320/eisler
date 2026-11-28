import { mkdir, writeFile } from "node:fs/promises";
import { defineEislerTool, libraryPaths, projectPaths } from "@eisler/contracts";
import type { CheckResult, Feedback, ToolPackage } from "@eisler/contracts";
import { afterEach, expect, test } from "vitest";
import { harnessChecks } from "../src/index.js";
import type { EislerHarness } from "../src/index.js";
import { call, fauxModels, freshWorkspace, makeHarness, readJsonFile, removeWorkspaces, say, simpleStage, stageKeyOf, watch } from "./helpers.js";
import type { Brain } from "./helpers.js";

let harness: EislerHarness | undefined;
afterEach(async () => {
	await harness?.close();
	harness = undefined;
	await removeWorkspaces();
});

/** A latch the test opens; `entered` resolves when something starts waiting on it. */
function latch() {
	let open!: () => void;
	let enter!: () => void;
	const opened = new Promise<void>((resolve) => (open = resolve));
	const entered = new Promise<void>((resolve) => (enter = resolve));
	return { open, entered, wait: () => (enter(), opened) };
}

test("feedback is steered while generating, held while reviewing, and blocks the stage until resolved", async () => {
	const workspace = await freshWorkspace("feedback");
	const working = [latch(), latch()];
	const reviewing = latch();
	let waits = 0;
	const waitTool = defineEislerTool<Record<string, never>>({
		name: "test_wait",
		description: "A slow read",
		parameters: { type: "object", properties: {} },
		// Declared so the adapter's structured-output path runs through pi durable's validation.
		dataSchema: { type: "object", properties: { waits: { type: "number" } }, required: ["waits"] },
		effect: "read",
		execute: async () => {
			await working[waits++]?.wait();
			return { text: "waited", data: { waits } };
		},
	});
	const tools: ToolPackage = { name: "test", tools: [waitTool as never] };
	const continues: string[] = [];
	const generator: Brain = (turn) => {
		if (turn.last.role === "toolResult") return say("done");
		if (turn.text.includes("Act on it in this stage")) return say("noted, finishing");
		if (turn.text.includes("is not accepted")) {
			continues.push(turn.text);
			const ids = [...new Set(turn.text.match(/F-\d{4}/g) ?? [])];
			return call(...ids.map((id): [string, Record<string, unknown>] => ["resolve_feedback", { id, status: "addressed", note: `handled ${id}` }]));
		}
		const path = stageKeyOf(turn.text) === "intake" ? "spec/spec.md" : "pcb/plan.md";
		return call(["write_file", { path, content: "# Text\n" }], ["test_wait", {}]);
	};
	let reviews = 0;
	const critic: Brain = async () => {
		if (++reviews === 1) await reviewing.wait();
		return call(["submit_review", { verdict: "accept", summary: "fine", findings: [] }]);
	};
	const faux = fauxModels({ generator, "blind-critic": critic });
	harness = await makeHarness(workspace, faux, {
		stages: [simpleStage("intake", "spec/spec.md", { critics: ["blind"], maxIterations: 4 }), simpleStage("pcb-setup", "pcb/plan.md")],
		toolPackages: [tools],
	});
	const { slug } = await harness.createProject({ name: "Feedback", brief: "b" });
	const project = projectPaths(workspace, slug);
	const seen = watch(harness, slug);
	await harness.startRun(slug);

	// 1. While the generator works: steered at once.
	await working[0]?.entered;
	const one = await harness.submitFeedback(slug, { target: { path: "spec/spec.md" }, text: "FEEDBACK-ONE" });
	expect(one).toMatchObject({ id: "F-0001", status: "delivered", routedTo: "intake", deliveredTo: "intake" });
	working[0]?.open();

	// 2. While the critic reviews: held, then part of the next continue message.
	await reviewing.entered;
	expect((await harness.getRun(slug)).stages[0]?.status).toBe("reviewing");
	const two = await harness.submitFeedback(slug, { target: { path: "spec/spec.md" }, text: "FEEDBACK-TWO" });
	expect(two).toMatchObject({ id: "F-0002", status: "open" });
	reviewing.open();

	// 3. During a later stage: steered there, with the owning stage named.
	await working[1]?.entered;
	const state = await harness.getRun(slug);
	expect(state.stages.map((s) => [s.key, s.status, s.iteration])).toEqual([["intake", "passed", 3], ["pcb-setup", "generating", 1]]);
	const three = await harness.submitFeedback(slug, { target: { path: "spec/spec.md", anchor: { kind: "text", line: 1 } }, text: "FEEDBACK-THREE" });
	expect(three).toMatchObject({ id: "F-0003", status: "delivered", routedTo: "intake", deliveredTo: "pcb-setup" });
	working[1]?.open();
	const done = await seen.until((s) => s.status === "completed", "the run to complete");

	// The unresolved steer failed feedback-resolved in iteration 1; resolving it let iteration 2 through.
	expect((await readJsonFile<CheckResult>(`${project.checks}/intake/01/harness.feedback-resolved.json`)).status).toBe("fail");
	expect((await readJsonFile<CheckResult>(`${project.checks}/intake/02/harness.feedback-resolved.json`)).status).toBe("pass");
	expect(continues[0]).toContain("harness.feedback-resolved");
	expect(continues[1]).toContain("Owner feedback to act on");
	expect(continues[1]).toContain("FEEDBACK-TWO");
	for (const id of ["F-0001", "F-0002", "F-0003"]) {
		expect(await readJsonFile<Feedback>(`${project.feedback}/${id}.json`)).toMatchObject({ status: "addressed", resolution: { note: `handled ${id}` } });
	}
	expect((await readJsonFile<Feedback>(`${project.feedback}/F-0002.json`)).deliveredTo).toBe("intake");
	const intakeGenerator = done.stages[0]?.conversations.find((c) => c.role === "generator")?.conversationId as number;
	const laterGenerator = done.stages[1]?.conversations.find((c) => c.role === "generator")?.conversationId as number;
	const intakeTranscript = await harness.transcript(slug, intakeGenerator);
	expect(intakeTranscript.some((item) => item.role === "user" && item.text.includes("FEEDBACK-ONE"))).toBe(true);
	const laterTranscript = await harness.transcript(slug, laterGenerator);
	const steer = laterTranscript.find((item) => item.role === "user" && item.text.includes("FEEDBACK-THREE"));
	expect(steer?.text).toContain('owned by stage "intake"');
	expect((await harness.listStageMetrics(slug)).map((m) => m.feedbackItems)).toEqual([2, 1]);
	expect(seen.events.filter((e) => e.type === "feedback").length).toBeGreaterThanOrEqual(6);
	expect(seen.events.some((e) => e.type === "activity" && e.activity.kind === "tool-start" && e.activity.tool?.name === "test_wait")).toBe(true);
});

// The faux provider always reports zero cost, so a budget of 0 ("no spending") is what trips the guard here.
test("a stage that reaches its cost budget is stopped after the tool round and escalates", async () => {
	const workspace = await freshWorkspace("budget");
	const generator: Brain = () => call(["write_file", { path: "spec/spec.md", content: "# Spec\n" }]);
	const faux = fauxModels({ generator });
	harness = await makeHarness(workspace, faux, {
		stages: [simpleStage("intake", "spec/spec.md")],
		limits: { stageCostUsd: 0 },
	});
	const { slug } = await harness.createProject({ name: "Budget", brief: "b" });
	const seen = watch(harness, slug);
	await harness.startRun(slug);
	const stuck = await seen.until((s) => s.status === "awaiting-human", "the budget escalation");
	expect(stuck.escalation).toMatchObject({ stageKey: "intake", reason: "budget" });
	expect(faux.seen.generator).toHaveLength(1);
	expect((await harness.listStageMetrics(slug))[0]).toMatchObject({ outcome: "escalated", toolCalls: 1, checkRuns: 0 });
});

test("harness.budgets fails when the estimate differs from the BOM total", async () => {
	const workspace = await freshWorkspace("budgets");
	const project = projectPaths(workspace, "demo");
	await mkdir(project.concept, { recursive: true });
	const budgets = { schema: 1, cost: { targetUnit: 10, estimatedUnit: 12.5, otherUnit: 2, currency: "USD", quantity: 10 }, area: { availableMm2: 900, requiredMm2: 600, basis: "courtyards x 1.5" }, thermal: { ambientC: 40, analyses: [] } };
	const bom = { schema: 1, project: "demo", quantityBuilt: 10, lines: [], totals: { unitCost: 9, currency: "USD", lineCount: 0, newParts: 0, reusedParts: 0 }, generatedAt: "2026-11-27T00:00:00Z" };
	await writeFile(`${project.concept}/budgets.json`, JSON.stringify(budgets));
	await writeFile(`${project.concept}/bom.json`, JSON.stringify(bom));
	const check = harnessChecks.find((c) => c.id === "harness.budgets");
	const context = { project, library: libraryPaths(workspace), stageKey: "concept-integration", signal: new AbortController().signal };

	const mismatch = await check?.run(context);
	expect(mismatch?.status).toBe("fail");
	expect(mismatch?.issues.map((i) => i.code)).toEqual(["cost-mismatch", "cost-over-target"]);

	await writeFile(`${project.concept}/bom.json`, JSON.stringify({ ...bom, totals: { ...bom.totals, unitCost: 10.5 } }));
	const agrees = await check?.run(context);
	expect(agrees?.status).toBe("pass");
	expect(agrees?.issues.map((i) => [i.code, i.severity])).toEqual([["cost-over-target", "warning"]]);
});
