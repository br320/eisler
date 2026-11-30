import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";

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
export function runPoppler(tool: "pdftotext" | "pdftoppm" | "pdftocairo" | "pdfinfo", args: readonly string[]): Promise<string> {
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

/** A region of a page as fractions of its width and height, measured from the top-left corner of the page as shown. */
export interface PageRegion {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface PageImageOptions {
	/** Only this region of the page. It gets the same pixel budget as a whole page, so a smaller region shows more detail. */
	crop?: PageRegion;
	/** Resolution instead of fitting the long side to `longSide`; 50 to `MAX_PAGE_DPI`. */
	dpi?: number;
	/** Pixels on the image's long side when no `dpi` is given; default `PAGE_IMAGE_LONG_SIDE`. */
	longSide?: number;
	/** A colour image; default grayscale, which is less than half the bytes for a datasheet page. */
	color?: boolean;
}

export interface PageImage {
	file: string;
	width: number;
	height: number;
	dpi: number;
	bytes: number;
	/** Set when the resolution asked for was changed, and why. */
	note?: string;
}

/**
 * Default long side of a page image. Anthropic's vision guide says images with a long edge above 1568 px are scaled
 * down before the model sees them, so more pixels cost bytes and may show nothing more; 1400 px keeps a letter or A4
 * page's dimension text legible (looked at, see docs/notes/parts.md). A crop gets the same budget.
 */
export const PAGE_IMAGE_LONG_SIDE = 1400;
export const MAX_PAGE_DPI = 600;
const MIN_PAGE_DPI = 50;
/** Largest image a crop or a `dpi` may produce, in pixels on the long side. */
export const MAX_PAGE_IMAGE_SIDE = 2000;

const WHOLE_PAGE: PageRegion = { x: 0, y: 0, width: 1, height: 1 };

/** Size of one page as shown (its rotation applied), in points; undefined when the document has no such page. */
export async function pdfPageSize(file: string, page: number): Promise<{ width: number; height: number } | undefined> {
	let info: string;
	try {
		info = await runPoppler("pdfinfo", ["-f", String(page), "-l", String(page), file]);
	} catch (error) {
		if (error instanceof Error && /Wrong page range/i.test(error.message)) return undefined;
		throw error;
	}
	const size = new RegExp(`^Page\\s+${page}\\s+size:\\s+([\\d.]+)\\s+x\\s+([\\d.]+)`, "m").exec(info);
	if (!size) throw new Error(`pdfinfo reported no size for page ${page} of ${file}`);
	const rotation = Number(new RegExp(`^Page\\s+${page}\\s+rot:\\s+(\\d+)`, "m").exec(info)?.[1] ?? "0");
	const [width, height] = [Number(size[1]), Number(size[2])];
	return rotation % 180 === 90 ? { width: height, height: width } : { width, height };
}

/** What is wrong with a region; empty when it lies on the page and is not empty. */
export function regionProblems(region: PageRegion): string[] {
	const problems: string[] = [];
	for (const key of ["x", "y", "width", "height"] as const) {
		if (typeof region[key] !== "number" || !Number.isFinite(region[key]) || region[key] < 0 || region[key] > 1) problems.push(`${key} must be a fraction of the page from 0 to 1 (got ${String(region[key])})`);
	}
	if (problems.length > 0) return problems;
	if (region.width === 0 || region.height === 0) problems.push("width and height must be above 0");
	if (region.x + region.width > 1.0001) problems.push(`x + width is ${region.x + region.width}, beyond the right edge (1)`);
	if (region.y + region.height > 1.0001) problems.push(`y + height is ${region.y + region.height}, beyond the bottom edge (1)`);
	return problems;
}

/** Width and height of a PNG from its header. */
function pngSize(header: Buffer): { width: number; height: number } {
	if (header.length < 24 || header.toString("latin1", 12, 16) !== "IHDR") throw new Error("not a PNG file");
	return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

/**
 * Renders one page, or a region of it, to `outFile` (PNG) with `pdftocairo`, which, unlike `pdftoppm`, writes a real
 * 8-bit grayscale PNG. `size` is the page size from `pdfPageSize`.
 */
export async function renderPdfPage(file: string, page: number, size: { width: number; height: number }, outFile: string, options: PageImageOptions = {}): Promise<PageImage> {
	const region = options.crop ?? WHOLE_PAGE;
	const problems = regionProblems(region);
	if (problems.length > 0) throw new Error(`crop: ${problems.join("; ")}`);
	const widthPt = region.width * size.width;
	const heightPt = region.height * size.height;
	const longPt = Math.max(widthPt, heightPt);
	const notes: string[] = [];
	let dpi = options.dpi === undefined ? Math.floor(((options.longSide ?? PAGE_IMAGE_LONG_SIDE) * 72) / longPt) : Math.round(options.dpi);
	if (options.dpi !== undefined && (dpi < MIN_PAGE_DPI || dpi > MAX_PAGE_DPI)) notes.push(`dpi ${options.dpi} is outside ${MIN_PAGE_DPI}–${MAX_PAGE_DPI}`);
	dpi = Math.min(MAX_PAGE_DPI, Math.max(MIN_PAGE_DPI, dpi));
	const cap = Math.floor((MAX_PAGE_IMAGE_SIDE * 72) / longPt);
	if (dpi > cap) {
		notes.push(`${dpi} dpi would make the image larger than ${MAX_PAGE_IMAGE_SIDE} px on its long side; crop a smaller region for more detail`);
		dpi = cap;
	}
	const px = (points: number): string => String(Math.max(1, Math.round((points / 72) * dpi)));
	const args = ["-png", ...(options.color === true ? [] : ["-gray"]), "-r", String(dpi), "-f", String(page), "-l", String(page)];
	if (options.crop) args.push("-x", px(region.x * size.width), "-y", px(region.y * size.height), "-W", px(widthPt), "-H", px(heightPt));
	await runPoppler("pdftocairo", [...args, "-singlefile", file, outFile.slice(0, -".png".length)]);
	let png: Buffer;
	try {
		png = await readFile(outFile);
	} catch (error) {
		throw new Error(`pdftocairo wrote no image for page ${page} of ${file}: ${error instanceof Error ? error.message : String(error)}`);
	}
	return { file: outFile, ...pngSize(png), dpi, bytes: png.length, ...(notes.length > 0 ? { note: `Rendered at ${dpi} dpi: ${notes.join("; ")}.` } : {}) };
}

/** Text of one region of one page (`pdftotext -layout` with a crop box; at 72 dpi a pixel is a point). */
export async function pdfRegionText(file: string, page: number, size: { width: number; height: number }, region: PageRegion): Promise<string> {
	const problems = regionProblems(region);
	if (problems.length > 0) throw new Error(`crop: ${problems.join("; ")}`);
	const pt = (value: number): string => String(Math.max(1, Math.round(value)));
	const box = ["-x", String(Math.round(region.x * size.width)), "-y", String(Math.round(region.y * size.height)), "-W", pt(region.width * size.width), "-H", pt(region.height * size.height)];
	return (await runPoppler("pdftotext", ["-layout", "-r", "72", "-f", String(page), "-l", String(page), ...box, file, "-"])).replace(/\f$/, "");
}

export const isPdf = (body: Uint8Array): boolean => body.length >= 4 && body[0] === 0x25 && body[1] === 0x50 && body[2] === 0x44 && body[3] === 0x46;
