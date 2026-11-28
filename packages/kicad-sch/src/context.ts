import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { EISLER_LIB_NICKNAME } from "@eisler/contracts";
import type { ProjectPaths } from "@eisler/contracts";
import { child, children, deterministicUuid, list, serialize, str, stringValue } from "@eisler/kicad-core";
import type { List, Node } from "@eisler/kicad-core";
import { readSymbolLibrary, SNAPSHOT } from "@eisler/kicad-lib";
import type { SymbolModel } from "@eisler/kicad-lib";
import { writeFileAtomic } from "@eisler/store";
import { openSchematic, placeBody, placePins, placeShapes, propertyValue, Schematic, uuidOf } from "./doc.js";
import type { PlacedSymbol } from "./doc.js";
import { samePoint } from "./geometry.js";
import { newSchematicRoot } from "./nodes.js";
import type { Box, Point } from "./geometry.js";

export interface SheetEntry {
	/** `/` or `/<name>/…/`. */
	path: string;
	/** Sheet name; `/` for the root. */
	name: string;
	doc: Schematic;
	/** `/<root uuid>[/<sheet symbol uuid>…]`: what symbol instances on this sheet carry. */
	instancePath: string;
	parent?: SheetEntry;
	page: string;
}

/** A symbol on a sheet with what editing needs: its node, placement and library model. */
export interface SymbolEntry {
	sheet: SheetEntry;
	node: List;
	placed: PlacedSymbol;
	model?: SymbolModel;
}

export interface ResolvedPoint {
	sheet: SheetEntry;
	at: Point;
	/** Unit direction pointing away from the symbol body (pins only). */
	outward?: Point;
	/** `U3.7` when the point is a pin. */
	pin?: string;
}

/** Every schematic file of a project, loaded for one call. Never kept across calls. */
export class ProjectSchematics {
	readonly project: ProjectPaths;
	readonly sheets: SheetEntry[];
	private library?: Map<string, SymbolModel>;
	/** Sheets whose file was missing on disk and was replaced by an empty one, to be written with the next save. */
	readonly restored: readonly SheetEntry[];
	private created = new Set<Schematic>();

	constructor(project: ProjectPaths, sheets: SheetEntry[], restored: readonly SheetEntry[] = []) {
		this.project = project;
		this.sheets = sheets;
		this.restored = restored;
		for (const entry of restored) this.created.add(entry.doc);
	}

	get root(): SheetEntry {
		return this.sheets[0] as SheetEntry;
	}

	uuid(kind: string, ...key: string[]): string {
		return deterministicUuid(this.project.slug, kind, ...key);
	}

	/** Finds a sheet by `/`, its name (`power`) or its path (`/power/`). Default: the root sheet. */
	sheet(name?: string): SheetEntry {
		if (name === undefined || name === "" || name === "/") return this.root;
		const matches = this.sheets.filter((sheet) => sheet.path === name || sheet.name === name || sheet.path === `/${name.replace(/^\/|\/$/g, "")}/`);
		if (matches.length === 1) return matches[0] as SheetEntry;
		const known = this.sheets.map((sheet) => sheet.path).join(", ");
		throw new Error(matches.length === 0 ? `No sheet "${name}". Sheets: ${known}. Use sch_add_sheet to create one.` : `Sheet name "${name}" is ambiguous; use the full path, one of: ${matches.map((sheet) => sheet.path).join(", ")}`);
	}

	addSheet(entry: SheetEntry): void {
		this.sheets.push(entry);
		this.created.add(entry.doc);
	}

	symbols(sheet?: SheetEntry): SymbolEntry[] {
		const sheets = sheet ? [sheet] : this.sheets;
		return sheets.flatMap((entry) =>
			entry.doc.items("symbol").map((node) => {
				const placed = entry.doc.placed(node);
				const model = entry.doc.libraryModel(placed.libId);
				return model ? { sheet: entry, node, placed, model } : { sheet: entry, node, placed };
			}),
		);
	}

	/** Every placed unit of a reference designator. */
	units(ref: string): SymbolEntry[] {
		return this.symbols().filter((entry) => entry.placed.ref === ref);
	}

	requireUnits(ref: string): SymbolEntry[] {
		const units = this.units(ref);
		if (units.length > 0) return units;
		const refs = this.symbols().map((entry) => entry.placed.ref).filter((name) => !name.startsWith("#"));
		throw new Error(`No symbol with reference "${ref}" in the schematic. Placed: ${[...new Set(refs)].join(", ") || "none"}.`);
	}

	/** `U3.7` (pin number) or `U3.VIN` (pin name when unique); `<sheet name>.<pin>` names a hierarchical sheet pin. */
	pin(reference: string): ResolvedPoint {
		const dot = reference.indexOf(".");
		if (dot <= 0 || dot === reference.length - 1) throw new Error(`"${reference}" is not a pin reference. Use ref.pinNumber ("U3.7") or ref.pinName ("U3.VIN").`);
		const ref = reference.slice(0, dot);
		const pinName = reference.slice(dot + 1);
		const units = this.units(ref);
		if (units.length === 0) {
			const sheetPin = this.sheetPin(ref, pinName);
			if (sheetPin) return sheetPin;
			this.requireUnits(ref);
		}
		const pins = units.flatMap((entry) => (entry.model ? placePins(entry.model, entry.placed.unit, entry.placed.at, entry.placed.rotation, entry.placed.mirror).map((pin) => ({ ...pin, sheet: entry.sheet })) : []));
		let matches = pins.filter((pin) => pin.number === pinName);
		if (matches.length === 0) matches = pins.filter((pin) => pin.name === pinName);
		if (matches.length === 0) matches = pins.filter((pin) => pin.name.toLowerCase() === pinName.toLowerCase());
		const available = pins.map((pin) => (pin.name && pin.name !== "~" ? `${pin.number} (${pin.name})` : pin.number)).join(", ");
		if (matches.length === 0) throw new Error(`${ref} has no pin "${pinName}" on its placed units. Pins: ${available || "none"}.`);
		const first = matches[0] as (typeof matches)[number];
		if (matches.some((pin) => pin.number !== first.number)) throw new Error(`Pin name "${pinName}" is not unique on ${ref} (pins ${matches.map((pin) => pin.number).join(", ")}); use the pin number.`);
		return { sheet: first.sheet, at: first.at, outward: first.outward, pin: `${ref}.${first.number}` };
	}

	private sheetPin(sheetName: string, pinName: string): ResolvedPoint | undefined {
		for (const entry of this.sheets) {
			const symbol = entry.doc.sheets().find((sheet) => sheet.name === sheetName);
			const pin = symbol?.pins.find((candidate) => candidate.name === pinName);
			if (symbol && pin) return { sheet: entry, at: pin.at, outward: { x: samePoint({ x: pin.at.x, y: 0 }, { x: symbol.at.x, y: 0 }) ? -1 : 1, y: 0 }, pin: `${sheetName}.${pinName}` };
		}
		return undefined;
	}

	/** A pin reference, or a point on `sheetName` (default root). */
	resolve(target: string | Point, sheetName?: string): ResolvedPoint {
		if (typeof target === "string") {
			const resolved = this.pin(target);
			if (sheetName !== undefined && this.sheet(sheetName) !== resolved.sheet) throw new Error(`${target} is on sheet ${resolved.sheet.path}, not on "${sheetName}".`);
			return resolved;
		}
		if (typeof target?.x !== "number" || typeof target?.y !== "number" || !Number.isFinite(target.x) || !Number.isFinite(target.y)) {
			throw new Error(`Expected a pin reference ("U3.7") or a point { x, y } in mm, got ${JSON.stringify(target)}.`);
		}
		return { sheet: this.sheet(sheetName), at: { x: target.x, y: target.y } };
	}

	/** Connection points of every pin on a sheet. */
	pinsOn(sheet: SheetEntry): { ref: string; number: string; name: string; at: Point; electrical: string }[] {
		return this.symbols(sheet).flatMap((entry) =>
			entry.model
				? placePins(entry.model, entry.placed.unit, entry.placed.at, entry.placed.rotation, entry.placed.mirror).map((pin) => ({ ref: entry.placed.ref, number: pin.number, name: pin.name, at: pin.at, electrical: pin.pin.electrical }))
				: [],
		);
	}

	/** Overall body box of every symbol on a sheet. */
	bodiesOn(sheet: SheetEntry): { ref: string; uuid: string; box: Box }[] {
		return this.symbols(sheet).flatMap((entry) => {
			const box = entry.model ? placeBody(entry.model, entry.placed.at, entry.placed.rotation, entry.placed.mirror) : undefined;
			return box ? [{ ref: entry.placed.ref, uuid: entry.placed.uuid, box }] : [];
		});
	}

	/** Box of each body graphic of every symbol on a sheet: the obstacles for wires. */
	shapesOn(sheet: SheetEntry): { ref: string; box: Box }[] {
		return this.symbols(sheet).flatMap((entry) =>
			entry.model ? placeShapes(entry.model, entry.placed.unit, entry.placed.at, entry.placed.rotation, entry.placed.mirror).map((box) => ({ ref: entry.placed.ref, box })) : [],
		);
	}

	/** The project's library snapshot (`kicad/lib/eisler.kicad_sym`) by symbol name; empty when there is none yet. */
	async librarySymbols(): Promise<Map<string, SymbolModel>> {
		if (!this.library) {
			const file = join(this.project.kicadLib, SNAPSHOT.symbols);
			this.library = new Map();
			if (existsSync(file)) for (const symbol of readSymbolLibrary(await readFile(file, "utf8")).symbols) this.library.set(symbol.name, symbol);
		}
		return this.library;
	}

	/**
	 * Writes every document whose content changed; returns project-relative paths in sheet order. New files are
	 * written before the files that refer to them, so a crash in between never leaves a sheet symbol without its file.
	 */
	async save(): Promise<string[]> {
		const changed: { doc: Schematic; text: string }[] = [];
		for (const { doc } of this.sheets) {
			if (changed.some((entry) => entry.doc === doc)) continue;
			if (!this.created.has(doc) && serialize(doc.root) === doc.loadedText) continue;
			const text = doc.text();
			if (text !== doc.loadedText) changed.push({ doc, text });
		}
		const newFirst = [...changed.filter((entry) => this.created.has(entry.doc)), ...changed.filter((entry) => !this.created.has(entry.doc))];
		for (const { doc, text } of newFirst) await writeFileAtomic(doc.path, text);
		return changed.map(({ doc }) => relative(this.project.root, doc.path).split("\\").join("/"));
	}
}

/** Instruction given whenever a symbol is not in the project's library snapshot. */
export function missingSymbolMessage(name: string, power: boolean): string {
	const create = power ? `sym_create({ name: "${name}", power: true, … })` : `sym_create({ name: "${name}", … })`;
	return `Symbol "${name}" is not in the project library snapshot (kicad/lib/${SNAPSHOT.symbols}). Create and verify it in the library with ${create} and library_verify, then bring it into the project with library_sync({ extraSymbols: ["${name}"] }), and call this tool again.`;
}

export const libId = (symbolName: string): string => `${EISLER_LIB_NICKNAME}:${symbolName}`;

function childSheets(parent: SheetEntry): { name: string; file: string; uuid: string; page: string }[] {
	return parent.doc.items("sheet").map((node) => {
		const instances = child(node, "instances");
		const paths = instances ? children(instances, "project").flatMap((project) => children(project, "path")) : [];
		const own = paths.find((path) => stringValue(path) === parent.instancePath) ?? paths[0];
		return { name: propertyValue(node, "Sheetname") ?? "", file: propertyValue(node, "Sheetfile") ?? "", uuid: uuidOf(node), page: stringValue(own ? child(own, "page") : undefined) ?? "" };
	});
}

/**
 * Loads the root schematic and every sheet below it. A sheet file used twice appears once per use.
 * `restoreMissing` (the edit path) replaces a sheet file that is missing on disk by an empty one, written with the
 * next save: that is the state an interrupted sch_add_sheet could leave, and an edit rerun must get out of it.
 */
export async function loadProject(project: ProjectPaths, options: { restoreMissing?: boolean } = {}): Promise<ProjectSchematics> {
	if (!existsSync(project.kicadSchematic)) throw new Error(`The project has no schematic yet (${relative(project.root, project.kicadSchematic)} does not exist). Call sch_create_project first.`);
	const rootDoc = await openSchematic(project.kicadSchematic, "/");
	const rootPage = stringValue(child(children(child(rootDoc.root, "sheet_instances") ?? list("x"), "path")[0] ?? list("x"), "page")) ?? "1";
	const root: SheetEntry = { path: "/", name: "/", doc: rootDoc, instancePath: `/${rootDoc.uuid}`, page: rootPage };
	const sheets = [root];
	const restored: SheetEntry[] = [];
	const paper = stringValue(child(rootDoc.root, "paper")) ?? "A4";
	const visit = async (parent: SheetEntry, depth: number): Promise<void> => {
		if (depth > 16) throw new Error(`Sheet hierarchy below ${parent.path} is deeper than 16 levels or circular.`);
		for (const sheet of childSheets(parent)) {
			const file = join(dirname(parent.doc.path), sheet.file);
			const path = `${parent.path}${sheet.name}/`;
			const missing = !existsSync(file);
			if (missing && !options.restoreMissing) {
				throw new Error(`Sheet "${sheet.name}" on ${parent.path} points to ${sheet.file}, which does not exist. Any sch_ edit tool recreates it empty (for example sch_add_sheet with the same name); do that, then repeat this call.`);
			}
			const doc = missing ? new Schematic(file, newSchematicRoot({ uuid: deterministicUuid(project.slug, "sch.file", sheet.file), paper, isRoot: false }), path) : await openSchematic(file, path);
			const entry: SheetEntry = { path, name: sheet.name, doc, instancePath: `${parent.instancePath}/${sheet.uuid}`, parent, page: sheet.page };
			sheets.push(entry);
			if (missing) restored.push(entry);
			await visit(entry, depth + 1);
		}
	};
	await visit(root, 0);
	return new ProjectSchematics(project, sheets, restored);
}

const INHERITED_WHEN_EMPTY = new Set(["Reference", "Value", "Footprint", "Datasheet", "Description", "ki_keywords", "ki_fp_filters"]);

/**
 * The body of a library symbol as KiCad embeds it: a derived symbol (`extends`) is flattened the way
 * `LIB_SYMBOL::Flatten` does — the parent's content, with the child's fields laid over the parent's (an empty
 * mandatory field, keywords or footprint filter inherits the parent's) and the sub-symbols renamed.
 */
function flattenedBody(model: SymbolModel): Node[] {
	if (!model.parentNode) return structuredClone(model.node.children.slice(1));
	const parent = structuredClone(model.parentNode);
	const parentName = stringValue(parent) ?? "";
	const own = new Map(children(structuredClone(model.node), "property").map((property) => [stringValue(property) ?? "", property]));
	const overrides = (name: string): List | undefined => {
		const property = own.get(name);
		if (!property) return undefined;
		return INHERITED_WHEN_EMPTY.has(name) && (stringValue(property, 1) ?? "") === "" ? undefined : property;
	};
	const used = new Set<string>();
	const body = parent.children.slice(1).map((entry): Node => {
		if (entry.kind !== "list") return entry;
		if (entry.tag === "property") {
			const name = stringValue(entry) ?? "";
			used.add(name);
			return overrides(name) ?? entry;
		}
		if (entry.tag === "symbol") return { ...entry, children: [str(model.name + (stringValue(entry) ?? "").slice(parentName.length)), ...entry.children.slice(1)] };
		return entry;
	});
	const added = [...own].filter(([name]) => !used.has(name)).map(([, property]) => property);
	const lastProperty = body.findLastIndex((entry) => entry.kind === "list" && entry.tag === "property");
	body.splice(lastProperty + 1, 0, ...added);
	return body;
}

/** Copies a library symbol into `lib_symbols` under `eisler:<name>`, flattening `extends`. Returns true when it changed. */
export function embedSymbol(doc: Schematic, model: SymbolModel): boolean {
	const name = libId(model.name);
	const body = flattenedBody(model);
	const embedded: List = { kind: "list", tag: "symbol", children: [str(name), ...body] };
	const libSymbols = child(doc.root, "lib_symbols");
	if (!libSymbols) throw new Error(`${doc.path} has no (lib_symbols …) section.`);
	const existing = children(libSymbols, "symbol").find((entry) => stringValue(entry) === name);
	if (existing && serialize(existing, { style: "compact" }) === serialize(embedded, { style: "compact" })) return false;
	const others = libSymbols.children.filter((entry) => entry !== existing);
	others.push(embedded);
	const nameOf = (entry: (typeof others)[number]): string => (entry.kind === "list" ? (stringValue(entry) ?? "") : "");
	libSymbols.children = others.sort((a, b) => (nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0));
	return true;
}
