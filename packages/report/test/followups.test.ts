import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { AnalysisSummary } from "@eisler/contracts";
import { appendJsonl, writeJson } from "@eisler/store";
import { buildSkeleton, createChecks, createToolPackage, validateReport } from "../src/index.js";
import type { Block, Report, ReportDeps } from "../src/index.js";
import { createFixture } from "./fixture.js";
import type { Fixture } from "./fixture.js";

const AT = "2026-11-27T10:15:00Z";

function slide(report: Report, id: string) {
	const found = report.slides.find((candidate) => candidate.id === id);
	if (found === undefined) throw new Error(`no slide ${id}; have ${report.slides.map((candidate) => candidate.id).join(", ")}`);
	return found;
}

function valueOf(blocks: readonly Block[], label: RegExp) {
	return blocks.find((block): block is Extract<Block, { kind: "value" }> => block.kind === "value" && label.test(block.label));
}

describe("plan revision 3: accepted stages, stopped attempts, unreadable analyses, gate rounds", () => {
	let fixture: Fixture;
	const at = (path: string): string => join(fixture.project.root, path);
	beforeAll(async () => {
		fixture = await createFixture("followups");
	});

	it("reports a stage the owner accepted after escalation, and counts a stopped attempt only in the totals", async () => {
		const metrics = (stageKey: string, outcome: string, costUsd: number) => ({ stageKey, iterations: 3, checkRuns: 12, checkFailures: {}, findings: {}, toolCalls: 50, toolErrors: 0, usage: [], costUsd, wallMs: 600_000, feedbackItems: 0, outcome, startedAt: AT, endedAt: AT });
		await appendJsonl(fixture.project.metrics, metrics("placement", "escalated", 5));
		await appendJsonl(fixture.project.metrics, metrics("release", "stopped", 1.5));
		await writeJson(at("reviews/placement/01/blind.json"), { schema: 1, stageKey: "placement", iteration: 1, critic: "blind", verdict: "revise", summary: "", findings: [{ id: "B1", severity: "major", title: "Inductor too close to the connector", detail: "" }], inputs: ["kicad/"], reviewer: { role: "blind-critic", conversationId: 31 }, createdAt: AT });
		// What the harness logs for resolveEscalation(accept-as-is); the metrics line keeps "escalated".
		await appendJsonl(fixture.project.decisionLog, { id: "D-0004", key: "escalation:run-1:E-0001", kind: "human", stageKey: "placement", title: "Escalation E-0001: accepted as is", decision: "Stage placement is accepted as it is; the run continues.", rationale: "The clearance is fine for a bench unit.", author: { role: "human" }, createdAt: AT });

		const report = await buildSkeleton(fixture.project, fixture.deps);
		const review = slide(report, "reviews-placement");
		expect(review.takeaway).toContain("accepted by the owner after escalation");
		expect(valueOf(review.blocks, /How the stage ended/)).toMatchObject({ value: "accepted by the owner after escalation", provenance: [{ ref: { path: "decisions/log.jsonl", anchor: { kind: "text", quote: "D-0004" } } }] });

		const stages = slide(report, "metrics-stages-1").blocks.find((block) => block.kind === "table");
		const rows = stages?.kind === "table" ? stages.rows : [];
		expect(rows.find((row) => row[0] === "placement")?.at(-1)).toBe("accepted by owner");
		expect(rows.some((row) => row[0] === "release")).toBe(false);
		// 0.84 + 3.1 + 6.42 + 18.9 from the fixture, 5 for placement, 1.5 for the stopped attempt.
		expect(valueOf(slide(report, "metrics-totals").blocks, /Model cost/)?.value).toBe("35.76");
		expect(JSON.stringify(slide(report, "metrics-stopped").blocks)).toContain('"release"');
		expect(slide(report, "metrics-human").takeaway).toContain("placement; all accepted by the owner after escalation");
		expect(JSON.stringify(slide(report, "metrics-cost"))).not.toContain('"release"');

		// The total on the slide is re-read from the file by the value check and still agrees.
		const tools = createToolPackage(fixture.deps).tools;
		for (const name of ["report_skeleton", "report_render"]) await tools.find((tool) => tool.name === name)?.execute({} as never, fixture.toolContext);
		expect(await validateReport(fixture.project)).toEqual({ ok: true, problems: [] });
	});

	it("shows an analysis that could not be read as a proof slide and as a problem", async () => {
		const broken = { definition: { id: "ldo-dropout" }, loadError: "definition.json: Unexpected token } at position 212", stale: false, runCount: 0 } as unknown as AnalysisSummary;
		const deps: ReportDeps = { ...fixture.deps, analyses: { ...fixture.deps.analyses, list: async (project) => [...(await fixture.deps.analyses.list(project)), broken] } };
		const report = await buildSkeleton(fixture.project, deps);
		const proof = slide(report, "proof-ldo-dropout");
		expect(proof.section).toBe("Proof");
		expect(JSON.stringify(proof.blocks)).toContain("could not be read: definition.json: Unexpected token");
		expect(JSON.stringify(slide(report, "check-open-risks").blocks)).toContain("could not be read");

		const render = createToolPackage(deps).tools.find((tool) => tool.name === "report_render");
		expect((await render?.execute({} as never, fixture.toolContext))?.text).toMatch(/proof-ldo-dropout: analysis "ldo-dropout" could not be read/);
		const [check] = createChecks(deps);
		const result = await check?.run(fixture.checkContext);
		expect(result?.status).toBe("fail");
		expect(result?.issues.some((issue) => issue.code === "report-invalid" && issue.message.includes('analysis "ldo-dropout" could not be read'))).toBe(true);
	});

	it("lists earlier gate rounds and feedback given at the gate on the gate slide", async () => {
		await appendJsonl(fixture.project.decisionLog, { id: "D-0005", key: "gate:run-1:1", kind: "human", stageKey: "gate", title: "Gate round 1: redirected", decision: "The owner redirected the design at the gate (round 1).\nNote: Use a connector with a metal shell.", rationale: "Owner decision at the gate.", author: { role: "human", name: "owner" }, createdAt: "2026-11-27T09:00:00Z" });
		await writeJson(at("gate/package.json"), { schema: 1, project: fixture.project.slug, round: 2, summary: "Second presentation.", items: [], bom: { path: "concept/bom.json" }, createdAt: "2026-11-27T09:30:00Z" });
		await writeJson(at("gate/decision.json"), { round: 2, action: "approve", decidedBy: "owner", decidedAt: "2026-11-27T10:00:00Z" });
		await writeJson(at("feedback/F-0002.json"), { id: "F-0002", target: { path: "concept/bom.json" }, text: "Prefer the taller inductor if it is cheaper.", status: "addressed", createdAt: "2026-11-27T09:45:00Z", deliveredTo: "schematic", resolution: { note: "Kept the 7 mm part: the taller one saves nothing.", at: AT } });

		const gate = slide(await buildSkeleton(fixture.project, fixture.deps), "brief-gate");
		expect(gate.takeaway).toContain("in round 2, after sending it back once");
		const table = gate.blocks.find((block) => block.kind === "table");
		const rows = table?.kind === "table" ? table.rows : [];
		expect(rows.map((row) => row[0])).toEqual(["Gate round 1: redirected", "F-0002 on concept/bom.json"]); // F-0001 came during placement
		expect(rows[0]?.[1]).toBe("Note: Use a connector with a metal shell.");
		expect(table?.kind === "table" ? table.provenance.map((entry) => ("path" in entry.ref ? entry.ref.path : "")) : []).toEqual(["decisions/log.jsonl", "feedback/F-0002.json"]);
	});
});
