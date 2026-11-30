import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { PART_CLASSES, defineEislerTool } from "@eisler/contracts";
import type { AnyEislerTool, ArtifactRef, JsonSchema, JsonValue, LibraryItemRef, Offer, PartRecord, ProjectBom, SourceRef, ToolContext, ToolPackage, ToolResult } from "@eisler/contracts";
import { readJson, resolveInside, toProjectRelative, writeFileAtomic } from "@eisler/store";
import { genericIpn, genericRecordFields, isPartClass } from "./ipn.js";
import type { GenericSpec } from "./ipn.js";
import { MAX_OFFER_AGE_DAYS } from "./parts.js";
import type { PartCandidate, PartQuery, Parts } from "./parts.js";
import { buildBom, recordRelease, schematicUse, syncProjectLibrary, writeBomIfChanged } from "./project.js";
import type { BomSelection } from "./project.js";
import { MAX_PAGE_DPI, MAX_PAGE_IMAGE_SIDE, PAGE_IMAGE_LONG_SIDE } from "./text.js";
import type { PageRegion } from "./text.js";

const PAGE_TEXT_LIMIT = 8_000;
/** One datasheet page rarely has more text than this once blank runs are collapsed. */
const PAGE_VIEW_TEXT_LIMIT = 12_000;
const FIND_CONTEXT = 500;
const FIND_MATCHES = 6;
const DATASHEET_TEXT_LIMIT = 24_000;
const DEFAULT_DATASHEET_PAGES = 4;

const object = (properties: Record<string, unknown>, required: readonly string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const text = (description: string): JsonSchema => ({ type: "string", description });
const number = (description: string): JsonSchema => ({ type: "number", description });
const CLASS_SCHEMA: JsonSchema = { type: "string", enum: Object.keys(PART_CLASSES), description: `Part class: ${Object.entries(PART_CLASSES).map(([k, v]) => `${k} ${v}`).join("; ")}` };
const PARAMETERS_DESCRIPTION = "SI base units keyed by name: resistance (ohm), capacitance (F), inductance (H), tolerance (fraction: 0.01 = 1 %), voltageRating (V), currentRating (A), powerRating (W), package (text) …";

const libraryRef = (path: string): ArtifactRef => ({ path: `library:${path}` });
const asJson = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;

/** A refused or failed call is something the agent should read and react to, not a crash of the harness. */
async function reported(work: () => Promise<ToolResult>): Promise<ToolResult> {
	try {
		return await work();
	} catch (error) {
		return { text: error instanceof Error ? error.message : String(error), isError: true };
	}
}

function describeCandidate(candidate: PartCandidate): string {
	const record = candidate.record;
	const sources = record.sources.map((source) => `${source.manufacturer} ${source.mpn}`).join(", ") || "no source";
	return `- ${record.ipn} — ${record.description} [${sources}] status ${candidate.status}, score ${candidate.score}\n    ${candidate.why.join("; ")}`;
}

async function describeRecord(parts: Parts, record: PartRecord): Promise<{ text: string; data: JsonValue }> {
	const status = await parts.statusOf(record.ipn);
	const usage = await parts.usage(record.ipn);
	const lines = [`${record.ipn} — ${record.description} (value ${record.value}, lifecycle ${record.lifecycle}, ${record.generic ? "generic" : "specific"})`];
	lines.push(`symbol ${record.symbol}, footprint ${record.footprint}${record.model3d ? `, model ${record.model3d}` : ""}; lowest item status: ${status.lowest}`);
	for (const item of status.items) lines.push(`  ${item.kind} ${item.name}: ${item.status}${item.contentHash === "" ? " (not in the library yet)" : ""}`);
	lines.push(`parameters: ${JSON.stringify(record.parameters)}`);
	if (record.creationNote) lines.push(`creation note: ${record.creationNote}`);
	const offers: JsonValue[] = [];
	for (const source of record.sources) {
		const datasheet = await parts.verifyDatasheet(source.datasheet);
		lines.push(`source ${source.manufacturer} ${source.mpn}${source.preferred ? " (preferred)" : ""}: datasheet ${datasheet.length === 0 ? source.datasheet?.document : `PROBLEM — ${datasheet.join("; ")}`}`);
		for (const offer of source.offers ?? []) {
			const verdict = await parts.verifyOffer(offer, source);
			const state = !verdict.ok ? `INVALID — ${verdict.problems.join("; ")}` : verdict.ageDays > MAX_OFFER_AGE_DAYS ? `STALE (${verdict.ageDays} days old; fetch again)` : `verified, ${verdict.ageDays} days old`;
			lines.push(`  offer ${offer.distributor}: ${offer.unitPrice} ${offer.currency} at ${offer.quantity}${offer.stock === undefined ? "" : `, stock ${offer.stock}`}, evidence ${offer.evidence} — ${state}`);
			offers.push({ mpn: source.mpn, distributor: offer.distributor, evidence: offer.evidence, ok: verdict.ok, problems: verdict.problems, ageDays: Number.isFinite(verdict.ageDays) ? verdict.ageDays : null });
		}
	}
	lines.push(usage.length === 0 ? "usage: never used" : `usage: ${usage.map((entry) => `${entry.event} in ${entry.project}${entry.release ? ` (release ${entry.release})` : ""} ×${entry.quantity} on ${entry.at.slice(0, 10)}`).join("; ")}`);
	return { text: lines.join("\n"), data: asJson({ record, status, usage, offers }) };
}

/**
 * The part of a stored page an agent gets to see: around the occurrences of `find`, or from `offset`, or the
 * start. Real product pages open with thousands of characters of menus, so the start alone rarely shows a price.
 */
function pageExcerpt(pageText: string, view: { find?: string; offset?: number }, more: string): string {
	if (view.find !== undefined && view.find.trim() !== "") {
		const needle = view.find.trim().toLowerCase();
		const haystack = pageText.toLowerCase();
		const hits: number[] = [];
		for (let at = haystack.indexOf(needle); at !== -1 && hits.length < FIND_MATCHES; at = haystack.indexOf(needle, at + needle.length + FIND_CONTEXT)) hits.push(at);
		if (hits.length === 0) return `"${view.find}" does not occur in the ${pageText.length} characters of page text. ${more}`;
		const passages = hits.map((at) => {
			const from = Math.max(0, at - FIND_CONTEXT);
			return `--- at character ${from} ---\n${pageText.slice(from, at + needle.length + FIND_CONTEXT)}`;
		});
		return `${passages.join("\n")}\n… ${hits.length} passage(s) around "${view.find}" of ${pageText.length} characters. ${more}`;
	}
	const offset = Math.max(0, Math.trunc(view.offset ?? 0));
	const shown = pageText.slice(offset, offset + PAGE_TEXT_LIMIT);
	const end = offset + shown.length;
	if (offset === 0 && end >= pageText.length) return pageText;
	return `${shown}\n… characters ${offset}–${end} of ${pageText.length}. ${more}`;
}

interface CreateArgs {
	generic?: { class: "RES" | "CAP"; package: string; resistanceOhm?: number; capacitanceF?: number; tolerancePct?: number; powerW?: number; tcrPpm?: number; voltageV?: number; dielectric?: string };
	class?: string;
	description?: string;
	value?: string;
	parameters?: Record<string, JsonValue>;
	symbol?: string;
	footprint?: string;
	model3d?: string;
	manufacturer?: string;
	mpn?: string;
	creationNote?: string;
}

function genericSpecOf(input: NonNullable<CreateArgs["generic"]>): GenericSpec {
	if (input.class === "RES") {
		if (input.resistanceOhm === undefined) throw new Error("a generic resistor needs resistanceOhm");
		return { class: "RES", package: input.package, resistanceOhm: input.resistanceOhm, ...(input.tolerancePct === undefined ? {} : { tolerancePct: input.tolerancePct }), ...(input.powerW === undefined ? {} : { powerW: input.powerW }), ...(input.tcrPpm === undefined ? {} : { tcrPpm: input.tcrPpm }) };
	}
	if (input.class === "CAP") {
		if (input.capacitanceF === undefined || input.tolerancePct === undefined || input.voltageV === undefined || input.dielectric === undefined) throw new Error("a generic capacitor needs capacitanceF, tolerancePct, voltageV and dielectric");
		return { class: "CAP", package: input.package, capacitanceF: input.capacitanceF, tolerancePct: input.tolerancePct, voltageV: input.voltageV, dielectric: input.dielectric };
	}
	throw new Error("generic parts are RES or CAP; every other class is a specific part");
}

async function sourceFor(parts: Parts, manufacturer: string | undefined, mpn: string | undefined): Promise<PartRecord["sources"]> {
	if (!manufacturer && !mpn) return [];
	if (!manufacturer || !mpn) throw new Error("give manufacturer and mpn together");
	const datasheet = await parts.findDatasheet(manufacturer, mpn);
	return [{ manufacturer, mpn, ...(datasheet ? { datasheet } : {}) }];
}

async function createPart(parts: Parts, args: CreateArgs, context: ToolContext): Promise<ToolResult> {
	const changedBy = (record: PartRecord): ArtifactRef[] => [libraryRef(`parts/${record.class}/${record.ipn}.json`)];
	if (args.generic) {
		const spec = genericSpecOf(args.generic);
		const ipn = genericIpn(spec);
		const existing = await parts.get(ipn);
		if (existing) return { text: `Reusing the existing part ${ipn} (generic part numbers are computed from the specification; no new part was created).\n${(await describeRecord(parts, existing)).text}`, data: asJson({ record: existing, created: false }) };
		if (!args.symbol || !args.footprint) throw new Error(`${ipn} does not exist yet; creating it needs symbol and footprint (library item names; they may be created afterwards)`);
		const fields = genericRecordFields(spec);
		const input = { ipn, class: spec.class, generic: true, ...fields, symbol: args.symbol, footprint: args.footprint, ...(args.model3d ? { model3d: args.model3d } : {}), sources: await sourceFor(parts, args.manufacturer, args.mpn), lifecycle: "active" as const };
		const { record } = await parts.save(input, context.caller, { project: context.project.slug });
		return { text: `Created generic part ${record.ipn}: ${record.description}. Add at least one source with a datasheet and an offer.`, data: asJson({ record, created: true }), changed: changedBy(record) };
	}

	const cls = args.class ?? "";
	if (!isPartClass(cls)) throw new Error(`class must be one of ${Object.keys(PART_CLASSES).join(", ")}`);
	if (cls === "RES" || cls === "CAP") {
		if (!args.creationNote) throw new Error(`chip resistors and capacitors are generic parts: pass "generic" so the part number is computed. A specific ${cls} (e.g. a shunt or a polymer capacitor) needs a creationNote saying why it is not generic.`);
	}
	if (!args.description || !args.value || !args.symbol || !args.footprint || !args.manufacturer || !args.mpn) throw new Error("a specific part needs description, value, symbol, footprint, manufacturer and mpn");
	const parameters = args.parameters ?? {};
	const sources = await sourceFor(parts, args.manufacturer, args.mpn);
	const alternatives = await parts.alternatives({ ipn: "", class: cls, parameters, sources });
	const same = alternatives.find((candidate) => candidate.record.class === cls && candidate.record.sources.some((source) => source.mpn.toLowerCase() === (args.mpn ?? "").toLowerCase()));
	if (same) return { text: `Reusing the existing part ${same.record.ipn}, which already is ${args.mpn} (no new part was created).\n${(await describeRecord(parts, same.record)).text}`, data: asJson({ record: same.record, created: false }) };
	if (alternatives.length > 0 && !args.creationNote) {
		return {
			text: `Refused: the library already has ${alternatives.length} part(s) that fit this request. Use one of them, or call again with creationNote explaining why none is suitable.\n${alternatives.map(describeCandidate).join("\n")}`,
			data: asJson({ created: false, alternatives: alternatives.map((candidate) => candidate.record.ipn) }),
			isError: true,
		};
	}
	const ipn = await parts.nextIpn(cls);
	const input = { ipn, class: cls, generic: false, description: args.description, value: args.value, parameters, symbol: args.symbol, footprint: args.footprint, ...(args.model3d ? { model3d: args.model3d } : {}), sources, ...(args.creationNote ? { creationNote: args.creationNote } : {}), lifecycle: "active" as const };
	const { record } = await parts.save(input, context.caller, { project: context.project.slug });
	return { text: `Created part ${record.ipn}: ${record.description} (${args.manufacturer} ${args.mpn}). Next: datasheet_add, then source_fetch + parts_add_offer.`, data: asJson({ record, created: true }), changed: changedBy(record) };
}

async function buildProjectBom(parts: Parts, args: { lines: BomSelection[]; quantityBuilt: number }, context: ToolContext): Promise<ToolResult> {
	const project = context.project;
	const file = join(project.concept, "bom.json");
	const previous = await readJson<ProjectBom>(file);
	const built = await buildBom(parts, args.lines, { project: project.slug, quantityBuilt: args.quantityBuilt });
	const { bom, changed } = await writeBomIfChanged(file, built);
	for (const line of bom.lines) await parts.recordUsage({ ipn: line.ipn, project: project.slug, quantity: line.quantity, refs: line.refs ?? [], event: "selected" });
	const kept = new Set(bom.lines.map((line) => line.ipn));
	for (const line of previous?.lines ?? []) if (!kept.has(line.ipn)) await parts.recordUsage({ ipn: line.ipn, project: project.slug, quantity: line.quantity, refs: line.refs ?? [], event: "removed" });
	const unpriced = bom.lines.filter((line) => line.unitPrice === undefined).map((line) => line.ipn);
	const lines = bom.lines.map((line) => `- ${line.quantity} × ${line.ipn} ${line.manufacturer} ${line.mpn}: ${line.unitPrice === undefined ? "NO VERIFIED OFFER" : `${line.unitPrice} ${line.currency} (${line.distributor}, evidence ${line.offerEvidence})`}, status ${line.status}${line.isNewPart ? ", new part" : ""}`);
	const total = bom.totals.unitCost === undefined ? "unit cost unknown" : `unit cost ${bom.totals.unitCost} ${bom.totals.currency}`;
	const note = unpriced.length > 0 ? `\n${unpriced.length} line(s) have no verified offer (${unpriced.join(", ")}); parts.bom will fail until each has one (source_fetch, then parts_add_offer).` : "";
	const path = toProjectRelative(project, file);
	return { text: `Wrote ${path}: ${bom.totals.lineCount} line(s), ${total} for ${bom.quantityBuilt} board(s); ${bom.totals.reusedParts} reused, ${bom.totals.newParts} new.\n${lines.join("\n")}${note}`, data: asJson(bom), ...(changed ? { changed: [{ path }] } : {}) };
}

async function syncLibrary(parts: Parts, args: { ipns?: string[]; extraSymbols?: string[]; extraFootprints?: string[] }, context: ToolContext): Promise<ToolResult> {
	const project = context.project;
	let ipns = args.ipns;
	if (ipns === undefined) {
		const bom = await readJson<ProjectBom>(join(project.concept, "bom.json"));
		ipns = [...new Set([...(bom?.lines ?? []).map((line) => line.ipn), ...(await schematicUse(project)).ipns])];
		if (ipns.length === 0 && !args.extraSymbols?.length && !args.extraFootprints?.length) throw new Error("nothing to sync: concept/bom.json has no lines and the schematic places no parts; pass ipns, extraSymbols or extraFootprints");
	}
	const extraItems: LibraryItemRef[] = [
		...(args.extraSymbols ?? []).map((name): LibraryItemRef => ({ kind: "symbol", name })),
		...(args.extraFootprints ?? []).map((name): LibraryItemRef => ({ kind: "footprint", name })),
	];
	const { lock, changed, missing } = await syncProjectLibrary(parts, project, { ipns, extraItems });
	const lines = [`Project library snapshot: ${lock.parts.length} part(s), ${lock.items.length} item(s) in kicad/lib/ (library commit ${lock.libraryCommit?.slice(0, 10) ?? "none"}).`];
	lines.push(changed.length === 0 ? "Nothing changed." : `Changed: ${changed.join(", ")}`);
	if (missing.length > 0) lines.push(`NOT in the library yet (create them, then run library_sync again; parts.library-sync fails until then): ${missing.map((item) => `${item.kind} ${item.name}`).join(", ")}`);
	lines.push("Place symbols as lib_id eisler:<Symbol>; footprints are eisler:<Footprint>.");
	return { text: lines.join("\n"), data: asJson({ lock, changed, missing }), changed: changed.map((path) => ({ path })), isError: missing.length > 0 };
}

interface PageArgs {
	document: string;
	page: number;
	crop?: PageRegion;
	dpi?: number;
	image?: boolean;
	color?: boolean;
}

/** Page text as the agent sees it: line ends trimmed, runs of blank lines collapsed, cut at `PAGE_VIEW_TEXT_LIMIT`. */
function pageViewText(raw: string): string {
	const text = raw.split("\n").map((line) => line.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
	return text.length > PAGE_VIEW_TEXT_LIMIT ? `${text.slice(0, PAGE_VIEW_TEXT_LIMIT)}\n… truncated at ${PAGE_VIEW_TEXT_LIMIT} characters; crop a region, or read the page with datasheet_read` : text;
}

const fraction = (value: number): string => String(Math.round(value * 1000) / 1000);

/** `datasheet_page`: the page's (or region's) text, and unless `image: false` an image within the pixel budget. */
async function datasheetPage(parts: Parts, args: PageArgs, context: ToolContext): Promise<ToolResult> {
	const ref = datasheetRef(args.document);
	const crop = args.crop;
	const where = crop ? `page ${args.page}, region x ${fraction(crop.x)}–${fraction(crop.x + crop.width)}, y ${fraction(crop.y)}–${fraction(crop.y + crop.height)}` : `page ${args.page}`;
	const [found] = await parts.datasheetText(ref, { from: args.page, to: args.page }, crop);
	if (found === undefined) return { text: `${args.document} has no page ${args.page}.`, isError: true };
	const pageText = pageViewText(found.text);
	const textPart = pageText === "" ? `(no text in ${where}: ${crop ? "the region holds only graphics" : "a scanned page, read the image"})` : `--- text of ${where} ---\n${pageText}`;
	const data = { document: args.document, page: args.page, ...(crop ? { crop } : {}), textLength: pageText.length };
	if (args.image === false) return { text: `${args.document}, ${where}: text only.\n${textPart}`, data: asJson(data) };

	const variant = createHash("sha256").update(JSON.stringify([args.document, args.page, crop ?? null, args.dpi ?? null, args.color === true])).digest("hex").slice(0, 12);
	const out = join(resolve(context.project.renders), `datasheet-${variant}.png`);
	const image = await parts.datasheetPageImage(ref, args.page, out, { ...(crop ? { crop } : {}), ...(args.dpi === undefined ? {} : { dpi: args.dpi }), ...(args.color === true ? { color: true } : {}) });
	const hint = crop || args.dpi !== undefined ? "" : " For a drawing's small dimensions, crop to the drawing.";
	const head = `${args.document}, ${where}: image ${image.width} × ${image.height} px at ${image.dpi} dpi, ${args.color === true ? "colour" : "grayscale"}, ${Math.round(image.bytes / 1024)} KB.${image.note ? ` ${image.note}` : ""}${hint}`;
	return { text: `${head}\n${textPart}`, images: [{ path: image.file, mimeType: "image/png" }], data: asJson({ ...data, file: image.file, width: image.width, height: image.height, dpi: image.dpi, bytes: image.bytes }) };
}

/** The agent tools for selecting and creating parts, bound to one parts database. */
export function createToolPackage(parts: Parts): ToolPackage {
	// Claim-or-reuse: part creation is one decision at a time (several features may select the same part at once),
	// so a second request for the same part finds the record the first one created.
	let claims: Promise<unknown> = Promise.resolve();
	const claim = <T>(work: () => Promise<T>): Promise<T> => {
		const next = claims.then(work, work);
		claims = next.catch(() => undefined);
		return next;
	};
	const tools: AnyEislerTool[] = [
		defineEislerTool<PartQuery>({
			name: "parts_search",
			description: "Searches the parts library. Results are ranked: parametric fit, then release status, then how often and how recently the part was used. Always search before creating a part.",
			effect: "read",
			parameters: object({
				text: text("Words matched against part number, description, value, manufacturer and MPN."),
				class: CLASS_SCHEMA,
				package: text("Package code, e.g. 0603."),
				parameters: { type: "object", description: `Required parameters. ${PARAMETERS_DESCRIPTION}. A number must be met (a tighter tolerance or higher rating also fits); {min,max} is a range.`, additionalProperties: true },
				limit: number("Maximum results (default 20)."),
			}),
			execute: (args) =>
				reported(async () => {
					const found = await parts.search(args);
					return { text: found.length === 0 ? "No part in the library fits." : `${found.length} candidate(s), best first:\n${found.map(describeCandidate).join("\n")}`, data: asJson(found) };
				}),
		}),
		defineEislerTool<{ ipn: string }>({
			name: "parts_get",
			description: "One part record with the release status of its symbol, footprint and model, its usage history, and whether each recorded offer still verifies against its stored evidence.",
			effect: "read",
			parameters: object({ ipn: text("Internal part number.") }, ["ipn"]),
			execute: (args) =>
				reported(async () => {
					const record = await parts.get(args.ipn);
					return record ? describeRecord(parts, record) : { text: `No part record ${args.ipn}.`, isError: true };
				}),
		}),
		defineEislerTool<CreateArgs>({
			name: "parts_create",
			description:
				"Creates a part record. Chip resistors and capacitors: pass `generic` — the part number is computed, and an existing record is returned instead of a duplicate. Everything else: pass class, description, value, parameters, symbol, footprint, manufacturer and mpn; if the library already has a fitting part the call is refused unless creationNote says why that part is unsuitable. Symbol and footprint are library item names and may be created afterwards.",
			effect: "write",
			parameters: object({
				generic: object(
					{
						class: { type: "string", enum: ["RES", "CAP"] },
						package: text("Imperial chip code: 0402, 0603 …"),
						resistanceOhm: number("Resistors: resistance in ohm (three significant digits at most); 0 for a jumper."),
						capacitanceF: number("Capacitors: capacitance in farad (three significant digits at most; below 1 pF in steps of 0.01 pF, at least 0.1 pF)."),
						tolerancePct: number("Tolerance in percent: 0.1, 0.25, 0.5, 1, 2, 5, 10 or 20. Required, except for a 0 ohm jumper (it has none)."),
						powerW: number("Resistors: rated power in W, only when it differs from the package standard."),
						tcrPpm: number("Resistors: temperature coefficient in ppm/K, only when not 100."),
						voltageV: number("Capacitors: rated voltage in V."),
						dielectric: text("Capacitors: C0G, X7R, X5R …"),
					},
					["class", "package"],
				),
				class: CLASS_SCHEMA,
				description: text("One line: what the part is."),
				value: text("Schematic value text, e.g. TPS25750D."),
				parameters: { type: "object", description: PARAMETERS_DESCRIPTION, additionalProperties: true },
				symbol: text("Library symbol name."),
				footprint: text("Library footprint name."),
				model3d: text("Library 3D model name."),
				manufacturer: text("Manufacturer of the first source."),
				mpn: text("Manufacturer part number of the first source."),
				creationNote: text("Why no existing part is suitable. Stored on the record and shown to reviewers."),
			}),
			execute: (args, context) => reported(() => claim(() => createPart(parts, args, context))),
		}),
		defineEislerTool<{ ipn: string; manufacturer: string; mpn: string; preferred?: boolean }>({
			name: "parts_add_source",
			description: "Adds an interchangeable manufacturer + MPN to a part (generic parts usually list several). A datasheet already stored for that MPN is attached.",
			effect: "write",
			parameters: object({ ipn: text("Internal part number."), manufacturer: text("Manufacturer."), mpn: text("Manufacturer part number."), preferred: { type: "boolean", description: "Prefer this source in the BOM." } }, ["ipn", "manufacturer", "mpn"]),
			execute: (args, context) =>
				reported(async () => {
					const record = await parts.get(args.ipn);
					if (!record) return { text: `No part record ${args.ipn}.`, isError: true };
					const datasheet = await parts.findDatasheet(args.manufacturer, args.mpn);
					const existing = record.sources.find((source) => source.mpn === args.mpn);
					const added = { ...existing, manufacturer: args.manufacturer, mpn: args.mpn, ...(args.preferred === undefined ? {} : { preferred: args.preferred }), ...(datasheet ? { datasheet } : {}) };
					const sources = existing ? record.sources.map((source) => (source === existing ? added : source)) : [...record.sources, added];
					const saved = await parts.save({ ...record, sources }, context.caller, { project: context.project.slug, summary: `source ${args.manufacturer} ${args.mpn}` });
					const state = saved.changed ? "added" : "was already listed";
					return { text: `${args.ipn}: source ${args.manufacturer} ${args.mpn} ${state}${datasheet ? `, datasheet ${datasheet.document}` : "; no datasheet stored yet (datasheet_add)"}.`, data: asJson(saved.record), ...(saved.changed ? { changed: [libraryRef(`parts/${record.class}/${record.ipn}.json`)] } : {}) };
				}),
		}),
		defineEislerTool<{ url: string; find?: string }>({
			name: "source_fetch",
			description:
				"Retrieves a web page or document by URL (http/https) and stores it in the library as evidence with its URL, time and hash. Returns the evidence id and the page text. This is the only way to learn a price, stock level or datasheet content: nothing may come from memory. There is no search — supply a URL you know or can construct (manufacturer or distributor product page). A blocked or missing page is reported as such; do not work around it by inventing numbers. Long pages are shown from the start only; pass `find` (the MPN, \"stock\", a currency sign) to see the passages around it, or read more of the stored page with source_text.",
			effect: "write",
			parameters: object({ url: text("http: or https: URL."), find: text("Show the passages around this text instead of the start of the page.") }, ["url"]),
			execute: (args, context) =>
				reported(async () => {
					context.progress(`fetching ${args.url}`);
					const evidence = await parts.fetchEvidence(args.url, { signal: context.signal, by: context.caller });
					const changed = [libraryRef(`evidence/${evidence.id}.json`), libraryRef(evidence.snapshot)];
					const head = `Evidence ${evidence.id}: HTTP ${evidence.httpStatus}, ${evidence.contentType}, stored at library ${evidence.snapshot} (sha256 ${evidence.sha256.slice(0, 12)}…), retrieved ${evidence.retrievedAt}.`;
					if (evidence.httpStatus < 200 || evidence.httpStatus > 299) {
						return { text: `${head}\nThe server did not return the page (HTTP ${evidence.httpStatus}). This is evidence of a refused request, not of a price: it cannot back an offer or a datasheet.`, data: asJson(evidence), changed, isError: true };
					}
					let pageText: string;
					try {
						pageText = await parts.evidenceText(evidence.id);
					} catch (error) {
						return { text: `${head}\nNo text could be extracted: ${error instanceof Error ? error.message : String(error)}`, data: asJson(evidence), changed };
					}
					const full = join(resolve(parts.library.root), ".cache", "evidence-text", `${evidence.id}.txt`);
					await writeFileAtomic(full, pageText);
					const shown = pageExcerpt(pageText, args.find === undefined ? {} : { find: args.find }, `Read other parts with source_text { evidence: "${evidence.id}", find | offset }; full text in ${full}.`);
					return { text: `${head}\nQuote from this text when recording an offer (parts_add_offer evidence "${evidence.id}").\n--- page text ---\n${shown}`, data: asJson({ ...evidence, textFile: full, textLength: pageText.length }), changed };
				}),
		}),
		defineEislerTool<{ evidence: string; find?: string; offset?: number }>({
			name: "source_text",
			description: `Text of a page already stored by source_fetch, without fetching it again: the passages around \`find\`, or ${PAGE_TEXT_LIMIT} characters from \`offset\`. Use it to locate the price table and stock line of a long page before quoting them.`,
			effect: "read",
			parameters: object({ evidence: text("Evidence id from source_fetch (E-…)."), find: text('Text to look for (case-insensitive), e.g. the MPN or "stock".'), offset: number("First character to show (default 0).") }, ["evidence"]),
			execute: (args) =>
				reported(async () => {
					const pageText = await parts.evidenceText(args.evidence);
					const view = { ...(args.find === undefined ? {} : { find: args.find }), ...(args.offset === undefined ? {} : { offset: args.offset }) };
					return { text: pageExcerpt(pageText, view, "Call source_text again with another find or offset."), data: asJson({ evidence: args.evidence, textLength: pageText.length }) };
				}),
		}),
		defineEislerTool<Omit<Offer, "seenAt"> & { ipn: string; mpn: string }>({
			name: "parts_add_offer",
			description:
				"Records a price (and stock) for one source of a part. Refused unless `evidence` names a page stored by source_fetch that was answered with HTTP 2xx, is unaltered, names the MPN, and contains `quote` — text copied from that page that shows the unit price and, when you give `stock`, the stock figure as well (passages that are apart on the page may be joined with \" … \"). Give `stock` whenever the page shows it: parts.bom compares it with the build quantity. A new offer replaces that distributor's offers older than 30 days. The time of the offer is the time the page was fetched.",
			effect: "write",
			parameters: object(
				{
					ipn: text("Internal part number."),
					mpn: text("Manufacturer part number of the source the offer is for."),
					distributor: text("Who sells at this price."),
					sku: text("Distributor order code."),
					unitPrice: number("Price per piece at `quantity`."),
					currency: text("ISO 4217 code: USD, EUR …"),
					quantity: number("Price break the unit price applies to (1 for single pieces)."),
					stock: number("Pieces in stock, if the page shows it; the quote must then show this number."),
					evidence: text("Evidence id from source_fetch (E-…)."),
					quote: text("Text copied from the stored page showing the price (and the stock)."),
				},
				["ipn", "mpn", "distributor", "unitPrice", "currency", "quantity", "evidence", "quote"],
			),
			execute: ({ ipn, mpn, ...offer }, context) =>
				reported(async () => {
					const record = await parts.addOffer(ipn, mpn, offer, context.caller);
					return { text: `Offer recorded on ${ipn} (${mpn}): ${offer.unitPrice} ${offer.currency} at ${offer.quantity} from ${offer.distributor}, evidence ${offer.evidence}.`, data: asJson(record), changed: [libraryRef(`parts/${record.class}/${record.ipn}.json`)] };
				}),
		}),
		defineEislerTool<{ manufacturer: string; mpn: string; url?: string; file?: string }>({
			name: "datasheet_add",
			description: "Stores the datasheet of a manufacturer part in the library: downloaded from `url` (must be the PDF itself; the download is kept as evidence) or copied from `file`, a PDF in the project the owner supplied. Every part source with that MPN is pointed at it.",
			effect: "write",
			parameters: object({ manufacturer: text("Manufacturer."), mpn: text("Manufacturer part number."), url: text("Direct URL of the PDF."), file: text("Project-relative path of a PDF.") }, ["manufacturer", "mpn"]),
			execute: (args, context) =>
				reported(async () => {
					const file = args.file === undefined ? undefined : resolveInside(context.project.root, args.file);
					const ref = await parts.addDatasheet({ manufacturer: args.manufacturer, mpn: args.mpn, ...(args.url === undefined ? {} : { url: args.url }), ...(file === undefined ? {} : { file }) }, context.caller);
					return { text: `Datasheet of ${args.manufacturer} ${args.mpn} stored at library ${ref.document} (sha256 ${ref.sha256?.slice(0, 12)}…). Read it with datasheet_read / datasheet_page.`, data: asJson(ref), changed: [libraryRef(ref.document)] };
				}),
		}),
		defineEislerTool<{ document: string; from?: number; to?: number }>({
			name: "datasheet_read",
			description: `Text of datasheet pages (layout preserved). Default: the first ${DEFAULT_DATASHEET_PAGES} pages; ask for the pages you need.`,
			effect: "read",
			parameters: object({ document: text("Library path of the datasheet, e.g. datasheets/Yageo/RC0603FR-0710KL.pdf."), from: number("First page (from 1)."), to: number("Last page.") }, ["document"]),
			execute: (args) =>
				reported(async () => {
					const from = args.from ?? 1;
					const pages = await parts.datasheetText(datasheetRef(args.document), { from, to: args.to ?? from + DEFAULT_DATASHEET_PAGES - 1 });
					if (pages.length === 0) return { text: `${args.document} has no page ${from}.`, isError: true };
					const joined = pages.map((page) => `--- page ${page.page} ---\n${page.text}`).join("\n");
					const shown = joined.length > DATASHEET_TEXT_LIMIT ? `${joined.slice(0, DATASHEET_TEXT_LIMIT)}\n… truncated at ${DATASHEET_TEXT_LIMIT} characters; ask for fewer pages` : joined;
					return { text: shown, data: asJson({ document: args.document, pages: pages.map((page) => page.page) }) };
				}),
		}),
		defineEislerTool<PageArgs>({
			name: "datasheet_page",
			description: `One datasheet page: its text (layout preserved) and an image of it, ${PAGE_IMAGE_LONG_SIDE} px on its long side — enough for pin tables and most drawings. For the small dimensions of a package drawing or land pattern pass \`crop\`, the region as fractions of the page from its top-left corner: the region gets the same pixel budget, so a quarter of the page shows twice the detail. \`dpi\` (up to ${MAX_PAGE_DPI}) sets the resolution instead. \`image: false\` returns the text alone; use it whenever text answers the question. Images are grayscale unless \`color: true\`.`,
			effect: "read",
			parameters: object(
				{
					document: text("Library path of the datasheet."),
					page: number("Page number (from 1)."),
					crop: {
						...object({ x: number("Left edge, as a fraction of the page width (0–1)."), y: number("Top edge, as a fraction of the page height (0–1)."), width: number("Fraction of the page width."), height: number("Fraction of the page height.") }, ["x", "y", "width", "height"]),
						description: "Only this region of the page, e.g. { x: 0, y: 0.5, width: 0.5, height: 0.5 } for the lower-left quarter. The text is then the region's text.",
					},
					dpi: number(`Resolution in dots per inch (50–${MAX_PAGE_DPI}) instead of the ${PAGE_IMAGE_LONG_SIDE} px fit; an image is at most ${MAX_PAGE_IMAGE_SIDE} px on its long side, so crop for more.`),
					image: { type: "boolean", description: "false: the text only, no image (default true)." },
					color: { type: "boolean", description: "true: a colour image, about twice the bytes (default grayscale). Only for a page that codes meaning in colour." },
				},
				["document", "page"],
			),
			execute: (args, context) => reported(() => datasheetPage(parts, args, context)),
		}),
		defineEislerTool<{ lines: BomSelection[]; quantityBuilt: number }>({
			name: "bom_build",
			description: "Builds concept/bom.json from part numbers and per-board quantities. Prices and stock are taken only from offers that verify against stored evidence; a line without one has no price and fails parts.bom. Records the selection in the usage history.",
			effect: "write",
			parameters: object(
				{
					lines: { type: "array", items: object({ ipn: text("Internal part number."), quantity: number("Pieces per board."), refs: { type: "array", items: { type: "string" } }, note: text("Free note for the line.") }, ["ipn", "quantity"]) },
					quantityBuilt: number("Number of boards the prices are for."),
				},
				["lines", "quantityBuilt"],
			),
			execute: (args, context) => reported(() => buildProjectBom(parts, args, context)),
		}),
		defineEislerTool<{ ipns?: string[]; extraSymbols?: string[] }>({
			name: "library_sync",
			description:
				"Copies the library items the design uses into the project (kicad/lib/: eisler.kicad_sym, eisler.pretty/, 3d/ — with the 3D models the footprints reference), registers them in the project library tables and writes lock.json. Default parts: those of concept/bom.json plus any already placed in the schematic. `extraSymbols` names symbols that belong to no part (power symbols GND, +5V, PWR_FLAG; non-BOM symbols such as a mounting hole) and `extraFootprints` the footprints of such non-BOM symbols (the mounting hole's footprint); name them in every call until they are placed in the schematic — an extra item that is neither named nor placed is removed from the snapshot. Run it again after any library item changes.",
			effect: "write",
			parameters: object({ ipns: { type: "array", items: { type: "string" }, description: "Part numbers to snapshot." }, extraSymbols: { type: "array", items: { type: "string" }, description: "Library symbol names without a part." }, extraFootprints: { type: "array", items: { type: "string" }, description: "Library footprint names without a part (footprints of non-BOM symbols: mounting holes, fiducials)." } }),
			execute: (args, context) => reported(() => syncLibrary(parts, args, context)),
		}),
		defineEislerTool<{ revision: string }>({
			name: "parts_record_release",
			description: "After release_build: writes release/<revision>/bom/bom.json from the schematic and records the release in each part's usage history. Idempotent per revision: usage is recorded once per part and revision and a re-run does not alter it, and the BOM is rewritten only when the schematic's parts changed. A design that changed after its release is released as a new revision.",
			effect: "write",
			parameters: object({ revision: text("Release revision, as given to release_build.") }, ["revision"]),
			execute: (args, context) =>
				reported(async () => {
					const { bom, recorded } = await recordRelease(parts, context.project, args.revision);
					const path = toProjectRelative(context.project, join(context.project.release, args.revision, "bom", "bom.json"));
					const total = bom.totals.unitCost === undefined ? "unit cost unknown (a line has no verified offer)" : `unit cost ${bom.totals.unitCost} ${bom.totals.currency}`;
					return { text: `Release ${args.revision}: ${path} written with ${bom.lines.length} line(s), ${total}; ${recorded} part(s) recorded as released.`, data: asJson(bom), changed: [{ path }] };
				}),
		}),
		defineEislerTool<{ subject?: string; limit?: number }>({
			name: "library_changelog",
			description: "Recent library changes (newest last): who changed what, when, in which commit.",
			effect: "read",
			parameters: object({ subject: text("Only changes of this subject: a part number, or a path such as evidence/E-…"), limit: number("How many (default 30).") }),
			execute: (args) =>
				reported(async () => {
					const changes = await parts.changelog({ ...(args.subject === undefined ? {} : { subject: args.subject }), limit: args.limit ?? 30 });
					const lines = changes.map((change) => `- ${change.at} ${change.commit?.slice(0, 10) ?? "uncommitted"} ${change.action} ${change.subject}: ${change.summary} (${change.by.role}${change.by.model ? ` ${change.by.model}` : ""}${change.project ? `, project ${change.project}` : ""})`);
					return { text: lines.length === 0 ? "No changes recorded." : lines.join("\n"), data: asJson(changes) };
				}),
		}),
	];
	return { name: "parts", tools };
}

function datasheetRef(document: string): SourceRef {
	if (!document.startsWith("datasheets/") || !document.endsWith(".pdf")) throw new Error(`"${document}" is not a library datasheet path (datasheets/<manufacturer>/<mpn>.pdf); see the part's source in parts_get`);
	return { document };
}
