import type { AnalysisRun, AnalysisSummary, Anchor, ArtifactEntry, SourceRef, ViewDescriptor } from "@eisler/contracts";

/** What `loaders.analysis` resolves to. */
export interface AnalysisBundle {
	summary: AnalysisSummary;
	runs: AnalysisRun[];
	/**
	 * URL of a file inside a run directory (`series[].plot`, `series[].data`). Absent → the viewer builds
	 * `<filesUrl>/runs/<runId>/<path>` from the descriptor; without that either, charts are listed by name only.
	 */
	fileUrl?: (runId: string, relativePath: string) => string;
}

export interface ViewerLoaders {
	analysis?: (analysisId: string) => Promise<AnalysisBundle>;
}

export interface Marker {
	id: string;
	anchor: Anchor;
	kind: "feedback" | "finding" | "check";
	severity?: string;
	label: string;
	onOpen?: () => void;
}

export interface ViewerProps {
	entry: ArtifactEntry;
	view: ViewDescriptor;
	/** Existing feedback, findings and check issues to pin onto the artifact. */
	markers?: Marker[];
	/** Called when the user picks a location to comment on. Absent → read-only. */
	onAnchor?: (anchor: Anchor) => void;
	/** Scroll/zoom to this anchor (opening a finding or a feedback item). */
	focus?: Anchor;
	/**
	 * Change this to apply `focus` again when its value has not changed (the user opens the same finding twice
	 * after panning away). Clearing `focus` and setting it again in a later render has the same effect.
	 */
	focusToken?: string | number;
	/** Loads auxiliary data the viewer needs (analysis summaries). */
	loaders?: ViewerLoaders;
	/** Opens a cited source (datasheet page). Absent → citations are shown as plain text. */
	onOpenSource?: (source: SourceRef) => void;
}

/** A `ViewDescriptor` narrowed to one kind. */
export type ViewOf<K extends ViewDescriptor["kind"]> = Extract<ViewDescriptor, { kind: K }>;
