import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SourceRef } from "@eisler/contracts";
import { extractText, htmlMeta, normalizeForQuote, RAW_SOURCE_EXTENSIONS } from "./extract.js";
import { SOURCES_ROOT } from "./paths.js";

/**
 * - `obtained`  read directly. With `file`, a copy is saved under `sources/` and quotes are checkable; without, it
 *               was read in place (`how` says where) and nothing may be marked `verified` against it.
 * - `blocked`   the builder tried to fetch it and could not; nothing from it is asserted as verified.
 * - `not-read`  never obtained (paywalled standards); rules that follow its tradition are `internal`.
 * - `internal`  Eisler's own practice; there is no external document.
 */
export type SourceStatus = "obtained" | "blocked" | "not-read" | "internal";

export interface SourceEntry {
	id: string;
	title: string;
	url?: string;
	status: SourceStatus;
	/** ISO date of retrieval (or of the last failed attempt for `blocked`). */
	retrievedAt?: string;
	/** How the copy was obtained, or why there is none. */
	how: string;
	/** What Eisler uses it for. */
	usedFor: string;
	/** Directory under `sources/` the raw file belongs to. */
	collection?: string;
	/** Expected file name without extension, for sources the owner is asked to supply. */
	slug?: string;
	/** Raw file, relative to `sources/`. */
	file?: string;
	/** Extracted text, relative to `sources/`. */
	text?: string;
	sha256?: string;
	bytes?: number;
	/** True when the source must be digested into rules (the import writes a worklist for it). */
	digest?: boolean;
}

interface Registry {
	schema: 1;
	sources: SourceEntry[];
}

const REGISTRY_FILE = "sources.json";
const SUMMARY_FILE = "SOURCES.md";
const WORKLIST_FILE = "digest-worklist.md";

function registryPath(root: string): string {
	return path.join(root, REGISTRY_FILE);
}

export function readSourceRegistry(root: string = SOURCES_ROOT): SourceEntry[] {
	const file = registryPath(root);
	const parsed = JSON.parse(readFileSync(file, "utf8")) as Registry;
	if (parsed.schema !== 1 || !Array.isArray(parsed.sources)) throw new Error(`${file}: expected { schema: 1, sources: [...] }`);
	for (const entry of parsed.sources) {
		for (const key of ["id", "title", "status", "how", "usedFor"] as const) {
			if (typeof entry[key] !== "string" || entry[key] === "") throw new Error(`${file}: source ${JSON.stringify(entry.id)} lacks "${key}"`);
		}
		if (entry.status === "obtained" && entry.retrievedAt === undefined) {
			throw new Error(`${file}: source "${entry.id}" is "obtained" but has no retrievedAt`);
		}
	}
	return parsed.sources;
}

function sameUrl(a: string, b: string): boolean {
	const strip = (url: string): string => url.replace(/^https?:\/\/(www\.)?/, "").replace(/[/#?]+$/, "").toLowerCase();
	return strip(a) === strip(b);
}

/** The registry entry a citation refers to: by id, by URL, or by file path relative to `sources/`. */
export function findSource(document: string, entries: readonly SourceEntry[]): SourceEntry | undefined {
	return entries.find((entry) => entry.id === document || entry.file === document || (entry.url !== undefined && /^https?:/.test(document) && sameUrl(entry.url, document)));
}

const textCache = new Map<string, string>();

/** Extracted text of an obtained source, or undefined when no copy is held. */
export function sourceText(entry: SourceEntry, root: string = SOURCES_ROOT): string | undefined {
	if (entry.status !== "obtained" || entry.text === undefined) return undefined;
	const file = path.join(root, entry.text);
	let text = textCache.get(file);
	if (text === undefined) {
		if (!existsSync(file)) throw new Error(`source "${entry.id}": extracted text ${file} is missing; run "npm run sources:import -w @eisler/knowledge"`);
		text = readFileSync(file, "utf8");
		textCache.set(file, text);
	}
	return text;
}

export type QuoteCheck = { ok: true } | { ok: false; reason: string };

/** Whether a citation's `quote` occurs in the saved copy of the document it names. This is what "verified" means. */
export function checkQuote(ref: SourceRef, entries: readonly SourceEntry[], root: string = SOURCES_ROOT): QuoteCheck {
	if (ref.locator === undefined || ref.locator === "") return { ok: false, reason: "no source.locator" };
	if (ref.quote === undefined || ref.quote === "") return { ok: false, reason: "no source.quote" };
	const entry = findSource(ref.document, entries);
	if (entry === undefined) return { ok: false, reason: `document "${ref.document}" is not in sources/${REGISTRY_FILE}` };
	const text = sourceText(entry, root);
	if (text === undefined) return { ok: false, reason: `source "${entry.id}" is ${entry.status}: no saved copy to check the quote against` };
	if (!normalizeForQuote(text).includes(normalizeForQuote(ref.quote))) return { ok: false, reason: `quote not found in ${entry.text}: ${JSON.stringify(ref.quote)}` };
	return { ok: true };
}

function sha256(file: string): string {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function isoDate(date: Date): string {
	return date.toISOString().slice(0, 10);
}

function rawFilesIn(root: string): string[] {
	const found: string[] = [];
	for (const collection of readdirSync(root, { withFileTypes: true })) {
		if (!collection.isDirectory()) continue;
		for (const file of readdirSync(path.join(root, collection.name), { withFileTypes: true })) {
			const isGenerated = file.name === WORKLIST_FILE || file.name.toLowerCase() === "readme.md";
			if (file.isFile() && !isGenerated && RAW_SOURCE_EXTENSIONS.includes(path.extname(file.name).toLowerCase())) found.push(`${collection.name}/${file.name}`);
		}
	}
	return found.sort();
}

function adoptFile(entries: SourceEntry[], relative: string, root: string): SourceEntry {
	const absolute = path.join(root, relative);
	const collection = path.dirname(relative);
	const base = path.basename(relative, path.extname(relative));
	const meta = /\.html?$/i.test(relative) ? htmlMeta(readFileSync(absolute, "utf8")) : {};
	const waiting = entries.filter((entry) => entry.file === undefined && entry.collection === collection);
	const match =
		waiting.find((entry) => entry.url !== undefined && meta.canonicalUrl !== undefined && sameUrl(entry.url, meta.canonicalUrl)) ?? waiting.find((entry) => entry.slug === base.toLowerCase());
	const how = `file ${relative} placed in sources/ by hand (not fetched by tooling)`;
	const retrievedAt = isoDate(statSync(absolute).mtime);
	if (match !== undefined) {
		Object.assign(match, { status: "obtained", file: relative, retrievedAt, how: `${how}. Earlier: ${match.how}` } satisfies Partial<SourceEntry>);
		return match;
	}
	const entry: SourceEntry = { id: `${collection}-${base}`.toLowerCase().replace(/[^a-z0-9]+/g, "-"), title: meta.title ?? base, status: "obtained", retrievedAt, how, usedFor: "not yet cited", collection, file: relative };
	if (meta.canonicalUrl !== undefined) entry.url = meta.canonicalUrl;
	if (waiting.some((other) => other.digest)) entry.digest = true;
	entries.push(entry);
	return entry;
}

export interface ImportReport {
	/** Ids of sources whose raw file was (re)read. */
	imported: string[];
	/** Ids newly matched to a file dropped into `sources/`. */
	adopted: string[];
	/** Sources still without a copy. */
	missing: string[];
	/** Sources whose raw file is absent (git-ignored, not in this checkout); their extracted text and hash were kept. */
	rawMissing: string[];
	worklists: string[];
}

/**
 * Brings `sources/` up to date: adopts raw files dropped into a collection directory, extracts their text to
 * `<collection>/text/<name>.txt`, refreshes hashes in `sources.json`, regenerates `SOURCES.md` and the digest
 * worklists. Idempotent. `quoted` lists the quotations already cited by rules, to mark worklist coverage.
 */
export function importSources(options: { root?: string; quoted?: readonly string[] } = {}): ImportReport {
	const root = options.root ?? SOURCES_ROOT;
	const entries = readSourceRegistry(root);
	const report: ImportReport = { imported: [], adopted: [], missing: [], rawMissing: [], worklists: [] };
	const known = new Set(entries.map((entry) => entry.file).filter((file) => file !== undefined));
	for (const relative of rawFilesIn(root)) {
		if (!known.has(relative)) report.adopted.push(adoptFile(entries, relative, root).id);
	}
	for (const entry of entries) {
		if (entry.file === undefined) {
			if (entry.status === "blocked") report.missing.push(entry.id);
			continue;
		}
		const absolute = path.join(root, entry.file);
		if (!existsSync(absolute)) {
			// Raw HTML is git-ignored: a fresh checkout has only the extracted text, which is what citations are checked against.
			if (entry.text !== undefined && existsSync(path.join(root, entry.text))) {
				report.rawMissing.push(entry.id);
				continue;
			}
			throw new Error(`sources/${REGISTRY_FILE}: source "${entry.id}" names ${entry.file}, which does not exist, and has no extracted text`);
		}
		const textRelative = `${path.dirname(entry.file)}/text/${path.basename(entry.file, path.extname(entry.file))}.txt`;
		mkdirSync(path.dirname(path.join(root, textRelative)), { recursive: true });
		writeFileSync(path.join(root, textRelative), extractText(absolute));
		Object.assign(entry, { text: textRelative, sha256: sha256(absolute), bytes: statSync(absolute).size } satisfies Partial<SourceEntry>);
		report.imported.push(entry.id);
	}
	textCache.clear();
	writeFileSync(registryPath(root), `${JSON.stringify({ schema: 1, sources: entries } satisfies Registry, null, 2)}\n`);
	writeFileSync(path.join(root, SUMMARY_FILE), renderSourcesSummary(entries));
	const collections = new Set(entries.filter((entry) => entry.digest && entry.status === "obtained").map((entry) => entry.collection ?? ""));
	for (const collection of collections) {
		const members = entries.filter((entry) => entry.digest && entry.status === "obtained" && (entry.collection ?? "") === collection);
		const file = path.join(root, collection, WORKLIST_FILE);
		writeFileSync(file, renderWorklist(members, options.quoted ?? [], root));
		report.worklists.push(path.relative(root, file));
	}
	return report;
}

const RULE_WORDS = /\b(must|shall|should|always|never|required?|recommended|minimum|maximum|at least|no more than|do not|only)\b/i;
const QUANTITY = /\d\s*(mils?|mm|inch(es)?|in\b|"|pt\b|°|deg|%|µm|um\b|th\b)/i;

/** Lines of a source text that look like rules, with the heading they sit under. */
export function ruleCandidates(text: string): { line: number; heading: string; text: string }[] {
	const candidates: { line: number; heading: string; text: string }[] = [];
	let heading = "(before first heading)";
	text.split("\n").forEach((raw, index) => {
		const line = raw.trim();
		if (line.startsWith("#")) heading = line.replace(/^#+\s*/, "");
		else if (line.length >= 12 && (RULE_WORDS.test(line) || QUANTITY.test(line))) candidates.push({ line: index + 1, heading, text: line });
	});
	return candidates;
}

function renderWorklist(members: readonly SourceEntry[], quoted: readonly string[], root: string): string {
	const cited = quoted.map(normalizeForQuote);
	const out = [
		"# Digest worklist (generated by `npm run sources:import`; do not edit)",
		"",
		"Each line below looks like a rule. Digest it into `content/style/*.json` as a `verified` rule whose",
		"`source.document` is the source id or URL, `source.locator` the heading, and `source.quote` the exact text;",
		"or decide it is not a rule. `[x]` = already quoted by a rule. Lines the heuristic missed still count: read the page.",
		"",
	];
	for (const entry of members) {
		const text = sourceText(entry, root) ?? "";
		out.push(`## ${entry.title} (\`${entry.id}\`, ${entry.text ?? "no text"})`, "");
		let heading = "";
		for (const candidate of ruleCandidates(text)) {
			if (candidate.heading !== heading) {
				heading = candidate.heading;
				out.push(`### ${heading}`, "");
			}
			const normalized = normalizeForQuote(candidate.text);
			const done = cited.some((quote) => quote !== "" && normalized.includes(quote));
			out.push(`- [${done ? "x" : " "}] L${candidate.line}: ${candidate.text}`);
		}
		out.push("");
	}
	return `${out.join("\n")}\n`;
}

function cell(text: string | undefined): string {
	return (text ?? "—").replace(/\|/g, "\\|").replace(/\n/g, " ");
}

export function renderSourcesSummary(entries: readonly SourceEntry[]): string {
	const out = [
		"# Sources (generated from `sources.json` by `npm run sources:import`; edit `sources.json`, not this file)",
		"",
		"Every document a knowledge rule cites, whether a copy is held, and how it was obtained. A rule may be",
		"`verified` only when its source is `obtained` and its quotation occurs in the saved copy (a test checks this).",
		"",
		"| Id | Title | Status | Retrieved | How obtained / why not | Used for |",
		"|---|---|---|---|---|---|",
	];
	for (const entry of entries) out.push(`| \`${entry.id}\` | ${cell(entry.title)} | **${entry.status}** | ${cell(entry.retrievedAt)} | ${cell(entry.how)} | ${cell(entry.usedFor)} |`);
	out.push("", "## Files", "", "| Id | URL | Raw file | Extracted text | Bytes | SHA-256 |", "|---|---|---|---|---|---|");
	for (const entry of entries) {
		if (entry.url === undefined && entry.file === undefined) continue;
		out.push(`| \`${entry.id}\` | ${cell(entry.url)} | ${cell(entry.file)} | ${cell(entry.text)} | ${entry.bytes ?? "—"} | ${entry.sha256 === undefined ? "—" : `\`${entry.sha256}\``} |`);
	}
	return `${out.join("\n")}\n`;
}
