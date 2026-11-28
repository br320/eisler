import { readFile } from "node:fs/promises";
import { child, children, isList, numberValue, parse, serialize, str, stringValue } from "@eisler/kicad-core";
import type { List, Node } from "@eisler/kicad-core";
import { symbolModel, symbolShapes } from "@eisler/kicad-lib";
import type { SymbolModel, SymbolPin } from "@eisler/kicad-lib";
import { add, isRotation, normaliseBox, placeVector } from "./geometry.js";
import type { Box, Mirror, Point, Rotation } from "./geometry.js";
import type { LabelKind } from "./nodes.js";

export interface PlacedPin {
	number: string;
	name: string;
	/** Absolute connection point. */
	at: Point;
}

export interface PlacedSymbol {
	ref: string;
	libId: string;
	value: string;
	footprint: string;
	unit: number;
	at: Point;
	rotation: Rotation;
	mirror?: Mirror;
	/** Every property of the placed symbol, Reference / Value / Footprint included. */
	fields: Record<string, string>;
	dnp: boolean;
	inBom: boolean;
	onBoard: boolean;
	uuid: string;
	/** `/` for the root sheet, `/<name>/` below it (KiCad's human sheet path). */
	sheet: string;
	pins: PlacedPin[];
}

export interface WireItem {
	from: Point;
	to: Point;
	uuid: string;
}
export interface LabelItem {
	kind: LabelKind;
	text: string;
	at: Point;
	rotation: Rotation;
	uuid: string;
}
export interface SheetItem {
	name: string;
	file: string;
	at: Point;
	size: { w: number; h: number };
	pins: { name: string; at: Point; type: string }[];
	uuid: string;
}

/** One `.kicad_sch` file. */
export interface SchematicDoc {
	readonly path: string;
	readonly root: List;
	readonly uuid: string;
	symbols(): PlacedSymbol[];
	wires(): WireItem[];
	labels(): LabelItem[];
	junctions(): Point[];
	noConnects(): Point[];
	sheets(): SheetItem[];
}

/**
 * Top-level item order of a KiCad 10 schematic: by kind in these groups, then by uuid. Read off the files KiCad
 * 10.0 saved (demos) and confirmed with `sch upgrade --force`, which leaves a file written this way unchanged.
 * Wires, buses and graphic lines are one kind to KiCad and interleave by uuid.
 */
const ITEM_GROUPS: readonly (readonly string[])[] = [
	["text"],
	["text_box"],
	["junction"],
	["no_connect"],
	["bus_entry"],
	["wire", "bus", "polyline"],
	["rectangle", "circle", "arc", "bezier"],
	["image"],
	["table"],
	["label"],
	["global_label"],
	["hierarchical_label"],
	["rule_area"],
	["netclass_flag", "directive_label"],
	["symbol"],
	["sheet"],
];
const HEADER_TAGS = new Set(["version", "generator", "generator_version", "uuid", "paper", "title_block", "lib_symbols"]);
const TRAILER_TAGS = new Set(["sheet_instances", "symbol_instances", "embedded_fonts", "embedded_files"]);

const atomText = (node: Node | undefined): string | undefined => (node !== undefined && !isList(node) ? String(node.value) : undefined);
const flag = (node: List, tag: string, fallback: boolean): boolean => {
	const value = stringValue(child(node, tag));
	return value === undefined ? fallback : value === "yes";
};
export const pointOf = (node: List | undefined): Point => ({ x: numberValue(node, 0) ?? 0, y: numberValue(node, 1) ?? 0 });
const rotationOf = (node: List | undefined): Rotation => {
	const angle = (((numberValue(node, 2) ?? 0) % 360) + 360) % 360;
	return isRotation(angle) ? angle : 0;
};
export const uuidOf = (node: List): string => stringValue(child(node, "uuid")) ?? "";
export const libIdOf = (node: List): string => stringValue(child(node, "lib_id")) ?? "";

/** Value of a `(property "name" "value" …)` child. */
export function propertyValue(node: List, name: string): string | undefined {
	const property = children(node, "property").find((entry) => stringValue(entry) === name);
	return property ? (atomText(property.children[1]) ?? "") : undefined;
}

/** End points of a `(wire (pts (xy …) (xy …)) …)`. */
export function wirePoints(node: List): { from: Point; to: Point } {
	const points = children(child(node, "pts") ?? node, "xy").map(pointOf);
	return { from: points[0] ?? { x: 0, y: 0 }, to: points[points.length - 1] ?? { x: 0, y: 0 } };
}

export function mirrorOf(node: List): Mirror | undefined {
	const mirror = stringValue(child(node, "mirror"));
	return mirror === "x" || mirror === "y" ? mirror : undefined;
}

/** Pins of one unit (and the pins common to all units), at their absolute connection points. */
export function placePins(model: SymbolModel, unit: number, at: Point, rotation: Rotation, mirror?: Mirror): (PlacedPin & { pin: SymbolPin; outward: Point })[] {
	return model.pins
		.filter((pin) => pin.unit === 0 || pin.unit === unit)
		.map((pin) => {
			const towardsBody = pin.angle === 0 ? { x: 1, y: 0 } : pin.angle === 180 ? { x: -1, y: 0 } : pin.angle === 90 ? { x: 0, y: 1 } : { x: 0, y: -1 };
			return {
				number: pin.number,
				name: pin.name,
				at: add(at, placeVector(pin.at, rotation, mirror)),
				pin,
				outward: placeVector({ x: -towardsBody.x, y: -towardsBody.y }, rotation, mirror),
			};
		});
}

/** Body box of a placed symbol in schematic coordinates. Undefined for a symbol without body graphics. */
export function placeBody(model: SymbolModel, at: Point, rotation: Rotation, mirror?: Mirror): Box | undefined {
	const { x1, y1, x2, y2 } = model.bodyBox;
	if (x1 === x2 && y1 === y2) return undefined;
	return normaliseBox(add(at, placeVector({ x: x1, y: y1 }, rotation, mirror)), add(at, placeVector({ x: x2, y: y2 }, rotation, mirror)));
}

/** One box per body graphic of the placed unit: what a wire must not run over. Finer than the overall body box. */
export function placeShapes(model: SymbolModel, unit: number, at: Point, rotation: Rotation, mirror?: Mirror): Box[] {
	return symbolShapes(model)
		.filter((shape) => shape.unit === 0 || shape.unit === unit)
		.map((shape) => {
			const centre = shape.points[0] ?? { x: 0, y: 0 };
			const radius = shape.radius ?? 0;
			const extent = shape.kind === "circle" ? [{ x: centre.x - radius, y: centre.y - radius }, { x: centre.x + radius, y: centre.y + radius }] : shape.points;
			const placed = extent.map((point) => add(at, placeVector(point, rotation, mirror)));
			return { x1: Math.min(...placed.map((p) => p.x)), y1: Math.min(...placed.map((p) => p.y)), x2: Math.max(...placed.map((p) => p.x)), y2: Math.max(...placed.map((p) => p.y)) };
		});
}

export class Schematic implements SchematicDoc {
	readonly path: string;
	readonly root: List;
	/** Human sheet path of this file in its project (`/` when opened on its own). */
	readonly sheet: string;
	/** File text as loaded; empty for a document that does not exist on disk yet. */
	readonly loadedText: string;
	private models = new Map<List, SymbolModel>();

	constructor(path: string, root: List, sheet = "/", loadedText = "") {
		if (root.tag !== "kicad_sch") throw new Error(`${path}: expected a (kicad_sch …) file, found (${root.tag} …)`);
		this.path = path;
		this.root = root;
		this.sheet = sheet;
		this.loadedText = loadedText;
	}

	get uuid(): string {
		return uuidOf(this.root);
	}

	items(tag: string): List[] {
		return children(this.root, tag);
	}

	/** The embedded library symbol a placed symbol uses, as a model with bare (nickname-free) naming. */
	libraryModel(libId: string): SymbolModel | undefined {
		const libSymbols = child(this.root, "lib_symbols");
		const node = libSymbols ? children(libSymbols, "symbol").find((entry) => stringValue(entry) === libId) : undefined;
		if (!node) return undefined;
		let model = this.models.get(node);
		if (!model) {
			// Sub-symbols are named without the nickname (`R_1_1` inside `eisler:R`), which is what symbolModel matches on.
			const bareName = libId.slice(libId.indexOf(":") + 1);
			model = symbolModel({ ...node, children: [str(bareName), ...node.children.slice(1)] });
			this.models.set(node, model);
		}
		return model;
	}

	placed(node: List): PlacedSymbol {
		const libId = libIdOf(node);
		const at = pointOf(child(node, "at"));
		const rotation = rotationOf(child(node, "at"));
		const mirror = mirrorOf(node);
		const unit = numberValue(child(node, "unit")) ?? 1;
		const fields: Record<string, string> = {};
		for (const property of children(node, "property")) fields[stringValue(property) ?? ""] = atomText(property.children[1]) ?? "";
		const model = this.libraryModel(libId);
		const symbol: PlacedSymbol = {
			ref: fields.Reference ?? "",
			libId,
			value: fields.Value ?? "",
			footprint: fields.Footprint ?? "",
			unit,
			at,
			rotation,
			fields,
			dnp: flag(node, "dnp", false),
			inBom: flag(node, "in_bom", true),
			onBoard: flag(node, "on_board", true),
			uuid: uuidOf(node),
			sheet: this.sheet,
			pins: model ? placePins(model, unit, at, rotation, mirror).map(({ number, name, at: position }) => ({ number, name, at: position })) : [],
		};
		if (mirror) symbol.mirror = mirror;
		return symbol;
	}

	symbols(): PlacedSymbol[] {
		return this.items("symbol").map((node) => this.placed(node));
	}

	wires(): WireItem[] {
		return this.items("wire").map((node) => ({ ...wirePoints(node), uuid: uuidOf(node) }));
	}

	labels(): LabelItem[] {
		const read = (kind: LabelKind, tag: string): LabelItem[] =>
			this.items(tag).map((node) => ({ kind, text: stringValue(node) ?? "", at: pointOf(child(node, "at")), rotation: rotationOf(child(node, "at")), uuid: uuidOf(node) }));
		return [...read("local", "label"), ...read("global", "global_label"), ...read("hierarchical", "hierarchical_label")];
	}

	junctions(): Point[] {
		return this.items("junction").map((node) => pointOf(child(node, "at")));
	}

	noConnects(): Point[] {
		return this.items("no_connect").map((node) => pointOf(child(node, "at")));
	}

	sheets(): SheetItem[] {
		return this.items("sheet").map((node) => ({
			name: propertyValue(node, "Sheetname") ?? "",
			file: propertyValue(node, "Sheetfile") ?? "",
			at: pointOf(child(node, "at")),
			size: { w: numberValue(child(node, "size"), 0) ?? 0, h: numberValue(child(node, "size"), 1) ?? 0 },
			pins: children(node, "pin").map((pin) => ({ name: stringValue(pin) ?? "", at: pointOf(child(pin, "at")), type: atomText(pin.children[1]) ?? "" })),
			uuid: uuidOf(node),
		}));
	}

	add(node: List): void {
		this.root.children.push(node);
	}

	remove(node: List): void {
		this.root.children = this.root.children.filter((entry) => entry !== node);
	}

	replace(old: List, replacement: List): void {
		this.root.children = this.root.children.map((entry) => (entry === old ? replacement : entry));
	}

	/** Puts the top-level children into KiCad's save order. Unknown tags keep their relative place before the trailer. */
	private normalise(): void {
		const rank = (node: Node): number => {
			if (!isList(node)) return 0;
			if (HEADER_TAGS.has(node.tag)) return 0;
			if (TRAILER_TAGS.has(node.tag)) return 2;
			return 1;
		};
		const header = this.root.children.filter((node) => rank(node) === 0);
		const trailer = this.root.children.filter((node) => rank(node) === 2);
		const items = this.root.children.filter((node): node is List => rank(node) === 1);
		const order = (node: List): number => {
			const index = ITEM_GROUPS.findIndex((group) => group.includes(node.tag));
			return index === -1 ? ITEM_GROUPS.length : index;
		};
		const keyed = items.map((node, index) => ({ node, index, order: order(node), uuid: uuidOf(node) }));
		keyed.sort((a, b) => a.order - b.order || (a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : a.index - b.index));
		this.root.children = [...header, ...keyed.map((entry) => entry.node), ...trailer];
	}

	/** File text in KiCad 10 formatting and item order. */
	text(): string {
		this.normalise();
		return serialize(this.root);
	}
}

/** Reads one schematic file. Standalone documents report their symbols on sheet `/`. */
export async function openSchematic(path: string, sheet = "/"): Promise<Schematic> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		throw new Error(`Schematic ${path} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
	}
	return new Schematic(path, parse(text, { file: path }), sheet, text);
}
