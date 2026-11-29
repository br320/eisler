import type { ReactNode } from "react";
import type { ArtifactRef, SourceRef } from "@eisler/contracts";
import { anchorLabel } from "../anchor.js";

export function formatTime(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)} ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
	return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

export function refLabel(ref: ArtifactRef | string): string {
	// Agents sometimes cite with a plain sentence instead of a reference object; show it as written.
	if (typeof ref === "string") return ref;
	if (typeof ref !== "object" || ref === null || typeof ref.path !== "string") return String(ref);
	return ref.anchor && ref.anchor.kind !== "artifact" ? `${ref.path} · ${anchorLabel(ref.anchor)}` : ref.path;
}

export function sourceLabel(source: SourceRef): string {
	const parts = [source.document];
	if (source.page !== undefined) parts.push(`p. ${source.page}`);
	if (source.locator) parts.push(source.locator);
	return parts.join(", ");
}

/** A link to a place in an artifact; plain text when the host gave no way to open it. */
export function RefLink({ at, onOpen }: { at: ArtifactRef | string; onOpen?: (at: ArtifactRef) => void }): ReactNode {
	if (typeof at !== "object" || at === null) return <span className="ev-ref">{refLabel(at)}</span>;
	if (!onOpen) return <span className="ev-ref">{refLabel(at)}</span>;
	return (
		<button type="button" className="ev-link ev-ref" onClick={() => onOpen(at)}>
			{refLabel(at)}
		</button>
	);
}

/** A citation (datasheet page, calculation). Opens through the host when it can; web addresses are ordinary links. */
export function SourceCite({ source, onOpen }: { source: SourceRef | string; onOpen?: (source: SourceRef) => void }): ReactNode {
	if (typeof source === "string") return <span className="ev-ref">{source}</span>;
	const label = sourceLabel(source);
	const quote = source.quote ? <q className="ev-cite__quote">{source.quote}</q> : null;
	let link: ReactNode;
	if (onOpen) {
		link = (
			<button type="button" className="ev-link ev-ref" onClick={() => onOpen(source)}>
				{label}
			</button>
		);
	} else if (/^https?:\/\//i.test(source.document)) {
		link = (
			<a className="ev-link ev-ref" href={source.document} target="_blank" rel="noreferrer noopener">
				{label}
			</a>
		);
	} else link = <span className="ev-ref">{label}</span>;
	return (
		<span className="ev-cite">
			{link}
			{quote}
		</span>
	);
}

export function isSourceRef(value: ArtifactRef | SourceRef | string): value is SourceRef {
	return typeof value === "object" && value !== null && "document" in value;
}
