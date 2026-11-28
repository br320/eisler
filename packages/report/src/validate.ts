import { existsSync, statSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AnalysisRun, AnalysisService, ArtifactRef, CheckResult, LibraryPaths, ProjectPaths, SourceRef } from "@eisler/contracts";
import { readJson, resolveInside, sha256File } from "@eisler/store";
import { countedMetrics, readStageMetrics } from "./facts.js";
import { showQuantity, showsNumber } from "./format.js";
import { metricTotal, metricValue, slideWords } from "./slides.js";
import { loadReport, reportPath } from "./storage.js";
import { REPORT_INDEX, REPORT_SECTIONS, SLIDE_LIMITS, blockProvenance, isSourceRef } from "./types.js";
import type { Block, Slide, ValueSource } from "./types.js";

export interface ReportProblem {
	/** Slide id, or `""` for a problem with the report as a whole. */
	readonly slide: string;
	readonly problem: string;
}

export interface ValidateOptions {
	/** Library that `library:` references resolve against. Default: `library/` of the workspace the project is in. */
	readonly library?: Pick<LibraryPaths, "root">;
	/**
	 * When given, every analysis that could not be read (`AnalysisSummary.loadError`) is a problem on its
	 * `proof-<id>` slide, whether or not the report still holds that slide. `report.valid` and `report_render` pass it.
	 */
	readonly analyses?: Pick<AnalysisService, "list">;
}

const LIBRARY_PREFIX = "library:";
const URL = /^[a-z][a-z0-9+.-]*:\/\//i;
const IMAGE = /\.(png|svg|jpe?g|webp|gif)$/i;
const DIAGRAM = /\.mmd$/i;
const MACHINE_READABLE = /^(analysis\/[^/]+\/runs\/[^/]+\/result\.json|checks\/.+\.json|metrics\/stages\.jsonl)$/;
/** The marker `renderReport` writes into `index.html`: the SHA-256 of the `report.json` it was rendered from. */
export const SOURCE_HASH_META = "eisler-report-source";

function isFile(root: string, relative: string): boolean {
	try {
		return statSync(resolveInside(root, relative)).isFile();
	} catch {
		return false;
	}
}

class Validator {
	readonly problems: ReportProblem[] = [];
	constructor(
		private readonly project: ProjectPaths,
		private readonly libraryRoot: string,
	) {}

	add(slide: string, problem: string): void {
		this.problems.push({ slide, problem });
	}

	/** Why a project path (or `library:` path) cannot be used, or undefined when the file exists. */
	missing(path: string): string | undefined {
		if (path.startsWith(LIBRARY_PREFIX)) return isFile(this.libraryRoot, path.slice(LIBRARY_PREFIX.length)) ? undefined : `${path} does not exist in the library`;
		return isFile(this.project.root, path) ? undefined : `${path} does not exist in the project`;
	}

	private refMissing(ref: ArtifactRef | SourceRef): string | undefined {
		if (!isSourceRef(ref)) return this.missing(ref.path);
		if (URL.test(ref.document)) return undefined;
		// A datasheet path may be relative to the project or to the library.
		if (ref.document.startsWith(LIBRARY_PREFIX)) return this.missing(ref.document);
		return isFile(this.project.root, ref.document) || isFile(this.libraryRoot, ref.document) ? undefined : `${ref.document} exists neither in the project nor in the library`;
	}

	private image(slide: Slide, what: string, src: string, allowDiagram: boolean): void {
		if (!IMAGE.test(src) && !(allowDiagram && DIAGRAM.test(src))) {
			this.add(slide.id, `${what} ${src} is not an image (png, svg, jpg, webp, gif${allowDiagram ? ", or a .mmd flowchart" : ""})`);
			return;
		}
		const missing = this.missing(src);
		if (missing !== undefined) this.add(slide.id, `${what}: ${missing}. Render KiCad views into report/assets/ with render_schematic, render_board or render_board_3d (their "out" parameter), then run report_skeleton again.`);
	}

	async block(slide: Slide, block: Block, index: number): Promise<void> {
		const name = `block ${index + 1} (${block.kind})`;
		const provenance = blockProvenance(block);
		if (provenance !== undefined) {
			if (provenance.length === 0) this.add(slide.id, `${name} states a fact and has no provenance; say which file or datasheet page it came from`);
			for (const entry of provenance) {
				const missing = this.refMissing(entry.ref);
				if (missing !== undefined) this.add(slide.id, `${name}: provenance "${entry.label}": ${missing}`);
			}
		}
		if (block.kind === "figure") this.image(slide, `${name} image`, block.src, true);
		if (block.kind === "compare") {
			this.image(slide, `${name} "before" image`, block.before, false);
			this.image(slide, `${name} "after" image`, block.after, false);
		}
		if (block.kind === "link") {
			const missing = this.missing(block.ref.path);
			if (missing !== undefined) this.add(slide.id, `${name}: ${missing}`);
		}
		if (block.kind === "table" && block.rows.length > SLIDE_LIMITS.tableRows) this.add(slide.id, `${name} has ${block.rows.length} rows; at most ${SLIDE_LIMITS.tableRows} fit one slide. Split it or show the most important rows and link the file.`);
		if (block.kind === "bars" && block.items.length > SLIDE_LIMITS.barItems) this.add(slide.id, `${name} has ${block.items.length} bars; at most ${SLIDE_LIMITS.barItems} fit one slide`);
		if (block.kind === "value") await this.value(slide, block, name);
	}

	private async value(slide: Slide, block: Extract<Block, { kind: "value" }>, name: string): Promise<void> {
		if (block.source === undefined) {
			const cited = block.provenance.map((entry) => (isSourceRef(entry.ref) ? "" : entry.ref.path)).find((path) => MACHINE_READABLE.test(path));
			if (slide.generated !== true && cited !== undefined && /\d/.test(block.value)) {
				this.add(slide.id, `${name} "${block.label}" shows a number from ${cited} without a "source", so it cannot be checked against the file. Add source: { kind: "analysis-output", analysisId, runId, name } | { kind: "check-count", path, count } | { kind: "metric", stageKey?, field } | { kind: "json", path, pointer }.`);
			}
			return;
		}
		const read = await readSourceValue(this.project, block.source);
		if ("error" in read) {
			this.add(slide.id, `${name} "${block.label}": ${read.error}`);
			return;
		}
		const scale = "scale" in block.source ? (block.source.scale ?? 1) : 1;
		const agrees = typeof read.value === "number" ? showsNumber(block.value, read.value * scale) : [String(read.value), showQuantity(read.value)].some((text) => text.trim().toLowerCase() === block.value.trim().toLowerCase());
		if (!agrees) {
			const actual = typeof read.value === "number" ? String(read.value * scale) : JSON.stringify(read.value);
			const hint = typeof read.value === "number" && !/^[-+−]?[\d.,\s_]+(e[-+]?\d+)?$/i.test(block.value.trim()) ? '. "value" must be the bare number; put the unit in "unit" and words such as "about" in the label' : "";
			this.add(slide.id, `${name} "${block.label}" shows ${JSON.stringify(block.value)} but its source (${describeSource(block.source)}) holds ${actual}${hint}`);
		}
		if (read.newerRun !== undefined) this.add(slide.id, `${name} "${block.label}" cites analysis run ${read.run} but ${read.newerRun} is newer; run report_skeleton again`);
	}
}

function describeSource(source: ValueSource): string {
	switch (source.kind) {
		case "analysis-output":
			return `output "${source.name}" of analysis/${source.analysisId}/runs/${source.runId}/result.json`;
		case "check-count":
			return `counts.${source.count} of ${source.path}`;
		case "metric":
			return `${source.field} of ${source.stageKey ?? "all stages and stopped attempts"} in metrics/stages.jsonl`;
		case "json":
			return `${source.pointer || "/"} of ${source.path}`;
	}
}

function pointerValue(document: unknown, pointer: string): unknown {
	if (pointer === "") return document;
	let current = document;
	for (const raw of pointer.replace(/^\//, "").split("/")) {
		const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
		if (typeof current !== "object" || current === null) return undefined;
		current = (current as Record<string, unknown>)[key];
	}
	return current;
}

type SourceValue = { value: number | string | boolean; run?: string; newerRun?: string } | { error: string };

async function readProjectJson(project: ProjectPaths, path: string): Promise<{ data: unknown } | { error: string }> {
	try {
		const data = await readJson<unknown>(resolveInside(project.root, path));
		return data === undefined ? { error: `source file ${path} does not exist` } : { data };
	} catch (error) {
		return { error: `source file ${path} cannot be read: ${error instanceof Error ? error.message : String(error)}` };
	}
}

/** Re-reads the number (or text) a `value` block claims to show. */
export async function readSourceValue(project: ProjectPaths, source: ValueSource): Promise<SourceValue> {
	const scalar = (value: unknown, where: string): SourceValue => (typeof value === "number" || typeof value === "string" || typeof value === "boolean" ? { value } : { error: `${where} is not a number, text or boolean` });
	switch (source.kind) {
		case "analysis-output": {
			const runs = `analysis/${source.analysisId}/runs`;
			const read = await readProjectJson(project, `${runs}/${source.runId}/result.json`);
			if ("error" in read) return read;
			const output = (read.data as Partial<AnalysisRun>).outputs?.find((candidate) => candidate.name === source.name);
			if (output === undefined) return { error: `analysis ${source.analysisId} run ${source.runId} has no output named "${source.name}"` };
			// A run directory without result.json is a crashed run; every reader ignores it (docs/notes/sim.md).
			const finished = (await readdir(resolveInside(project.root, runs))).filter((run) => isFile(project.root, `${runs}/${run}/result.json`));
			const newest = finished.sort().at(-1);
			return { value: output.value, run: source.runId, ...(newest !== undefined && newest > source.runId ? { newerRun: newest } : {}) };
		}
		case "check-count": {
			const read = await readProjectJson(project, source.path);
			if ("error" in read) return read;
			return scalar((read.data as Partial<CheckResult>).counts?.[source.count], `counts.${source.count} of ${source.path}`);
		}
		case "metric": {
			const lines = await readStageMetrics(project);
			if (source.stageKey === undefined) return { value: metricTotal(countedMetrics(lines), source.field) };
			const stage = lines.stages.find((metrics) => metrics.stageKey === source.stageKey);
			return stage === undefined ? { error: `metrics/stages.jsonl has no stage result for "${source.stageKey}" (stopped attempts are not stage results)` } : { value: metricValue(stage, source.field) };
		}
		case "json": {
			const read = await readProjectJson(project, source.path);
			if ("error" in read) return read;
			return scalar(pointerValue(read.data, source.pointer), `${source.pointer || "/"} of ${source.path}`);
		}
	}
}

async function renderedFrom(project: ProjectPaths): Promise<string | undefined> {
	try {
		const html = await readFile(join(project.root, REPORT_INDEX), "utf8");
		return new RegExp(`<meta name="${SOURCE_HASH_META}" content="([0-9a-f]{64})"`).exec(html)?.[1];
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

/**
 * Everything that would make the report misleading or unreadable: a malformed file, a fact without a source, a
 * source or image that does not exist, a number that disagrees with its source, a missing section, an overloaded
 * slide, or an `index.html` that was not rendered from the current `report.json`.
 */
export async function validateReport(project: ProjectPaths, options: ValidateOptions = {}): Promise<{ ok: boolean; problems: ReportProblem[] }> {
	const loaded = await loadReport(project);
	if (loaded.report === undefined) return { ok: false, problems: loaded.problems };
	const validator = new Validator(project, options.library?.root ?? join(dirname(dirname(project.root)), "library"));
	const sections = new Set<string>(REPORT_SECTIONS);
	for (const slide of loaded.report.slides) {
		if (!sections.has(slide.section)) validator.add(slide.id, `section "${slide.section}" is not one of: ${REPORT_SECTIONS.join(", ")}`);
		if (slide.blocks.length > SLIDE_LIMITS.blocks) validator.add(slide.id, `${slide.blocks.length} blocks; a slide holds at most ${SLIDE_LIMITS.blocks}. Split it into two slides.`);
		const words = slideWords(slide);
		if (words > SLIDE_LIMITS.words) validator.add(slide.id, `${words} words of text (takeaway, text and steps); a slide holds at most ${SLIDE_LIMITS.words}. Say less or split it.`);
		for (const [index, block] of slide.blocks.entries()) await validator.block(slide, block, index);
	}
	for (const section of REPORT_SECTIONS) {
		if (!loaded.report.slides.some((slide) => slide.section === section)) validator.add("", `section "${section}" has no slide; keep its generated slides or add one that says why it is absent`);
	}
	for (const summary of options.analyses === undefined ? [] : await options.analyses.list(project)) {
		if (summary.loadError === undefined) continue;
		const id = summary.definition.id;
		validator.add(`proof-${id}`, `analysis "${id}" could not be read, so nothing it was meant to prove is proven: ${summary.loadError}. Repair analysis/${id}/ (or delete it if it is not needed), run it, then run report_skeleton again.`);
	}
	if (!existsSync(join(project.root, REPORT_INDEX))) validator.add("", `${REPORT_INDEX} does not exist; run report_render`);
	else if ((await renderedFrom(project)) !== (await sha256File(reportPath(project)))) validator.add("", `${REPORT_INDEX} was rendered from an older report.json; run report_render`);
	return { ok: validator.problems.length === 0, problems: validator.problems };
}
