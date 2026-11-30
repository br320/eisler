import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { ToolImage } from "@eisler/contracts";
import { CONTENT_ROOT } from "./paths.js";

/**
 * Curated real-world schematics, good and bad, that a designer or critic can compare a sheet against. Only the
 * catalog (URLs, pages, lessons, licences) is part of the knowledge base; the documents are fetched on first use
 * into the library's git-ignored `.cache/` and rendered there, because most are not ours to redistribute.
 */

export type Polarity = "positive" | "negative";

export interface SchematicReference {
	id: string;
	title: string;
	polarity: Polarity;
	categories: string[];
	circuits: string[];
	source: { url: string; page_url?: string; format: "pdf" | "png" | "jpg" | "gif" | "svg" | "html" | "kicad_sch" };
	pages?: number[];
	crop?: { page: number; x: number; y: number; w: number; h: number };
	license: string;
	author: string;
	lessons: string[];
	verified?: string;
}

const CATALOG_FILE = path.join(CONTENT_ROOT, "references", "schematics.json");
const CACHE_DIR = path.join(".cache", "schematic-references");
const FETCH_TIMEOUT_MS = 60_000;
const HTML_TEXT_LIMIT = 12_000;
const run = promisify(execFile);

let catalog: SchematicReference[] | undefined;

export function schematicReferences(): SchematicReference[] {
	if (catalog) return catalog;
	const data = JSON.parse(readFileSync(CATALOG_FILE, "utf8")) as { references?: unknown };
	if (!Array.isArray(data.references)) throw new Error(`${CATALOG_FILE}: "references" must be an array`);
	const seen = new Set<string>();
	catalog = data.references.map((entry: unknown, index) => {
		const reference = entry as Partial<SchematicReference> | null;
		const where = `${CATALOG_FILE} entry ${index}`;
		if (typeof reference?.id !== "string" || seen.has(reference.id)) throw new Error(`${where}: missing or duplicate id`);
		if (reference.polarity !== "positive" && reference.polarity !== "negative") throw new Error(`${where} (${reference.id}): polarity must be positive or negative`);
		if (typeof reference.source?.url !== "string" || !Array.isArray(reference.lessons) || !Array.isArray(reference.categories)) throw new Error(`${where} (${reference.id}): needs source.url, lessons and categories`);
		seen.add(reference.id);
		return { ...reference, circuits: reference.circuits ?? [] } as SchematicReference;
	});
	return catalog;
}

/** References matching every given filter; `query` words are matched against title, circuits and lessons. */
export function findReferences(filter: { category?: string; polarity?: Polarity; query?: string }): SchematicReference[] {
	const words = (filter.query ?? "").toLowerCase().split(/[^a-z0-9+-]+/).filter((word) => word.length > 1);
	const scored = schematicReferences()
		.filter((reference) => filter.category === undefined || reference.categories.includes(filter.category))
		.filter((reference) => filter.polarity === undefined || reference.polarity === filter.polarity)
		.map((reference) => {
			const haystack = `${reference.title} ${reference.circuits.join(" ")} ${reference.categories.join(" ")}`.toLowerCase();
			const lessons = reference.lessons.join(" ").toLowerCase();
			return { reference, score: words.reduce((total, word) => total + (haystack.includes(word) ? 3 : 0) + (lessons.includes(word) ? 1 : 0), 0) };
		})
		.filter((entry) => words.length === 0 || entry.score > 0);
	return scored.sort((a, b) => b.score - a.score).map((entry) => entry.reference);
}

export function referenceCategories(): string[] {
	return [...new Set(schematicReferences().flatMap((reference) => reference.categories))].sort();
}

/** One line per reference for a listing. */
export function describeReference(reference: SchematicReference, withLessons: boolean): string {
	const head = `- **${reference.id}** [${reference.polarity}; ${reference.categories.join(", ")}] ${reference.title} — ${reference.circuits.slice(0, 6).join(", ")}`;
	return withLessons ? `${head}\n${reference.lessons.map((lesson) => `  - ${lesson}`).join("\n")}` : head;
}

/**
 * Stack Exchange answer pages refuse scripted clients (HTTP 403); the public API serves the same answer body. An
 * answer link is `https://<site>.stackexchange.com/a/<id>`.
 */
function apiUrl(url: string): string | undefined {
	const match = /^https:\/\/([a-z]+)\.stackexchange\.com\/a\/(\d+)/.exec(url);
	return match ? `https://api.stackexchange.com/2.3/answers/${match[2]}?site=${match[1]}&filter=withbody` : undefined;
}

async function download(url: string, file: string, signal: AbortSignal): Promise<void> {
	if (existsSync(file)) return;
	const api = apiUrl(url);
	if (api) {
		const response = await fetch(api, { signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]) });
		if (!response.ok) throw new Error(`Fetching ${api} failed: HTTP ${response.status}.`);
		const data = (await response.json()) as { items?: { body?: string }[] };
		const body = data.items?.[0]?.body;
		if (body === undefined) throw new Error(`The Stack Exchange API returned no answer body for ${url}.`);
		await writeFile(file, body);
		return;
	}
	const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]), headers: { "User-Agent": "Mozilla/5.0 (compatible; reference-fetch)" }, redirect: "follow" });
	if (!response.ok) throw new Error(`Fetching ${url} failed: HTTP ${response.status}. The source may have moved; the page is ${url}.`);
	await writeFile(file, Buffer.from(await response.arrayBuffer()));
}

async function pdfPageSize(file: string, page: number): Promise<{ w: number; h: number }> {
	const { stdout } = await run("pdfinfo", ["-f", String(page), "-l", String(page), file]);
	const match = /Page\s+\d+\s+size:\s+([\d.]+)\s+x\s+([\d.]+)/.exec(stdout) ?? /Page size:\s+([\d.]+)\s+x\s+([\d.]+)/.exec(stdout);
	if (!match) throw new Error(`pdfinfo gave no page size for page ${page} of ${file}`);
	return { w: Number(match[1]), h: Number(match[2]) };
}

async function renderPdfPage(file: string, page: number, crop: SchematicReference["crop"] | undefined, out: string): Promise<string> {
	if (existsSync(`${out}.png`)) return `${out}.png`;
	const dpi = crop ? 130 : 90;
	const args = ["-png", "-r", String(dpi), "-f", String(page), "-l", String(page), "-singlefile"];
	if (crop) {
		const size = await pdfPageSize(file, page);
		const px = (points: number): string => String(Math.max(1, Math.round((points / 72) * dpi)));
		args.push("-x", px(crop.x * size.w), "-y", px(crop.y * size.h), "-W", px(crop.w * size.w), "-H", px(crop.h * size.h));
	}
	await run("pdftoppm", [...args, file, out]);
	if (!existsSync(`${out}.png`)) throw new Error(`pdftoppm wrote no image for page ${page} of ${file}`);
	return `${out}.png`;
}

/**
 * Fetches (once) and renders a reference: the listed pages of a PDF (the crop where the catalog gives one), the
 * image itself, or the text of a web page. Returns images and any text.
 */
export async function viewReference(reference: SchematicReference, libraryRoot: string, options: { page?: number; signal: AbortSignal }): Promise<{ images: ToolImage[]; text?: string }> {
	const dir = path.join(libraryRoot, CACHE_DIR, reference.id);
	await mkdir(dir, { recursive: true });
	const { format, url } = reference.source;
	const source = path.join(dir, `source.${format}`);
	if (format === "kicad_sch") throw new Error(`${reference.id} is a KiCad source file, not a rendered sheet; read its lessons, or open ${reference.source.page_url ?? url}.`);
	await download(url, source, options.signal);
	if (format === "pdf") {
		const pages = options.page !== undefined ? [options.page] : (reference.pages ?? [1]).slice(0, 2);
		const images: ToolImage[] = [];
		for (const page of pages) {
			const crop = reference.crop && reference.crop.page === page && options.page === undefined ? reference.crop : undefined;
			images.push({ path: await renderPdfPage(source, page, crop, path.join(dir, `page-${page}${crop ? "-crop" : ""}`)), mimeType: "image/png" });
		}
		return { images };
	}
	if (format === "png") return { images: [{ path: source, mimeType: "image/png" }] };
	if (format === "jpg") return { images: [{ path: source, mimeType: "image/jpeg" }] };
	if (format === "gif" || format === "svg") {
		const out = path.join(dir, "image.png");
		if (!existsSync(out)) await run("convert", [`${source}[0]`, out]);
		return { images: [{ path: out, mimeType: "image/png" }] };
	}
	const html = await readFile(source, "utf8");
	const text = html
		.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/\s+/g, " ")
		.trim();
	return { images: [], text: text.length > HTML_TEXT_LIMIT ? `${text.slice(0, HTML_TEXT_LIMIT)}…` : text };
}
