import { join } from "node:path";
import type { ProjectPaths } from "@eisler/contracts";
import { readJson, stableStringify, writeJson } from "@eisler/store";
import { REPORT_FILE } from "./types.js";
import type { Report, Slide } from "./types.js";

const SLIDE_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/;
/** Id (and URL hash) of the title slide the renderer puts in front of the report's own slides. */
export const COVER_ID = "cover";
const VERDICTS = ["pass", "fail", "info"];

export function reportPath(project: ProjectPaths): string {
	return join(project.root, REPORT_FILE);
}

type Shape = Record<string, unknown>;
const isObject = (value: unknown): value is Shape => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

function refProblem(ref: unknown): string | undefined {
	if (!isObject(ref)) return "ref must be an object";
	if ("document" in ref) return isText(ref.document) ? undefined : "ref.document must be a non-empty string";
	return isText(ref.path) ? undefined : "ref.path must be a non-empty string";
}

function provenanceProblems(value: unknown): string[] {
	if (!Array.isArray(value)) return ["provenance must be an array of { label, ref }"];
	return value.flatMap((entry, index) => {
		if (!isObject(entry) || !isText(entry.label)) return [`provenance[${index}] needs a label`];
		const problem = refProblem(entry.ref);
		return problem === undefined ? [] : [`provenance[${index}]: ${problem}`];
	});
}

function sourceProblems(source: unknown): string[] {
	if (source === undefined) return [];
	if (!isObject(source)) return ["source must be an object"];
	const needs = (fields: string[]): string[] => fields.filter((field) => !isText(source[field])).map((field) => `source.${field} must be a non-empty string`);
	switch (source.kind) {
		case "analysis-output":
			return needs(["analysisId", "runId", "name"]);
		case "check-count":
			return needs(["path", "count"]);
		case "metric":
			return needs(["field"]);
		case "json":
			return [...needs(["path"]), ...(typeof source.pointer === "string" ? [] : ["source.pointer must be a JSON pointer string"])];
		default:
			return [`source.kind must be analysis-output, check-count, metric or json; got ${JSON.stringify(source.kind)}`];
	}
}

function blockProblems(block: unknown): string[] {
	if (!isObject(block)) return ["must be an object with a kind"];
	switch (block.kind) {
		case "text":
			return isText(block.markdown) ? [] : ["text block needs markdown"];
		case "figure":
			return [...(isText(block.src) ? [] : ["figure needs src"]), ...(typeof block.caption === "string" ? [] : ["figure needs a caption"]), ...provenanceProblems(block.provenance)];
		case "value":
			return [
				...(isText(block.label) ? [] : ["value needs a label"]),
				...(typeof block.value === "string" ? [] : ["value.value must be a string"]),
				...(block.unit === undefined || typeof block.unit === "string" ? [] : ["value.unit must be a string"]),
				...(block.verdict === undefined || VERDICTS.includes(block.verdict as string) ? [] : ["value.verdict must be pass, fail or info"]),
				...sourceProblems(block.source),
				...provenanceProblems(block.provenance),
			];
		case "table": {
			const columns = block.columns;
			if (!isStrings(columns) || columns.length === 0) return ["table needs columns"];
			const rowsOk = Array.isArray(block.rows) && block.rows.every((row) => isStrings(row) && row.length === columns.length);
			return [...(rowsOk ? [] : [`every table row must have ${columns.length} string cells`]), ...provenanceProblems(block.provenance)];
		}
		case "bars": {
			const itemsOk = Array.isArray(block.items) && block.items.length > 0 && block.items.every((item) => isObject(item) && isText(item.label) && typeof item.value === "number" && Number.isFinite(item.value) && item.value >= 0);
			return [...(itemsOk ? [] : ["bars needs items of { label, value >= 0 }"]), ...(isText(block.caption) ? [] : ["bars needs a caption"]), ...provenanceProblems(block.provenance)];
		}
		case "steps": {
			const ok = Array.isArray(block.items) && block.items.length > 0 && block.items.every((item) => isObject(item) && isText(item.title) && (item.detail === undefined || typeof item.detail === "string"));
			return ok ? [] : ["steps needs items of { title, detail? }"];
		}
		case "compare":
			return [...(isText(block.before) && isText(block.after) ? [] : ["compare needs before and after image paths"]), ...(typeof block.caption === "string" ? [] : ["compare needs a caption"]), ...provenanceProblems(block.provenance)];
		case "link": {
			const problem = isObject(block.ref) && isText(block.ref.path) ? undefined : "link.ref.path must be a non-empty string";
			return [...(isText(block.label) ? [] : ["link needs a label"]), ...(problem === undefined ? [] : [problem])];
		}
		default:
			return [`unknown block kind ${JSON.stringify(block.kind)} (text, figure, value, table, bars, steps, compare, link)`];
	}
}

/** Shape problems of one slide; empty when it is well formed. Limits and file existence are `validateReport`'s job. */
export function slideShapeProblems(slide: unknown): string[] {
	if (!isObject(slide)) return ["slide must be an object"];
	const problems: string[] = [];
	if (typeof slide.id !== "string" || !SLIDE_ID.test(slide.id)) problems.push(`id must match ${SLIDE_ID.source}; got ${JSON.stringify(slide.id)}`);
	if (slide.id === COVER_ID) problems.push(`id "${COVER_ID}" is reserved for the title slide the renderer adds`);
	for (const field of ["section", "title", "takeaway"]) if (!isText(slide[field])) problems.push(`${field} must be a non-empty string`);
	if (slide.notes !== undefined && typeof slide.notes !== "string") problems.push("notes must be a string");
	if (!Array.isArray(slide.blocks)) return [...problems, "blocks must be an array"];
	slide.blocks.forEach((block, index) => {
		for (const problem of blockProblems(block)) problems.push(`block ${index + 1}: ${problem}`);
	});
	return problems;
}

export function reportShapeProblems(value: unknown): { slide: string; problem: string }[] {
	const top = (problem: string) => ({ slide: "", problem });
	if (!isObject(value)) return [top("report.json must hold an object")];
	const problems: { slide: string; problem: string }[] = [];
	if (value.schema !== 1) problems.push(top(`schema must be 1; got ${JSON.stringify(value.schema)}`));
	for (const field of ["project", "title", "generatedAt"]) if (!isText(value[field])) problems.push(top(`${field} must be a non-empty string`));
	if (!isObject(value.revision) || !(value.revision.commit === null || typeof value.revision.commit === "string")) problems.push(top("revision.commit must be a string or null"));
	if (value.omitted !== undefined && !isStrings(value.omitted)) problems.push(top("omitted must be an array of slide ids"));
	if (!Array.isArray(value.slides)) return [...problems, top("slides must be an array")];
	const seen = new Set<string>();
	value.slides.forEach((slide, index) => {
		const id = isObject(slide) && typeof slide.id === "string" ? slide.id : `#${index + 1}`;
		for (const problem of slideShapeProblems(slide)) problems.push({ slide: id, problem });
		if (seen.has(id)) problems.push({ slide: id, problem: "duplicate slide id" });
		seen.add(id);
	});
	return problems;
}

/** The report file as stored, with its shape problems; `report` is set only when there are none. */
export async function loadReport(project: ProjectPaths): Promise<{ report?: Report; missing: boolean; problems: { slide: string; problem: string }[] }> {
	let raw: unknown;
	try {
		raw = await readJson<unknown>(reportPath(project));
	} catch (error) {
		return { missing: false, problems: [{ slide: "", problem: error instanceof Error ? error.message : String(error) }] };
	}
	if (raw === undefined) return { missing: true, problems: [{ slide: "", problem: `${REPORT_FILE} does not exist; build it with report_skeleton` }] };
	const problems = reportShapeProblems(raw);
	return problems.length === 0 ? { report: raw as Report, missing: false, problems } : { missing: false, problems };
}

export async function readReport(project: ProjectPaths): Promise<Report | undefined> {
	const loaded = await loadReport(project);
	if (loaded.missing) return undefined;
	if (loaded.report === undefined) {
		const detail = loaded.problems.slice(0, 5).map((entry) => (entry.slide === "" ? entry.problem : `slide ${entry.slide}: ${entry.problem}`));
		throw new Error(`${reportPath(project)} is not a valid report: ${detail.join("; ")}`);
	}
	return loaded.report;
}

export async function writeReport(project: ProjectPaths, report: Report): Promise<void> {
	await writeJson(reportPath(project), report);
}

const same = (a: unknown, b: unknown): boolean => stableStringify(a) === stableStringify(b);

async function requireReport(project: ProjectPaths): Promise<Report> {
	const report = await readReport(project);
	if (report === undefined) throw new Error(`${REPORT_FILE} does not exist in project "${project.slug}"; build it with report_skeleton first`);
	return report;
}

/**
 * Adds a slide or replaces the one with the same id (keeping its position). A new slide goes after `options.after`,
 * else after the last slide of its section, else at the end. Applying the same call twice changes nothing.
 */
export async function upsertSlide(project: ProjectPaths, slide: Slide, options: { after?: string } = {}): Promise<{ changed: boolean }> {
	const shape = slideShapeProblems(slide);
	if (shape.length > 0) throw new Error(`Slide ${JSON.stringify(slide.id)} is malformed: ${shape.join("; ")}`);
	const report = await requireReport(project);
	const slides = [...report.slides];
	const at = slides.findIndex((existing) => existing.id === slide.id);
	if (options.after !== undefined && options.after !== slide.id && !slides.some((existing) => existing.id === options.after)) {
		throw new Error(`Cannot place slide "${slide.id}" after "${options.after}": no such slide. Slides: ${slides.map((existing) => existing.id).join(", ")}`);
	}
	if (at >= 0) slides.splice(at, 1);
	let index = at >= 0 ? at : slides.length;
	if (options.after !== undefined && options.after !== slide.id) {
		index = slides.findIndex((existing) => existing.id === options.after) + 1;
	} else if (at < 0) {
		const lastOfSection = slides.findLastIndex((existing) => existing.section === slide.section);
		if (lastOfSection >= 0) index = lastOfSection + 1;
	}
	slides.splice(index, 0, slide);
	const omitted = (report.omitted ?? []).filter((id) => id !== slide.id);
	const next: Report = withOmitted({ ...report, slides }, omitted);
	if (same(next, report)) return { changed: false };
	await writeReport(project, next);
	return { changed: true };
}

/** Removes a slide. Removing a generated slide also records its id so `report_skeleton` leaves it out. */
export async function removeSlide(project: ProjectPaths, slideId: string): Promise<{ changed: boolean }> {
	const report = await requireReport(project);
	const target = report.slides.find((slide) => slide.id === slideId);
	if (target === undefined) return { changed: false };
	const omitted = target.generated === true ? [...new Set([...(report.omitted ?? []), slideId])].sort() : [...(report.omitted ?? [])];
	await writeReport(project, withOmitted({ ...report, slides: report.slides.filter((slide) => slide.id !== slideId) }, omitted));
	return { changed: true };
}

function withOmitted(report: Report, omitted: readonly string[]): Report {
	const { omitted: _dropped, ...rest } = report;
	return omitted.length === 0 ? rest : { ...rest, omitted };
}

/**
 * Puts freshly generated slides into an existing report: generated slides are replaced, narrative slides keep
 * their content and stay behind the slide they followed. Ids in `omitted` and ids a narrative slide took over
 * are not regenerated.
 */
export function mergeSkeleton(existing: Report | undefined, fresh: Report, options: { restoreOmitted?: boolean } = {}): Report {
	if (existing === undefined) return fresh;
	const omitted = options.restoreOmitted === true ? [] : [...(existing.omitted ?? [])];
	const narrative = existing.slides.filter((slide) => slide.generated !== true);
	const taken = new Set([...narrative.map((slide) => slide.id), ...omitted]);
	const slides = fresh.slides.filter((slide) => !taken.has(slide.id));
	const present = new Set(slides.map((slide) => slide.id));
	let anchor: string | undefined;
	for (const slide of existing.slides) {
		if (slide.generated === true) {
			if (present.has(slide.id)) anchor = slide.id;
			continue;
		}
		const index = anchor === undefined ? 0 : slides.findIndex((candidate) => candidate.id === anchor) + 1;
		slides.splice(index, 0, slide);
		anchor = slide.id;
	}
	const merged = withOmitted({ ...fresh, slides }, omitted);
	const unchanged = same({ ...merged, generatedAt: "" }, { ...existing, generatedAt: "" });
	return unchanged ? existing : merged;
}
