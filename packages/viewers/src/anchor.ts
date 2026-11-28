import type { Anchor } from "@eisler/contracts";

const QUOTE_LIMIT = 60;

function mm(value: number): string {
	return value.toFixed(1);
}

function place(anchor: { sheet?: string; layer?: string }): string {
	const parts: string[] = [];
	if (anchor.sheet) parts.push(`sheet ${anchor.sheet}`);
	if (anchor.layer) parts.push(`layer ${anchor.layer}`);
	return parts.length > 0 ? `${parts.join(", ")}, ` : "";
}

function shorten(quote: string): string {
	const flat = quote.replace(/\s+/g, " ").trim();
	return flat.length > QUOTE_LIMIT ? `${flat.slice(0, QUOTE_LIMIT - 1)}…` : flat;
}

function refLabel(ref: string): string {
	const dot = ref.indexOf(".");
	return dot > 0 ? `${ref.slice(0, dot)} pin ${ref.slice(dot + 1)}` : ref;
}

function textLabel(anchor: { line?: number; quote?: string }): string {
	const quote = anchor.quote ? `“${shorten(anchor.quote)}”` : "";
	if (anchor.line !== undefined) return quote ? `line ${anchor.line}: ${quote}` : `line ${anchor.line}`;
	return quote || "text";
}

/** A short human label for an anchor: "sheet power, (102.4, 55.9) mm", "U3 pin 7", "page 4". */
export function anchorLabel(anchor: Anchor): string {
	switch (anchor.kind) {
		case "artifact":
			return "whole artifact";
		case "point":
			return `${place(anchor)}(${mm(anchor.x)}, ${mm(anchor.y)}) mm`;
		case "region":
			return `${place(anchor)}${mm(anchor.width)} × ${mm(anchor.height)} mm at (${mm(anchor.x)}, ${mm(anchor.y)}) mm`;
		case "ref":
			return refLabel(anchor.ref);
		case "net":
			return `net ${anchor.net}`;
		case "uuid":
			return `item ${anchor.uuid.slice(0, 8)}`;
		case "page":
			return `page ${anchor.page}`;
		case "text":
			return textLabel(anchor);
		case "slide":
			return `slide ${anchor.slide}`;
	}
}

/** Stable identity of an anchor value, so effects can react to a new focus rather than a new object. */
export function anchorKey(anchor: Anchor | undefined): string {
	return anchor ? JSON.stringify(anchor) : "";
}
