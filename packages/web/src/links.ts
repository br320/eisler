import type { Anchor, ArtifactRef } from "@eisler/contracts";
import { encodePath } from "./api.js";

/** Client routes. Every `href` in the app is built here. */
export const routes = {
	projects: (): string => "/",
	run: (slug: string): string => `/projects/${encodeURIComponent(slug)}`,
	/** The review workspace; `node` is a tree address from `review/model.ts` (`stage/intake/round/2`). */
	review: (slug: string, node = ""): string => `${routes.run(slug)}/review${node === "" ? "" : `/${node}`}`,
	gate: (slug: string): string => routes.review(slug, "gate"),
	artifacts: (slug: string): string => `${routes.run(slug)}/artifacts`,
	reviews: (slug: string): string => routes.review(slug),
	decisions: (slug: string): string => `${routes.run(slug)}/decisions`,
	analyses: (slug: string, id?: string): string => routes.review(slug, id === undefined ? "" : `analysis/${encodeURIComponent(id)}`),
	metrics: (slug: string): string => `${routes.run(slug)}/metrics`,
	feedback: (slug: string): string => `${routes.run(slug)}/feedback`,
	report: (slug: string): string => `${routes.run(slug)}/report`,
	transcript: (slug: string, conversation: number): string => routes.review(slug, `conversation/${conversation}`),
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
