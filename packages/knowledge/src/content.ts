import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { LibraryItemKind, SourceRef } from "@eisler/contracts";
import { CONTENT_ROOT } from "./paths.js";
import { CHECK_KINDS, ITEM_CLASSES, KICAD_CONSTRAINT_KEYS, LIBRARY_ITEM_KINDS, PROVENANCES, RULE_SCOPES } from "./types.js";
import type { ChecklistItem, FabProfile, FabRule, ItemClass, KicadConstraintKey, Provenance, RuleScope, StyleRule } from "./types.js";

const STYLE_FILES = ["style/symbols.json", "style/footprints.json", "style/models.json", "style/naming.json", "iec/rules.json"] as const;
const CHECKLIST_FILES: Record<LibraryItemKind, string> = { symbol: "checklists/symbol.json", footprint: "checklists/footprint.json", model3d: "checklists/model3d.json" };
/** The fab the harness designs for (owner, 2026-11-30: JLCPCB for design rules and cost). */
export const DEFAULT_FAB_PROFILE = "jlcpcb-standard";
const STACKUP_PLY_KINDS: readonly string[] = ["copper", "prepreg", "core"];
export const MM_PER_INCH = 25.4;

/** Inches to mm, rounded to 0.1 µm so stored values compare exactly. */
export function inchToMm(inches: number): number {
	return Math.round(inches * MM_PER_INCH * 1e4) / 1e4;
}

type Json = Record<string, unknown>;

/** Collects every problem in one file so a bad content file is reported once, completely. */
class FileProblems {
	private readonly problems: string[] = [];
	constructor(private readonly file: string) {}
	add(where: string, problem: string): void {
		this.problems.push(`${where}: ${problem}`);
	}
	throwIfAny(): void {
		if (this.problems.length > 0) throw new Error(`invalid knowledge content ${this.file}:\n  ${this.problems.join("\n  ")}`);
	}
}

function readJson(relative: string): unknown {
	const file = path.join(CONTENT_ROOT, relative);
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		throw new Error(`cannot load knowledge content ${file}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

function isRecord(value: unknown): value is Json {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

function requireText(item: Json, keys: readonly string[], where: string, problems: FileProblems): void {
	for (const key of keys) if (!isText(item[key])) problems.add(where, `"${key}" must be a non-empty string`);
}

function checkSource(item: Json, where: string, problems: FileProblems): void {
	const source = item.source;
	if (!isRecord(source) || !isText(source.document)) problems.add(where, `"source.document" is required`);
	const provenance = item.provenance;
	if (!PROVENANCES.includes(provenance as Provenance)) {
		problems.add(where, `"provenance" must be one of ${PROVENANCES.join(", ")}`);
		return;
	}
	if (provenance === "verified" && isRecord(source) && (!isText(source.locator) || !isText(source.quote))) {
		problems.add(where, `a "verified" rule must cite "source.locator" and "source.quote"`);
	}
}

function asArray(data: unknown, problems: FileProblems): Json[] {
	if (!Array.isArray(data)) {
		problems.add("file", "expected a JSON array");
		return [];
	}
	return data.filter((item, index) => {
		if (!isRecord(item)) problems.add(`[${index}]`, "expected an object");
		return isRecord(item);
	});
}

function checkUniqueIds(items: readonly Json[], problems: FileProblems): void {
	const seen = new Set<string>();
	for (const item of items) {
		const id = String(item.id);
		if (seen.has(id)) problems.add(id, "duplicate id");
		seen.add(id);
	}
}

function validateStyleRules(data: unknown, file: string): StyleRule[] {
	const problems = new FileProblems(file);
	const items = asArray(data, problems);
	checkUniqueIds(items, problems);
	for (const item of items) {
		const where = String(item.id);
		requireText(item, ["id", "statement"], where, problems);
		if (item.appliesTo !== "naming" && !LIBRARY_ITEM_KINDS.includes(item.appliesTo as LibraryItemKind)) problems.add(where, `"appliesTo" must be symbol, footprint, model3d or naming`);
		checkSource(item, where, problems);
		if (item.check !== undefined) {
			const check = item.check;
			if (!isRecord(check) || !CHECK_KINDS.includes(check.kind as never) || !isText(check.property) || check.value === undefined) {
				problems.add(where, `"check" needs kind (${CHECK_KINDS.join(", ")}), property and value`);
			} else if (check.unit !== undefined && check.unit !== "mm" && check.unit !== "mil") {
				problems.add(where, `"check.unit" must be mm or mil`);
			}
		}
		if (item.scope !== undefined && !RULE_SCOPES.includes(item.scope as RuleScope)) problems.add(where, `"scope" must be one of ${RULE_SCOPES.join(", ")}`);
		if (item.exempt !== undefined && (!Array.isArray(item.exempt) || item.exempt.some((entry) => !ITEM_CLASSES.includes(entry as ItemClass)))) problems.add(where, `"exempt" must list item classes (${ITEM_CLASSES.join(", ")})`);
	}
	problems.throwIfAny();
	return items as unknown as StyleRule[];
}

function validateChecklist(data: unknown, file: string, kind: LibraryItemKind): ChecklistItem[] {
	const problems = new FileProblems(file);
	const items = asArray(data, problems);
	checkUniqueIds(items, problems);
	for (const item of items) {
		const where = String(item.id);
		requireText(item, ["id", "description", "how"], where, problems);
		if (item.kind !== kind) problems.add(where, `"kind" must be "${kind}" in this file`);
		if (!String(item.id).startsWith(`${kind}.`)) problems.add(where, `id must start with "${kind}."`);
		if (typeof item.needsDatasheet !== "boolean") problems.add(where, `"needsDatasheet" must be a boolean`);
		if (item.mayBeUndeterminable !== undefined && typeof item.mayBeUndeterminable !== "boolean") problems.add(where, `"mayBeUndeterminable" must be a boolean`);
		// Only a fact that must come from a document can be missing from it; the rest is read from the item itself.
		if (item.mayBeUndeterminable === true && item.needsDatasheet !== true) problems.add(where, `"mayBeUndeterminable" is allowed only on an item that needs the datasheet`);
		for (const field of ["exempt", "onlyFor"] as const) {
			const classes = item[field];
			if (classes !== undefined && (!Array.isArray(classes) || classes.length === 0 || classes.some((entry) => !ITEM_CLASSES.includes(entry as ItemClass)))) problems.add(where, `"${field}" must list item classes (${ITEM_CLASSES.join(", ")})`);
		}
	}
	problems.throwIfAny();
	return items as unknown as ChecklistItem[];
}

function validateFabRule(item: Json, problems: FileProblems): void {
	const where = String(item.id);
	requireText(item, ["id", "description"], where, problems);
	checkSource(item, where, problems);
	for (const key of ["valueIn", "valueMm", "valueRatio"]) {
		if (item[key] !== undefined && (typeof item[key] !== "number" || !Number.isFinite(item[key]))) problems.add(where, `"${key}" must be a number`);
	}
	if (typeof item.valueIn === "number" && item.valueMm !== inchToMm(item.valueIn)) problems.add(where, `valueMm ${String(item.valueMm)} is not valueIn ${item.valueIn} in × 25.4 = ${inchToMm(item.valueIn)}`);
	if (item.valueIn === undefined && item.valueMm === undefined && item.valueRatio === undefined && !isText(item.valueText)) problems.add(where, "a rule needs valueIn, valueRatio or valueText");
	if (item.kicad !== undefined && !KICAD_CONSTRAINT_KEYS.includes(item.kicad as KicadConstraintKey)) problems.add(where, `"kicad" must be one of ${KICAD_CONSTRAINT_KEYS.join(", ")}`);
	if (item.kicad !== undefined && typeof item.valueMm !== "number") problems.add(where, "a rule mapped to a KiCad constraint needs valueIn/valueMm");
	if (item.kicad !== undefined && item.provenance !== "verified" && item.provenance !== "internal") problems.add(where, `a ${String(item.provenance)} value must not set a KiCad constraint`);
}

function validateFabProfile(data: unknown, file: string): FabProfile {
	const problems = new FileProblems(file);
	if (!isRecord(data)) {
		problems.add("file", "expected a JSON object");
		problems.throwIfAny();
	}
	const profile = data as Json;
	requireText(profile, ["id", "fab", "tier", "retrievedAt"], "profile", problems);
	const rules = asArray(profile.rules, problems);
	checkUniqueIds(rules, problems);
	for (const rule of rules) validateFabRule(rule, problems);
	const ids = new Set(rules.map((rule) => String(rule.id)));
	for (const rule of rules) {
		for (const parent of Array.isArray(rule.derivedFrom) ? rule.derivedFrom : []) if (!ids.has(String(parent))) problems.add(String(rule.id), `derivedFrom names unknown rule "${String(parent)}"`);
	}
	const kicad = isRecord(profile.kicad) ? profile.kicad : {};
	if (!isRecord(profile.kicad)) problems.add("kicad", "expected an object");
	for (const key of Object.keys(kicad)) if (!KICAD_CONSTRAINT_KEYS.includes(key as KicadConstraintKey)) problems.add("kicad", `unknown constraint "${key}"`);
	for (const key of KICAD_CONSTRAINT_KEYS) {
		const mapped = rules.filter((rule) => rule.kicad === key);
		if (mapped.length > 1) problems.add("kicad", `${key} is set by more than one rule: ${mapped.map((rule) => String(rule.id)).join(", ")}`);
		const expected = mapped[0]?.valueMm;
		if (kicad[key] !== expected) problems.add("kicad", `${key} is ${String(kicad[key])} but the rule mapped to it gives ${String(expected)}`);
	}
	for (const stackup of asArray(profile.stackups, problems)) {
		const where = `stackup ${String(stackup.id)}`;
		if (!isText(stackup.id) || typeof stackup.layers !== "number" || typeof stackup.thicknessMm !== "number" || !isRecord(stackup.copperOz)) problems.add(where, "needs id, layers, thicknessMm, copperOz");
		if (stackup.source !== undefined || stackup.provenance === "verified") checkSource(stackup, where, problems);
		else if (!PROVENANCES.includes(stackup.provenance as Provenance)) problems.add(where, `"provenance" must be one of ${PROVENANCES.join(", ")}`);
		const plies = stackup.layerStack;
		if (plies === undefined) continue;
		if (!Array.isArray(plies) || plies.some((ply) => !isRecord(ply) || !STACKUP_PLY_KINDS.includes(ply.kind as string) || typeof ply.thicknessMm !== "number" || ply.thicknessMm <= 0)) {
			problems.add(where, `"layerStack" must list plies { kind: ${STACKUP_PLY_KINDS.join(" | ")}, thicknessMm > 0, material? }`);
		} else if (plies.filter((ply) => ply.kind === "copper").length !== stackup.layers) {
			problems.add(where, `"layerStack" has ${plies.filter((ply) => ply.kind === "copper").length} copper plies for ${String(stackup.layers)} layers`);
		}
	}
	problems.throwIfAny();
	return profile as unknown as FabProfile;
}

function deepFreeze<T>(value: T): T {
	if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const child of Object.values(value)) deepFreeze(child);
	}
	return value;
}

/** Loaded content is shared by every caller in the process, so it is frozen: a caller that needs to change it copies it. */
const cache = new Map<string, unknown>();
function cached<T>(key: string, load: () => T): T {
	if (!cache.has(key)) cache.set(key, deepFreeze(load()));
	return cache.get(key) as T;
}

function allStyleRules(): StyleRule[] {
	return cached("style", () => {
		const rules = STYLE_FILES.flatMap((file) => validateStyleRules(readJson(file), file));
		const problems = new FileProblems(STYLE_FILES.join(", "));
		checkUniqueIds(rules as unknown as Json[], problems);
		problems.throwIfAny();
		return rules;
	});
}

/** A rule may gate a design only when it is `verified` or `internal` and has a machine-checkable form. */
export function isEnforceable(rule: StyleRule): boolean {
	return (rule.provenance === "verified" || rule.provenance === "internal") && rule.check !== undefined;
}

/** What a rule is about; a rule that names no scope is about a library item. */
export function ruleScope(rule: StyleRule): RuleScope {
	return rule.scope ?? "library-item";
}

/** False when the item belongs to a class the rule exempts; the checker must then skip the rule, not fail it. */
export function ruleAppliesTo(rule: StyleRule, itemClasses: readonly ItemClass[]): boolean {
	return !(rule.exempt ?? []).some((exempt) => itemClasses.includes(exempt));
}

export interface StyleRuleFilter {
	appliesTo?: StyleRule["appliesTo"];
	/** `true`: only rules a checker may enforce (verified or internal, with a check). */
	enforceable?: boolean;
	/** `library.lint` must pass `"library-item"`: other scopes describe schematic instances and part numbers. */
	scope?: RuleScope;
}

/**
 * Library style, naming and IEC rules. Without a filter this is every rule of every scope. The rules for
 * `library.lint` are `styleRules({ scope: "library-item", enforceable: true })`, applied with `ruleAppliesTo`.
 */
export function styleRules(filter: StyleRuleFilter = {}): StyleRule[] {
	return allStyleRules().filter(
		(rule) => (filter.appliesTo === undefined || rule.appliesTo === filter.appliesTo) && (filter.enforceable === undefined || isEnforceable(rule) === filter.enforceable) && (filter.scope === undefined || ruleScope(rule) === filter.scope),
	);
}

export function fabProfileIds(): string[] {
	return readdirSync(path.join(CONTENT_ROOT, "fab"))
		.filter((name) => name.endsWith(".json"))
		.map((name) => name.slice(0, -".json".length))
		.sort();
}

/** The manufacturing rules of a fab service. Throws naming the known ids when `id` is unknown. */
export function fabProfile(id: string = DEFAULT_FAB_PROFILE): FabProfile {
	if (!fabProfileIds().includes(id)) throw new Error(`unknown fab profile "${id}"; known: ${fabProfileIds().join(", ")}`);
	return cached(`fab:${id}`, () => {
		const file = `fab/${id}.json`;
		const profile = validateFabProfile(readJson(file), file);
		if (profile.id !== id) throw new Error(`invalid knowledge content ${file}: profile id "${profile.id}" does not match the file name`);
		return profile;
	});
}

/** The fab rule behind a KiCad constraint, so a refusal or a DRC violation can name it. */
export function fabRuleFor(profile: FabProfile, key: KicadConstraintKey): FabRule | undefined {
	return profile.rules.find((rule) => rule.kicad === key);
}

/**
 * What a verifier must complete for one kind of library item. Ids are stable.
 *
 * `itemClasses` are the classes of the item being verified (`power-symbol`, …). Items whose `exempt` names one of
 * them are left out, and items written for a class (`onlyFor`) are listed only when that class is given. Without
 * classes the list is the one for an ordinary item.
 */
export function checklist(kind: LibraryItemKind, itemClasses: readonly ItemClass[] = []): ChecklistItem[] {
	const file = CHECKLIST_FILES[kind];
	if (file === undefined) throw new Error(`unknown library item kind "${String(kind)}"; known: ${LIBRARY_ITEM_KINDS.join(", ")}`);
	const unknown = itemClasses.filter((itemClass) => !ITEM_CLASSES.includes(itemClass));
	if (unknown.length > 0) throw new Error(`unknown item class ${unknown.map((itemClass) => `"${String(itemClass)}"`).join(", ")}; known: ${ITEM_CLASSES.join(", ")}`);
	const items = cached(`checklist:${kind}`, () => validateChecklist(readJson(file), file, kind));
	return items.filter((item) => !(item.exempt ?? []).some((exempt) => itemClasses.includes(exempt)) && (item.onlyFor === undefined || item.onlyFor.some((only) => itemClasses.includes(only))));
}

export interface Citation {
	/** `style:<id>`, `fab:<profile>:<id>` or `fab:<profile>:stackup:<id>`. */
	id: string;
	source: SourceRef;
	provenance: Provenance;
}

/** Every rule's (and sourced stackup's) citation, for provenance audits and for marking digest coverage. */
export function allCitations(): Citation[] {
	const style = allStyleRules().map((rule) => ({ id: `style:${rule.id}`, source: rule.source, provenance: rule.provenance }));
	const fab = fabProfileIds().flatMap((id) => {
		const profile = fabProfile(id);
		const rules = profile.rules.map((rule) => ({ id: `fab:${id}:${rule.id}`, source: rule.source, provenance: rule.provenance }));
		const stackups = profile.stackups.flatMap((stackup) => (stackup.source === undefined ? [] : [{ id: `fab:${id}:stackup:${stackup.id}`, source: stackup.source, provenance: stackup.provenance }]));
		return [...rules, ...stackups];
	});
	return [...style, ...fab];
}
