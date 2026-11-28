import type { ArtifactRef, SourceRef, AnalysisService, LibraryService, ReleaseStatus } from "@eisler/contracts";

/** Where a fact came from: a short label plus the file (or datasheet page) that holds it. */
export interface Provenance {
	readonly label: string;
	readonly ref: ArtifactRef | SourceRef;
}

export type MetricField = "iterations" | "checkRuns" | "checkFailures" | "findings" | "toolCalls" | "toolErrors" | "costUsd" | "wallMs" | "feedbackItems";

/**
 * Names the machine-readable source of a `value` block so `report.valid` can re-read it and compare.
 * `scale` multiplies the source number before the comparison (e.g. 1/60000 to show `wallMs` in minutes).
 */
export type ValueSource =
	| { readonly kind: "analysis-output"; readonly analysisId: string; readonly runId: string; readonly name: string; readonly scale?: number }
	| { readonly kind: "check-count"; readonly path: string; readonly count: "error" | "warning" | "info" | "excluded" }
	/**
	 * The newest `metrics/stages.jsonl` result line of one stage, or, when `stageKey` is omitted, the total over all
	 * stage results plus every stopped attempt (`outcome: "stopped"`).
	 */
	| { readonly kind: "metric"; readonly stageKey?: string; readonly field: MetricField; readonly scale?: number }
	/** Any project JSON file and an RFC 6901 pointer into it. */
	| { readonly kind: "json"; readonly path: string; readonly pointer: string; readonly scale?: number };

export type Verdict = "pass" | "fail" | "info";

export type Block =
	| { readonly kind: "text"; readonly markdown: string }
	/** `src` is a project-relative image, SVG, or Mermaid flowchart (`.mmd`, drawn as SVG when rendering). */
	| { readonly kind: "figure"; readonly src: string; readonly caption: string; readonly provenance: readonly Provenance[] }
	| { readonly kind: "value"; readonly label: string; readonly value: string; readonly unit?: string; readonly verdict?: Verdict; readonly source?: ValueSource; readonly provenance: readonly Provenance[] }
	| { readonly kind: "table"; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[]; readonly caption?: string; readonly provenance: readonly Provenance[] }
	/** A horizontal bar chart of one measure. */
	| { readonly kind: "bars"; readonly caption: string; readonly unit?: string; readonly items: readonly { readonly label: string; readonly value: number; readonly display?: string }[]; readonly provenance: readonly Provenance[] }
	/** Revealed one at a time. */
	| { readonly kind: "steps"; readonly items: readonly { readonly title: string; readonly detail?: string }[] }
	| { readonly kind: "compare"; readonly before: string; readonly after: string; readonly caption: string; readonly provenance: readonly Provenance[] }
	| { readonly kind: "link"; readonly label: string; readonly ref: ArtifactRef };

export interface Slide {
	readonly id: string;
	readonly section: string;
	readonly title: string;
	/** One sentence, shown large under the title. */
	readonly takeaway: string;
	readonly blocks: readonly Block[];
	readonly notes?: string;
	/** True for slides built by `buildSkeleton` from project files. */
	readonly generated?: boolean;
}

export interface Report {
	readonly schema: 1;
	readonly project: string;
	readonly title: string;
	readonly generatedAt: string;
	readonly revision: { readonly commit: string | null };
	readonly slides: readonly Slide[];
	/** Ids of generated slides the writer removed on purpose; `report_skeleton` does not bring them back. */
	readonly omitted?: readonly string[];
}

export interface ReportDeps {
	readonly analyses: AnalysisService;
	readonly library: LibraryService;
	/** Lowest library status a release accepts (the app's `minimumStatus`); default `datasheet-verified`. */
	readonly minimumStatus?: ReleaseStatus;
}

/** The sections of every report, in order. `Slide.section` is one of these titles. */
export const REPORT_SECTIONS = [
	"The brief",
	"Concept",
	"Parts and cost",
	"Proof",
	"Schematic",
	"Board",
	"Decisions",
	"Reviews",
	"Release",
	"How it went",
	"What to check yourself",
] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];

/** Limits that keep one idea on one screen; enforced by `validateReport`. */
export const SLIDE_LIMITS = { blocks: 6, words: 120, tableRows: 12, barItems: 14 } as const;

export const REPORT_FILE = "report/report.json";
export const REPORT_INDEX = "report/index.html";
export const REPORT_ASSETS = "report/assets";

export function isSourceRef(ref: ArtifactRef | SourceRef): ref is SourceRef {
	return "document" in ref;
}

/** Blocks that state a fact and must therefore say where it came from. */
export function blockProvenance(block: Block): readonly Provenance[] | undefined {
	switch (block.kind) {
		case "figure":
		case "value":
		case "table":
		case "bars":
		case "compare":
			return block.provenance;
		default:
			return undefined;
	}
}
