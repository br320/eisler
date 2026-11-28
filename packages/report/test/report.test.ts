import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { writeJson } from "@eisler/store";
import { REPORT_SECTIONS, buildSkeleton, createChecks, createToolPackage, readReport, renderReport, upsertSlide, validateReport, writeReport } from "../src/index.js";
import type { Report, Slide } from "../src/index.js";
import { createFixture } from "./fixture.js";
import type { Fixture } from "./fixture.js";

const narrative: Slide = {
	id: "why-buck-boost",
	section: "Concept",
	title: "Why one converter is enough",
	takeaway: "The input range straddles two of the output voltages, which rules out a plain buck.",
	blocks: [{ kind: "steps", items: [{ title: "8 V in, 20 V out needs boost" }, { title: "25.2 V in, 5 V out needs buck" }] }],
};

async function tool(fixture: Fixture, name: string, args: unknown) {
	const found = createToolPackage(fixture.deps).tools.find((candidate) => candidate.name === name);
	if (found === undefined) throw new Error(`no tool ${name}`);
	return found.execute(args as never, fixture.toolContext);
}

async function runCheck(fixture: Fixture) {
	const [check] = createChecks(fixture.deps);
	if (check === undefined) throw new Error("report.valid is not registered");
	return check.run(fixture.checkContext);
}

describe("report", () => {
	let fixture: Fixture;
	beforeAll(async () => {
		fixture = await createFixture("report");
	});

	it("builds at least one slide per section, every fact with provenance that exists", async () => {
		const report = await buildSkeleton(fixture.project, fixture.deps);
		for (const section of REPORT_SECTIONS) expect(report.slides.filter((slide) => slide.section === section).length, section).toBeGreaterThan(0);
		expect(new Set(report.slides.map((slide) => slide.id)).size).toBe(report.slides.length);
		expect(report.slides.every((slide) => slide.generated === true)).toBe(true);
		await writeReport(fixture.project, report);
		await renderReport(fixture.project);
		// validateReport checks provenance presence and existence, images, limits and value sources for every slide.
		expect(await validateReport(fixture.project)).toEqual({ ok: true, problems: [] });
		const ripple = report.slides.find((slide) => slide.id === "proof-buck-inductor-ripple")?.blocks.find((block) => block.kind === "value");
		expect(ripple).toMatchObject({ value: "2.553", unit: "A", source: { kind: "analysis-output", name: "ripple_pp", runId: fixture.runId } });
	});

	it("upserts idempotently and keeps narrative slides when the skeleton is rebuilt", async () => {
		expect(await upsertSlide(fixture.project, narrative, { after: "concept-system" })).toEqual({ changed: true });
		expect(await upsertSlide(fixture.project, narrative, { after: "concept-system" })).toEqual({ changed: false });
		const rebuilt = await tool(fixture, "report_skeleton", {});
		expect(rebuilt.isError).toBeUndefined();
		const ids = (await readReport(fixture.project))?.slides.map((slide) => slide.id) ?? [];
		expect(ids[ids.indexOf("concept-system") + 1]).toBe("why-buck-boost");
		// A second rebuild with nothing changed leaves the file alone (write tools are idempotent).
		const before = await readFile(join(fixture.project.root, "report/report.json"), "utf8");
		expect((await tool(fixture, "report_skeleton", {})).changed).toBeUndefined();
		expect(await readFile(join(fixture.project.root, "report/report.json"), "utf8")).toBe(before);
		// A removed generated slide stays out until asked back.
		await tool(fixture, "report_remove_slide", { slide: "metrics-time" });
		await tool(fixture, "report_skeleton", {});
		expect((await readReport(fixture.project))?.slides.some((slide) => slide.id === "metrics-time")).toBe(false);
		await tool(fixture, "report_skeleton", { restoreRemoved: true });
		expect((await readReport(fixture.project))?.slides.some((slide) => slide.id === "metrics-time")).toBe(true);
	});

	it("renders a self-contained page, the same bytes every time", async () => {
		const rendered = await tool(fixture, "report_render", {});
		expect(rendered.text).toContain("No problems");
		const index = join(fixture.project.root, "report/index.html");
		const html = await readFile(index, "utf8");
		expect(html).not.toMatch(/(?:src|href|action|data|poster)\s*=\s*["']?\s*(?:https?:)?\/\//i);
		expect(html).not.toMatch(/url\((?!#)|@import|<link[^>]+href="(?!assets\/)/i);
		const css = await readFile(join(fixture.project.root, "report/assets/report.css"), "utf8");
		const js = await readFile(join(fixture.project.root, "report/assets/report.js"), "utf8");
		expect(`${css}${js}`).not.toMatch(/https?:\/\/|@import|url\(/i);
		await renderReport(fixture.project);
		expect(await readFile(index, "utf8")).toBe(html);
		// Raw HTML in narrative text is shown, never interpreted.
		await upsertSlide(fixture.project, { ...narrative, id: "unsafe", blocks: [{ kind: "text", markdown: 'Hello <script>alert(1)</script> <img src="https://example.org/x.png">' }] });
		await renderReport(fixture.project);
		const unsafe = await readFile(index, "utf8");
		expect(unsafe).not.toContain("<script>alert");
		expect(unsafe).not.toMatch(/<img src="https:/);
		await tool(fixture, "report_remove_slide", { slide: "unsafe" });
		await renderReport(fixture.project);
	});

	it("report.valid passes, then fails on a stale page, a wrong number, a hand-edited fact and a deleted source", async () => {
		expect(await runCheck(fixture)).toMatchObject({ checkId: "report.valid", status: "pass", issues: [] });

		const file = join(fixture.project.root, "report/report.json");
		const original = JSON.parse(await readFile(file, "utf8")) as Report;
		const edit = async (change: (slide: Slide) => Slide): Promise<void> => writeJson(file, { ...original, slides: original.slides.map((slide) => (slide.id === "proof-buck-inductor-ripple" ? change(slide) : slide)) });
		const wrongNumber = (slide: Slide): Slide => ({ ...slide, blocks: slide.blocks.map((block) => (block.kind === "value" && block.label.startsWith("Peak-to-peak") ? { ...block, value: "1.9" } : block)) });

		// A value edited to disagree with its analysis output; the page is now also older than report.json.
		await edit(wrongNumber);
		const stalePage = await validateReport(fixture.project);
		expect(stalePage.problems.map((entry) => entry.problem).join("\n")).toMatch(/rendered from an older report\.json/);
		await renderReport(fixture.project);
		const wrong = await validateReport(fixture.project);
		expect(wrong.ok).toBe(false);
		expect(wrong.problems).toHaveLength(1);
		expect(wrong.problems[0]).toMatchObject({ slide: "proof-buck-inductor-ripple" });
		expect(wrong.problems[0]?.problem).toMatch(/shows "1\.9" but its source .*ripple_pp.* holds 2\.553/);
		expect((await runCheck(fixture)).status).toBe("fail");

		// The same edit hidden by dropping the source link is still caught: generated slides must match the files.
		await edit((slide) => ({ ...wrongNumber(slide), blocks: wrongNumber(slide).blocks.map((block) => (block.kind === "value" ? { ...block, source: undefined } : block)) }) as Slide);
		await renderReport(fixture.project);
		const forged = await runCheck(fixture);
		expect(forged.status).toBe("fail");
		expect(forged.issues.map((issue) => issue.code)).toContain("report-stale");
		expect(forged.issues[0]?.at).toMatchObject({ path: "report/report.json", anchor: { kind: "slide", slide: "proof-buck-inductor-ripple" } });

		await writeJson(file, original);
		await renderReport(fixture.project);
		expect((await runCheck(fixture)).status).toBe("pass");

		// A provenance path that no longer exists.
		await rm(join(fixture.project.root, "analysis/buck-inductor-ripple/calc.mjs"));
		const missing = await validateReport(fixture.project);
		expect(missing.ok).toBe(false);
		expect(missing.problems.every((entry) => /calc\.mjs does not exist in the project/.test(entry.problem))).toBe(true);
		expect((await runCheck(fixture)).status).toBe("fail");
	});
});
