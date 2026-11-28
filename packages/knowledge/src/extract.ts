import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", deg: "°", plusmn: "±", micro: "µ", times: "×", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

export function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
		if (body.startsWith("#x") || body.startsWith("#X")) return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
		if (body.startsWith("#")) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
		return ENTITIES[body.toLowerCase()] ?? whole;
	});
}

function stripTags(html: string): string {
	return decodeEntities(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}

/**
 * AdvancedPCB's capabilities page holds one table per facility as `<div class="[ capabilities-row ]"
 * data-location="…">` blocks. Flattened to plain text the facility is lost, so each row is rewritten as
 * `Facility | Attribute | Standard | Advanced | Development (NPI)` before the generic extraction.
 */
function flattenCapabilityRows(html: string): string {
	const parts = html.split(/<div class="\[ capabilities-row \]" data-location="(\w+)">/);
	if (parts.length < 3) return html;
	const cell = (body: string, name: string): string => {
		const match = new RegExp(`capabilities-${name} \\][^>]*>([\\s\\S]*?)</div>`).exec(body);
		return match?.[1] === undefined ? "" : stripTags(match[1]);
	};
	const rows = ["<p>Capability rows: Facility | Attribute | Standard | Advanced | Development (NPI)</p>"];
	for (let i = 1; i + 1 < parts.length; i += 2) {
		const body = parts[i + 1] ?? "";
		const columns = [parts[i] ?? "", cell(body, "attribute"), cell(body, "standard"), cell(body, "advanced"), cell(body, "development")];
		rows.push(`<p>${columns.map((c) => c.replace(/&/g, "&amp;").replace(/</g, "&lt;")).join(" | ")}</p>`);
	}
	return `${parts[0] ?? ""}${rows.join("\n")}`;
}

/** Plain text of an HTML page: one line per block element, headings as `# …`, table cells joined by ` | `. */
export function htmlToText(html: string): string {
	let s = flattenCapabilityRows(html);
	s = s.replace(/<!--[\s\S]*?-->/g, " ");
	s = s.replace(/<(script|style|noscript|svg|head|template)\b[\s\S]*?<\/\1>/gi, " ");
	s = s.replace(/<h([1-6])\b[^>]*>/gi, (_whole, level: string) => `\n${"#".repeat(Number(level))} `);
	s = s.replace(/<\/(td|th)>/gi, " | ");
	s = s.replace(/<\/?(p|div|br|li|ul|ol|tr|table|h[1-6]|section|article|header|footer|thead|tbody|dt|dd|figcaption|blockquote|pre)\b[^>]*>/gi, "\n");
	s = decodeEntities(s.replace(/<[^>]+>/g, ""));
	return `${s
		.split("\n")
		.map((line) => line.replace(/[ \t ]+/g, " ").trim())
		.filter((line) => line !== "" && line !== "|" && !/^#+$/.test(line))
		.join("\n")}\n`;
}

export function htmlMeta(html: string): { title?: string; canonicalUrl?: string } {
	const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
	const canonical =
		/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i.exec(html)?.[1] ??
		/<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i.exec(html)?.[1] ??
		/<meta[^>]+property=["']og:url["'][^>]*content=["']([^"']+)["']/i.exec(html)?.[1];
	return { title: title === undefined ? undefined : stripTags(title), canonicalUrl: canonical === undefined ? undefined : decodeEntities(canonical) };
}

export const RAW_SOURCE_EXTENSIONS: readonly string[] = [".html", ".htm", ".pdf", ".txt", ".md"];

/** Text of a saved source document. PDFs need poppler's `pdftotext` on PATH. */
export function extractText(file: string): string {
	const extension = path.extname(file).toLowerCase();
	if (extension === ".html" || extension === ".htm") return htmlToText(readFileSync(file, "utf8"));
	if (extension === ".txt" || extension === ".md") return readFileSync(file, "utf8");
	if (extension === ".pdf") {
		try {
			return execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
		} catch (error) {
			throw new Error(`cannot extract text from ${file}: pdftotext failed (${error instanceof Error ? error.message : String(error)}). Install poppler-utils or save the page as HTML.`);
		}
	}
	throw new Error(`unsupported source file type ${extension} (${file}); supported: ${RAW_SOURCE_EXTENSIONS.join(", ")}`);
}

/** Whitespace- and quote-insensitive form used to test that a quotation occurs in a source text. */
export function normalizeForQuote(text: string): string {
	return text
		.replace(/[“”″]/g, '"')
		.replace(/[‘’′]/g, "'")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();
}
