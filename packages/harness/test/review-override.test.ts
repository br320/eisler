import { readFile } from "node:fs/promises";
import { projectPaths } from "@eisler/contracts";
import type { DecisionEntry } from "@eisler/contracts";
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

test("the owner's override sends a round with failing checks to the critics, but the stage passes only once the checks pass", async () => {
	const workspace = await freshWorkspace("override");
	// test.drc fails on its first five runs: the three rounds of the first attempt and two of the retry.
	let drcRuns = 0;
	const generator: Brain = (turn) => (turn.last.role === "toolResult" ? say("Done.") : call(["write_file", { path: "spec/spec.md", content: `# Spec ${turn.call}\n` }]));
	let reviews = 0;
	const blind: Brain = () => {
		reviews += 1;
		const findings = reviews === 1 ? [{ id: "B1", severity: "major", title: "DRC-CAUSE-FINDING", detail: "The unconnected items come from the missing ground pour." }] : [];
		return call(["submit_review", { verdict: reviews === 1 ? "revise" : "accept", summary: `review ${reviews}`, findings }]);
	};
	const faux = fauxModels({ generator, "blind-critic": blind });
	harness = await makeHarness(workspace, faux, {
		stages: [simpleStage("intake", "spec/spec.md", { checks: ["harness.artifacts", "test.drc"], critics: ["blind"], maxIterations: 3 })],
		checks: [fakeCheck("test.drc", () => (++drcRuns <= 5 ? "fail" : "pass"))],
	});
	const { slug } = await harness.createProject({ name: "Override", brief: "A small board." });
	const project = projectPaths(workspace, slug);
	const seen = watch(harness, slug);
	await harness.startRun(slug);

	// Override off: failing checks send the generator back without a critic, then the stage escalates.
	const escalated = await seen.until((s) => s.escalation !== undefined, "the first escalation");
	expect(escalated.escalation?.reason).toBe("iteration-limit");
	expect(faux.seen["blind-critic"]).toHaveLength(0);
	expect(escalated.stages[0]?.reviewDespiteChecks).toBeUndefined();

	const answer = await harness.resolveEscalation(slug, { escalationId: escalated.escalation?.id as string, action: "retry", reviewDespiteChecks: true, note: "Get the critics' view on the DRC", decidedBy: "Owner Name" });
	expect(answer.accepted).toBe(true);
	const state = await seen.until((s) => s.status === "completed", "the run to complete");

	// The retried attempt was told the critics would review despite failing checks.
	const retryBrief = faux.seen.generator.find((turn) => turn.text.includes("Guidance for this attempt"))?.text ?? "";
	expect(retryBrief).toContain('"review even when checks fail"');

	// Iteration 4: check failing, critic ran with the failing check in its brief, send-back carries both.
	const briefs = faux.seen["blind-critic"].map((turn) => turn.text);
	expect(briefs).toHaveLength(3);
	expect(briefs[0]).toContain("Deterministic checks that still fail");
	expect(briefs[0]).toContain("test.drc (fail): test.drc says no");
	expect(briefs[2]).not.toContain("Deterministic checks that still fail");
	const sendBacks = faux.seen.generator.filter((turn) => turn.text.includes("is not accepted yet")).map((turn) => turn.text);
	const afterReview = sendBacks.find((text) => text.includes("DRC-CAUSE-FINDING")) ?? "";
	expect(afterReview).toContain("the critics reviewed anyway");
	expect(afterReview).toContain("test.drc (fail)");
	// Iteration 5: the critic accepted with no findings, yet the failing check still sent the stage back.
	expect(sendBacks.filter((text) => text.includes("the critics reviewed anyway"))).toHaveLength(2);
	expect(state.stages[0]).toMatchObject({ status: "passed", iteration: 6, reviewDespiteChecks: { decidedBy: "Owner Name", reason: "Get the critics' view on the DRC" } });
	expect(drcRuns).toBe(6);

	expect(await git(project.root, "log", "--format=%s")).toContain("stage(intake) i4: checks fail (test.drc), reviewed by owner override");
	const decisionLog = async (): Promise<DecisionEntry[]> => (await readFile(project.decisionLog, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as DecisionEntry);
	const log = await decisionLog();
	expect(log.find((entry) => entry.key.startsWith("review-despite-checks:intake:on:"))).toMatchObject({ kind: "human", author: { role: "human", name: "Owner Name" } });

	// Turning it off is logged; turning it off again changes nothing.
	expect((await harness.setReviewDespiteChecks(slug, { stageKey: "intake", enabled: false })).reviewDespiteChecks).toBeUndefined();
	await harness.setReviewDespiteChecks(slug, { stageKey: "intake", enabled: false });
	const after = await decisionLog();
	expect(after.filter((entry) => entry.key.startsWith("review-despite-checks:intake:off:"))).toHaveLength(1);
});
