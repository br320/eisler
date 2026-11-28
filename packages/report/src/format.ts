/** Text and number formatting shared by the slide builders and the value check. */

export function wordCount(text: string): number {
	return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

/** Cuts text to at most `words` words on one line, marking the cut with an ellipsis. */
export function clip(text: string, words: number): string {
	const parts = text.replace(/\s+/g, " ").trim().split(" ");
	return parts.length <= words ? parts.join(" ") : `${parts.slice(0, words).join(" ")} …`;
}

/** A number as shown on a slide: integers in full, everything else to four significant digits. */
export function showNumber(value: number): string {
	if (!Number.isFinite(value)) return String(value);
	if (Number.isInteger(value)) return String(value);
	return String(Number.parseFloat(value.toPrecision(4)));
}

export function showMoney(value: number): string {
	return value.toFixed(2);
}

export function showQuantity(value: number | string | boolean): string {
	if (typeof value === "number") return showNumber(value);
	if (typeof value === "boolean") return value ? "yes" : "no";
	return value;
}

export function showDate(iso: string | undefined): string {
	return iso === undefined ? "" : iso.slice(0, 10);
}

export function showDuration(ms: number): string {
	const minutes = ms / 60_000;
	if (minutes < 1) return `${Math.round(ms / 1000)} s`;
	if (minutes < 90) return `${showNumber(Math.round(minutes * 10) / 10)} min`;
	return `${showNumber(Math.round((minutes / 60) * 10) / 10)} h`;
}

export function showBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function plural(count: number, noun: string, many = `${noun}s`): string {
	return `${count} ${count === 1 ? noun : many}`;
}

/** Lower-case, dash-separated form of any text, safe inside a slide id. */
export function slug(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "x";
}

const NUMBER = /^[-+]?(\d+)(?:\.(\d+))?(?:e([-+]?\d+))?$/i;

/**
 * True when the text a slide shows is the source number, rounded no more coarsely than the digits shown
 * (`"1.23"` matches 1.2349 but not 1.24). Thousands separators and surrounding spaces are ignored.
 */
export function showsNumber(shown: string, source: number): boolean {
	const cleaned = shown.replace(/[\s,_  ]/g, "").replace(/−/g, "-");
	const match = NUMBER.exec(cleaned);
	if (match === null) return false;
	const decimals = match[2]?.length ?? 0;
	const exponent = match[3] === undefined ? 0 : Number.parseInt(match[3], 10);
	const tolerance = 0.5 * 10 ** (exponent - decimals);
	return Math.abs(Number.parseFloat(cleaned) - source) <= tolerance * (1 + 1e-9) + Math.abs(source) * 1e-12;
}
