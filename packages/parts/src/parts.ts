import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { PART_CLASSES, lowestStatus, statusRank } from "@eisler/contracts";
import type { AgentIdentity, FetchEvidence, IsoTime, LibraryChange, LibraryItemRef, LibraryItemStatus, LibraryPaths, Offer, PartClass, PartRecord, PartSource, ReleaseStatus, SourceRef, UsageEntry, VersionStore } from "@eisler/contracts";
import { children, libraryItemHash, parse, stringValue } from "@eisler/kicad-core";
import type { KicadRunner } from "@eisler/kicad-runner";
import { appendJsonl, readJson, readJsonl, resolveInside, sha256File, stableStringify, writeFileAtomic, writeJson } from "@eisler/store";
import { buildDatabase, openDatabase, queryDatabase, searchText, usageFromDatabase } from "./database.js";
import type { UsageRow } from "./database.js";
import { classOfIpn, genericIpn, isPartClass, parseGenericIpn, parseSpecificIpn, specificIpn } from "./ipn.js";
import type { GenericSpec } from "./ipn.js";
import { DEFAULT_MAX_FETCH_BYTES, assertFetchableUrl, webFetchProvider } from "./suppliers.js";
import type { FetchedResponse, SupplierProvider } from "./suppliers.js";
import { htmlToText, isPdf, normalizeForQuote, pdfPageSize, pdfPagesText, pdfRegionText, quoteOccurs, renderPdfPage } from "./text.js";
import type { PageImage, PageImageOptions, PageRegion } from "./text.js";

export interface PartsOptions {
	library: LibraryPaths;
	/** Version store of the library repository (already `init()`ed by `store.initWorkspace`). */
	versions: VersionStore;
	/** Used by the project-side functions and checks (BOM export of the schematic). */
	kicad: KicadRunner;
	/** Default `[webFetchProvider()]`. */
	suppliers?: readonly SupplierProvider[];
	/** Injectable for tests; handed to the default provider. */
	fetch?: typeof fetch;
	now?: () => Date;
}

export interface PartQuery {
	/** Free text matched against part number, description, value, manufacturer and MPN. */
	text?: string;
	class?: PartClass;
	/** SI values keyed like `PartRecord.parameters`. A number must fit (see `search`), a range must contain, text must equal. */
	parameters?: Record<string, number | string | { min?: number; max?: number }>;
	package?: string;
	limit?: number;
}

export interface PartCandidate {
	record: PartRecord;
	score: number;
	why: string[];
	status: ReleaseStatus;
	usageCount: number;
	lastUsed?: string;
}

/** `library/evidence/<id>.json`. Same as the contract record since that gained `seen`; the name is kept for callers. */
export type StoredEvidence = FetchEvidence;

export type PartInput = Omit<PartRecord, "schema" | "createdAt" | "createdBy"> & Partial<Pick<PartRecord, "createdAt" | "createdBy">>;

export interface OfferVerification {
	ok: boolean;
	problems: string[];
	/** Days since the offer's `seenAt`; `Infinity` when that is not a time. */
	ageDays: number;
}

export interface Parts {
	readonly library: LibraryPaths;
	readonly kicad: KicadRunner;
	now(): Date;

	// ── part numbers ──
	genericIpn(spec: GenericSpec): string;
	/** Next free `<CLASS>-<nnnnn>`. */
	nextIpn(cls: PartClass): Promise<string>;

	// ── records ──
	get(ipn: string): Promise<PartRecord | undefined>;
	list(): Promise<PartRecord[]>;
	/** Creates or updates a record, appends to `changelog.jsonl`, commits. Identical content → no commit. */
	save(record: PartInput, by: AgentIdentity, context?: { project?: string; summary?: string }): Promise<{ record: PartRecord; changed: boolean; commit: string | null }>;
	/** THE way any library file gets committed: one changelog line + one commit for the given paths. Null when nothing changed. */
	recordChange(change: Omit<LibraryChange, "at" | "commit">, paths: readonly string[]): Promise<string | null>;
	changelog(options?: { subject?: string; limit?: number }): Promise<LibraryChange[]>;

	// ── search / reuse ──
	search(query: PartQuery): Promise<PartCandidate[]>;
	/** Records another part would duplicate: the same MPN, or the same class with parameters that fit. */
	alternatives(record: Pick<PartRecord, "ipn" | "class" | "parameters" | "sources">): Promise<PartCandidate[]>;
	usage(ipn: string): Promise<UsageEntry[]>;
	recordUsage(entry: Omit<UsageEntry, "at">): Promise<void>;
	statusOf(ipn: string): Promise<{ lowest: ReleaseStatus; items: LibraryItemStatus[] }>;
	/** Status of one item: `draft` when there is no status file, no item file, or the content changed since the status was set. */
	itemStatus(item: LibraryItemRef): Promise<LibraryItemStatus>;
	/** Absolute path of an item's file in the library. */
	itemFile(item: LibraryItemRef): string;
	/** Current content hash of an item (`libraryItemHash`; SHA-256 for a model), undefined when the file is missing. */
	itemHash(item: LibraryItemRef): Promise<string | undefined>;

	// ── evidence ──
	/** Fetches through a provider, stores body + record under `evidence/`, commits. Same bytes → same record. */
	fetchEvidence(url: string, options?: { provider?: string; signal?: AbortSignal; by?: AgentIdentity }): Promise<StoredEvidence>;
	evidence(id: string): Promise<StoredEvidence | undefined>;
	evidenceText(id: string): Promise<string>;
	/** Adds an offer to a part source. Throws unless the evidence is stored, unaltered, a 2xx response, and contains the quote. */
	addOffer(ipn: string, mpn: string, offer: Omit<Offer, "seenAt">, by: AgentIdentity): Promise<PartRecord>;
	/**
	 * Re-checks an offer now: evidence stored and unaltered, quote found and showing the price (and the stock, when
	 * one is claimed), age. With `source`, the stored page must also name that manufacturer part number.
	 */
	verifyOffer(offer: Offer, source?: { mpn: string }): Promise<OfferVerification>;
	/** API providers: looks the MPN up, stores the raw response as evidence and adds the offers it returned. */
	lookupOffers(ipn: string, mpn: string, options: { provider: string; quantity: number; signal?: AbortSignal }, by: AgentIdentity): Promise<PartRecord>;

	// ── datasheets ──
	addDatasheet(input: { manufacturer: string; mpn: string; url?: string; file?: string }, by: AgentIdentity): Promise<SourceRef>;
	/** The stored datasheet of a manufacturer part, when the library has one. */
	findDatasheet(manufacturer: string, mpn: string): Promise<SourceRef | undefined>;
	/** Problems with a datasheet reference: file missing, hash changed. Empty when sound. */
	verifyDatasheet(ref: SourceRef | undefined): Promise<string[]>;
	/** Text of each page (`pdftotext -layout`); `[]` for a first page beyond the end. With `crop`, only that region of the one page `pages` names. */
	datasheetText(ref: SourceRef, pages?: { from: number; to: number }, crop?: PageRegion): Promise<{ page: number; text: string }[]>;
	/**
	 * Renders one page, or a region of it, to `outFile` (PNG, grayscale unless `color`): `PAGE_IMAGE_LONG_SIDE` px on
	 * its long side unless `dpi` is given. Throws when the document has no such page.
	 */
	datasheetPageImage(ref: SourceRef, page: number, outFile: string, options?: PageImageOptions): Promise<PageImage>;

	// ── index ──
	rebuildDatabase(): Promise<{ parts: number }>;
	/** HEAD of the library repository. */
	libraryHead(): Promise<string | null>;
	close(): Promise<void>;
}

/** An offer older than this no longer supports a price or stock claim. */
export const MAX_OFFER_AGE_DAYS = 30;

const HARNESS: AgentIdentity = { role: "harness" };
const DAY_MS = 86_400_000;
const EVIDENCE_ID = /^E-[0-9a-f]{16}$/;
const ITEM_NAME = /^[A-Za-z0-9+][A-Za-z0-9._+-]*$/;
const STATUS_WEIGHT = 3;
const FIT_BASE = 10;

/** Parameters where a smaller record value satisfies the request, and where a larger one does. Others must match. */
const SMALLER_SATISFIES = new Set(["tolerance", "tcr", "esr", "rdsOn", "dropoutVoltage"]);
const LARGER_SATISFIES = new Set(["voltageRating", "powerRating", "currentRating"]);

const isMissingFile = (error: unknown): boolean => (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");
const sameNumber = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-3 * Math.max(Math.abs(a), Math.abs(b), Number.MIN_VALUE);
const isoTime = (date: Date): IsoTime => date.toISOString();

function withoutUndefined<T extends object>(value: T): T {
	return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** File-system-safe form of a manufacturer or MPN for the datasheet path. */
export function fileSafe(name: string): string {
	const safe = name.trim().replace(/[^A-Za-z0-9._+-]/g, "_").replace(/^\.+/, "_");
	if (safe === "") throw new Error(`"${name}" cannot be used as a file name`);
	return safe;
}

async function readFileIfPresent(path: string): Promise<Buffer | undefined> {
	try {
		return await readFile(path);
	} catch (error) {
		if (isMissingFile(error)) return undefined;
		throw error;
	}
}

function snapshotExtension(contentType: string, body: Uint8Array): string {
	const type = contentType.toLowerCase();
	if (isPdf(body)) return "pdf";
	const head = Buffer.from(body.subarray(0, 512)).toString("latin1").trimStart().toLowerCase();
	if (type.includes("html") || head.startsWith("<!doctype html") || head.startsWith("<html")) return "html";
	if (type.includes("json")) return "json";
	if (type.startsWith("text/") || type.includes("xml") || type.includes("csv")) return "txt";
	return "bin";
}

/** Every number written in a text, each with its readings as `1,234.50` and as `1.234,50`. */
function numberTokens(text: string): number[][] {
	return (text.match(/\d[\d.,]*\d|\d/g) ?? []).map((token) => [token.replace(/,/g, ""), token.replace(/\./g, "").replace(/,/g, ".")].map(Number).filter(Number.isFinite));
}

/** True when each wanted value is written in the text as a number of its own (one written number never serves two values). */
function showsNumbers(text: string, wanted: readonly number[]): boolean {
	const tokens = numberTokens(text);
	const assign = (index: number, used: ReadonlySet<number>): boolean => {
		const target = wanted[index];
		if (target === undefined) return true;
		return tokens.some((readings, token) => !used.has(token) && readings.some((reading) => Math.abs(reading - target) < 1e-9) && assign(index + 1, new Set([...used, token])));
	};
	return assign(0, new Set());
}

/** Why a quote does not support an offer's numbers; empty when it does. */
function quoteNumberProblems(offer: Pick<Offer, "unitPrice" | "quantity" | "stock" | "quote">): string[] {
	const quote = JSON.stringify(offer.quote);
	if (!showsNumbers(offer.quote, [offer.unitPrice])) return [`the quote does not show the unit price ${offer.unitPrice}: ${quote}`];
	// A number that is the price break in the quote ("100 | $0.012") is not also the price.
	if (offer.unitPrice === offer.quantity && !showsNumbers(offer.quote, [offer.unitPrice, offer.quantity])) {
		return [`the only ${offer.unitPrice} in the quote is the price break, not the unit price: ${quote}`];
	}
	if (offer.stock === undefined) return [];
	if (!showsNumbers(offer.quote, [offer.stock])) return [`the quote does not show the stock ${offer.stock}; quote the page's stock figure too (join separate passages with " … "), or leave stock out: ${quote}`];
	if (!showsNumbers(offer.quote, [offer.unitPrice, offer.stock])) return [`the quote must show the unit price ${offer.unitPrice} and the stock ${offer.stock} as two separate numbers: ${quote}`];
	return [];
}

function validateRecord(input: PartInput): void {
	const fail = (message: string): never => {
		throw new Error(`part record ${input.ipn || "(no ipn)"}: ${message}`);
	};
	if (typeof input.ipn !== "string" || !/^[A-Z0-9-]+$/.test(input.ipn)) fail("ipn must consist of capital letters, digits and dashes");
	if (!isPartClass(input.class)) fail(`class must be one of ${Object.keys(PART_CLASSES).join(", ")}`);
	if (classOfIpn(input.ipn) !== input.class) fail(`ipn does not start with its class ${input.class}`);
	if (input.generic) parseGenericIpn(input.ipn);
	else if (!parseSpecificIpn(input.ipn)) fail("a specific part number has the form <CLASS>-<5 digits>; use nextIpn()");
	for (const [field, name] of [["symbol", input.symbol], ["footprint", input.footprint], ["model3d", input.model3d]] as const) {
		if (name === undefined && field === "model3d") continue;
		if (typeof name !== "string" || !ITEM_NAME.test(name)) fail(`${field} must be a library item name (file base name without library prefix), got ${JSON.stringify(name)}`);
	}
	if (typeof input.description !== "string" || typeof input.value !== "string" || input.value === "") fail("description and a non-empty value are required");
	if (!["active", "not-recommended", "obsolete"].includes(input.lifecycle)) fail(`lifecycle "${String(input.lifecycle)}" is not active, not-recommended or obsolete`);
	if (input.parameters === null || typeof input.parameters !== "object" || Array.isArray(input.parameters)) fail("parameters must be an object");
	if (!Array.isArray(input.sources)) fail("sources must be an array");
	const seen = new Set<string>();
	for (const source of input.sources) {
		if (!source.manufacturer || !source.mpn) fail("every source needs a manufacturer and an mpn");
		if (seen.has(source.mpn)) fail(`source ${source.mpn} is listed twice`);
		seen.add(source.mpn);
	}
}

/** How a record's parameter meets a requested one: undefined = does not fit; a string = fits, with a note when relaxed. */
function parameterFit(name: string, wanted: number | string | { min?: number; max?: number }, actual: unknown): string | undefined {
	if (typeof wanted === "string") return typeof actual === "string" && actual.toLowerCase() === wanted.toLowerCase() ? "" : undefined;
	if (typeof actual !== "number") return undefined;
	if (typeof wanted === "object") return (wanted.min === undefined || actual >= wanted.min) && (wanted.max === undefined || actual <= wanted.max) ? "" : undefined;
	if (sameNumber(actual, wanted)) return "";
	if (SMALLER_SATISFIES.has(name) && actual < wanted) return `${name} ${actual} is better than the requested ${wanted}`;
	if (LARGER_SATISFIES.has(name) && actual > wanted) return `${name} ${actual} exceeds the requested ${wanted}`;
	return undefined;
}

/** Projects a part is in use by: every release counts once, plus projects whose BOM currently selects it. */
export function summariseUsage(entries: readonly UsageRow[]): { count: number; lastUsed?: string } {
	const releases = new Set<string>();
	const selection = new Map<string, boolean>();
	let lastUsed: string | undefined;
	for (const entry of entries) {
		if (entry.event === "released") releases.add(`${entry.project}\0${entry.release ?? ""}`);
		else selection.set(entry.project, entry.event === "selected");
		if (entry.event !== "removed" && (lastUsed === undefined || entry.at > lastUsed)) lastUsed = entry.at;
	}
	const count = releases.size + [...selection.values()].filter(Boolean).length;
	return count > 0 && lastUsed !== undefined ? { count, lastUsed } : { count };
}

class LibraryParts implements Parts {
	readonly library: LibraryPaths;
	readonly kicad: KicadRunner;
	readonly #versions: VersionStore;
	readonly #suppliers: readonly SupplierProvider[];
	readonly #now: () => Date;
	#db: DatabaseSync | undefined;
	#indexStale = true;
	#writes: Promise<unknown> = Promise.resolve();

	constructor(options: PartsOptions) {
		this.library = options.library;
		this.kicad = options.kicad;
		this.#versions = options.versions;
		this.#suppliers = options.suppliers ?? [webFetchProvider(options.fetch ? { fetch: options.fetch } : {})];
		this.#now = options.now ?? (() => new Date());
	}

	now(): Date {
		return this.#now();
	}

	#relative(path: string): string {
		const absolute = isAbsolute(path) ? path : resolve(this.library.root, path);
		const rel = relative(resolve(this.library.root), absolute).split("\\").join("/");
		if (rel === "" || rel.startsWith("..")) throw new Error(`"${path}" is not inside the library ${this.library.root}`);
		return rel;
	}

	// ── part numbers ──

	genericIpn(spec: GenericSpec): string {
		return genericIpn(spec);
	}

	async nextIpn(cls: PartClass): Promise<string> {
		if (!isPartClass(cls)) throw new Error(`unknown part class "${String(cls)}"`);
		let names: string[] = [];
		try {
			names = await readdir(join(this.library.parts, cls));
		} catch (error) {
			if (!isMissingFile(error)) throw error;
		}
		const used = names.map((name) => parseSpecificIpn(basename(name, ".json"))?.sequence ?? 0);
		return specificIpn(cls, Math.max(0, ...used) + 1);
	}

	// ── records ──

	#recordFile(ipn: string): string {
		if (!/^[A-Z0-9-]+$/.test(ipn)) throw new Error(`"${ipn}" is not an internal part number`);
		return join(this.library.parts, classOfIpn(ipn), `${ipn}.json`);
	}

	async get(ipn: string): Promise<PartRecord | undefined> {
		let file: string;
		try {
			file = this.#recordFile(ipn);
		} catch {
			return undefined;
		}
		return readJson<PartRecord>(file);
	}

	async list(): Promise<PartRecord[]> {
		const records: PartRecord[] = [];
		for (const file of await this.#recordFiles()) {
			const record = await readJson<PartRecord>(file);
			if (record) records.push(record);
		}
		return records;
	}

	async #recordFiles(): Promise<string[]> {
		const files: string[] = [];
		for (const cls of Object.keys(PART_CLASSES)) {
			let names: string[];
			try {
				names = await readdir(join(this.library.parts, cls));
			} catch (error) {
				if (isMissingFile(error)) continue;
				throw error;
			}
			for (const name of names.sort()) if (name.endsWith(".json") && !name.startsWith(".")) files.push(join(this.library.parts, cls, name));
		}
		return files;
	}

	async save(input: PartInput, by: AgentIdentity, context: { project?: string; summary?: string } = {}): Promise<{ record: PartRecord; changed: boolean; commit: string | null }> {
		validateRecord(input);
		const file = this.#recordFile(input.ipn);
		const existing = await readJson<PartRecord>(file);
		const record: PartRecord = withoutUndefined({
			...input,
			sources: input.sources.map((source) => withoutUndefined({ ...source })),
			schema: 1 as const,
			createdAt: input.createdAt ?? existing?.createdAt ?? isoTime(this.#now()),
			createdBy: input.createdBy ?? existing?.createdBy ?? by,
		});
		const text = `${stableStringify(record, 2)}\n`;
		if (existing && `${stableStringify(existing, 2)}\n` === text) return this.#finishInterruptedSave(existing, file, by, context);
		if (existing) await writeFileAtomic(file, text);
		else await this.#createExclusive(file, text);
		this.#indexStale = true;
		const summary = context.summary ?? (existing ? `updated ${changedKeys(existing, record).join(", ")}` : `created: ${record.description}`);
		const commit = await this.recordChange(withoutUndefined({ action: existing ? ("update" as const) : ("create" as const), subject: record.ipn, summary, by, project: context.project }), [file]);
		return { record, changed: true, commit };
	}

	/**
	 * A record that already has the wanted content is normally a no-op. When its file is uncommitted, an earlier
	 * call wrote it and died before the commit; the replayed call completes that change.
	 */
	async #finishInterruptedSave(record: PartRecord, file: string, by: AgentIdentity, context: { project?: string; summary?: string }): Promise<{ record: PartRecord; changed: boolean; commit: string | null }> {
		const path = this.#relative(file);
		if (!(await this.#versions.isDirty([path]))) return { record, changed: false, commit: null };
		const neverCommitted = (await this.#versions.log({ path, limit: 1 })).length === 0;
		const summary = context.summary ?? (neverCommitted ? `created: ${record.description}` : "updated (completing an interrupted write)");
		const commit = await this.recordChange(withoutUndefined({ action: neverCommitted ? ("create" as const) : ("update" as const), subject: record.ipn, summary, by, project: context.project }), [file]);
		return { record, changed: commit !== null, commit };
	}

	/** A new record is created with the exclusive flag, so a part number can never be handed out twice. */
	async #createExclusive(file: string, text: string): Promise<void> {
		await mkdir(dirname(file), { recursive: true });
		try {
			await writeFile(file, text, { flag: "wx", flush: true });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`part record ${basename(file)} was created by someone else meanwhile; nothing was overwritten`);
			throw error;
		}
	}

	recordChange(change: Omit<LibraryChange, "at" | "commit">, paths: readonly string[]): Promise<string | null> {
		const run = async (): Promise<string | null> => {
			const changed = paths.map((path) => this.#relative(path));
			const log = this.#relative(this.library.changeLog);
			if (changed.length === 0 || !(await this.#versions.isDirty(changed))) return null;
			if (!(await this.#pendingLineStandsFor(change, log))) {
				const line: LibraryChange = withoutUndefined({ at: isoTime(this.#now()), commit: null, action: change.action, subject: change.subject, summary: change.summary, by: change.by, project: change.project });
				await appendJsonl(this.library.changeLog, line);
			}
			const project = change.project ? ` [${change.project}]` : "";
			return this.#versions.commit({ message: `library(${change.action}) ${change.subject}: ${change.summary}${project}`, paths: [...changed, log], author: change.by });
		};
		const result = this.#writes.then(run, run);
		this.#writes = result.catch(() => undefined);
		return result;
	}

	/**
	 * Deals with changelog lines a crash left uncommitted (appended, then no commit). Such a line stands for this
	 * change only when it describes it (the replayed call); then no second line is written. A line left by a
	 * different change is removed, because committing it here would pair it with the wrong commit; that change gets
	 * its line back when its own call is replayed and finds its files uncommitted.
	 */
	async #pendingLineStandsFor(change: Omit<LibraryChange, "at" | "commit">, log: string): Promise<boolean> {
		if (!(await this.#versions.isDirty([log]))) return false;
		const text = (await readFileIfPresent(this.library.changeLog))?.toString("utf8") ?? "";
		const lines = text.split("\n").filter((line) => line.trim() !== "");
		// One line per commit that touched the changelog: anything beyond that count was never committed.
		const committed = Math.min(lines.length, (await this.#versions.log({ path: log })).length);
		const describesThis = (line: string): boolean => {
			try {
				const pending = JSON.parse(line) as Partial<LibraryChange>;
				return pending.subject === change.subject && pending.action === change.action;
			} catch {
				return false;
			}
		};
		const own = lines.slice(committed).findLast(describesThis);
		const kept = [...lines.slice(0, committed), ...(own === undefined ? [] : [own])];
		if (kept.length !== lines.length) await writeFileAtomic(this.library.changeLog, kept.map((line) => `${line}\n`).join(""));
		return own !== undefined;
	}

	async changelog(options: { subject?: string; limit?: number } = {}): Promise<LibraryChange[]> {
		const lines = await readJsonl<LibraryChange>(this.library.changeLog);
		// Every commit that touched the changelog added one line; oldest commit ↔ first line.
		const commits = [...(await this.#versions.log({ path: this.#relative(this.library.changeLog) }))].reverse();
		const filled = lines.map((line, index) => ({ ...line, commit: line.commit ?? commits[index]?.commit ?? null }));
		const selected = options.subject === undefined ? filled : filled.filter((line) => line.subject === options.subject);
		return options.limit === undefined ? selected : selected.slice(Math.max(0, selected.length - options.limit));
	}

	// ── search / reuse ──

	async #index(): Promise<DatabaseSync> {
		const file = this.library.database;
		if (!this.#indexStale && this.#db && existsSync(file)) return this.#db;
		if (!(await this.#indexIsCurrent())) await this.rebuildDatabase();
		this.#db ??= openDatabase(file);
		this.#indexStale = false;
		return this.#db;
	}

	async #indexIsCurrent(): Promise<boolean> {
		let built: number;
		try {
			built = (await stat(this.library.database)).mtimeMs;
		} catch (error) {
			if (isMissingFile(error)) return false;
			throw error;
		}
		const classDirs = Object.keys(PART_CLASSES).map((cls) => join(this.library.parts, cls));
		for (const file of [...(await this.#recordFiles()), ...classDirs, this.library.usageLog]) {
			try {
				if ((await stat(file)).mtimeMs > built) return false;
			} catch (error) {
				if (!isMissingFile(error)) throw error;
			}
		}
		return true;
	}

	async rebuildDatabase(): Promise<{ parts: number }> {
		const records = await this.list();
		this.#db?.close();
		this.#db = undefined;
		await buildDatabase(this.library.database, records, await readJsonl<UsageEntry>(this.library.usageLog));
		this.#indexStale = false;
		return { parts: records.length };
	}

	async search(query: PartQuery): Promise<PartCandidate[]> {
		const db = await this.#index();
		const words = (query.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
		const usage = usageFromDatabase(db);
		const now = this.#now().getTime();
		const candidates: PartCandidate[] = [];
		for (const record of queryDatabase(db, withoutUndefined({ class: query.class, package: query.package, words }))) {
			const why: string[] = [];
			let fit = FIT_BASE;
			const relaxed = this.#parametricFit(record, query.parameters ?? {});
			if (relaxed === undefined) continue;
			if (query.parameters && Object.keys(query.parameters).length > 0) why.push(relaxed.length === 0 ? "meets every requested parameter exactly" : `fits with relaxation: ${relaxed.join("; ")}`);
			fit -= 0.5 * relaxed.length;
			if (words.length > 0) {
				const text = searchText(record);
				const matched = words.filter((word) => text.includes(word));
				fit += (5 * matched.length) / words.length;
				why.push(`matches ${matched.length} of ${words.length} search word(s)`);
			}
			const status = (await this.statusOf(record.ipn)).lowest;
			why.push(`status ${status}`);
			const used = summariseUsage(usage.get(record.ipn) ?? []);
			let usageWeight = Math.min(4, Math.log2(1 + used.count));
			if (used.lastUsed !== undefined) {
				const ageDays = (now - Date.parse(used.lastUsed)) / DAY_MS;
				usageWeight += ageDays <= 90 ? 1 : ageDays <= 365 ? 0.5 : 0;
				why.push(`used ${used.count} time(s), last ${used.lastUsed.slice(0, 10)}`);
			} else why.push("never used in a project");
			let score = fit + STATUS_WEIGHT * statusRank(status) + usageWeight;
			if (record.lifecycle !== "active") {
				score -= 1000;
				why.push(`lifecycle ${record.lifecycle}: sorted last, avoid for new designs`);
			}
			candidates.push(withoutUndefined({ record, score: Number(score.toFixed(3)), why, status, usageCount: used.count, lastUsed: used.lastUsed }));
		}
		candidates.sort((a, b) => b.score - a.score || (a.record.ipn < b.record.ipn ? -1 : 1));
		return candidates.slice(0, query.limit ?? 20);
	}

	/** Notes on relaxed parameters, or undefined when the record does not fit. */
	#parametricFit(record: PartRecord, wanted: NonNullable<PartQuery["parameters"]>): string[] | undefined {
		const relaxed: string[] = [];
		for (const [name, value] of Object.entries(wanted)) {
			const note = parameterFit(name, value, record.parameters[name]);
			if (note === undefined) return undefined;
			if (note !== "") relaxed.push(note);
		}
		return relaxed;
	}

	async alternatives(record: Pick<PartRecord, "ipn" | "class" | "parameters" | "sources">): Promise<PartCandidate[]> {
		const found = new Map<string, PartCandidate>();
		const mpns = new Set(record.sources.map((source) => source.mpn.toLowerCase()));
		for (const mpn of mpns) {
			for (const candidate of await this.search({ text: mpn, limit: 50 })) {
				if (candidate.record.sources.some((source) => source.mpn.toLowerCase() === mpn)) found.set(candidate.record.ipn, { ...candidate, why: [`already lists MPN ${mpn.toUpperCase()}`, ...candidate.why] });
			}
		}
		const parameters = Object.fromEntries(Object.entries(record.parameters).filter((entry): entry is [string, number | string] => typeof entry[1] === "number" || typeof entry[1] === "string"));
		if (Object.keys(parameters).length > 0) {
			for (const candidate of await this.search({ class: record.class, parameters, limit: 50 })) if (!found.has(candidate.record.ipn)) found.set(candidate.record.ipn, candidate);
		}
		found.delete(record.ipn);
		return [...found.values()].filter((candidate) => candidate.record.lifecycle === "active").sort((a, b) => b.score - a.score);
	}

	async usage(ipn: string): Promise<UsageEntry[]> {
		return (await readJsonl<UsageEntry>(this.library.usageLog)).filter((entry) => entry.ipn === ipn);
	}

	async recordUsage(entry: Omit<UsageEntry, "at">): Promise<void> {
		const history = (await this.usage(entry.ipn)).filter((past) => past.project === entry.project);
		const same = (past: UsageEntry): boolean => past.event === entry.event && past.release === entry.release && past.quantity === entry.quantity && past.refs.join(",") === entry.refs.join(",");
		// A release is recorded once per revision; a selection or removal only when it differs from the project's latest one.
		const latestSelection = history.filter((past) => past.event !== "released").at(-1);
		const known = entry.event === "released" ? history.some((past) => past.event === "released" && past.release === entry.release) : latestSelection !== undefined && same(latestSelection);
		const log = this.#relative(this.library.usageLog);
		if (!known) {
			await appendJsonl(this.library.usageLog, withoutUndefined({ ...entry, at: isoTime(this.#now()) }));
			this.#indexStale = true;
		} else if (!(await this.#versions.isDirty([log]))) return;
		// A known entry in an uncommitted log was appended by a call that died before its commit; commit it now.
		const run = (): Promise<string | null> => this.#versions.commit({ message: `usage: ${entry.ipn} ${entry.event} in ${entry.project}${entry.release ? ` release ${entry.release}` : ""}`, paths: [log], author: HARNESS });
		const committed = this.#writes.then(run, run);
		this.#writes = committed.catch(() => undefined);
		await committed;
	}

	itemFile(item: LibraryItemRef): string {
		if (!ITEM_NAME.test(item.name)) throw new Error(`"${item.name}" is not a library item name`);
		if (item.kind === "symbol") return join(this.library.symbols, `${item.name}.kicad_sym`);
		if (item.kind === "footprint") return join(this.library.footprints, `${item.name}.kicad_mod`);
		if (item.kind === "model3d") return join(this.library.models, `${item.name}.step`);
		throw new Error(`unknown library item kind "${String((item as { kind: string }).kind)}"`);
	}

	async itemHash(item: LibraryItemRef): Promise<string | undefined> {
		const file = this.itemFile(item);
		if (item.kind === "model3d") return existsSync(file) ? sha256File(file) : undefined;
		const text = await readFileIfPresent(file);
		if (text === undefined) return undefined;
		try {
			return libraryItemHash(item.kind, text.toString("utf8"));
		} catch (error) {
			throw new Error(`cannot hash library ${item.kind} ${item.name} (${file}): ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	async itemStatus(item: LibraryItemRef): Promise<LibraryItemStatus> {
		const current = await this.itemHash(item);
		const stored = await readJson<LibraryItemStatus>(join(this.library.status, item.kind, `${item.name}.json`));
		if (stored && current !== undefined && stored.contentHash === current) return stored;
		// No status file, no item, or content changed since the status was set: the item is a draft.
		return { kind: item.kind, name: item.name, status: "draft", contentHash: current ?? "", evidence: [], updatedAt: stored?.updatedAt ?? isoTime(this.#now()) };
	}

	async statusOf(ipn: string): Promise<{ lowest: ReleaseStatus; items: LibraryItemStatus[] }> {
		const record = await this.get(ipn);
		if (!record) throw new Error(`no part record ${ipn}`);
		const items = await Promise.all(itemsOf(record).map((item) => this.itemStatus(item)));
		return { lowest: lowestStatus(items.map((item) => item.status)), items };
	}

	// ── evidence ──

	#provider(id: string | undefined, capability: "fetch" | "lookup"): SupplierProvider {
		const provider = id === undefined ? this.#suppliers.find((candidate) => candidate[capability]) : this.#suppliers.find((candidate) => candidate.id === id);
		if (!provider) throw new Error(id === undefined ? `no supplier provider can ${capability}` : `unknown supplier provider "${id}" (configured: ${this.#suppliers.map((p) => p.id).join(", ")})`);
		if (!provider[capability]) throw new Error(`supplier provider "${provider.id}" cannot ${capability}`);
		return provider;
	}

	async fetchEvidence(url: string, options: { provider?: string; signal?: AbortSignal; by?: AgentIdentity } = {}): Promise<StoredEvidence> {
		await assertFetchableUrl(url);
		const provider = this.#provider(options.provider, "fetch");
		const response = await provider.fetch?.(url, options.signal);
		if (!response) throw new Error(`supplier provider "${provider.id}" returned nothing for ${url}`);
		return this.#storeEvidence(url, response, provider.id, options.by ?? HARNESS);
	}

	async #storeEvidence(url: string, response: FetchedResponse, provider: string, by: AgentIdentity): Promise<StoredEvidence> {
		if (response.body.byteLength > DEFAULT_MAX_FETCH_BYTES) throw new Error(`response from ${url} is larger than ${DEFAULT_MAX_FETCH_BYTES} bytes; nothing was stored`);
		const hash = sha256(response.body);
		const id = `E-${hash.slice(0, 16)}`;
		const recordFile = join(this.library.evidence, `${id}.json`);
		const existing = await readJson<StoredEvidence>(recordFile);
		const snapshot = existing?.snapshot ?? `${this.#relative(this.library.evidence)}/${id}.${snapshotExtension(response.contentType, response.body)}`;
		const snapshotFile = resolveInside(this.library.root, snapshot);
		const stored = await readFileIfPresent(snapshotFile);
		if (stored === undefined || sha256(stored) !== hash) await writeFileAtomic(snapshotFile, response.body);
		const at = isoTime(this.#now());
		const record: StoredEvidence = {
			id,
			url,
			retrievedAt: at,
			snapshot,
			sha256: hash,
			contentType: response.contentType,
			httpStatus: response.status,
			provider,
			seen: [...(existing?.seen ?? []), { at, url, httpStatus: response.status }],
		};
		await writeJson(recordFile, record);
		const summary = `fetched ${url} (HTTP ${response.status}, ${response.body.byteLength} bytes, ${provider})`;
		await this.recordChange({ action: existing ? "update" : "create", subject: `evidence/${id}`, summary, by }, [recordFile, snapshotFile]);
		return record;
	}

	async evidence(id: string): Promise<StoredEvidence | undefined> {
		if (!EVIDENCE_ID.test(id)) return undefined;
		const record = await readJson<StoredEvidence>(join(this.library.evidence, `${id}.json`));
		return record ? { ...record, seen: record.seen ?? [] } : undefined;
	}

	async evidenceText(id: string): Promise<string> {
		const record = await this.evidence(id);
		if (!record) throw new Error(`no evidence record ${id}`);
		const file = resolveInside(this.library.root, record.snapshot);
		if (!existsSync(file)) throw new Error(`the stored response of evidence ${id} is missing (${record.snapshot})`);
		if (file.endsWith(".pdf")) return (await pdfPagesText(file)).map((page) => page.text).join("\f");
		if (file.endsWith(".bin")) throw new Error(`evidence ${id} is binary (${record.contentType}); it has no text to quote`);
		const text = await readFile(file, "utf8");
		return file.endsWith(".html") ? htmlToText(text) : text;
	}

	async verifyOffer(offer: Offer, source?: { mpn: string }): Promise<OfferVerification> {
		const problems: string[] = [];
		const seenAt = Date.parse(offer.seenAt ?? "");
		const ageDays = Number.isFinite(seenAt) ? Number(((this.#now().getTime() - seenAt) / DAY_MS).toFixed(2)) : Number.POSITIVE_INFINITY;
		if (!Number.isFinite(seenAt)) problems.push(`seenAt ${JSON.stringify(offer.seenAt)} is not a time`);
		const record = offer.evidence ? await this.evidence(offer.evidence) : undefined;
		if (!record) return { ok: false, problems: [offer.evidence ? `evidence ${offer.evidence} is not stored in the library` : "the offer names no evidence", ...problems], ageDays };
		if (record.httpStatus < 200 || record.httpStatus > 299) problems.push(`evidence ${record.id} is an HTTP ${record.httpStatus} response from ${record.url}, not a page that shows a price`);
		if (Number.isFinite(seenAt) && offer.seenAt !== record.retrievedAt && !(record.seen ?? []).some((seen) => seen.at === offer.seenAt)) {
			problems.push(`seenAt ${offer.seenAt} is not a time evidence ${record.id} was retrieved (latest ${record.retrievedAt})`);
		}
		const snapshot = await readFileIfPresent(resolveInside(this.library.root, record.snapshot));
		if (snapshot === undefined) problems.push(`the stored response of evidence ${record.id} is missing (${record.snapshot})`);
		else if (sha256(snapshot) !== record.sha256) problems.push(`the stored response of evidence ${record.id} was altered after it was fetched (hash differs)`);
		else {
			let text: string | undefined;
			try {
				text = await this.evidenceText(record.id);
			} catch (error) {
				problems.push(error instanceof Error ? error.message : String(error));
			}
			if (text !== undefined && !quoteOccurs(offer.quote ?? "", text)) problems.push(`the quote does not occur in evidence ${record.id}: ${JSON.stringify(offer.quote ?? "")}`);
			else if (text !== undefined) problems.push(...quoteNumberProblems(offer));
			// The page must be about the part it prices: any stored page with a matching number would do otherwise.
			if (text !== undefined && source && !normalizeForQuote(text).includes(normalizeForQuote(source.mpn))) {
				problems.push(`evidence ${record.id} (${record.url}) does not mention ${source.mpn}; an offer needs a page about that manufacturer part number`);
			}
		}
		return { ok: problems.length === 0, problems, ageDays };
	}

	async addOffer(ipn: string, mpn: string, offer: Omit<Offer, "seenAt">, by: AgentIdentity): Promise<PartRecord> {
		const record = await this.get(ipn);
		if (!record) throw new Error(`no part record ${ipn}`);
		if (!record.sources.some((source) => source.mpn === mpn)) throw new Error(`part ${ipn} has no source with MPN ${mpn} (sources: ${record.sources.map((s) => s.mpn).join(", ") || "none"}); add the source first`);
		if (!offer.distributor) throw new Error("an offer needs a distributor");
		if (!Number.isFinite(offer.unitPrice) || offer.unitPrice < 0) throw new Error(`unitPrice must be a non-negative number, got ${offer.unitPrice}`);
		if (!Number.isInteger(offer.quantity) || offer.quantity < 1) throw new Error(`quantity (the price break) must be a whole number of at least 1, got ${offer.quantity}`);
		if (offer.stock !== undefined && (!Number.isInteger(offer.stock) || offer.stock < 0)) throw new Error(`stock must be a whole number of pieces, got ${offer.stock}`);
		if (!/^[A-Z]{3}$/.test(offer.currency ?? "")) throw new Error(`currency must be an ISO 4217 code such as USD, got ${JSON.stringify(offer.currency)}`);
		const evidence = await this.evidence(offer.evidence);
		// seenAt is the time the page was retrieved, never a time the caller supplies.
		const full: Offer = withoutUndefined({ distributor: offer.distributor, sku: offer.sku, unitPrice: offer.unitPrice, currency: offer.currency, quantity: offer.quantity, stock: offer.stock, evidence: offer.evidence, quote: offer.quote, seenAt: evidence?.retrievedAt ?? "" });
		const verdict = await this.verifyOffer(full, { mpn });
		if (!verdict.ok) throw new Error(`offer refused: ${verdict.problems.join("; ")}`);
		const sameSlot = (other: Offer): boolean => other.distributor === full.distributor && (other.sku ?? "") === (full.sku ?? "") && other.quantity === full.quantity;
		// A fresh sighting of a distributor's page supersedes that distributor's outdated price breaks, which may no longer exist.
		const outdated = (other: Offer): boolean => other.distributor === full.distributor && !((this.#now().getTime() - Date.parse(other.seenAt)) / DAY_MS <= MAX_OFFER_AGE_DAYS);
		const dropped = (record.sources.find((source) => source.mpn === mpn)?.offers ?? []).filter((other) => !sameSlot(other) && outdated(other)).length;
		const sources = record.sources.map((source): PartSource => (source.mpn === mpn ? { ...source, offers: [...(source.offers ?? []).filter((other) => !sameSlot(other) && !outdated(other)), full] } : source));
		const summary = `offer for ${mpn}: ${full.unitPrice} ${full.currency} at ${full.quantity} from ${full.distributor} (evidence ${full.evidence})${dropped > 0 ? `; dropped ${dropped} offer(s) of ${full.distributor} older than ${MAX_OFFER_AGE_DAYS} days` : ""}`;
		return (await this.save({ ...record, sources }, by, { summary })).record;
	}

	async lookupOffers(ipn: string, mpn: string, options: { provider: string; quantity: number; signal?: AbortSignal }, by: AgentIdentity): Promise<PartRecord> {
		const record = await this.get(ipn);
		const source = record?.sources.find((candidate) => candidate.mpn === mpn);
		if (!record || !source) throw new Error(`part ${ipn} has no source with MPN ${mpn}`);
		const provider = this.#provider(options.provider, "lookup");
		const result = await provider.lookup?.({ manufacturer: source.manufacturer, mpn, quantity: options.quantity }, options.signal);
		if (!result) throw new Error(`supplier provider "${provider.id}" returned nothing for ${mpn}`);
		const evidence = await this.#storeEvidence(result.raw.url, result.raw, provider.id, by);
		let updated = record;
		for (const offer of result.offers) updated = await this.addOffer(ipn, mpn, { ...offer, evidence: evidence.id }, by);
		return updated;
	}

	// ── datasheets ──

	#datasheetPath(manufacturer: string, mpn: string): string {
		return `${this.#relative(this.library.datasheets)}/${fileSafe(manufacturer)}/${fileSafe(mpn)}.pdf`;
	}

	async findDatasheet(manufacturer: string, mpn: string): Promise<SourceRef | undefined> {
		const document = this.#datasheetPath(manufacturer, mpn);
		const file = resolveInside(this.library.root, document);
		return existsSync(file) ? { document, sha256: await sha256File(file) } : undefined;
	}

	async verifyDatasheet(ref: SourceRef | undefined): Promise<string[]> {
		if (!ref) return ["no datasheet is stored for this source"];
		let file: string;
		try {
			file = resolveInside(this.library.root, ref.document);
		} catch {
			return [`datasheet ${ref.document} is not a file in the library (it must be stored with datasheet_add)`];
		}
		if (!existsSync(file)) return [`datasheet file ${ref.document} is missing from the library`];
		if (!ref.sha256) return [`datasheet reference ${ref.document} carries no hash`];
		return (await sha256File(file)) === ref.sha256 ? [] : [`datasheet file ${ref.document} changed since it was referenced (hash differs)`];
	}

	async addDatasheet(input: { manufacturer: string; mpn: string; url?: string; file?: string }, by: AgentIdentity): Promise<SourceRef> {
		if ((input.url === undefined) === (input.file === undefined)) throw new Error("give exactly one of url (downloaded and stored as evidence) or file (a document the owner supplied)");
		const document = this.#datasheetPath(input.manufacturer, input.mpn);
		const target = resolveInside(this.library.root, document);
		let body: Buffer;
		let origin: { evidence?: string; url?: string; sourceFile?: string };
		if (input.url !== undefined) {
			const evidence = await this.fetchEvidence(input.url, { by });
			if (evidence.httpStatus < 200 || evidence.httpStatus > 299) throw new Error(`${input.url} answered HTTP ${evidence.httpStatus}; no datasheet was stored (the response is kept as evidence ${evidence.id})`);
			body = await readFile(resolveInside(this.library.root, evidence.snapshot));
			if (!isPdf(body)) throw new Error(`${input.url} did not return a PDF (content type ${evidence.contentType}; kept as evidence ${evidence.id}). Give the direct URL of the PDF file.`);
			origin = { evidence: evidence.id, url: input.url };
		} else {
			const source = input.file ?? "";
			if (!isAbsolute(source)) throw new Error(`datasheet file must be an absolute path, got "${source}"`);
			body = await readFile(source);
			if (!isPdf(body)) throw new Error(`${source} is not a PDF file`);
			origin = { sourceFile: basename(source) };
		}
		const hash = sha256(body);
		const current = await readFileIfPresent(target);
		if (current === undefined || sha256(current) !== hash) {
			await writeFileAtomic(target, body);
			const meta = { manufacturer: input.manufacturer, mpn: input.mpn, sha256: hash, addedAt: isoTime(this.#now()), ...origin };
			await writeJson(target.replace(/\.pdf$/, ".meta.json"), meta);
		}
		const from = origin.url ?? origin.sourceFile ?? "";
		await this.recordChange({ action: current === undefined ? "create" : "update", subject: document, summary: `datasheet ${input.manufacturer} ${input.mpn} from ${from} (sha256 ${hash.slice(0, 12)}…)`, by }, [target, target.replace(/\.pdf$/, ".meta.json")]);
		const ref: SourceRef = { document, sha256: hash };
		await this.#attachDatasheet(input.manufacturer, input.mpn, ref, by);
		return ref;
	}

	/** Points every source with this manufacturer part at the stored datasheet. */
	async #attachDatasheet(manufacturer: string, mpn: string, ref: SourceRef, by: AgentIdentity): Promise<void> {
		for (const record of await this.list()) {
			const matches = (source: PartSource): boolean => source.mpn === mpn && fileSafe(source.manufacturer) === fileSafe(manufacturer);
			const stale = record.sources.some((source) => matches(source) && (source.datasheet?.document !== ref.document || source.datasheet.sha256 !== ref.sha256));
			if (!stale) continue;
			const sources = record.sources.map((source) => (matches(source) ? { ...source, datasheet: ref } : source));
			await this.save({ ...record, sources }, by, { summary: `datasheet of ${mpn} → ${ref.document}` });
		}
	}

	#datasheetFile(ref: SourceRef): string {
		const file = resolveInside(this.library.root, ref.document);
		if (!existsSync(file)) throw new Error(`datasheet ${ref.document} is not in the library`);
		return file;
	}

	async datasheetText(ref: SourceRef, pages?: { from: number; to: number }, crop?: PageRegion): Promise<{ page: number; text: string }[]> {
		const file = this.#datasheetFile(ref);
		if (crop === undefined) return pdfPagesText(file, pages);
		if (pages === undefined || pages.from !== pages.to) throw new Error("a crop is a region of one page: give the page as from = to");
		if (!Number.isInteger(pages.from) || pages.from < 1) throw new Error(`page must be a whole number from 1, got ${pages.from}`);
		const size = await pdfPageSize(file, pages.from);
		return size === undefined ? [] : [{ page: pages.from, text: await pdfRegionText(file, pages.from, size, crop) }];
	}

	async datasheetPageImage(ref: SourceRef, page: number, outFile: string, options: PageImageOptions = {}): Promise<PageImage> {
		if (!Number.isInteger(page) || page < 1) throw new Error(`page must be a whole number from 1, got ${page}`);
		if (!isAbsolute(outFile) || !outFile.endsWith(".png")) throw new Error(`outFile must be an absolute .png path, got "${outFile}"`);
		const file = this.#datasheetFile(ref);
		const size = await pdfPageSize(file, page);
		if (size === undefined) throw new Error(`${ref.document} has no page ${page}`);
		await mkdir(dirname(outFile), { recursive: true });
		return renderPdfPage(file, page, size, outFile, options);
	}

	libraryHead(): Promise<string | null> {
		return this.#versions.head();
	}

	async close(): Promise<void> {
		await this.#writes;
		this.#db?.close();
		this.#db = undefined;
	}
}

function changedKeys(before: PartRecord, after: PartRecord): string[] {
	const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof PartRecord>;
	return [...keys].filter((key) => stableStringify(before[key] ?? null) !== stableStringify(after[key] ?? null)).sort();
}

/** The library items a part record names. Most records name no model: `partItems` adds the one their footprint references. */
export function itemsOf(record: Pick<PartRecord, "symbol" | "footprint" | "model3d">): LibraryItemRef[] {
	const items: LibraryItemRef[] = [
		{ kind: "symbol", name: record.symbol },
		{ kind: "footprint", name: record.footprint },
	];
	if (record.model3d) items.push({ kind: "model3d", name: record.model3d });
	return items;
}

/** A footprint's reference to a model of the project snapshot, as kicad-lib writes it (`modelReference`). */
const SNAPSHOT_MODEL = /^\$\{KIPRJMOD\}[\\/]lib[\\/]3d[\\/]([^\\/]+)\.step$/;

/**
 * Library models a footprint file references: the names in its `(model "${KIPRJMOD}/lib/3d/<name>.step")` paths, in
 * file order. Any other path (a stock model, a `.wrl`) is no library item; library lint reports it.
 */
export function footprintModelNames(footprintText: string): string[] {
	const names = children(parse(footprintText), "model").map((model) => SNAPSHOT_MODEL.exec(stringValue(model) ?? "")?.[1] ?? "");
	return [...new Set(names.filter((name) => ITEM_NAME.test(name)))];
}

/** The library models a library footprint references; none when the footprint does not exist (yet). */
export async function footprintModels(parts: Pick<Parts, "itemFile">, footprint: string): Promise<LibraryItemRef[]> {
	const text = await readFileIfPresent(parts.itemFile({ kind: "footprint", name: footprint }));
	return text === undefined ? [] : footprintModelNames(text.toString("utf8")).map((name) => ({ kind: "model3d", name }));
}

/**
 * Everything a part puts on the board: its symbol, its footprint and its 3D models — the one the record names and
 * those its footprint references. The footprint's reference is what KiCad shows and exports, and by the house
 * convention it is the model named after the footprint, so most records name no model of their own.
 */
export async function partItems(parts: Pick<Parts, "itemFile">, record: Pick<PartRecord, "symbol" | "footprint" | "model3d">): Promise<LibraryItemRef[]> {
	const items = itemsOf(record);
	for (const model of await footprintModels(parts, record.footprint)) {
		if (!items.some((item) => item.kind === "model3d" && item.name === model.name)) items.push(model);
	}
	return items;
}

/** Opens the parts database of a library. The library repository must exist (`store.initWorkspace`). */
export async function openParts(options: PartsOptions): Promise<Parts> {
	if ((await options.versions.head()) === null) throw new Error(`the library repository ${options.library.root} has no commit; run store.initWorkspace first`);
	return new LibraryParts(options);
}
