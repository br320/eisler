import { readFile } from "node:fs/promises";
import type { Message } from "@earendil-works/pi-ai";
import { projectPaths } from "@eisler/contracts";
import type { Arbitration, DecisionEntry } from "@eisler/contracts";
import { afterEach, expect, test } from "vitest";
import type { EislerHarness } from "../src/index.js";
import { call, fauxModels, freshWorkspace, makeHarness, readJsonFile, removeWorkspaces, say, simpleStage, stageKeyOf, watch } from "./helpers.js";
import type { Brain } from "./helpers.js";

let harness: EislerHarness | undefined;
afterEach(async () => {
	await harness?.close();
	harness = undefined;
	await removeWorkspaces();
});

function firstUserText(messages: readonly Message[]): string {
	const first = messages.find((message) => message.role === "user") as { content?: unknown } | undefined;
	const content = first?.content;
	if (typeof content === "string") return content;
	return Array.isArray(content) ? content.map((part: { type?: string; text?: string }) => (part.type === "text" ? (part.text ?? "") : "")).join("\n") : "";
}

test("a finding restated for three rounds goes to an independent arbiter, whose ruling settles it without a person", async () => {
	const workspace = await freshWorkspace("arbitration");
	const generator: Brain = (turn) => (turn.last.role === "toolResult" ? say("Done.") : call(["write_file", { path: "spec/spec.md", content: `# Spec ${turn.call}\n` }]));
	let reviews = 0;
	const blind: Brain = () => {
		reviews += 1;
		const restates = reviews === 1 ? {} : { restates: { iteration: reviews - 1, findingId: "F-01" } };
		return call(["submit_review", { verdict: "revise", summary: `review ${reviews}`, findings: [{ id: "F-01", severity: "major", title: "INPUT-UNPROTECTED", detail: "No input protection.", ...restates }] }]);
	};
	const arbiter: Brain = (turn) =>
		turn.text.includes("# Arbitration")
			? call(["submit_arbitration", { rulings: [{ critic: "blind", iteration: 1, findingId: "F-01", ruling: "overrule", reason: "The TVS on the input sheet protects it (datasheet page 3)." }] }])
			: say("?");
	const faux = fauxModels({ generator, "blind-critic": blind, "design-review-critic": arbiter });
	harness = await makeHarness(workspace, faux, { stages: [simpleStage("intake", "spec/spec.md", { critics: ["blind"] })] });
	const { slug } = await harness.createProject({ name: "Arbitration", brief: "b" });
	const project = projectPaths(workspace, slug);
	const seen = watch(harness, slug);
	await harness.startRun(slug);
	const state = await seen.until((s) => s.status === "completed", "the run to complete");

	expect(seen.events.filter((event) => event.type === "escalation")).toHaveLength(0);
	const sendBacks = faux.seen.generator.map((turn) => turn.text).filter((text) => text.includes("is not accepted yet"));
	expect(sendBacks).toHaveLength(2);
	expect(sendBacks[0]).not.toContain("change method");
	expect(sendBacks[1]).toContain("Issues open for two rounds: change method");
	expect(sendBacks[1]).toContain("blind:1:F-01");
	const arbiterBrief = faux.seen["design-review-critic"][0]?.text ?? "";
	expect(arbiterBrief).toContain("# Arbitration");
	expect(arbiterBrief).toContain("Issue blind:1:F-01 — open 3 rounds");
	const ruling = await readJsonFile<Arbitration>(`${project.reviews}/intake/03/arbitration.json`);
	expect(ruling.rulings).toEqual([expect.objectContaining({ critic: "blind", findingId: "F-01", ruling: "overrule" })]);
	expect(state.stages[0]).toMatchObject({ status: "passed", iteration: 3 });
});

test("a stage blocked by an earlier one reopens it with the reason, and the run comes forward again", async () => {
	const workspace = await freshWorkspace("upstream");
	const generator: Brain = (turn) => {
		const brief = firstUserText(turn.messages);
		const key = stageKeyOf(brief);
		if (turn.last.role === "toolResult") return say("Done.");
		if (key === "placement" && !brief.includes("was reopened at this stage's request")) {
			return call(["request_upstream_change", { stage: "pcb-setup", items: [{ what: "MOVE-J1-EAST by 2 mm", why: "U3 pins 19-24 cannot escape under J1.2" }], evidence: ["checks/placement/01/pcb.escape.json"] }]);
		}
		return call(["write_file", key === "pcb-setup" ? { path: "pcb/plan.md", content: `# Plan ${turn.call}\n` } : { path: "pcb/placement.md", content: `# Placement ${turn.call}\n` }]);
	};
	const faux = fauxModels({ generator });
	harness = await makeHarness(workspace, faux, {
		stages: [simpleStage("pcb-setup", "pcb/plan.md"), simpleStage("placement", "pcb/placement.md", { upstream: ["pcb-setup"] })],
	});
	const { slug } = await harness.createProject({ name: "Upstream", brief: "b" });
	const project = projectPaths(workspace, slug);
	const seen = watch(harness, slug);
	await harness.startRun(slug);
	const state = await seen.until((s) => s.status === "completed", "the run to complete");

	const upstream = seen.events.flatMap((event) => (event.type === "upstream" ? [event.change] : []));
	expect(upstream).toEqual([expect.objectContaining({ from: "placement", to: "pcb-setup", items: [{ what: "MOVE-J1-EAST by 2 mm", why: "U3 pins 19-24 cannot escape under J1.2" }] })]);
	const briefs = faux.seen.generator.map((turn) => turn.text).filter((text) => text.includes("What the gate will require"));
	const reopened = briefs.find((text) => text.includes("could not finish and reopened this stage")) ?? "";
	expect(stageKeyOf(reopened)).toBe("pcb-setup");
	expect(reopened).toContain("MOVE-J1-EAST by 2 mm — because U3 pins 19-24 cannot escape under J1.2");
	expect(seen.events.filter((event) => event.type === "escalation")).toHaveLength(0);
	expect(state.stages.map((s) => [s.key, s.status])).toEqual([["pcb-setup", "passed"], ["placement", "passed"]]);
	// The run state keeps the reopening, so a page loaded later still knows why pcb-setup ran twice.
	expect(state.upstream).toEqual([expect.objectContaining({ from: "placement", to: "pcb-setup" })]);
	const entries = (await readFile(project.decisionLog, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as DecisionEntry);
	expect(entries.find((entry) => entry.key === "upstream:placement:pcb-setup:1")).toMatchObject({ kind: "decision", stageKey: "placement" });
	expect((await harness.listStageMetrics(slug)).map((m) => [m.stageKey, m.outcome])).toEqual([
		["pcb-setup", "passed"],
		["placement", "pending"],
		["pcb-setup", "passed"],
		["placement", "passed"],
	]);
});
