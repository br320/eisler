import { defineEislerTool } from "@eisler/contracts";
import type { JsonSchema, JsonValue, ToolPackage, ToolResult } from "@eisler/contracts";
import { renderReport } from "./render.js";
import { EXPECTED_IMAGES } from "./sections-build.js";
import { buildSkeleton } from "./skeleton.js";
import { slideWords } from "./slides.js";
import { loadReport, mergeSkeleton, removeSlide, slideShapeProblems, upsertSlide, writeReport } from "./storage.js";
import { REPORT_ASSETS, REPORT_FILE, REPORT_INDEX, REPORT_SECTIONS, SLIDE_LIMITS } from "./types.js";
import type { Report, ReportDeps, Slide } from "./types.js";
import { validateReport } from "./validate.js";
import type { ReportProblem } from "./validate.js";

const asJson = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;
const failure = (text: string): ToolResult => ({ text, isError: true });
const reportChanged = [{ path: REPORT_FILE }];

function problemLines(problems: readonly ReportProblem[], limit = 40): string {
	const lines = problems.slice(0, limit).map((entry) => `- ${entry.slide === "" ? "report" : entry.slide}: ${entry.problem}`);
	if (problems.length > limit) lines.push(`- … and ${problems.length - limit} more`);
	return lines.join("\n");
}

function outline(report: Report): string {
	const lines: string[] = [`${report.title} — ${report.slides.length} slides, generated ${report.generatedAt}, commit ${report.revision.commit ?? "none"}`];
	for (const section of REPORT_SECTIONS) {
		const slides = report.slides.filter((slide) => slide.section === section);
		lines.push(`\n${REPORT_SECTIONS.indexOf(section) + 1} ${section}${slides.length === 0 ? "  (no slide)" : ""}`);
		for (const slide of slides) lines.push(`  ${slide.id}${slide.generated === true ? "" : "  [narrative]"} — ${slide.title} (${slide.blocks.map((block) => block.kind).join(", ") || "no blocks"})`);
	}
	if ((report.omitted ?? []).length > 0) lines.push(`\nRemoved generated slides (report_skeleton with restoreRemoved brings them back): ${(report.omitted ?? []).join(", ")}`);
	return lines.join("\n");
}

const provenanceSchema: JsonSchema = {
	type: "array",
	description: "Where the fact came from. Required (at least one entry) on value, figure, table, bars and compare blocks.",
	items: {
		type: "object",
		properties: {
			label: { type: "string", description: 'Short and human: "calc buck-inductor-ripple, run 2026…", "datasheet p. 14".' },
			ref: {
				type: "object",
				description: 'Either { path, anchor? } for a project file ("library:<path>" for a library file) or { document, page?, locator?, quote? } for a datasheet citation.',
			},
		},
		required: ["label", "ref"],
	},
};

const blockSchema: JsonSchema = {
	type: "object",
	description:
		'One of: { kind: "text", markdown } | { kind: "figure", src, caption, provenance } | { kind: "value", label, value, unit?, verdict?, source?, provenance } | { kind: "table", columns, rows, caption?, provenance } | { kind: "bars", caption, unit?, items: [{ label, value, display? }], provenance } | { kind: "steps", items: [{ title, detail? }] } | { kind: "compare", before, after, caption, provenance } | { kind: "link", label, ref: { path } }. A value that shows a number from an analysis result, a check result or the stage metrics must carry "source" so it is checked against the file: { kind: "analysis-output", analysisId, runId, name } | { kind: "check-count", path, count } | { kind: "metric", stageKey?, field } | { kind: "json", path, pointer }. Image paths are project-relative; a figure src may also be a Mermaid flowchart (.mmd).',
	properties: { kind: { type: "string", enum: ["text", "figure", "value", "table", "bars", "steps", "compare", "link"] }, provenance: provenanceSchema },
	required: ["kind"],
};

const slideSchema: JsonSchema = {
	type: "object",
	properties: {
		id: { type: "string", description: "Stable, lower-case, dash-separated; reusing an id replaces that slide." },
		section: { type: "string", enum: [...REPORT_SECTIONS] },
		title: { type: "string" },
		takeaway: { type: "string", description: "One sentence: the single idea of the slide, shown large under the title." },
		blocks: { type: "array", maxItems: SLIDE_LIMITS.blocks, items: blockSchema },
		notes: { type: "string", description: "Not shown; for the next writer." },
	},
	required: ["id", "section", "title", "takeaway", "blocks"],
};

export function createToolPackage(deps: ReportDeps): ToolPackage {
	const skeleton = defineEislerTool<{ restoreRemoved?: boolean; discardUnreadable?: boolean }>({
		name: "report_skeleton",
		description: `(Re)build the report's generated slides from the project files: brief, concept, parts and cost, proof (one slide per analysis), schematic, board, decisions, reviews, release, metrics, what to check. Numbers and statuses are copied from their source files with provenance; never retype them. Narrative slides you wrote are kept, in place. Run it first, and again whenever project files changed. It expects pictures under ${REPORT_ASSETS}/: ${Object.values(EXPECTED_IMAGES).map((group) => `${group.first.split("/").pop()} (${group.tool})`).join(", ")}; names starting with sch, placement, board and board-3d are picked up. Render them with those tools' "out" parameter before calling this.`,
		parameters: { type: "object", properties: { restoreRemoved: { type: "boolean", description: "Bring back generated slides that were removed with report_remove_slide." }, discardUnreadable: { type: "boolean", description: `Only when ${REPORT_FILE} is damaged and cannot be read: throw it away, narrative slides included, and start from the generated slides.` } }, additionalProperties: false },
		effect: "write",
		async execute(args, context) {
			const loaded = await loadReport(context.project);
			const unreadable = !loaded.missing && loaded.report === undefined;
			if (unreadable && args.discardUnreadable !== true) {
				return failure(`${REPORT_FILE} cannot be read, so its narrative slides cannot be kept:\n${problemLines(loaded.problems, 10)}\nNothing was changed. To rebuild from the generated slides and lose what the file held, call report_skeleton with discardUnreadable: true.`);
			}
			const existing = loaded.report;
			const merged = mergeSkeleton(existing, await buildSkeleton(context.project, deps), { restoreOmitted: args.restoreRemoved === true });
			const changed = merged !== existing;
			if (changed) await writeReport(context.project, merged);
			const narrative = merged.slides.filter((slide) => slide.generated !== true).length;
			return {
				text: `${changed ? "Wrote" : "No change to"} ${REPORT_FILE}: ${merged.slides.length} slides (${merged.slides.length - narrative} generated, ${narrative} narrative).\n\n${outline(merged)}`,
				data: asJson({ changed, slides: merged.slides.length, narrative }),
				...(changed ? { changed: reportChanged } : {}),
			};
		},
	});

	const get = defineEislerTool<{ slide?: string }>({
		name: "report_get",
		description: "The report outline (sections, slide ids, titles, block kinds), or one slide in full when given its id.",
		parameters: { type: "object", properties: { slide: { type: "string", description: "Slide id. Omit for the outline." } }, additionalProperties: false },
		effect: "read",
		async execute(args, context) {
			const loaded = await loadReport(context.project);
			if (loaded.missing) return failure(`${REPORT_FILE} does not exist yet. Build it with report_skeleton.`);
			const report = loaded.report;
			if (report === undefined) return failure(`${REPORT_FILE} cannot be read:\n${problemLines(loaded.problems, 10)}\nreport_skeleton with discardUnreadable: true rebuilds it from the generated slides.`);
			if (args.slide === undefined) return { text: outline(report), data: asJson({ title: report.title, slides: report.slides.map((slide) => ({ id: slide.id, section: slide.section, title: slide.title, generated: slide.generated === true })) }) };
			const slide = report.slides.find((candidate) => candidate.id === args.slide);
			if (slide === undefined) return failure(`No slide "${args.slide}". Slides: ${report.slides.map((candidate) => candidate.id).join(", ")}`);
			return { text: JSON.stringify(slide, null, 2), data: asJson(slide) };
		},
	});

	const upsert = defineEislerTool<{ slide: Slide; after?: string }>({
		name: "report_upsert_slide",
		description: `Add a narrative slide, or replace the slide with the same id. One idea per slide: at most ${SLIDE_LIMITS.blocks} blocks and ${SLIDE_LIMITS.words} words of text (takeaway, text and steps), tables up to ${SLIDE_LIMITS.tableRows} rows. Use it to say what matters and why, and to choose visuals; leave the facts to the generated slides. A new slide goes after "after", else at the end of its section.`,
		parameters: { type: "object", properties: { slide: slideSchema, after: { type: "string", description: "Id of the slide this one should follow." } }, required: ["slide"], additionalProperties: false },
		effect: "write",
		async execute(args, context) {
			const shape = slideShapeProblems(args.slide);
			if (shape.length > 0) return failure(`The slide is malformed:\n${shape.map((problem) => `- ${problem}`).join("\n")}`);
			if (!(REPORT_SECTIONS as readonly string[]).includes(args.slide.section)) return failure(`section must be one of: ${REPORT_SECTIONS.join(", ")}; got "${args.slide.section}".`);
			// Only buildSkeleton produces generated slides; anything written here is narrative.
			const { generated: _ignored, ...slide } = args.slide;
			try {
				const result = await upsertSlide(context.project, slide, args.after === undefined ? {} : { after: args.after });
				const words = slideWords(slide);
				const warnings = [
					...(slide.blocks.length > SLIDE_LIMITS.blocks ? [`it has ${slide.blocks.length} blocks (limit ${SLIDE_LIMITS.blocks})`] : []),
					...(words > SLIDE_LIMITS.words ? [`it has ${words} words of text (limit ${SLIDE_LIMITS.words})`] : []),
				];
				return {
					text: `${result.changed ? "Saved" : "No change to"} slide "${slide.id}".${warnings.length > 0 ? ` report.valid will fail: ${warnings.join("; ")}.` : ""}`,
					data: asJson(result),
					...(result.changed ? { changed: reportChanged } : {}),
				};
			} catch (error) {
				return failure(error instanceof Error ? error.message : String(error));
			}
		},
	});

	const remove = defineEislerTool<{ slide: string }>({
		name: "report_remove_slide",
		description: "Remove a slide by id. A removed generated slide stays out when report_skeleton runs again (restoreRemoved brings it back); every section must still keep at least one slide.",
		parameters: { type: "object", properties: { slide: { type: "string" } }, required: ["slide"], additionalProperties: false },
		effect: "write",
		async execute(args, context) {
			try {
				const result = await removeSlide(context.project, args.slide);
				return { text: result.changed ? `Removed slide "${args.slide}".` : `No slide "${args.slide}" in the report; nothing changed.`, data: asJson(result), ...(result.changed ? { changed: reportChanged } : {}) };
			} catch (error) {
				return failure(error instanceof Error ? error.message : String(error));
			}
		},
	});

	const render = defineEislerTool<Record<string, never>>({
		name: "report_render",
		description: `Write ${REPORT_INDEX} and ${REPORT_ASSETS}/ from ${REPORT_FILE}, then validate. Returns every problem report.valid would raise about the content (missing sources or images, numbers that disagree with their source, overloaded slides, missing sections). Render again after any slide change.`,
		parameters: { type: "object", properties: {}, additionalProperties: false },
		effect: "write",
		async execute(_args, context) {
			try {
				const rendered = await renderReport(context.project, { library: context.library });
				const validation = await validateReport(context.project, { library: context.library, analyses: deps.analyses });
				return {
					text: validation.ok ? `Rendered ${rendered.indexHtml} with ${rendered.assets.length} asset files. No problems.` : `Rendered ${rendered.indexHtml}. ${validation.problems.length} problem(s) to fix:\n${problemLines(validation.problems)}`,
					data: asJson({ ...rendered, ok: validation.ok, problems: validation.problems }),
					...(rendered.changed.length > 0 ? { changed: rendered.changed.map((path) => ({ path })) } : {}),
				};
			} catch (error) {
				return failure(error instanceof Error ? error.message : String(error));
			}
		},
	});

	return { name: "report", tools: [skeleton, get, upsert, remove, render] };
}
