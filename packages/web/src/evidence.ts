import type { ArtifactRef } from "@eisler/contracts";

/**
 * What a gate item's `evidence` entry points at. Agents write either the contract's `ArtifactRef` object or a
 * short string: `"analysis <id> run <runId>"`, `"evidence E-<id>"`, or a project path such as `"concept/bom.json"`.
 */
export type EvidenceRef =
	| { readonly kind: "analysis"; readonly id: string; readonly runId?: string }
	| { readonly kind: "library"; readonly id: string }
	| { readonly kind: "budgets"; readonly path: string }
	| { readonly kind: "bom"; readonly path: string }
	| { readonly kind: "file"; readonly ref: ArtifactRef }
	| { readonly kind: "text"; readonly text: string };

const ANALYSIS_TEXT = /^analysis\s+([\w.-]+)(?:\s+run\s+([\w.-]+))?$/i;
const LIBRARY_TEXT = /^(?:evidence\s+)?(E-[0-9a-f]{6,})$/i;
const PATH_TEXT = /^[\w.@:-]+(\/[\w.@-]+)+$/;
const ANALYSIS_PATH = /^analysis\/([\w.-]+)(?:\/runs\/([\w.-]+))?(?:\/.*)?$/;
const LIBRARY_PATH = /^library:evidence\/(E-[0-9a-f]{6,})(?:\.\w+)?$/i;

function fromPath(ref: ArtifactRef): EvidenceRef {
	const analysis = ANALYSIS_PATH.exec(ref.path);
	if (analysis?.[1]) return analysis[2] ? { kind: "analysis", id: analysis[1], runId: analysis[2] } : { kind: "analysis", id: analysis[1] };
	const library = LIBRARY_PATH.exec(ref.path);
	if (library?.[1]) return { kind: "library", id: library[1] };
	if (/(^|\/)budgets\.json$/.test(ref.path)) return { kind: "budgets", path: ref.path };
	if (/(^|\/)bom\.json$/.test(ref.path)) return { kind: "bom", path: ref.path };
	return { kind: "file", ref };
}

/** One evidence entry, in either form. Anything unrecognised is kept as text, never dropped. */
export function parseEvidence(entry: unknown): EvidenceRef {
	if (typeof entry === "string") {
		const text = entry.trim();
		const analysis = ANALYSIS_TEXT.exec(text);
		if (analysis?.[1]) return analysis[2] ? { kind: "analysis", id: analysis[1], runId: analysis[2] } : { kind: "analysis", id: analysis[1] };
		const library = LIBRARY_TEXT.exec(text);
		if (library?.[1]) return { kind: "library", id: library[1] };
		if (PATH_TEXT.test(text)) return fromPath({ path: text });
		return { kind: "text", text };
	}
	if (typeof entry === "object" && entry !== null && typeof (entry as { path?: unknown }).path === "string") return fromPath(entry as ArtifactRef);
	return { kind: "text", text: typeof entry === "object" ? JSON.stringify(entry) : String(entry) };
}

/** An analysis cited by an item, once, with every run id the item named (newest first). */
export interface CitedAnalysis {
	readonly id: string;
	readonly runIds: readonly string[];
}

export interface ItemEvidence {
	readonly analyses: readonly CitedAnalysis[];
	readonly budgets: string | undefined;
	readonly bom: string | undefined;
	readonly library: readonly string[];
	readonly files: readonly ArtifactRef[];
	readonly texts: readonly string[];
}

/** An item's evidence sorted by kind, in the order first cited; repeated references collapse to one. */
export function groupEvidence(entries: readonly unknown[] | undefined): ItemEvidence {
	const analyses = new Map<string, Set<string>>();
	const library = new Set<string>();
	const files = new Map<string, ArtifactRef>();
	const texts = new Set<string>();
	let budgets: string | undefined;
	let bom: string | undefined;
	for (const entry of entries ?? []) {
		const ref = parseEvidence(entry);
		if (ref.kind === "analysis") {
			const runs = analyses.get(ref.id) ?? new Set<string>();
			if (ref.runId) runs.add(ref.runId);
			analyses.set(ref.id, runs);
		} else if (ref.kind === "library") library.add(ref.id);
		else if (ref.kind === "budgets") budgets ??= ref.path;
		else if (ref.kind === "bom") bom ??= ref.path;
		else if (ref.kind === "file") files.set(JSON.stringify(ref.ref), ref.ref);
		else texts.add(ref.text);
	}
	return {
		analyses: [...analyses].map(([id, runs]) => ({ id, runIds: [...runs].sort().reverse() })),
		budgets,
		bom,
		library: [...library],
		files: [...files.values()],
		texts: [...texts],
	};
}
