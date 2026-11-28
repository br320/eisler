import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { writeJson } from "@eisler/store";
import { buildSkeleton, createChecks, createToolPackage, readReport, validateReport } from "../src/index.js";
import { createFixture } from "./fixture.js";
import type { Fixture } from "./fixture.js";

const AT = "2026-11-28T08:00:00Z";

async function tool(fixture: Fixture, name: string, args: unknown = {}) {
	const found = createToolPackage(fixture.deps).tools.find((candidate) => candidate.name === name);
	if (found === undefined) throw new Error(`no tool ${name}`);
	return found.execute(args as never, fixture.toolContext);
}

async function runCheck(fixture: Fixture) {
	const [check] = createChecks(fixture.deps);
	if (check === undefined) throw new Error("report.valid is not registered");
	return check.run(fixture.checkContext);
}

describe("report stage does not report on itself, and survives bad inputs", () => {
	let fixture: Fixture;
	const at = (path: string): string => join(fixture.project.root, path);
	beforeAll(async () => {
		fixture = await createFixture("hardening");
	});

	it("keeps its own check results and reviews out of the slides, so report.valid stays stable", async () => {
		await tool(fixture, "report_skeleton");
		const early = await runCheck(fixture); // nothing rendered yet
		expect(early.status).toBe("fail");
		await writeJson(at("checks/report/1/report.valid.json"), early); // what the harness does with every result
		await writeJson(at("reviews/report/01/blind.json"), { schema: 1, stageKey: "report", iteration: 1, critic: "blind", verdict: "revise", summary: "", findings: [{ id: "B1", severity: "major", title: "Slide order", detail: "" }], inputs: ["report/"], reviewer: { role: "report-critic", conversationId: 7 }, createdAt: AT });
		expect((await tool(fixture, "report_render")).text).toContain("No problems");
		const passing = await runCheck(fixture);
		expect(passing.issues).toEqual([]);
		await writeJson(at("checks/report/1/report.valid.json"), passing);
		expect((await runCheck(fixture)).status).toBe("pass");
		const text = JSON.stringify(await buildSkeleton(fixture.project, fixture.deps));
		expect(text).not.toContain("report.valid");
		expect(text).not.toContain("reviews/report");
	});

	it("fails when the project files now produce a generated slide the report lacks", async () => {
		await writeJson(at("checks/routing/04/kicad.parity.json"), { checkId: "kicad.parity", title: "Schematic parity", status: "fail", summary: "1 footprint missing", issues: [], counts: { error: 1, warning: 0, info: 0, excluded: 0 }, startedAt: AT, durationMs: 5 });
		const report = await readReport(fixture.project);
		// The new failing check adds an open-risk row (a changed slide); drop that slide to leave only "missing".
		await writeJson(at("report/report.json"), { ...report, slides: report?.slides.filter((slide) => slide.id !== "check-open-risks") });
		await tool(fixture, "report_render");
		const result = await runCheck(fixture);
		expect(result.issues.map((issue) => issue.message).join("\n")).toMatch(/check-open-risks: .*missing/);
		await rm(at("checks/routing/04"), { recursive: true });
		await tool(fixture, "report_skeleton");
		await tool(fixture, "report_render");
		expect((await runCheck(fixture)).status).toBe("pass");
	});

	it("ignores a crashed analysis run directory", async () => {
		const crashed = at("analysis/buck-inductor-ripple/runs/20261128T090000Z-deadbeef");
		await mkdir(crashed, { recursive: true });
		await writeFile(join(crashed, "log.txt"), "[eisler] ERROR: killed\n");
		expect(await validateReport(fixture.project)).toEqual({ ok: true, problems: [] });

		// A unit typed into the number is a mismatch, and the message says where the unit belongs.
		const stored = await readFile(at("report/report.json"), "utf8");
		await writeFile(at("report/report.json"), stored.replace('"value": "2.553"', '"value": "2.553 A"'));
		expect((await validateReport(fixture.project)).problems.map((entry) => entry.problem).join("\n")).toMatch(/holds 2\.553\. "value" must be the bare number; put the unit in "unit"/);
		await writeFile(at("report/report.json"), stored);
	});

	it("says only what the stored board checks show", async () => {
		await rm(at("checks/routing"), { recursive: true });
		await writeJson(at("checks/routing/03/pcb.fab-rules.json"), { checkId: "pcb.fab-rules", title: "Fab house rules", status: "pass", summary: "ok", issues: [], counts: { error: 0, warning: 0, info: 0, excluded: 0 }, startedAt: AT, durationMs: 5 });
		const slide = (await buildSkeleton(fixture.project, fixture.deps)).slides.find((candidate) => candidate.id === "board-checks");
		expect(slide?.takeaway).toBe("The board meets the fab house's rules. No stored result exists for the design rules check and schematic parity check.");
	});

	it("reports an unreadable report.json as a tool error and can rebuild over it on request", async () => {
		await tool(fixture, "report_skeleton");
		const first = await tool(fixture, "report_render");
		expect(first.changed?.length).toBeGreaterThan(0);
		expect((await tool(fixture, "report_render")).changed).toBeUndefined(); // identical bytes: nothing changed
		await writeFile(at("report/report.json"), "{ not json");
		expect((await tool(fixture, "report_get")).isError).toBe(true);
		const refused = await tool(fixture, "report_skeleton");
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain("discardUnreadable");
		expect(await readFile(at("report/report.json"), "utf8")).toBe("{ not json");
		expect((await tool(fixture, "report_skeleton", { discardUnreadable: true })).isError).toBeUndefined();
		expect((await readReport(fixture.project))?.slides.length).toBeGreaterThan(20);
	});

	it("links library documents as library: paths and carries the page", async () => {
		await tool(fixture, "report_render");
		const html = await readFile(at("report/index.html"), "utf8");
		expect(html).toContain('data-path="library:datasheets/ti/tps55288.pdf"');
		expect(html).toMatch(/data-path="library:datasheets\/ti\/tps55288\.pdf" data-anchor="\{&quot;kind&quot;:&quot;page&quot;,&quot;page&quot;:24\}"/);
		expect(html).not.toContain('data-path="datasheets/ti/tps55288.pdf"');
	});
});
