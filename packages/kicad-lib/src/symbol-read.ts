import { readFile } from "node:fs/promises";
import { child, children, isList, numberValue, parse, stringValue } from "@eisler/kicad-core";
import type { List, Node } from "@eisler/kicad-core";
import { PIN_ELECTRICAL_TYPES, PIN_SHAPES } from "./types.js";
import type { PinElectrical, PinShape, SymbolModel, SymbolPin } from "./types.js";

/** A body graphic of a symbol, in symbol coordinates (Y up). */
export interface SymbolShape {
	kind: "rectangle" | "polyline" | "arc" | "circle" | "bezier";
	unit: number;
	strokeWidth: number;
	/** Rectangle: two corners. Polyline / bezier: its points. Arc: start, mid, end. Circle: centre, then centre + radius on X. */
	points: { x: number; y: number }[];
	radius?: number;
}

const SHAPE_TAGS = new Set(["rectangle", "polyline", "arc", "circle", "bezier"]);

const atomText = (node: Node | undefined): string | undefined => (node !== undefined && !isList(node) ? String(node.value) : undefined);
const yes = (node: List | undefined, fallback: boolean): boolean => (node === undefined ? fallback : atomText(node.children[0]) !== "no");

function xy(node: List | undefined): { x: number; y: number } {
	return { x: numberValue(node, 0) ?? 0, y: numberValue(node, 1) ?? 0 };
}

const pointsOf = (node: List | undefined): { x: number; y: number }[] => (node ? children(node, "xy").map(xy) : []);

/** `NAME_<unit>_<bodyStyle>` → its two numbers; undefined for a name of another shape. */
function subSymbolIndex(parentName: string, node: List): { unit: number; bodyStyle: number } | undefined {
	const name = stringValue(node) ?? "";
	const match = /^_(\d+)_(\d+)$/.exec(name.startsWith(parentName) ? name.slice(parentName.length) : "");
	return match ? { unit: Number(match[1]), bodyStyle: Number(match[2]) } : undefined;
}

/** Sub-symbols of the first body style (and the style-0 ones common to all styles). */
function subSymbols(symbol: List): { unit: number; node: List }[] {
	const name = stringValue(symbol) ?? "";
	const result: { unit: number; node: List }[] = [];
	for (const sub of children(symbol, "symbol")) {
		const index = subSymbolIndex(name, sub);
		if (index && index.bodyStyle <= 1) result.push({ unit: index.unit, node: sub });
	}
	return result;
}

function readPin(node: List, unit: number, symbolName: string): SymbolPin {
	const electrical = atomText(node.children[0]) ?? "";
	const shape = atomText(node.children[1]) ?? "";
	if (!(PIN_ELECTRICAL_TYPES as readonly string[]).includes(electrical)) throw new Error(`Symbol "${symbolName}": pin has unknown electrical type "${electrical}"`);
	if (!(PIN_SHAPES as readonly string[]).includes(shape)) throw new Error(`Symbol "${symbolName}": pin has unknown shape "${shape}"`);
	const at = child(node, "at");
	const angle = ((((numberValue(at, 2) ?? 0) % 360) + 360) % 360) as SymbolPin["angle"];
	const hide = child(node, "hide");
	return {
		number: stringValue(child(node, "number")) ?? "",
		name: stringValue(child(node, "name")) ?? "",
		electrical: electrical as PinElectrical,
		shape: shape as PinShape,
		unit,
		at: xy(at),
		angle,
		length: numberValue(child(node, "length")) ?? 0,
		// KiCad ≤ 8 wrote a bare `hide` token instead of `(hide yes)`.
		hidden: hide ? yes(hide, true) : node.children.some((entry) => !isList(entry) && entry.kind === "symbol" && entry.value === "hide"),
	};
}

function readShape(node: List, unit: number): SymbolShape {
	const stroke = child(node, "stroke");
	const strokeWidth = (stroke ? numberValue(child(stroke, "width")) : undefined) ?? 0;
	const kind = node.tag as SymbolShape["kind"];
	if (kind === "rectangle") return { kind, unit, strokeWidth, points: [xy(child(node, "start")), xy(child(node, "end"))] };
	if (kind === "arc") return { kind, unit, strokeWidth, points: [xy(child(node, "start")), xy(child(node, "mid")), xy(child(node, "end"))] };
	if (kind === "circle") {
		const centre = xy(child(node, "center"));
		const radius = numberValue(child(node, "radius")) ?? 0;
		return { kind, unit, strokeWidth, radius, points: [centre, { x: centre.x + radius, y: centre.y }] };
	}
	return { kind, unit, strokeWidth, points: pointsOf(child(node, "pts")) };
}

/** Body graphics of the symbol itself (not resolved through `extends`). */
function ownShapes(symbol: List): SymbolShape[] {
	const shapes: SymbolShape[] = [];
	for (const { unit, node } of subSymbols(symbol)) {
		for (const entry of node.children) if (isList(entry) && SHAPE_TAGS.has(entry.tag)) shapes.push(readShape(entry, unit));
	}
	return shapes;
}

/** Body graphics of a symbol, taken from its parent when it `extends` one. */
export function symbolShapes(symbol: SymbolModel): SymbolShape[] {
	return ownShapes(symbol.parentNode ?? symbol.node);
}

function shapeExtent(shape: SymbolShape): { x: number; y: number }[] {
	if (shape.kind !== "circle") return shape.points;
	const centre = shape.points[0] as { x: number; y: number };
	const r = shape.radius ?? 0;
	return [
		{ x: centre.x - r, y: centre.y - r },
		{ x: centre.x + r, y: centre.y + r },
	];
}

function boundingBox(shapes: readonly SymbolShape[]): SymbolModel["bodyBox"] {
	const points = shapes.flatMap(shapeExtent);
	if (points.length === 0) return { x1: 0, y1: 0, x2: 0, y2: 0 };
	return {
		x1: Math.min(...points.map((p) => p.x)),
		y1: Math.min(...points.map((p) => p.y)),
		x2: Math.max(...points.map((p) => p.x)),
		y2: Math.max(...points.map((p) => p.y)),
	};
}

function properties(symbol: List): Record<string, string> {
	const result: Record<string, string> = {};
	for (const property of children(symbol, "property")) {
		const name = stringValue(property);
		if (name !== undefined) result[name] = atomText(property.children[1]) ?? "";
	}
	return result;
}

/** Follows `extends` to the symbol that carries the pins and graphics. */
function rootOf(symbol: List, byName: ReadonlyMap<string, List>): List | undefined {
	let current = symbol;
	for (let depth = 0; depth < 16; depth++) {
		const parentName = stringValue(child(current, "extends"));
		if (parentName === undefined) return current;
		const parent = byName.get(parentName);
		if (!parent) return undefined;
		current = parent;
	}
	throw new Error(`Symbol "${stringValue(symbol)}": the extends chain is longer than 16 or circular`);
}

/**
 * Typed model of one `(symbol "NAME" …)` list. `byName` is the library the symbol lives in and is used to resolve
 * `(extends "PARENT")`; a derived symbol whose parent is not in it has no pins and an all-zero body box.
 */
export function symbolModel(node: List, byName: ReadonlyMap<string, List> = new Map()): SymbolModel {
	const name = stringValue(node);
	if (node.tag !== "symbol" || name === undefined) throw new Error(`symbolModel: expected a (symbol "NAME" …) list, found (${node.tag} …)`);
	const extendsName = stringValue(child(node, "extends"));
	const root = rootOf(node, byName);
	const subs = root ? subSymbols(root) : [];
	const pins = subs.flatMap(({ unit, node: sub }) => children(sub, "pin").map((pin) => readPin(pin, unit, name)));
	const model: SymbolModel = {
		name,
		unitCount: Math.max(1, ...subs.map((sub) => sub.unit)),
		properties: properties(node),
		pins,
		flags: {
			inBom: yes(child(node, "in_bom"), true),
			onBoard: yes(child(node, "on_board"), true),
			excludeFromSim: yes(child(node, "exclude_from_sim"), false),
			power: child(root ?? node, "power") !== undefined,
		},
		bodyBox: boundingBox(root ? ownShapes(root) : []),
		node,
	};
	if (extendsName !== undefined) {
		model.extends = extendsName;
		if (root && root !== node) model.parentNode = root;
	}
	return model;
}

/** Every symbol of a `.kicad_sym` text, in file order, with `extends` resolved inside the library. */
export function readSymbolLibrary(text: string): { version: number; symbols: SymbolModel[] } {
	const root = parse(text);
	if (root.tag !== "kicad_symbol_lib") throw new Error(`readSymbolLibrary: expected a (kicad_symbol_lib …) file, found (${root.tag} …)`);
	const nodes = children(root, "symbol");
	const byName = new Map(nodes.map((node) => [stringValue(node) ?? "", node]));
	return { version: numberValue(child(root, "version")) ?? 0, symbols: nodes.map((node) => symbolModel(node, byName)) };
}

/**
 * Reads a single-symbol library file as kept in the library repository (`symbols/<Name>.kicad_sym`). A file that
 * also holds the parents of a derived symbol is accepted when exactly one symbol is not a parent of another.
 */
export async function readSymbolFile(path: string): Promise<SymbolModel> {
	let symbols: SymbolModel[];
	try {
		symbols = readSymbolLibrary(await readFile(path, "utf8")).symbols;
	} catch (error) {
		throw new Error(`readSymbolFile: ${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
	const parents = new Set(symbols.map((symbol) => symbol.extends).filter((name) => name !== undefined));
	const leaves = symbols.filter((symbol) => !parents.has(symbol.name));
	if (leaves.length !== 1) throw new Error(`readSymbolFile: ${path} holds ${symbols.length} symbols (${leaves.length} that no other extends); expected a single-symbol file`);
	return leaves[0] as SymbolModel;
}

/** Pin connection point in symbol coordinates (Y up), i.e. `at` — the end a wire attaches to. */
export function pinEndpoint(pin: SymbolPin): { x: number; y: number } {
	return { x: pin.at.x, y: pin.at.y };
}

/** The end of the pin at the body: `at` moved `length` along `angle`. */
export function pinBodyEnd(pin: SymbolPin): { x: number; y: number } {
	const dx = pin.angle === 0 ? 1 : pin.angle === 180 ? -1 : 0;
	const dy = pin.angle === 90 ? 1 : pin.angle === 270 ? -1 : 0;
	return { x: pin.at.x + dx * pin.length, y: pin.at.y + dy * pin.length };
}

/** Which side of the body a pin sits on, from the direction it points. */
export function pinSide(pin: SymbolPin): "left" | "right" | "top" | "bottom" {
	return pin.angle === 0 ? "left" : pin.angle === 180 ? "right" : pin.angle === 270 ? "top" : "bottom";
}
