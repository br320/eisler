import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { EISLER_LIB_NICKNAME, PART_FIELDS } from "@eisler/contracts";
import type { AttestationRecord, BomLine, EvidenceRecord, LibraryItemRef, LibraryItemStatus, LibraryLock, LibraryService, Offer, PartRecord, PartSource, ProjectBom, ProjectPaths, ReleaseManifest, StatusReport } from "@eisler/contracts";
import { children, composeSymbolLibrary, parse, stringValue, symbolNodes, upsertLibTableEntry, value } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import type { KicadRunner } from "@eisler/kicad-runner";
import { readJson, stableStringify, toProjectRelative, writeFileAtomic, writeJson } from "@eisler/store";
import { MAX_OFFER_AGE_DAYS, footprintModels, itemsOf } from "./parts.js";
import type { Parts } from "./parts.js";

export interface BomSelection {
	ipn: string;
	/** Per board. */
	quantity: number;
	refs?: string[];
	note?: string;
}

const itemKey = (item: LibraryItemRef): string => `${item.kind}:${item.name}`;
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const libraryRef = (name: string): string => `${EISLER_LIB_NICKNAME}:${name}`;

/** Text of a record exactly as `save` writes it; its hash is `LibraryLock.parts[].recordHash`. */
export function recordHash(record: PartRecord): string {
	return createHash("sha256").update(`${stableStringify(record, 2)}\n`).digest("hex");
}

// ── what the schematic uses ──

export interface SchematicUse {
	/** `lib_id` of every placed symbol, power symbols included. */
	libIds: Set<string>;
	/** `Footprint` field values. */
	footprints: Set<string>;
	/** `IPN` field values. */
	ipns: Set<string>;
}

/** Reads every `.kicad_sch` of the project directly (no KiCad run), so power symbols, which no netlist lists, are seen. */
export async function schematicUse(project: ProjectPaths): Promise<SchematicUse> {
	const use: SchematicUse = { libIds: new Set(), footprints: new Set(), ipns: new Set() };
	let names: string[] = [];
	try {
		names = (await readdir(project.kicad)).filter((name) => name.endsWith(".kicad_sch")).sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	for (const name of names) {
		const file = join(project.kicad, name);
		const root = parse(await readFile(file, "utf8"), { file });
		for (const symbol of children(root, "symbol")) {
			const libId = stringValue(children(symbol, "lib_id")[0]);
			if (libId) use.libIds.add(libId);
			for (const property of children(symbol, "property")) {
				const field = value(property, 0)?.value;
				const text = String(value(property, 1)?.value ?? "");
				if (text === "") continue;
				if (field === "Footprint") use.footprints.add(text);
				if (field === PART_FIELDS.ipn) use.ipns.add(text);
			}
		}
	}
	return use;
}

export interface SchematicComponent {
	ref: string;
	value: string;
	ipn: string;
	dnp: boolean;
}

function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c === '"' && text[i + 1] === '"') {
				field += '"';
				i++;
			} else if (c === '"') quoted = false;
			else field += c;
		} else if (c === '"') quoted = true;
		else if (c === ",") {
			row.push(field);
			field = "";
		} else if (c === "\n" || c === "\r") {
			if (c === "\r" && text[i + 1] === "\n") i++;
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
		} else field += c;
	}
	if (field !== "" || row.length > 0) rows.push([...row, field]);
	return rows.filter((cells) => cells.some((cell) => cell !== ""));
}

/**
 * The components KiCad puts in the bill of materials (symbols excluded from the BOM and power symbols are left
 * out by KiCad), one per reference, with the IPN field and the do-not-populate flag. Throws when KiCad cannot
 * export from the schematic.
 */
export async function schematicComponents(kicad: KicadRunner, project: ProjectPaths): Promise<SchematicComponent[]> {
	const out = join(resolve(project.state), "kicad", "parts-components.csv");
	await mkdir(join(resolve(project.state), "kicad"), { recursive: true });
	// The DNP column must be written ${DNP}; a plain DNP field exports empty (kicad-runner notes).
	await kicad.bom(resolve(project.kicadSchematic), out, { fields: ["Reference", "Value", PART_FIELDS.ipn, "${DNP}"], labels: ["Reference", "Value", "IPN", "DNP"], groupBy: [] });
	const [, ...rows] = parseCsv(await readFile(out, "utf8"));
	return rows.map(([ref = "", componentValue = "", ipn = "", dnp = ""]) => ({ ref, value: componentValue, ipn: ipn.trim(), dnp: dnp.trim() !== "" }));
}

// ── bill of materials ──

/** The price break that applies at the needed quantity; when every break is larger, the smallest one. */
function applicableOffer(offers: readonly Offer[], needed: number): Offer | undefined {
	const reachable = offers.filter((offer) => offer.quantity <= needed);
	return reachable.length > 0 ? [...reachable].sort((a, b) => a.unitPrice - b.unitPrice)[0] : [...offers].sort((a, b) => a.quantity - b.quantity)[0];
}

/**
 * The source and offer a BOM line is priced from. Offers that `parts.bom` would accept come first: recent ones
 * whose stated stock covers the need, then recent ones that are short, and outdated ones only when nothing recent
 * exists (the line then shows the old price and the check asks for a new fetch). Within a rank the preferred
 * source wins.
 */
async function pricedSource(parts: Parts, record: PartRecord, needed: number): Promise<{ source?: PartSource; offer?: Offer }> {
	const sources = [...record.sources].sort((a, b) => Number(b.preferred ?? false) - Number(a.preferred ?? false));
	const ranked: { source: PartSource; offer: Offer; rank: number }[] = [];
	for (const source of sources) {
		for (const offer of source.offers ?? []) {
			const verdict = await parts.verifyOffer(offer, source);
			if (!verdict.ok) continue;
			const short = offer.stock !== undefined && offer.stock < needed;
			ranked.push({ source, offer, rank: verdict.ageDays > MAX_OFFER_AGE_DAYS ? 2 : short ? 1 : 0 });
		}
	}
	for (const rank of [0, 1, 2]) {
		for (const source of sources) {
			const offer = applicableOffer(ranked.filter((entry) => entry.rank === rank && entry.source === source).map((entry) => entry.offer), needed);
			if (offer) return { source, offer };
		}
	}
	return { source: sources[0] };
}

export function bomTotals(lines: readonly BomLine[]): ProjectBom["totals"] {
	const currencies = new Set(lines.map((line) => line.currency).filter(Boolean));
	const allPriced = lines.length > 0 && lines.every((line) => line.unitPrice !== undefined) && currencies.size === 1;
	const newParts = lines.filter((line) => line.isNewPart).length;
	const cost = allPriced ? { unitCost: Number(lines.reduce((sum, line) => sum + (line.unitPrice ?? 0) * line.quantity, 0).toFixed(6)), currency: [...currencies][0] as string } : {};
	return { ...cost, lineCount: lines.length, newParts, reusedParts: lines.length - newParts };
}

/**
 * Builds a project BOM from part numbers and quantities. Prices come only from offers that still verify against
 * their stored evidence; a line without such an offer has no price (and `parts.bom` then fails it).
 */
export async function buildBom(parts: Parts, selection: readonly BomSelection[], options: { project: string; quantityBuilt: number }): Promise<ProjectBom> {
	if (!Number.isInteger(options.quantityBuilt) || options.quantityBuilt < 1) throw new Error(`quantityBuilt must be a whole number of boards, got ${options.quantityBuilt}`);
	const seen = new Set<string>();
	const lines: BomLine[] = [];
	for (const entry of [...selection].sort((a, b) => byText(a.ipn, b.ipn))) {
		if (seen.has(entry.ipn)) throw new Error(`${entry.ipn} is listed twice in the selection; give one line with the total quantity`);
		seen.add(entry.ipn);
		if (!Number.isFinite(entry.quantity) || entry.quantity <= 0) throw new Error(`${entry.ipn}: quantity must be positive, got ${entry.quantity}`);
		const record = await parts.get(entry.ipn);
		if (!record) throw new Error(`no part record ${entry.ipn}; create it with parts_create or pick one from parts_search`);
		const { source, offer } = await pricedSource(parts, record, entry.quantity * options.quantityBuilt);
		const created = (await parts.changelog({ subject: record.ipn })).find((change) => change.action === "create");
		const line: BomLine = {
			ipn: record.ipn,
			quantity: entry.quantity,
			...(entry.refs?.length ? { refs: [...entry.refs] } : {}),
			value: record.value,
			description: record.description,
			manufacturer: source?.manufacturer ?? "",
			mpn: source?.mpn ?? "",
			...(offer ? { unitPrice: offer.unitPrice, currency: offer.currency, ...(offer.stock === undefined ? {} : { stock: offer.stock }), distributor: offer.distributor, offerEvidence: offer.evidence, priceSeenAt: offer.seenAt } : {}),
			status: (await parts.statusOf(record.ipn)).lowest,
			isNewPart: created?.project === options.project,
			...(entry.note ? { note: entry.note } : {}),
		};
		lines.push(line);
	}
	return { schema: 1, project: options.project, quantityBuilt: options.quantityBuilt, lines, totals: bomTotals(lines), generatedAt: parts.now().toISOString() };
}

/** Writes a BOM unless the file already holds the same content apart from `generatedAt`. Returns what is on disk. */
export async function writeBomIfChanged(file: string, bom: ProjectBom): Promise<{ bom: ProjectBom; changed: boolean }> {
	const existing = await readJson<ProjectBom>(file);
	if (existing && stableStringify({ ...existing, generatedAt: "" }) === stableStringify({ ...bom, generatedAt: "" })) return { bom: existing, changed: false };
	await writeJson(file, bom);
	return { bom, changed: true };
}

// ── project library snapshot ──

export function readLock(project: ProjectPaths): Promise<LibraryLock | undefined> {
	return readJson<LibraryLock>(project.kicadLibLock);
}

export function snapshotPaths(project: ProjectPaths): { symbols: string; footprints: string; models: string; symTable: string; fpTable: string } {
	return {
		symbols: join(project.kicadLib, `${EISLER_LIB_NICKNAME}.kicad_sym`),
		footprints: join(project.kicadLib, `${EISLER_LIB_NICKNAME}.pretty`),
		models: join(project.kicadLib, "3d"),
		symTable: join(project.kicad, "sym-lib-table"),
		fpTable: join(project.kicad, "fp-lib-table"),
	};
}

/** File of one snapshot item; symbols all live in the composed library. */
export function snapshotFile(project: ProjectPaths, item: LibraryItemRef): string {
	const paths = snapshotPaths(project);
	if (item.kind === "symbol") return paths.symbols;
	return item.kind === "footprint" ? join(paths.footprints, `${item.name}.kicad_mod`) : join(paths.models, `${item.name}.step`);
}

async function writeIfChanged(file: string, data: string | Buffer): Promise<boolean> {
	const wanted = typeof data === "string" ? Buffer.from(data, "utf8") : data;
	try {
		if ((await readFile(file)).equals(wanted)) return false;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	await writeFileAtomic(file, wanted);
	return true;
}

async function removeStrangers(dir: string, extension: string, keep: ReadonlySet<string>): Promise<string[]> {
	const removed: string[] = [];
	let names: string[] = [];
	try {
		names = await readdir(dir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	for (const name of names) {
		if (!name.endsWith(extension) || keep.has(name.slice(0, -extension.length))) continue;
		await rm(join(dir, name));
		removed.push(join(dir, name));
	}
	return removed;
}

/**
 * Copies exactly the library items a design uses into `kicad/lib/`, points the project's library tables at them
 * and writes `lock.json`. Items a record names that the library does not hold yet are reported in `missing` and
 * left out of the lock (`parts.library-sync` fails until they exist). Idempotent.
 */
export async function syncProjectLibrary(
	parts: Parts,
	project: ProjectPaths,
	input: { ipns: readonly string[]; extraItems?: readonly LibraryItemRef[] },
): Promise<{ lock: LibraryLock; changed: string[]; missing: LibraryItemRef[] }> {
	const previous = await readLock(project);
	const use = await schematicUse(project);
	const records: PartRecord[] = [];
	for (const ipn of [...new Set(input.ipns)].sort(byText)) {
		const record = await parts.get(ipn);
		if (!record) throw new Error(`no part record ${ipn}; nothing was synced`);
		records.push(record);
	}
	const wanted = new Map<string, LibraryItemRef>();
	for (const item of [...records.flatMap(itemsOf), ...(input.extraItems ?? [])]) wanted.set(itemKey(item), { kind: item.kind, name: item.name });
	// Items synced earlier that belong to none of the parts (power symbols) stay while the schematic still places them.
	for (const item of previous?.items ?? []) {
		const stillPlaced = (item.kind === "symbol" && use.libIds.has(libraryRef(item.name))) || (item.kind === "footprint" && use.footprints.has(libraryRef(item.name)));
		if (stillPlaced && !wanted.has(itemKey(item))) wanted.set(itemKey(item), { kind: item.kind, name: item.name });
	}
	// The models the footprints reference: KiCad looks for them in lib/3d/, whether or not a record names them.
	for (const item of [...wanted.values()].filter((entry) => entry.kind === "footprint")) {
		for (const model of await footprintModels(parts, item.name)) wanted.set(itemKey(model), model);
	}

	const present: (LibraryItemRef & { contentHash: string })[] = [];
	const missing: LibraryItemRef[] = [];
	for (const item of [...wanted.values()].sort((a, b) => byText(itemKey(a), itemKey(b)))) {
		const contentHash = await parts.itemHash(item);
		if (contentHash === undefined) missing.push(item);
		else present.push({ ...item, contentHash });
	}

	const paths = snapshotPaths(project);
	const touched: string[] = [];
	const names = (kind: LibraryItemRef["kind"]): string[] => present.filter((item) => item.kind === kind).map((item) => item.name);

	const symbols: List[] = [];
	for (const name of names("symbol")) {
		const file = parts.itemFile({ kind: "symbol", name });
		const [node] = symbolNodes(await readFile(file, "utf8"));
		if (!node || value(node, 0)?.value !== name) throw new Error(`${file} must hold the symbol "${name}" and nothing else`);
		symbols.push(node);
	}
	if (await writeIfChanged(paths.symbols, composeSymbolLibrary(symbols))) touched.push(paths.symbols);

	await mkdir(paths.footprints, { recursive: true });
	for (const kind of ["footprint", "model3d"] as const) {
		const dir = kind === "footprint" ? paths.footprints : paths.models;
		for (const name of names(kind)) {
			const target = snapshotFile(project, { kind, name });
			if (await writeIfChanged(target, await readFile(parts.itemFile({ kind, name })))) touched.push(target);
		}
		touched.push(...(await removeStrangers(dir, kind === "footprint" ? ".kicad_mod" : ".step", new Set(names(kind)))));
	}

	const tables = [
		{ file: paths.symTable, kind: "sym" as const, uri: `\${KIPRJMOD}/lib/${EISLER_LIB_NICKNAME}.kicad_sym` },
		{ file: paths.fpTable, kind: "fp" as const, uri: `\${KIPRJMOD}/lib/${EISLER_LIB_NICKNAME}.pretty` },
	];
	for (const table of tables) {
		const existing = existsSync(table.file) ? await readFile(table.file, "utf8") : undefined;
		const entry = { name: EISLER_LIB_NICKNAME, type: "KiCad", uri: table.uri, options: "", descr: "Eisler library items used by this design (snapshot; see lib/lock.json)" };
		if (await writeIfChanged(table.file, upsertLibTableEntry(existing, table.kind, entry, { file: table.file }))) touched.push(table.file);
	}

	const content = { parts: records.map((record) => ({ ipn: record.ipn, recordHash: recordHash(record) })), items: present };
	let lock = previous;
	if (!previous || stableStringify({ parts: previous.parts, items: previous.items }) !== stableStringify(content)) {
		lock = { schema: 1, libraryCommit: await parts.libraryHead(), syncedAt: parts.now().toISOString(), ...content };
		await writeJson(project.kicadLibLock, lock);
		touched.push(project.kicadLibLock);
	}
	if (!lock) throw new Error("unreachable: no lock");
	return { lock, changed: touched.map((file) => toProjectRelative(project, file)).sort(byText), missing };
}

// ── release ──

/**
 * After `release_build`: writes `release/<revision>/bom/bom.json` from the components KiCad lists for the
 * schematic and records one `released` usage entry per part number. Idempotent per revision.
 */
export async function recordRelease(parts: Parts, project: ProjectPaths, revision: string): Promise<{ bom: ProjectBom; recorded: number }> {
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(revision)) throw new Error(`"${revision}" is not a release revision name`);
	const releaseDir = join(project.release, revision);
	const manifest = await readJson<ReleaseManifest>(join(releaseDir, "manifest.json"));
	if (!manifest) throw new Error(`release ${revision} has no manifest (${toProjectRelative(project, join(releaseDir, "manifest.json"))}); run release_build first`);
	const populated = (await schematicComponents(parts.kicad, project)).filter((component) => !component.dnp);
	const unnumbered = populated.filter((component) => component.ipn === "").map((component) => component.ref);
	if (unnumbered.length > 0) throw new Error(`components without an ${PART_FIELDS.ipn} field cannot be released: ${unnumbered.join(", ")}`);
	const refsByIpn = new Map<string, string[]>();
	for (const component of populated) refsByIpn.set(component.ipn, [...(refsByIpn.get(component.ipn) ?? []), component.ref]);
	const concept = await readJson<ProjectBom>(join(project.concept, "bom.json"));
	const selection = [...refsByIpn].map(([ipn, refs]) => ({ ipn, quantity: refs.length, refs: refs.sort((a, b) => a.localeCompare(b, "en", { numeric: true })) }));
	const built = await buildBom(parts, selection, { project: project.slug, quantityBuilt: concept?.quantityBuilt ?? 1 });
	// A released BOM is a record of the release: a re-run keeps it (prices included) unless the parts themselves changed.
	const file = join(releaseDir, "bom", "bom.json");
	const partsOf = (candidate: ProjectBom): string => stableStringify(candidate.lines.map((line) => [line.ipn, line.quantity, line.refs ?? []]));
	const existing = await readJson<ProjectBom>(file);
	const bom = existing && partsOf(existing) === partsOf(built) ? existing : (await writeBomIfChanged(file, built)).bom;
	for (const line of bom.lines) {
		await parts.recordUsage({ ipn: line.ipn, project: project.slug, quantity: line.quantity, refs: line.refs ?? [], event: "released", release: revision, ...(manifest.commit ? { projectCommit: manifest.commit } : {}) });
	}
	return { bom, recorded: bom.lines.length };
}

// ── library service for the web UI ──

async function evidenceRecords(parts: Parts, item: LibraryItemRef): Promise<EvidenceRecord[]> {
	const dir = join(parts.library.verification, item.kind, item.name);
	let names: string[] = [];
	try {
		names = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const records: EvidenceRecord[] = [];
	for (const name of names) {
		const record = await readJson<EvidenceRecord>(join(dir, name));
		if (record) records.push(record);
	}
	return records;
}

/**
 * Library queries for the server. Status reports and attestations belong to verification and are passed in, so
 * this package does not depend on it.
 */
export function libraryService(parts: Parts, statusReport: (project: ProjectPaths) => Promise<StatusReport>, attest: LibraryService["attest"]): LibraryService {
	return {
		async listParts(query = {}) {
			const cls = query.class as PartRecord["class"] | undefined;
			const found = await parts.search({ ...(query.text ? { text: query.text } : {}), ...(cls ? { class: cls } : {}), limit: query.limit ?? 500 });
			return found.map((candidate) => ({ ...candidate.record, status: candidate.status, usageCount: candidate.usageCount }));
		},
		async getPart(ipn) {
			const part = await parts.get(ipn);
			if (!part) return undefined;
			const usage = (await parts.usage(ipn)).map((entry) => ({ project: entry.project, quantity: entry.quantity, at: entry.at }));
			return { part, items: (await parts.statusOf(ipn)).items, usage };
		},
		async getItem(item) {
			if (!existsSync(parts.itemFile(item))) return undefined;
			const status: LibraryItemStatus = await parts.itemStatus(item);
			const users = (await parts.list()).filter((record) => itemsOf(record).some((used) => used.kind === item.kind && used.name === item.name));
			return { status, evidence: await evidenceRecords(parts, item), usedBy: users.map((record) => record.ipn) };
		},
		attest: (input: Omit<AttestationRecord, "schema" | "id" | "type" | "contentHash" | "createdAt">) => attest(input),
		statusReport,
	};
}
