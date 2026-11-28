import { readFile } from "node:fs/promises";
import { child, children, isList, numberValue, parse, stringValue } from "@eisler/kicad-core";
import type { List, Node } from "@eisler/kicad-core";
import type { Box, FootprintModel, Pad, Vec3 } from "./types.js";

export interface Point {
	x: number;
	y: number;
}

/** A footprint graphic in footprint coordinates (Y down). */
export interface FootprintGraphic {
	kind: "line" | "rect" | "circle" | "arc" | "poly" | "curve";
	layer: string;
	strokeWidth: number;
	filled: boolean;
	/** line: start, end. rect: two corners. circle: centre, a point on it. arc: start, mid, end. poly / curve: its points. */
	points: Point[];
}

/** A text or field of a footprint. */
export interface FootprintText {
	/** Field name (`Reference`, `Value`, …) or undefined for an `fp_text`. */
	field?: string;
	text: string;
	layer: string;
	at: Point;
	angle: number;
	height: number;
	/** Undefined when the file gives none (KiCad then derives it from the height). */
	thickness?: number;
	hidden: boolean;
}

const GRAPHIC_TAGS: Record<string, FootprintGraphic["kind"]> = { fp_line: "line", fp_rect: "rect", fp_circle: "circle", fp_arc: "arc", fp_poly: "poly", fp_curve: "curve" };

const atomText = (node: Node | undefined): string | undefined => (node !== undefined && !isList(node) ? String(node.value) : undefined);
const point = (node: List | undefined): Point => ({ x: numberValue(node, 0) ?? 0, y: numberValue(node, 1) ?? 0 });
const sub = (node: List | undefined, tag: string): List | undefined => (node ? child(node, tag) : undefined);

function isHidden(node: List): boolean {
	const hide = child(node, "hide") ?? sub(child(node, "effects"), "hide");
	if (hide) return atomText(hide.children[0]) !== "no";
	return node.children.some((entry) => !isList(entry) && entry.kind === "symbol" && entry.value === "hide");
}

function readGraphic(node: List): FootprintGraphic {
	const kind = GRAPHIC_TAGS[node.tag] as FootprintGraphic["kind"];
	const fill = atomText(child(node, "fill")?.children[0]);
	let points: Point[];
	if (kind === "poly" || kind === "curve") points = children(child(node, "pts") ?? node, "xy").map(point);
	else if (kind === "circle") points = [point(child(node, "center")), point(child(node, "end"))];
	else if (kind === "arc") points = [point(child(node, "start")), point(child(node, "mid")), point(child(node, "end"))];
	else points = [point(child(node, "start")), point(child(node, "end"))];
	return {
		kind,
		layer: stringValue(child(node, "layer")) ?? "",
		strokeWidth: numberValue(sub(child(node, "stroke"), "width")) ?? numberValue(child(node, "width")) ?? 0,
		filled: fill !== undefined && fill !== "no" && fill !== "none",
		points,
	};
}

function readText(node: List): FootprintText {
	const isField = node.tag === "property";
	const at = child(node, "at");
	const font = sub(child(node, "effects"), "font");
	const text: FootprintText = {
		text: atomText(node.children[1]) ?? "",
		layer: stringValue(child(node, "layer")) ?? "",
		at: point(at),
		angle: numberValue(at, 2) ?? 0,
		height: numberValue(sub(font, "size"), 0) ?? 0,
		hidden: isHidden(node),
	};
	if (isField) text.field = stringValue(node) ?? "";
	const thickness = numberValue(sub(font, "thickness"));
	if (thickness !== undefined) text.thickness = thickness;
	return text;
}

/** Every graphic item of the footprint, in file order. */
export function footprintGraphics(footprint: FootprintModel): FootprintGraphic[] {
	return footprint.node.children.filter((entry): entry is List => isList(entry) && entry.tag in GRAPHIC_TAGS).map(readGraphic);
}

/** Fields (properties) and `fp_text` items, in file order. Text boxes and dimensions are not included. */
export function footprintTexts(footprint: FootprintModel): FootprintText[] {
	return footprint.node.children.filter((entry): entry is List => isList(entry) && (entry.tag === "fp_text" || entry.tag === "property")).map(readText);
}

function readPad(node: List, footprintName: string): Pad {
	const type = atomText(node.children[1]) ?? "";
	const shape = atomText(node.children[2]) ?? "";
	if (!["smd", "thru_hole", "np_thru_hole", "connect"].includes(type)) throw new Error(`Footprint "${footprintName}": pad has unknown type "${type}"`);
	const at = child(node, "at");
	const size = child(node, "size");
	const pad: Pad = {
		number: atomText(node.children[0]) ?? "",
		type: type as Pad["type"],
		// KiCad also has `trapezoid`; it is reported as `custom` so callers treat its outline as unknown.
		shape: (["rect", "roundrect", "oval", "circle"].includes(shape) ? shape : "custom") as Pad["shape"],
		at: point(at),
		angle: numberValue(at, 2) ?? 0,
		size: { x: numberValue(size, 0) ?? 0, y: numberValue(size, 1) ?? numberValue(size, 0) ?? 0 },
		layers: (child(node, "layers")?.children ?? []).map((entry) => atomText(entry) ?? ""),
	};
	const drill = child(node, "drill");
	if (drill) {
		const numbers = drill.children.filter((entry) => !isList(entry) && entry.kind === "number").map((entry) => (entry as { value: number }).value);
		const oval = drill.children.some((entry) => !isList(entry) && entry.value === "oval");
		if (numbers[0] !== undefined) {
			pad.drill = { x: numbers[0] };
			if (numbers[1] !== undefined) pad.drill.y = numbers[1];
			if (oval) pad.drill.oval = true;
		}
	}
	const ratio = numberValue(child(node, "roundrect_rratio"));
	if (ratio !== undefined) pad.roundrectRatio = ratio;
	const paste = numberValue(child(node, "solder_paste_margin_ratio"));
	if (paste !== undefined) pad.pasteMarginRatio = paste;
	const mask = numberValue(child(node, "solder_mask_margin"));
	if (mask !== undefined) pad.maskMargin = mask;
	return pad;
}

/** Axis-aligned box a pad's copper fits in (exact for 0/90/180/270°, the enclosing box otherwise). */
export function padBox(pad: Pad): Box {
	const radians = (pad.angle * Math.PI) / 180;
	const [cos, sin] = [Math.abs(Math.cos(radians)), Math.abs(Math.sin(radians))];
	const halfX = (pad.size.x * cos + pad.size.y * sin) / 2;
	const halfY = (pad.size.x * sin + pad.size.y * cos) / 2;
	return { x1: pad.at.x - halfX, y1: pad.at.y - halfY, x2: pad.at.x + halfX, y2: pad.at.y + halfY };
}

export function boxOf(points: readonly Point[]): Box | undefined {
	if (points.length === 0) return undefined;
	return {
		x1: Math.min(...points.map((p) => p.x)),
		y1: Math.min(...points.map((p) => p.y)),
		x2: Math.max(...points.map((p) => p.x)),
		y2: Math.max(...points.map((p) => p.y)),
	};
}

/** Points that bound a graphic (a circle contributes its bounding square, an arc its three defining points). */
export function graphicExtent(graphic: FootprintGraphic): Point[] {
	if (graphic.kind !== "circle") return graphic.points;
	const [centre, on] = graphic.points as [Point, Point];
	const r = Math.hypot(on.x - centre.x, on.y - centre.y);
	return [
		{ x: centre.x - r, y: centre.y - r },
		{ x: centre.x + r, y: centre.y + r },
	];
}

function layerBox(graphics: readonly FootprintGraphic[], layers: readonly string[]): Box | undefined {
	return boxOf(graphics.filter((graphic) => layers.includes(graphic.layer)).flatMap(graphicExtent));
}

function xyz(node: List | undefined, fallback: number): Vec3 {
	const inner = sub(node, "xyz");
	return { x: numberValue(inner, 0) ?? fallback, y: numberValue(inner, 1) ?? fallback, z: numberValue(inner, 2) ?? fallback };
}

/** Typed model of a `(footprint "NAME" …)` list (a `.kicad_mod` root or a footprint taken from a board). */
export function footprintModel(node: List): FootprintModel {
	const name = stringValue(node);
	if (node.tag !== "footprint" || name === undefined) throw new Error(`footprintModel: expected a (footprint "NAME" …) list, found (${node.tag} …)`);
	const attributes = (child(node, "attr")?.children ?? []).map((entry) => atomText(entry) ?? "");
	const properties: Record<string, string> = {};
	for (const property of children(node, "property")) {
		const key = stringValue(property);
		if (key !== undefined) properties[key] = atomText(property.children[1]) ?? "";
	}
	const pads = children(node, "pad").map((pad) => readPad(pad, name));
	const model: FootprintModel = {
		name,
		attr: attributes.includes("smd") ? "smd" : attributes.includes("through_hole") ? "through_hole" : "unspecified",
		attributes,
		description: stringValue(child(node, "descr")) ?? "",
		tags: stringValue(child(node, "tags")) ?? "",
		properties,
		pads,
		padBox: boxOf(pads.flatMap((pad) => [{ x: padBox(pad).x1, y: padBox(pad).y1 }, { x: padBox(pad).x2, y: padBox(pad).y2 }])) ?? { x1: 0, y1: 0, x2: 0, y2: 0 },
		models: children(node, "model").map((entry) => ({
			path: stringValue(entry) ?? "",
			offset: xyz(child(entry, "offset") ?? child(entry, "at"), 0),
			scale: xyz(child(entry, "scale"), 1),
			rotate: xyz(child(entry, "rotate"), 0),
		})),
		node,
	};
	const graphics = footprintGraphics(model);
	const courtyard = layerBox(graphics, ["F.CrtYd"]) ?? layerBox(graphics, ["B.CrtYd"]);
	const body = layerBox(graphics, ["F.Fab"]) ?? layerBox(graphics, ["B.Fab"]);
	const silk = layerBox(graphics, ["F.SilkS"]) ?? layerBox(graphics, ["B.SilkS"]);
	if (courtyard) model.courtyard = courtyard;
	if (body) model.bodyBox = body;
	if (silk) model.silkBox = silk;
	return model;
}

export function readFootprint(text: string): FootprintModel {
	return footprintModel(parse(text));
}

export async function readFootprintFile(path: string): Promise<FootprintModel> {
	try {
		return footprintModel(parse(await readFile(path, "utf8"), { file: path }));
	} catch (error) {
		throw new Error(`readFootprintFile: ${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
}
