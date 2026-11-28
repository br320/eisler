import type { AnalysisSummary, Anchor, StageMetrics } from "@eisler/contracts";
import type { StoredCheck } from "./facts.js";
import { clip, wordCount } from "./format.js";
import { SLIDE_LIMITS } from "./types.js";
import type { Block, MetricField, Provenance, ReportSection, Slide } from "./types.js";

/** Provenance pointing at a project file (or `library:<path>`). */
export function file(label: string, path: string, anchor?: Anchor): Provenance {
	return { label, ref: anchor === undefined ? { path } : { path, anchor } };
}

/** Words a reader has to read on a slide: the takeaway, text blocks and steps. Tables and captions are data. */
export function slideWords(slide: Pick<Slide, "takeaway" | "blocks">): number {
	let words = wordCount(slide.takeaway);
	for (const block of slide.blocks) {
		if (block.kind === "text") words += wordCount(block.markdown);
		if (block.kind === "steps") for (const item of block.items) words += wordCount(item.title) + wordCount(item.detail ?? "");
	}
	return words;
}

function shorten(blocks: readonly Block[], words: number): Block[] {
	return blocks.map((block) => {
		if (block.kind === "text") return { ...block, markdown: clip(block.markdown, words) };
		if (block.kind === "steps") return { ...block, items: block.items.map((item) => ({ title: clip(item.title, words), ...(item.detail === undefined ? {} : { detail: clip(item.detail, words) }) })) };
		return block;
	});
}

/** A generated slide. Prose is shortened until the slide is within the word limit, so generated slides always validate. */
export function generated(section: ReportSection, id: string, title: string, takeaway: string, blocks: readonly Block[]): Slide {
	let slide: Slide = { id, section, title: clip(title, 14), takeaway: clip(takeaway, 32), blocks: blocks.slice(0, SLIDE_LIMITS.blocks), generated: true };
	for (let words = 60; slideWords(slide) > SLIDE_LIMITS.words && words >= 4; words = Math.floor(words * 0.7)) {
		slide = { ...slide, blocks: shorten(slide.blocks, words) };
	}
	return slide;
}

/** The slide a section gets when its source files do not exist: it says so, and why. */
export function unavailable(section: ReportSection, id: string, title: string, why: string): Slide {
	return generated(section, id, title, "Nothing to show here yet.", [{ kind: "text", markdown: why }]);
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
	return chunks;
}

export function numbered(title: string, index: number, total: number): string {
	return total <= 1 ? title : `${title} (${index + 1} of ${total})`;
}

/** An analysis that could not be loaded may carry nothing but its id (`AnalysisSummary.loadError`). */
export function analysisTitle(summary: AnalysisSummary): string {
	const title: string | undefined = summary.definition.title;
	return title === undefined || title.trim() === "" ? summary.definition.id : title;
}

export function checkStatusText(status: string): string {
	return status === "error" ? "could not run" : status;
}

/** One table row per stored check, with the files they came from. */
export function checkTable(checks: ReadonlyMap<string, StoredCheck>, ids: readonly string[]): { rows: string[][]; provenance: Provenance[] } {
	const rows: string[][] = [];
	const provenance: Provenance[] = [];
	for (const id of ids) {
		const stored = checks.get(id);
		if (stored === undefined) continue;
		rows.push([stored.result.title, checkStatusText(stored.result.status), clip(stored.result.summary, 22)]);
		provenance.push(file(`check ${id}`, stored.path));
	}
	return { rows, provenance };
}

/** One number out of a stage's metrics; the same function feeds the slides and the value check. */
export function metricValue(metrics: StageMetrics, field: MetricField): number {
	switch (field) {
		case "checkFailures":
			return Object.values(metrics.checkFailures ?? {}).reduce((sum, count) => sum + count, 0);
		case "findings":
			return Object.values(metrics.findings ?? {}).reduce((sum, bySeverity) => sum + Object.values(bySeverity ?? {}).reduce((inner, count) => inner + (count ?? 0), 0), 0);
		default:
			return metrics[field] ?? 0;
	}
}

export function metricTotal(all: readonly StageMetrics[], field: MetricField): number {
	return all.reduce((sum, metrics) => sum + metricValue(metrics, field), 0);
}
