import { execFile } from "node:child_process";

const ENTITIES: Readonly<Record<string, string>> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ndash: "–",
	mdash: "—",
	deg: "°",
	plusmn: "±",
	micro: "µ",
	times: "×",
	euro: "€",
	pound: "£",
	rsquo: "’",
	lsquo: "‘",
	rdquo: "”",
	ldquo: "“",
};

function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
		const code = body.startsWith("#x") || body.startsWith("#X") ? Number.parseInt(body.slice(2), 16) : body.startsWith("#") ? Number.parseInt(body.slice(1), 10) : undefined;
		if (code !== undefined) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
		return ENTITIES[body.toLowerCase()] ?? whole;
	});
}

/** Visible text of an HTML page: one line per block element, table cells joined by ` | `. Scripts and styles are dropped. */
export function htmlToText(html: string): string {
	let s = html.replace(/<!--[\s\S]*?-->/g, " ");
	s = s.replace(/<(script|style|noscript|svg|head|template)\b[\s\S]*?<\/\1>/gi, " ");
	s = s.replace(/<\/(td|th)>/gi, " | ");
	s = s.replace(/<\/?(p|div|br|li|ul|ol|tr|table|h[1-6]|section|article|header|footer|thead|tbody|dt|dd|figcaption|blockquote|pre)\b[^>]*>/gi, "\n");
	s = decodeEntities(s.replace(/<[^>]+>/g, ""));
	const lines = s.split("\n").map((line) => line.replace(/[ \t ]+/g, " ").trim());
	return `${lines.filter((line) => line !== "" && line !== "|").join("\n")}\n`;
}

/**
 * Form in which a quotation is compared with a stored page: whitespace runs collapse, typographic quote marks
 * become plain ones, case is ignored. Same rule as knowledge's `checkQuote`.
 */
export function normalizeForQuote(text: string): string {
	return text
		.replace(/[“”″]/g, '"')
		.replace(/[‘’′]/g, "'")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();
}

/**
 * True when the quote occurs in the text. A quote may join passages that are apart on the page with an ellipsis
 * (`…` or `...`), e.g. a price row and the stock line; then every passage must occur.
 */
export function quoteOccurs(quote: string, text: string): boolean {
	const wanted = normalizeForQuote(quote);
	if (wanted === "") return false;
	const page = normalizeForQuote(text);
	if (page.includes(wanted)) return true;
	const passages = wanted.split(/…|\.{3,}/).map((passage) => passage.trim()).filter((passage) => passage !== "");
	return passages.length > 1 && passages.every((passage) => page.includes(passage));
}

/** Runs a poppler tool and returns its stdout. The error names the tool so a missing install is obvious. */
export function runPoppler(tool: "pdftotext" | "pdftoppm" | "pdfinfo", args: readonly string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(tool, [...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) => {
			if (!error) return resolve(stdout);
			const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
			reject(new Error(missing ? `${tool} is not installed (poppler-utils)` : `${tool} ${args.join(" ")} failed: ${stderr.trim() || error.message}`));
		});
	});
}

/** Text of each page of a PDF (`pdftotext -layout`), first page = `from` (default 1). */
export async function pdfPagesText(file: string, pages?: { from: number; to: number }): Promise<{ page: number; text: string }[]> {
	if (pages && (!Number.isInteger(pages.from) || !Number.isInteger(pages.to) || pages.from < 1 || pages.to < pages.from)) {
		throw new Error(`invalid page range ${pages.from}–${pages.to}; pages count from 1 and "to" is not below "from"`);
	}
	const range = pages ? ["-f", String(pages.from), "-l", String(pages.to)] : [];
	let output: string;
	try {
		output = await runPoppler("pdftotext", ["-layout", ...range, file, "-"]);
	} catch (error) {
		// A first page beyond the end of the document: there are no such pages, which the caller reports.
		if (pages && error instanceof Error && /Wrong page range/i.test(error.message)) return [];
		throw error;
	}
	// pdftotext ends every page with a form feed.
	const texts = output.split("\f");
	if (texts.at(-1)?.trim() === "") texts.pop();
	return texts.map((text, index) => ({ page: (pages?.from ?? 1) + index, text }));
}

export const isPdf = (body: Uint8Array): boolean => body.length >= 4 && body[0] === 0x25 && body[1] === 0x50 && body[2] === 0x44 && body[3] === 0x46;
