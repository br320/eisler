import type { Anchor, ArtifactRef } from "@eisler/contracts";
import { encodePath } from "./api.js";

export const STAGE_TABS = ["summary", "checks", "reviews", "conversation", "artifacts", "analyses"] as const;
export type StageTab = (typeof STAGE_TABS)[number];

/** Client routes. Every `href` in the app is built here. */
export const routes = {
	projects: (): string => "/",
	run: (slug: string): string => `/projects/${encodeURIComponent(slug)}`,
	/** The project overview is the project's home; the live activity screen (the former home) sits under it. */
	overview: (slug: string): string => routes.run(slug),
	live: (slug: string): string => `${routes.run(slug)}/live`,
	/** A stage page: `tab` is one of `STAGE_TABS` (default summary), `round` picks a round on Checks and Reviews. */
	stage: (slug: string, key: string, tab?: StageTab, round?: number): string =>
		`${routes.run(slug)}/stages/${encodeURIComponent(key)}${tab === undefined || tab === "summary" ? "" : `/${tab}`}${round === undefined ? "" : `?round=${round}`}`,
	gate: (slug: string): string => `${routes.run(slug)}/gate`,
	artifacts: (slug: string): string => `${routes.run(slug)}/artifacts`,
	reviews: (slug: string): string => `${routes.run(slug)}/reviews`,
	decisions: (slug: string): string => `${routes.run(slug)}/decisions`,
	analyses: (slug: string, id?: string): string => `${routes.run(slug)}/analyses${id === undefined ? "" : `/${encodeURIComponent(id)}`}`,
	metrics: (slug: string): string => `${routes.run(slug)}/metrics`,
	feedback: (slug: string): string => `${routes.run(slug)}/feedback`,
	report: (slug: string): string => `${routes.run(slug)}/report`,
	transcript: (slug: string, conversation: number): string => `${routes.run(slug)}/agents/${conversation}`,
	models: (): string => "/models",
	library: (): string => "/library",
	part: (ipn: string): string => `/library/parts/${encodeURIComponent(ipn)}`,
	item: (kind: string, name: string): string => `/library/items/${encodeURIComponent(kind)}/${encodeURIComponent(name)}`,
};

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
