import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { LibraryItemRef, PartRecord, SourceRef } from "@eisler/contracts";
import { footprintClasses, footprintFacts, lintFootprint, lintSymbol, modelFacts, pinPadAgreement, readFootprint, readSymbolFile, stepBoundingBox, symbolClasses, symbolFacts } from "@eisler/kicad-lib";
import type { FootprintModel, ItemFacts, LintIssue, SymbolModel } from "@eisler/kicad-lib";
import { checklist } from "@eisler/knowledge";
import type { ChecklistItem, ItemClass } from "@eisler/knowledge";
import { footprintModels } from "@eisler/parts";
import type { Parts } from "@eisler/parts";
import { sha256File } from "@eisler/store";
import { itemKey } from "./records.js";

/** How far a 3D model may reach beyond the footprint's body and pads, and fall short of the body, in millimetres. */
export const MODEL_FIT_TOLERANCE_MM = 0.2;

/** One deterministic comparison of an item with an item it must agree with. */
export interface Pairing {
	/** The other item: a footprint for a symbol, a symbol or model for a footprint, a footprint for a model. */
	with: LibraryItemRef;
	/** Part numbers that put the two items together; empty when they are paired by name only (footprint and model). */
	parts: string[];
	/** Symbol pins with no pad of that number (symbol ↔ footprint only). */
	missingPads: string[];
	/** Numbered copper pads no symbol pin uses (symbol ↔ footprint only; allowed, shown for the verifier). */
	unusedPads: string[];
	/** What does not agree. Empty = the pair agrees as far as it can be computed. */
	problems: string[];
}

/** Everything that can be computed about an item without a model and without KiCad. */
export interface Assessment {
	item: LibraryItemRef;
	file: string;
	contentHash: string;
	facts: ItemFacts;
	lint: LintIssue[];
	classes: ItemClass[];
	checklist: ChecklistItem[];
	pairings: Pairing[];
	usedByParts: string[];
	datasheets: SourceRef[];
	/** Limits of the extracted facts a verifier must know about. */
	notes: string[];
}

const MODEL_RULE = /^(model\.|name\.model$|lib\.footprint\.model)/;

function uses(record: PartRecord, item: LibraryItemRef): boolean {
	if (item.kind === "symbol") return record.symbol === item.name;
	if (item.kind === "footprint") return record.footprint === item.name;
	return record.model3d === item.name;
}

/**
 * The parts a model belongs to: those that name it and those whose footprint references it (most records name no
 * model). Their datasheets are what the model is verified against.
 */
async function modelUsers(parts: Parts, records: readonly PartRecord[], name: string): Promise<PartRecord[]> {
	const referenced = new Map<string, Promise<LibraryItemRef[]>>();
	const users: PartRecord[] = [];
	for (const record of records) {
		let models = referenced.get(record.footprint);
		if (models === undefined) referenced.set(record.footprint, (models = footprintModels(parts, record.footprint)));
		if (uses(record, { kind: "model3d", name }) || (await models).some((model) => model.name === name)) users.push(record);
	}
	return users;
}

async function loadFootprint(parts: Parts, name: string): Promise<FootprintModel | undefined> {
	const file = parts.itemFile({ kind: "footprint", name });
	return existsSync(file) ? readFootprint(await readFile(file, "utf8")) : undefined;
}

async function loadSymbol(parts: Parts, name: string): Promise<SymbolModel | undefined> {
	const file = parts.itemFile({ kind: "symbol", name });
	return existsSync(file) ? readSymbolFile(file) : undefined;
}

function pinPadPairing(symbol: SymbolModel, footprint: FootprintModel, other: LibraryItemRef, ipns: string[]): Pairing {
	const { missingPads, unusedPads } = pinPadAgreement(symbol, footprint);
	const problems = missingPads.length > 0 ? [`symbol ${symbol.name} pin(s) ${missingPads.join(", ")} have no pad of that number on footprint ${footprint.name} (part ${ipns.join(", ")})`] : [];
	return { with: other, parts: ipns, missingPads, unusedPads, problems };
}

function missingPartner(other: LibraryItemRef, ipns: string[]): Pairing {
	return { with: other, parts: ipns, missingPads: [], unusedPads: [], problems: [`${other.kind} ${other.name}, used with this item by part ${ipns.join(", ")}, does not exist in the library`] };
}

/**
 * Compares a STEP model's bounding box with a footprint: the model must stay inside the F.Fab body plus the pads,
 * cover the body, and sit on the board. Bounding boxes only — which way round the model sits (pin 1) is for the
 * verifier to judge from a render.
 */
export function modelFit(stepText: string, modelName: string, footprint: FootprintModel): string[] {
	const tolerance = MODEL_FIT_TOLERANCE_MM;
	const body = footprint.bodyBox;
	if (!body) return [`footprint ${footprint.name} has no F.Fab outline to compare model ${modelName} with`];
	const box = stepBoundingBox(stepText);
	// Footprint coordinates are Y down, the model frame is Y up.
	const model = { x1: box.min.x, x2: box.max.x, y1: -box.max.y, y2: -box.min.y };
	const hasPads = footprint.pads.length > 0;
	const allowed = {
		x1: Math.min(body.x1, hasPads ? footprint.padBox.x1 : body.x1) - tolerance,
		x2: Math.max(body.x2, hasPads ? footprint.padBox.x2 : body.x2) + tolerance,
		y1: Math.min(body.y1, hasPads ? footprint.padBox.y1 : body.y1) - tolerance,
		y2: Math.max(body.y2, hasPads ? footprint.padBox.y2 : body.y2) + tolerance,
	};
	const mm = (value: number): string => String(Math.round(value * 1000) / 1000);
	const problems: string[] = [];
	if (model.x1 < allowed.x1 || model.x2 > allowed.x2 || model.y1 < allowed.y1 || model.y2 > allowed.y2) {
		problems.push(
			`model ${modelName} (x ${mm(model.x1)}…${mm(model.x2)}, y ${mm(model.y1)}…${mm(model.y2)} in footprint coordinates) reaches outside the body and pads of footprint ${footprint.name} (x ${mm(allowed.x1 + tolerance)}…${mm(allowed.x2 - tolerance)}, y ${mm(allowed.y1 + tolerance)}…${mm(allowed.y2 - tolerance)}) by more than ${tolerance} mm`,
		);
	}
	if (model.x1 > body.x1 + tolerance || model.x2 < body.x2 - tolerance || model.y1 > body.y1 + tolerance || model.y2 < body.y2 - tolerance) {
		problems.push(`model ${modelName} does not cover the F.Fab body of footprint ${footprint.name} (x ${mm(body.x1)}…${mm(body.x2)}, y ${mm(body.y1)}…${mm(body.y2)}): it is smaller or off-centre by more than ${tolerance} mm`);
	}
	const throughHole = footprint.attr === "through_hole" || footprint.pads.some((pad) => pad.type === "thru_hole");
	if (box.max.z <= 0) problems.push(`model ${modelName} lies entirely at or below the board surface (top at z ${mm(box.max.z)} mm)`);
	if (!throughHole && box.min.z < -tolerance) problems.push(`model ${modelName} reaches ${mm(-box.min.z)} mm below the board surface although footprint ${footprint.name} is not through-hole`);
	return problems;
}

function groupBy(records: readonly PartRecord[], name: (record: PartRecord) => string | undefined): Map<string, string[]> {
	const groups = new Map<string, string[]>();
	for (const record of records) {
		const key = name(record);
		if (key === undefined || key === "") continue;
		groups.set(key, [...(groups.get(key) ?? []), record.ipn]);
	}
	return new Map([...groups].sort(([a], [b]) => (a < b ? -1 : 1)));
}

async function symbolPairings(parts: Parts, symbol: SymbolModel, users: readonly PartRecord[]): Promise<Pairing[]> {
	const pairings: Pairing[] = [];
	for (const [name, ipns] of groupBy(users, (record) => record.footprint)) {
		const other: LibraryItemRef = { kind: "footprint", name };
		const footprint = await loadFootprint(parts, name);
		pairings.push(footprint ? pinPadPairing(symbol, footprint, other, ipns) : missingPartner(other, ipns));
	}
	return pairings;
}

async function modelPairing(parts: Parts, footprint: FootprintModel, modelName: string, ipns: string[]): Promise<Pairing> {
	const other: LibraryItemRef = { kind: "model3d", name: modelName };
	const file = parts.itemFile(other);
	if (!existsSync(file)) return missingPartner(other, ipns);
	return { with: other, parts: ipns, missingPads: [], unusedPads: [], problems: modelFit(await readFile(file, "utf8"), modelName, footprint) };
}

async function footprintPairings(parts: Parts, footprint: FootprintModel, users: readonly PartRecord[]): Promise<Pairing[]> {
	const pairings: Pairing[] = [];
	for (const [name, ipns] of groupBy(users, (record) => record.symbol)) {
		const other: LibraryItemRef = { kind: "symbol", name };
		const symbol = await loadSymbol(parts, name);
		pairings.push(symbol ? pinPadPairing(symbol, footprint, other, ipns) : missingPartner(other, ipns));
	}
	const models = groupBy(users, (record) => record.model3d);
	if (!models.has(footprint.name) && footprint.models.length > 0) models.set(footprint.name, []);
	for (const [name, ipns] of models) pairings.push(await modelPairing(parts, footprint, name, ipns));
	return pairings;
}

/** The footprints a model belongs to: the one it is named after and those of the parts that use it. */
async function modelFootprints(parts: Parts, modelName: string, users: readonly PartRecord[]): Promise<Map<string, string[]>> {
	const footprints = groupBy(users, (record) => record.footprint);
	if (!footprints.has(modelName) && existsSync(parts.itemFile({ kind: "footprint", name: modelName }))) footprints.set(modelName, []);
	return footprints;
}

function datasheetsOf(users: readonly PartRecord[]): SourceRef[] {
	const seen = new Map<string, SourceRef>();
	for (const record of users) {
		for (const source of record.sources) if (source.datasheet && !seen.has(source.datasheet.document)) seen.set(source.datasheet.document, source.datasheet);
	}
	return [...seen.values()].sort((a, b) => (a.document < b.document ? -1 : 1));
}

/**
 * The datasheet an item names itself, in its `Datasheet` property, as a library document path. This is how an item
 * that no part uses (a mounting hole and its footprint) tells its verifier which stored drawing to compare with.
 */
async function ownDatasheet(parts: Parts, properties: Record<string, string>, known: readonly SourceRef[]): Promise<SourceRef[]> {
	const document = properties.Datasheet ?? "";
	if (!document.startsWith("datasheets/") || known.some((ref) => ref.document === document)) return [];
	const file = join(parts.library.root, document);
	return existsSync(file) ? [{ document, sha256: await sha256File(file) }] : [];
}

/**
 * True for a board feature: a mounting hole, test pad, fiducial or tooling hole. No part record uses it, so no
 * manufacturer datasheet stands behind it, and it has at most one distinct pad or pin number, so it cannot stand in
 * for a real package. A symbol must also be out of the BOM and not a power symbol.
 */
function isBoardFeature(users: readonly PartRecord[], numbers: readonly string[], classes: readonly ItemClass[]): boolean {
	return users.length === 0 && new Set(numbers.filter((number) => number !== "")).size <= 1 && !classes.includes("power-symbol");
}

/** Loads an item and computes its facts, lint result, classes, checklist and pairings. Throws when the item does not exist. */
export async function assess(parts: Parts, item: LibraryItemRef): Promise<Assessment> {
	const file = parts.itemFile(item);
	const contentHash = await parts.itemHash(item);
	if (contentHash === undefined) throw new Error(`library ${item.kind} "${item.name}" does not exist (${file})`);
	const records = await parts.list();
	const users = (item.kind === "model3d" ? await modelUsers(parts, records, item.name) : records.filter((record) => uses(record, item))).sort((a, b) => (a.ipn < b.ipn ? -1 : 1));
	const common = { item: { kind: item.kind, name: item.name }, file, contentHash, usedByParts: users.map((record) => record.ipn), datasheets: datasheetsOf(users) };

	if (item.kind === "symbol") {
		const symbol = await readSymbolFile(file);
		const classes = symbolClasses(symbol);
		if (classes.includes("non-bom-symbol") && isBoardFeature(users, symbol.pins.map((pin) => pin.number), classes)) classes.push("board-feature");
		common.datasheets = [...common.datasheets, ...(await ownDatasheet(parts, symbol.properties, common.datasheets))];
		return { ...common, facts: symbolFacts(symbol), lint: lintSymbol(symbol), classes, checklist: checklist("symbol", classes), pairings: await symbolPairings(parts, symbol, users), notes: [] };
	}
	if (item.kind === "footprint") {
		const footprint = readFootprint(await readFile(file, "utf8"));
		const classes = footprintClasses(footprint);
		if (isBoardFeature(users, footprint.pads.map((pad) => pad.number), classes)) classes.push("board-feature");
		common.datasheets = [...common.datasheets, ...(await ownDatasheet(parts, footprint.properties, common.datasheets))];
		return {
			...common,
			facts: footprintFacts(footprint),
			lint: lintFootprint(footprint),
			classes,
			checklist: checklist("footprint", classes),
			pairings: await footprintPairings(parts, footprint, users),
			notes: ["Pad positions and spans in the facts are as written in the file, rounded to the pad grid (0.001 mm): a datasheet value finer than a micrometre shows a rounding difference, not an error."],
		};
	}
	const stepText = await readFile(file, "utf8");
	const pairings: Pairing[] = [];
	const lint: LintIssue[] = [];
	for (const [name, ipns] of await modelFootprints(parts, item.name, users)) {
		const other: LibraryItemRef = { kind: "footprint", name };
		const footprint = await loadFootprint(parts, name);
		if (!footprint) {
			pairings.push(missingPartner(other, ipns));
			continue;
		}
		pairings.push({ with: other, parts: ipns, missingPads: [], unusedPads: [], problems: modelFit(stepText, item.name, footprint) });
		// kicad-lib has no model lint of its own: the model rules are evaluated on the footprint's model reference.
		if (footprint.models.some((model) => model.path.endsWith(`/${item.name}.step`)) || name === item.name) {
			lint.push(...lintFootprint(footprint).filter((issue) => MODEL_RULE.test(issue.ruleId)).map((issue) => ({ ...issue, message: `[footprint ${name}] ${issue.message}` })));
		}
	}
	if (pairings.length === 0) pairings.push({ with: { kind: "footprint", name: item.name }, parts: [], missingPads: [], unusedPads: [], problems: [`no footprint is named ${item.name} and no part uses this model, so its fit on a footprint cannot be checked`] });
	return {
		...common,
		facts: modelFacts(stepText, item.name),
		lint,
		classes: [],
		checklist: checklist("model3d", []),
		pairings,
		notes: [
			"The model's X/Y size includes its leads, and the leads of a leaded model end at the outer pad edge: sizeX/sizeY of a leaded part are the land-pattern extent, not the package's lead span. Compare the body solid and the height (Z extent) with the datasheet.",
			`The deterministic fit check compares bounding boxes only (model inside body + pads, covering the body, sitting on the board, tolerance ${MODEL_FIT_TOLERANCE_MM} mm). Orientation (pin 1 of the model over pad 1) is yours to judge from the render of footprint plus model.`,
		],
	};
}

export function describeItem(item: LibraryItemRef): string {
	return `${item.kind} ${item.name}`;
}

export { itemKey };
