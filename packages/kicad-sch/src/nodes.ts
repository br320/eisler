import { KICAD_FORMAT } from "@eisler/contracts";
import { list, str, sym, yesNo } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import type { Mirror, Point, Rotation } from "./geometry.js";

/** KiCad's default schematic text size. */
export const TEXT_SIZE_MM = 1.27;

export type LabelKind = "local" | "global" | "hierarchical";
export type LabelShape = "input" | "output" | "bidirectional" | "tri_state" | "passive";
export type Justify = "left" | "right" | "top" | "bottom";

export const LABEL_TAGS: Record<LabelKind, string> = { local: "label", global: "global_label", hierarchical: "hierarchical_label" };

export function effects(options: { size?: number; justify?: readonly Justify[] } = {}): List {
	const size = options.size ?? TEXT_SIZE_MM;
	const justify = options.justify && options.justify.length > 0 ? list("justify", ...options.justify.map((word) => sym(word))) : undefined;
	return list("effects", list("font", list("size", size, size)), justify);
}

export interface FieldSpec {
	name: string;
	value: string;
	at: Point;
	angle: 0 | 90;
	hide: boolean;
	justify?: readonly Justify[];
}

export function propertyNode(field: FieldSpec): List {
	return list(
		"property",
		field.name,
		field.value,
		list("at", field.at.x, field.at.y, field.angle),
		field.hide ? list("hide", yesNo(true)) : undefined,
		list("show_name", yesNo(false)),
		list("do_not_autoplace", yesNo(false)),
		effects({ justify: field.justify ?? [] }),
	);
}

export function wireNode(from: Point, to: Point, uuid: string): List {
	return list("wire", list("pts", list("xy", from.x, from.y), list("xy", to.x, to.y)), list("stroke", list("width", 0), list("type", sym("default"))), list("uuid", uuid));
}

export function junctionNode(at: Point, uuid: string): List {
	return list("junction", list("at", at.x, at.y), list("diameter", 0), list("color", 0, 0, 0, 0), list("uuid", uuid));
}

export function noConnectNode(at: Point, uuid: string): List {
	return list("no_connect", list("at", at.x, at.y), list("uuid", uuid));
}

/** Text of a label at angle 0 runs right from its anchor, 90 up, 180 left, 270 down. */
function labelJustify(kind: LabelKind, rotation: Rotation): Justify[] {
	const horizontal: Justify = rotation === 180 || rotation === 270 ? "right" : "left";
	return kind === "local" ? [horizontal, "bottom"] : [horizontal];
}

export function labelNode(input: { kind: LabelKind; text: string; at: Point; rotation: Rotation; shape: LabelShape; uuid: string }): List {
	const { kind, text, at, rotation, uuid } = input;
	const position = list("at", at.x, at.y, rotation);
	const style = effects({ justify: labelJustify(kind, rotation) });
	if (kind === "local") return list("label", text, position, style, list("uuid", uuid));
	const shape = list("shape", sym(input.shape));
	if (kind === "hierarchical") return list("hierarchical_label", text, shape, position, style, list("uuid", uuid));
	const refs = list(
		"property",
		"Intersheetrefs",
		"${INTERSHEET_REFS}",
		list("at", at.x, at.y, 0),
		list("hide", yesNo(true)),
		list("show_name", yesNo(false)),
		list("do_not_autoplace", yesNo(false)),
		effects({ justify: [labelJustify(kind, rotation)[0] as Justify] }),
	);
	return list("global_label", text, shape, position, style, list("uuid", uuid), refs);
}

export function textNode(input: { text: string; at: Point; size: number; uuid: string }): List {
	return list("text", input.text, list("exclude_from_sim", yesNo(false)), list("at", input.at.x, input.at.y, 0), effects({ size: input.size, justify: ["left", "bottom"] }), list("uuid", input.uuid));
}

export interface SymbolNodeInput {
	libId: string;
	at: Point;
	rotation: Rotation;
	mirror?: Mirror;
	unit: number;
	inBom: boolean;
	onBoard: boolean;
	dnp: boolean;
	uuid: string;
	fields: readonly FieldSpec[];
	pins: readonly { number: string; uuid: string }[];
	project: string;
	instancePath: string;
	reference: string;
}

export function symbolNode(input: SymbolNodeInput): List {
	return list(
		"symbol",
		list("lib_id", input.libId),
		list("at", input.at.x, input.at.y, input.rotation),
		input.mirror ? list("mirror", sym(input.mirror)) : undefined,
		list("unit", input.unit),
		list("body_style", 1),
		list("exclude_from_sim", yesNo(false)),
		list("in_bom", yesNo(input.inBom)),
		list("on_board", yesNo(input.onBoard)),
		list("in_pos_files", yesNo(true)),
		list("dnp", yesNo(input.dnp)),
		list("uuid", input.uuid),
		...input.fields.map(propertyNode),
		...input.pins.map((pin) => list("pin", pin.number, list("uuid", pin.uuid))),
		instancesNode(input.project, list("path", input.instancePath, list("reference", input.reference), list("unit", input.unit))),
	);
}

export function instancesNode(project: string, path: List): List {
	return list("instances", list("project", project, path));
}

export interface SheetPinSpec {
	name: string;
	shape: LabelShape;
	at: Point;
	/** Which edge of the sheet symbol the pin sits on. */
	side: "left" | "right";
	uuid: string;
}

export function sheetPinNode(pin: SheetPinSpec): List {
	return list(
		"pin",
		pin.name,
		sym(pin.shape),
		list("at", pin.at.x, pin.at.y, pin.side === "left" ? 180 : 0),
		list("uuid", pin.uuid),
		effects({ justify: [pin.side === "left" ? "left" : "right"] }),
	);
}

export function sheetNode(input: { name: string; file: string; at: Point; size: { w: number; h: number }; uuid: string; project: string; parentPath: string; page: string }): List {
	const { at, size } = input;
	const field = (name: string, value: string, y: number, vertical: Justify): List =>
		list("property", name, value, list("at", at.x, y, 0), list("show_name", yesNo(false)), list("do_not_autoplace", yesNo(false)), effects({ justify: ["left", vertical] }));
	return list(
		"sheet",
		list("at", at.x, at.y),
		list("size", size.w, size.h),
		list("exclude_from_sim", yesNo(false)),
		list("in_bom", yesNo(true)),
		list("on_board", yesNo(true)),
		list("dnp", yesNo(false)),
		list("stroke", list("width", 0.1524), list("type", sym("solid"))),
		list("fill", list("color", 0, 0, 0, 0)),
		list("uuid", input.uuid),
		field("Sheetname", input.name, at.y - 0.7116, "bottom"),
		field("Sheetfile", input.file, at.y + size.h + 0.5846, "top"),
		instancesNode(input.project, list("path", input.parentPath, list("page", input.page))),
	);
}

export interface TitleBlock {
	title?: string;
	date?: string;
	revision?: string;
	company?: string;
	comments?: readonly string[];
}

export function titleBlockNode(block: TitleBlock): List {
	return list(
		"title_block",
		block.title ? list("title", block.title) : undefined,
		block.date ? list("date", block.date) : undefined,
		block.revision ? list("rev", block.revision) : undefined,
		block.company ? list("company", block.company) : undefined,
		...(block.comments ?? []).map((comment, index) => (comment ? list("comment", index + 1, comment) : undefined)),
	);
}

export function newSchematicRoot(input: { uuid: string; paper: string; title?: TitleBlock; isRoot: boolean }): List {
	return list(
		"kicad_sch",
		list("version", KICAD_FORMAT.schematic),
		list("generator", KICAD_FORMAT.generator),
		list("generator_version", KICAD_FORMAT.generatorVersion),
		list("uuid", input.uuid),
		list("paper", str(input.paper)),
		input.title && Object.values(input.title).some(Boolean) ? titleBlockNode(input.title) : undefined,
		list("lib_symbols"),
		input.isRoot ? list("sheet_instances", list("path", "/", list("page", "1"))) : undefined,
	);
}
