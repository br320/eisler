import type { Anchor, ArtifactRef } from "@eisler/contracts";
import { encodePath } from "./api.js";

/** Client routes. Every `href` in the app is built here. */
export const routes = {
	projects: (): string => "/",
	/** The project's home: what needs the owner's attention. */
	home: (slug: string): string => `/projects/${encodeURIComponent(slug)}`,
	run: (slug: string): string => `${routes.home(slug)}/run`,
	gate: (slug: string, card?: string): string => `${routes.home(slug)}/gate${card === undefined ? "" : `#${encodeURIComponent(card)}`}`,
	artifacts: (slug: string): string => `${routes.home(slug)}/artifacts`,
	/** One stage (and round) of the checks and reviews; without a stage, the summary of every stage. */
	reviews: (slug: string, stage?: string, round?: number): string => `${routes.home(slug)}/reviews${query({ stage, round })}`,
	decisions: (slug: string, id?: string): string => `${routes.home(slug)}/decisions${query({ id })}`,
	analyses: (slug: string, id?: string): string => `${routes.home(slug)}/analyses${id === undefined ? "" : `/${encodeURIComponent(id)}`}`,
	metrics: (slug: string): string => `${routes.home(slug)}/metrics`,
	feedback: (slug: string): string => `${routes.home(slug)}/feedback`,
	report: (slug: string): string => `${routes.home(slug)}/report`,
	/** A conversation, optionally opened at one of its rounds or entries. */
	transcript: (slug: string, conversation: number, at?: { round?: number; entry?: number }): string =>
		`${routes.home(slug)}/agents/${conversation}${query({ round: at?.round })}${at?.entry === undefined ? "" : `#e-${at.entry}`}`,
	models: (): string => "/models",
	library: (): string => "/library",
	part: (ipn: string): string => `/library/parts/${encodeURIComponent(ipn)}`,
	item: (kind: string, name: string): string => `/library/items/${encodeURIComponent(kind)}/${encodeURIComponent(name)}`,
};

function query(values: Readonly<Record<string, string | number | undefined>>): string {
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== "") search.set(key, String(value));
	const text = search.toString();
	return text === "" ? "" : `?${text}`;
}

/**
 * The artifact deep link — a contract with the report package, whose provenance chips emit exactly this form:
 * `/projects/<slug>/artifacts/<path>?anchor=<encodeURIComponent(JSON.stringify(Anchor))>`, `library:<path>` for
 * library files.
 */
export function artifactLink(slug: string, ref: ArtifactRef): string {
	const base = `${routes.artifacts(slug)}/${encodePath(ref.path)}`;
	return ref.anchor && ref.anchor.kind !== "artifact" ? `${base}?anchor=${encodeURIComponent(JSON.stringify(ref.anchor))}` : base;
}

const ANCHOR_KINDS: readonly Anchor["kind"][] = ["artifact", "point", "region", "ref", "net", "uuid", "page", "text", "slide"];

/** The `anchor` query parameter of a deep link; undefined when absent or not an anchor. */
export function anchorFromSearch(search: string): Anchor | undefined {
	const raw = new URLSearchParams(search).get("anchor");
	if (!raw) return undefined;
	try {
		const value = JSON.parse(raw) as { kind?: unknown };
		return typeof value === "object" && value !== null && ANCHOR_KINDS.includes(value.kind as Anchor["kind"]) ? (value as Anchor) : undefined;
	} catch {
		return undefined;
	}
}

export function isLibraryPath(path: string): boolean {
	return path.startsWith("library:");
}
