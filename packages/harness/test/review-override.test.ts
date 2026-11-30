import { readFile } from "node:fs/promises";
import { projectPaths } from "@eisler/contracts";
import type { DecisionEntry, RunEvent } from "@eisler/contracts";
import { afterEach, expect, test } from "vitest";
import type { EislerHarness } from "../src/index.js";
import { call, fakeCheck, fauxModels, freshWorkspace, git, makeHarness, removeWorkspaces, say, simpleStage, watch } from "./helpers.js";
import type { Brain } from "./helpers.js";

let harness: EislerHarness | undefined;
afterEach(async () => {
	await harness?.close();
	harness = undefined;
	await removeWorkspaces();
});

const progressOf = (events: readonly RunEvent[]) => events.flatMap((event) => (event.type === "progress" ? [event.record] : []));

test("a stalled stage gets the critics' diagnosis without a person, and passes once the cause is fixed", async () => {
	const workspace = await freshWorkspace("stall");
	let fixed = false;
	const generator: Brain = (turn) => {
		if (turn.last.role === "toolResult") return say("Done.");
		if (turn.text.includes("DRC-CAUSE-FINDING")) fixed = true;
		return call(["write_file", { path: "spec/spec.md", content: `# Spec ${turn.call}\n` }]);
	};
	let reviews = 0;
	const blind: Brain = () => {
		reviews += 1;
		const findings = reviews === 1 ? [{ id: "B1", severity: "major", title: "DRC-CAUSE-FINDING", detail: "The unconnected items come from the missing ground pour." }] : [];
		return call(["submit_review", { verdict: reviews === 1 ? "revise" : "accept", summary: `review ${reviews}`, findings }]);
	};
	const faux = fauxModels({ generator, "blind-critic": blind });
	harness = await makeHarness(workspace, faux, {
		stages: [simpleStage("intake", "spec/spec.md", { checks: ["harness.artifacts", "test.drc"], critics: ["blind"] })],
		checks: [fakeCheck("test.drc", () => (fixed ? "pass" : "fail"))],
	});
	const { slug } = await harness.createProject({ name: "Stall", brief: "A small board." });
	const seen = watch(harness, slug);
	await harness.startRun(slug);
	const state = await seen.until((s) => s.status === "completed", "the run to complete");

	// Rounds 1-3 fail the same way; after two flat rounds the critics diagnose round 3. No person was asked.
	expect(seen.events.filter((event) => event.type === "escalation")).toHaveLength(0);
	const briefs = faux.seen["blind-critic"].map((turn) => turn.text);
	expect(briefs).toHaveLength(2);
	expect(briefs[0]).toContain("The stage has stalled: diagnose it");
	expect(briefs[0]).toContain("test.drc (fail): test.drc says no");
	expect(briefs[1]).not.toContain("still fail");
	const progress = progressOf(seen.events).filter((record) => record.kind === "checkpoint");
	expect(progress.map((record) => [record.iteration, record.class, record.action])).toEqual([
		[1, "first", "continue"],
		[2, "frozen", "continue"],
		[3, "frozen", "critics"],
		[4, "improving", "continue"],
	]);
	const sendBack = faux.seen.generator.map((turn) => turn.text).find((text) => text.includes("DRC-CAUSE-FINDING")) ?? "";
	expect(sendBack).toContain("the critics reviewed this round although they fail");
	expect(sendBack).toContain("Progress: 1 failing check items");
	expect(state.stages[0]).toMatchObject({ status: "passed", iteration: 4 });
	expect(state.stages[0]?.progress).toMatchObject({ kind: "review", defects: 0, action: "pass" });
	expect((await harness.listStageMetrics(slug))[0]).toMatchObject({ outcome: "passed", stallActions: 1 });
});

test("the owner's override sends every failing round to the critics, but the stage passes only once the checks pass", async () => {
	const workspace = await freshWorkspace("override");
	let drcRuns = 0;
	let release: () => void = () => undefined;
	const overrideOn = new Promise<void>((resolve) => {
		release = resolve;
	});
	const generator: Brain = async (turn) => {
		if (turn.call === 1) await overrideOn;
		return turn.last.role === "toolResult" ? say("Done.") : call(["write_file", { path: "spec/spec.md", content: `# Spec ${turn.call}\n` }]);
	};
	let reviews = 0;
	const blind: Brain = () => {
		reviews += 1;
		const findings = reviews === 1 ? [{ id: "B1", severity: "major", title: "DRC-CAUSE-FINDING", detail: "The unconnected items come from the missing ground pour." }] : [];
		return call(["submit_review", { verdict: reviews === 1 ? "revise" : "accept", summary: `review ${reviews}`, findings }]);
	};
	const faux = fauxModels({ generator, "blind-critic": blind });
	harness = await makeHarness(workspace, faux, {
		stages: [simpleStage("intake", "spec/spec.md", { checks: ["harness.artifacts", "test.drc"], critics: ["blind"] })],
		checks: [fakeCheck("test.drc", () => (++drcRuns <= 2 ? "fail" : "pass"))],
	});
	const { slug } = await harness.createProject({ name: "Override", brief: "A small board." });
	const project = projectPaths(workspace, slug);
	const seen = watch(harness, slug);
	await harness.startRun(slug);
	await seen.until((s) => s.stages[0]?.status === "generating", "the stage to start");
	const on = await harness.setReviewDespiteChecks(slug, { stageKey: "intake", enabled: true, reason: "Get the critics' view on the DRC", decidedBy: "Owner Name" });
	expect(on.reviewDespiteChecks).toMatchObject({ decidedBy: "Owner Name" });
	release();
	const state = await seen.until((s) => s.status === "completed", "the run to complete");

	// Rounds 1 and 2 fail and still go to the critics; round 3 passes its checks and the critic accepts.
	const briefs = faux.seen["blind-critic"].map((turn) => turn.text);
	expect(briefs).toHaveLength(3);
	expect(briefs[0]).toContain("Deterministic checks that still fail");
	expect(briefs[0]).toContain("test.drc (fail): test.drc says no");
	expect(briefs[2]).not.toContain("still fail");
	const sendBacks = faux.seen.generator.filter((turn) => turn.text.includes("is not accepted yet")).map((turn) => turn.text);
	expect(sendBacks.find((text) => text.includes("DRC-CAUSE-FINDING"))).toContain("the critics reviewed this round although they fail");
	// Round 2: the critic accepted with no findings, yet the failing check still sent the stage back.
	expect(sendBacks.filter((text) => text.includes("the critics reviewed this round although they fail"))).toHaveLength(2);
	expect(state.stages[0]).toMatchObject({ status: "passed", iteration: 3, reviewDespiteChecks: { decidedBy: "Owner Name", reason: "Get the critics' view on the DRC" } });
	expect(drcRuns).toBe(3);

	expect(await git(project.root, "log", "--format=%s")).toContain("stage(intake) i1: checks fail (test.drc), reviewed: owner override");
	const decisionLog = async (): Promise<DecisionEntry[]> => (await readFile(project.decisionLog, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as DecisionEntry);
	const log = await decisionLog();
	expect(log.find((entry) => entry.key.startsWith("review-despite-checks:intake:on:"))).toMatchObject({ kind: "human", author: { role: "human", name: "Owner Name" } });

	// Turning it off is logged; turning it off again changes nothing.
	expect((await harness.setReviewDespiteChecks(slug, { stageKey: "intake", enabled: false })).reviewDespiteChecks).toBeUndefined();
	await harness.setReviewDespiteChecks(slug, { stageKey: "intake", enabled: false });
	const after = await decisionLog();
	expect(after.filter((entry) => entry.key.startsWith("review-despite-checks:intake:off:"))).toHaveLength(1);
});
