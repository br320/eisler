import { existsSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { PART_FIELDS } from "@eisler/contracts";
import type { ProjectPaths } from "@eisler/contracts";
import { child, children, deterministicUuid, list, newProject, numberValue, setChild, str, stringValue, writeProject, yesNo } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import type { SymbolModel } from "@eisler/kicad-lib";
import type { KicadRunner } from "@eisler/kicad-runner";
import { writeFileAtomic } from "@eisler/store";
import { embedSymbol, libId, loadProject, missingSymbolMessage } from "./context.js";
import type { ProjectSchematics, ResolvedPoint, SheetEntry, SymbolEntry } from "./context.js";
import { libIdOf, mirrorOf, placeBody, placePins, pointOf, propertyValue, Schematic, uuidOf, wirePoints } from "./doc.js";
import type { LabelItem, PlacedPin, WireItem } from "./doc.js";
import { add, boxesOverlap, GRID_MM, insideSegment, isRotation, normaliseBox, onSegment, PAPER_SIZES, placeVector, pointKey, samePoint, scale, showPoint, snap, snapPoint, unionBox } from "./geometry.js";
import type { Box, Mirror, Point, Rotation } from "./geometry.js";
import { LABEL_TAGS, labelNode, newSchematicRoot, noConnectNode, propertyNode, sheetNode, sheetPinNode, symbolNode, TEXT_SIZE_MM, textNode, titleBlockNode, wireNode } from "./nodes.js";
import type { FieldSpec, Justify, LabelKind, LabelShape, TitleBlock } from "./nodes.js";
import { findRoute } from "./route.js";
import { checkNetNames, checkStubEnd, drawPath, ObstructionError, orthogonalPath, pruneJunctions, settleJunction } from "./wiring.js";

export interface PartInfo {
	ipn: string;
	/** Bare symbol name in the Eisler library (no nickname). */
	symbol: string;
	/** Bare footprint name in the Eisler library (no nickname). */
	footprint: string;
	value: string;
	mpn?: string;
	manufacturer?: string;
	datasheet?: string;
	description?: string;
}

export interface SchematicDeps {
	kicad: KicadRunner;
	/** Looks a part up by internal part number (the app wires this to the parts package). */
	resolvePart: (ipn: string) => Promise<PartInfo | undefined>;
}

/** `U3.7` (ref.pinNumber) or `U3.VIN` (ref.pinName when unique). `<sheet name>.<pin>` names a hierarchical sheet pin. */
export type PinRef = string;

export interface Changed {
	changed: boolean;
	/** Project-relative paths of the files written. */
	files: string[];
	warnings: string[];
	/**
	 * Where the change is: the sheet in KiCad's path form (`/`, `/<name>/…/`), that sheet's project-relative file, and
	 * the point as written (snapped; a pin reference resolved) when the call has one.
	 */
	focus?: { sheet: string; file: string; at?: Point };
}

export interface AddSymbolInput {
	ref: string;
	ipn?: string;
	/** Library symbol name for things that are not parts: power symbols, mounting holes. */
	symbol?: string;
	sheet?: string;
	/** Symbol origin; give this or `attach`. */
	at?: Point;
	/** Place the part against a pin of another part and wire it there, instead of giving `at`. */
	attach?: AttachInput;
	rotation?: Rotation;
	mirror?: Mirror;
	unit?: number;
	value?: string;
	dnp?: boolean;
	fields?: Record<string, string>;
}

export type Direction = "out" | "up" | "down" | "left" | "right";

export interface AttachInput {
	/** The pin to attach to, `U1.COMP`. */
	to: PinRef;
	/** Pin of the new part that faces `to` (default its first pin). */
	pin?: string;
	/** Length of the wire from `to` out to the new part's pin, mm (default 5.08; 0 puts the pins on each other). */
	distance?: number;
	/** Way the new part extends from its attached pin: "out" continues the target pin's direction (series part), or a sheet direction (a capacitor hanging "down" to ground). Default "out". */
	direction?: Direction;
}

export type FieldSide = "left" | "right" | "above" | "below";

export interface MoveFieldInput {
	ref: string;
	unit?: number;
	/** Place Reference and Value together on this side of the body. */
	side?: FieldSide;
	/** One field to place exactly (with `at`): "Reference", "Value" or another field name. */
	field?: string;
	at?: Point;
	/** Text reads vertically (bottom to top) instead of horizontally. */
	vertical?: boolean;
	justify?: "left" | "right" | "center";
	hide?: boolean;
}

/** Each editing function loads the files, applies the change, writes atomically, and is idempotent. */
export interface SchematicEditor {
	createProject(input: { title: string; company?: string; revision?: string; paper?: "A4" | "A3" }): Promise<Changed>;
	addSheet(input: { name: string; file?: string; parent?: string; at: Point; size?: { w: number; h: number } }): Promise<Changed>;
	addSymbol(input: AddSymbolInput): Promise<Changed & { pins: PlacedPin[]; attached?: string }>;
	moveSymbol(input: { ref: string; unit?: number; at: Point; rotation?: Rotation; mirror?: Mirror | "none"; dragWires?: boolean }): Promise<Changed>;
	moveField(input: MoveFieldInput): Promise<Changed>;
	setFields(input: { ref: string; fields?: Record<string, string>; value?: string; dnp?: boolean }): Promise<Changed>;
	removeSymbol(input: { ref: string; cascade?: boolean }): Promise<Changed>;
	addPower(input: { net: string; at: PinRef | Point; sheet?: string; rotation?: Rotation }): Promise<Changed>;
	connect(input: { from: PinRef | Point; to: PinRef | Point; via?: Point[]; sheet?: string }): Promise<Changed>;
	label(input: { net: string; at: PinRef | Point; kind?: LabelKind; shape?: LabelShape; stubMm?: number; sheet?: string }): Promise<Changed>;
	noConnect(input: { pin: PinRef }): Promise<Changed>;
	removeWire(input: { at: Point; sheet?: string } | { uuid: string }): Promise<Changed>;
	removeLabel(input: { net: string; at?: Point; sheet?: string }): Promise<Changed>;
	addText(input: { text: string; at: Point; sizeMm?: number; sheet?: string; key: string }): Promise<Changed>;
	annotate(input?: { sheet?: string }): Promise<Changed & { assigned: Record<string, string> }>;
	setTitleBlock(input: { title?: string; revision?: string; date?: string; company?: string; comments?: string[]; sheet?: string }): Promise<Changed>;
}

const DEFAULT_STUB_MM = 2.54;
const SHEET_PIN_PITCH_MM = 2.54;
const FIELD_GAP_MM = 1.27;
/** Approximate advance of one character of KiCad's default 1.27 mm schematic text. */
const CHAR_MM = 1.2;

const projectRelative = (project: ProjectPaths, file: string): string => relative(project.root, file).split("\\").join("/");

function requirePoint(value: unknown, what: string): Point {
	const point = value as Partial<Point> | null | undefined;
	if (typeof point?.x !== "number" || typeof point?.y !== "number" || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
		throw new Error(`${what} must be a point { x, y } in mm, got ${JSON.stringify(value)}.`);
	}
	return { x: point.x, y: point.y };
}

function snapped(value: Point, what: string, warnings: string[]): Point {
	const point = requirePoint(value, what);
	const result = snapPoint(point);
	if (!samePoint(result, point)) warnings.push(`${what} ${showPoint(point)} is off the ${GRID_MM} mm grid; snapped to ${showPoint(result)}.`);
	return result;
}

function requireText(value: unknown, what: string): string {
	if (typeof value !== "string" || value.trim() === "") throw new Error(`${what} must be a non-empty string.`);
	return value;
}

function requireRotation(value: unknown): Rotation {
	if (value === undefined) return 0;
	if (!isRotation(value)) throw new Error(`rotation must be 0, 90, 180 or 270 (degrees, counter-clockwise), got ${JSON.stringify(value)}.`);
	return value;
}

function requireMirror(value: unknown): Mirror | undefined {
	if (value === undefined || value === "x" || value === "y") return value;
	throw new Error(`mirror must be "x" (flip top/bottom) or "y" (flip left/right), got ${JSON.stringify(value)}.`);
}

function focusOn(context: ProjectSchematics, sheet: SheetEntry, at?: Point): { focus: NonNullable<Changed["focus"]> } {
	const focus = { sheet: sheet.path, file: projectRelative(context.project, sheet.doc.path) };
	return { focus: at ? { ...focus, at } : focus };
}

function offPageWarning(sheet: SheetEntry, box: Box | undefined, what: string, warnings: string[]): void {
	const paper = stringValue(child(sheet.doc.root, "paper")) ?? "A4";
	const size = PAPER_SIZES[paper];
	if (!box || !size) return;
	if (box.x1 < 0 || box.y1 < 0 || box.x2 > size.w || box.y2 > size.h) warnings.push(`${what} lies partly or wholly outside the ${paper} page (${size.w} × ${size.h} mm) of ${sheet.path}; move it onto the page (sch_find_space finds free room).`);
}

// ── placed symbols ───────────────────────────────────────────────────

interface SymbolSpec {
	ref: string;
	unit: number;
	at: Point;
	rotation: Rotation;
	mirror?: Mirror;
	dnp: boolean;
	/** `eisler:<name>` for what these tools place; a symbol KiCad placed from another library keeps its own. */
	libId: string;
	inBom: boolean;
	onBoard: boolean;
	/** Field values in file order; Reference first. */
	values: [string, string][];
	uuid: string;
	pinUuids: Map<string, string>;
}

/** Writes `left` so that it still reads left-justified after KiCad applies the symbol's rotation and mirror to the field. */
function storedJustify(wanted: "left" | "right", angle: 0 | 90, rotation: Rotation, mirror?: Mirror): Justify {
	const direction = placeVector(angle === 0 ? { x: 1, y: 0 } : { x: 0, y: 1 }, rotation, mirror);
	const flipped = direction.x < 0;
	return flipped === (wanted === "left") ? "right" : "left";
}

/** Reference and Value beside the body (right of it, or above / below when pins leave to the right); everything else hidden at the origin. */
function layoutFields(model: SymbolModel, spec: SymbolSpec): FieldSpec[] {
	const { at, rotation, mirror } = spec;
	const body: Box = placeBody(model, at, rotation, mirror) ?? { x1: at.x - GRID_MM, y1: at.y - GRID_MM, x2: at.x + GRID_MM, y2: at.y + GRID_MM };
	const pins = placePins(model, spec.unit, at, rotation, mirror);
	const exits = (dx: number, dy: number): boolean => pins.some((pin) => pin.outward.x === dx && pin.outward.y === dy);
	const centre = { x: snap((body.x1 + body.x2) / 2, 0.01), y: snap((body.y1 + body.y2) / 2, 0.01) };
	const angle: 0 | 90 = rotation === 90 || rotation === 270 ? 90 : 0;
	const left = [storedJustify("left", angle, rotation, mirror)];
	let reference: { at: Point; justify: Justify[] };
	let value: { at: Point; justify: Justify[] };
	if (model.flags.power) {
		const above = centre.y < at.y - 0.01 || (Math.abs(centre.y - at.y) <= 0.01 && body.y1 < at.y - 0.01);
		value = { at: { x: at.x, y: above ? body.y1 - 1.5 * FIELD_GAP_MM : body.y2 + 1.5 * FIELD_GAP_MM }, justify: [] };
		reference = value;
	} else if (!exits(1, 0)) {
		reference = { at: { x: body.x2 + FIELD_GAP_MM, y: centre.y - FIELD_GAP_MM }, justify: left };
		value = { at: { x: body.x2 + FIELD_GAP_MM, y: centre.y + FIELD_GAP_MM }, justify: left };
	} else if (!exits(0, -1) && !exits(0, 1)) {
		reference = { at: { x: centre.x, y: body.y1 - 1.5 * FIELD_GAP_MM }, justify: [] };
		value = { at: { x: centre.x, y: body.y2 + 1.5 * FIELD_GAP_MM }, justify: [] };
	} else {
		reference = { at: { x: body.x2 + FIELD_GAP_MM, y: body.y1 - FIELD_GAP_MM }, justify: left };
		value = { at: { x: body.x2 + FIELD_GAP_MM, y: body.y2 + FIELD_GAP_MM }, justify: left };
	}
	const round = (point: Point): Point => ({ x: snap(point.x, 0.01), y: snap(point.y, 0.01) });
	return spec.values.map(([name, text]): FieldSpec => {
		if (name === "Reference") return { name, value: text, at: round(reference.at), angle, hide: text.startsWith("#"), justify: reference.justify };
		if (name === "Value") return { name, value: text, at: round(value.at), angle, hide: false, justify: value.justify };
		return { name, value: text, at, angle: 0, hide: true };
	});
}

/**
 * KiCad saves a mirrored symbol in one of four forms — mirror x at 0 / 90 / 270, or mirror y at 0 — and rewrites
 * the equivalent others on save. Writing the canonical form keeps a file identical after KiCad re-saves it.
 */
export function canonicalOrientation(rotation: Rotation, mirror?: Mirror): { rotation: Rotation; mirror?: Mirror } {
	if (!mirror) return { rotation };
	const asMirrorX = (mirror === "x" ? rotation : (rotation + 180) % 360) as Rotation;
	return asMirrorX === 180 ? { rotation: 0, mirror: "y" } : { rotation: asMirrorX, mirror: "x" };
}

function buildSymbolNode(context: ProjectSchematics, sheet: SheetEntry, model: SymbolModel, spec: SymbolSpec): List {
	// KiCad lists the pins of every unit on each placed unit, and keeps the order it finds.
	const numbers = [...new Set(model.pins.map((pin) => pin.number))];
	const { rotation, mirror } = canonicalOrientation(spec.rotation, spec.mirror);
	const input = {
		libId: spec.libId,
		at: spec.at,
		rotation,
		unit: spec.unit,
		inBom: spec.inBom,
		onBoard: spec.onBoard,
		dnp: spec.dnp,
		uuid: spec.uuid,
		fields: layoutFields(model, spec),
		pins: numbers.map((number) => ({ number, uuid: spec.pinUuids.get(number) ?? context.uuid("sch.pin", spec.uuid, number) })),
		project: context.project.slug,
		instancePath: sheet.instancePath,
		reference: spec.values.find(([name]) => name === "Reference")?.[1] ?? spec.ref,
	};
	return symbolNode(mirror ? { ...input, mirror } : input);
}

function fieldValues(node: List): [string, string][] {
	return children(node, "property").map((property) => [stringValue(property) ?? "", propertyValue(node, stringValue(property) ?? "") ?? ""]);
}

function pinUuids(node: List): Map<string, string> {
	return new Map(children(node, "pin").map((pin) => [stringValue(pin) ?? "", uuidOf(pin)]));
}

/** The spec that reproduces an existing placed symbol, for rebuilding it with a change. */
function specOf(entry: SymbolEntry): SymbolSpec {
	const { placed, node } = entry;
	const spec: SymbolSpec = { ref: placed.ref, unit: placed.unit, at: placed.at, rotation: placed.rotation, dnp: placed.dnp, libId: placed.libId, inBom: placed.inBom, onBoard: placed.onBoard, values: fieldValues(node), uuid: placed.uuid, pinUuids: pinUuids(node) };
	if (placed.mirror) spec.mirror = placed.mirror;
	return spec;
}

function requireModel(entry: SymbolEntry): SymbolModel {
	if (!entry.model) throw new Error(`${entry.placed.ref} uses ${entry.placed.libId}, which is not embedded in ${basename(entry.sheet.doc.path)}; the file is damaged or was not written by these tools.`);
	return entry.model;
}

function setReference(node: List, reference: string): void {
	for (const property of children(node, "property")) if (stringValue(property) === "Reference") property.children[1] = str(reference);
	const instances = child(node, "instances");
	for (const project of instances ? children(instances, "project") : []) {
		for (const path of children(project, "path")) setChild(path, list("reference", reference));
	}
}

function pickUnit(context: ProjectSchematics, ref: string, unit?: number): SymbolEntry {
	const units = context.requireUnits(ref);
	if (unit === undefined) {
		if (units.length === 1) return units[0] as SymbolEntry;
		throw new Error(`${ref} has ${units.length} placed units (${units.map((entry) => entry.placed.unit).join(", ")}); say which with "unit".`);
	}
	const found = units.find((entry) => entry.placed.unit === unit);
	if (!found) throw new Error(`${ref} has no placed unit ${unit}; placed units: ${units.map((entry) => entry.placed.unit).join(", ")}.`);
	return found;
}

function overlapWarnings(context: ProjectSchematics, sheet: SheetEntry, symbol: { ref: string; uuid: string }, box: Box | undefined, warnings: string[]): void {
	if (!box) return;
	for (const other of context.bodiesOn(sheet)) {
		if (other.uuid !== symbol.uuid && boxesOverlap(box, other.box)) warnings.push(`The body of ${symbol.ref} overlaps the body of ${other.ref}; move one of them (sch_find_space finds free room).`);
	}
}

/** Sets a field's text where it is, or adds it hidden at the symbol origin: the placement of existing fields is kept. */
function setField(node: List, name: string, value: string): void {
	const property = children(node, "property").find((entry) => stringValue(entry) === name);
	if (property) {
		property.children[1] = str(value);
		return;
	}
	const last = node.children.findLastIndex((entry) => entry.kind === "list" && entry.tag === "property");
	node.children.splice(last + 1, 0, propertyNode({ name, value, at: pointOf(child(node, "at")), angle: 0, hide: true }));
}

// ── attach placement and field placement ─────────────────────────────

const DIRECTION_VECTORS: Record<Exclude<Direction, "out">, Point> = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
const DEFAULT_ATTACH_MM = 5.08;
const sameVector = (a: Point, b: Point): boolean => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

interface AttachPlan {
	sheet: SheetEntry;
	at: Point;
	rotation: Rotation;
	/** The target pin and the point the new part's pin lands on; the wire runs between them. */
	from: Point;
	to: Point;
	describe: string;
}

/**
 * Where a part goes when it is attached to a pin: its attached pin sits `distance` out from the target pin along
 * that pin's direction, and the part is turned so it extends in `direction` from there.
 */
function planAttach(context: ProjectSchematics, model: SymbolModel, unit: number, mirror: Mirror | undefined, rotation: Rotation | undefined, attach: AttachInput): AttachPlan {
	const target = context.resolve(requireText(attach.to, "attach.to"));
	const distance = attach.distance ?? DEFAULT_ATTACH_MM;
	if (!Number.isFinite(distance) || distance < 0) throw new Error(`attach.distance must be 0 or more (mm), got ${JSON.stringify(attach.distance)}.`);
	const named = attach.direction === undefined || attach.direction === "out" ? undefined : DIRECTION_VECTORS[attach.direction];
	if (attach.direction !== undefined && attach.direction !== "out" && !named) throw new Error(`attach.direction must be "out", "up", "down", "left" or "right", got ${JSON.stringify(attach.direction)}.`);
	const outward = target.outward ?? named;
	if (!outward) throw new Error(`${attach.to} has no direction of its own (it is not a part pin); give attach.direction.`);
	const extend = named ?? outward;
	const pins = placePins(model, unit, { x: 0, y: 0 }, 0, mirror);
	const pinName = attach.pin ?? pins[0]?.number;
	const wanted = pins.find((pin) => pin.number === pinName) ?? pins.find((pin) => pin.name === pinName);
	if (!wanted) throw new Error(`${model.name} has no pin "${pinName}" (pins: ${pins.map((pin) => pin.number).join(", ")}).`);
	const anchor = add(target.at, scale(outward, distance));
	const rotations: Rotation[] = rotation === undefined ? [0, 90, 180, 270] : [rotation];
	for (const candidate of rotations) {
		const placed = placePins(model, unit, { x: 0, y: 0 }, candidate, mirror).find((pin) => pin.number === wanted.number);
		// The attached pin points back at the target: its outward direction is the reverse of the way the part extends.
		if (!placed || !sameVector(placed.outward, scale(extend, -1))) continue;
		const at = { x: Number((anchor.x - placed.at.x).toFixed(6)), y: Number((anchor.y - placed.at.y).toFixed(6)) };
		return { sheet: target.sheet, at, rotation: candidate, from: target.at, to: anchor, describe: `pin ${wanted.number} ${distance > 0 ? `${distance} mm out from` : "on"} ${attach.to}, rotation ${candidate}` };
	}
	throw new Error(rotation === undefined ? `No rotation of ${model.name} makes pin ${wanted.number} face ${attach.to} with the part extending ${attach.direction ?? "out"}.` : `With rotation ${rotation}, pin ${wanted.number} of ${model.name} does not face ${attach.to}; leave rotation out to have it chosen.`);
}

/** Stored angle and justification so a field reads as asked after KiCad applies the symbol's rotation and mirror. */
function fieldOrientation(rotation: Rotation, mirror: Mirror | undefined, vertical: boolean, justify: "left" | "right" | "center"): { angle: 0 | 90; justify: Justify[] } {
	const turned = rotation === 90 || rotation === 270;
	const angle: 0 | 90 = turned !== vertical ? 90 : 0;
	return { angle, justify: justify === "center" ? [] : [storedJustify(justify, angle, rotation, mirror)] };
}

/** Rewrites a placed field's position, angle, justification and visibility; marks it as placed by hand. */
function placeField(node: List, name: string, place: { at: Point; angle: 0 | 90; justify: Justify[]; hide?: boolean }): void {
	const property = children(node, "property").find((entry) => stringValue(entry) === name);
	if (!property) throw new Error(`The symbol has no field "${name}" (fields: ${children(node, "property").map((entry) => stringValue(entry)).join(", ")}).`);
	const hide = place.hide ?? stringValue(child(property, "hide")) === "yes";
	const value = stringValue(property, 1) ?? "";
	const rebuilt = propertyNode({ name, value, at: { x: snap(place.at.x, 0.01), y: snap(place.at.y, 0.01) }, angle: place.angle, hide, justify: place.justify });
	setChild(rebuilt, list("do_not_autoplace", yesNo(true)));
	node.children = node.children.map((entry) => (entry === property ? rebuilt : entry));
}

/** Keeps the field layout of a symbol that only moved: each field of `next` takes the old field's placement, shifted. */
function carryFields(previous: List, next: List, delta: Point): void {
	for (const property of children(next, "property")) {
		const old = children(previous, "property").find((entry) => stringValue(entry) === stringValue(property));
		if (!old) continue;
		const at = pointOf(child(old, "at"));
		const angle = numberValue(child(old, "at"), 2) ?? 0;
		const copy = structuredClone(old);
		copy.children[1] = property.children[1] as (typeof copy.children)[number];
		setChild(copy, list("at", Number((at.x + delta.x).toFixed(4)), Number((at.y + delta.y).toFixed(4)), angle));
		next.children = next.children.map((entry) => (entry === property ? copy : entry));
	}
}

/** Pins of sheet symbols and of placed symbols: every point of a sheet a wire end connects to. */
function connectionPoints(context: ProjectSchematics, sheet: SheetEntry): Point[] {
	return [...context.pinsOn(sheet).map((pin) => pin.at), ...sheet.doc.sheets().flatMap((entry) => entry.pins.map((pin) => pin.at))];
}

/**
 * Says what the pins of a newly placed or moved symbol touch. KiCad joins a pin to a pin or a wire end under it, and
 * does not join a pin to the middle of a wire, however connected the drawing looks.
 */
function touchWarnings(context: ProjectSchematics, sheet: SheetEntry, symbol: { ref: string; uuid: string }, pins: readonly { number: string; at: Point }[], wires: readonly WireItem[], warnings: string[]): void {
	const others = context.symbols(sheet).filter((entry) => entry.placed.uuid !== symbol.uuid);
	const sheetPins = sheet.doc.sheets().flatMap((entry) => entry.pins.map((pin) => ({ name: `${entry.name}.${pin.name}`, at: pin.at })));
	for (const pin of pins) {
		const name = `${symbol.ref}.${pin.number}`;
		const where = showPoint(pin.at);
		const touched = [
			...others.flatMap((entry) => entry.placed.pins.filter((other) => samePoint(other.at, pin.at)).map((other) => `${entry.placed.ref}.${other.number}`)),
			...sheetPins.filter((other) => samePoint(other.at, pin.at)).map((other) => other.name),
		];
		if (touched.length > 0) warnings.push(`Pin ${name} sits exactly on pin ${touched.join(", ")} at ${where}: KiCad connects them without a wire. Move ${symbol.ref} if that is not intended.`);
		if (wires.some((wire) => samePoint(wire.from, pin.at) || samePoint(wire.to, pin.at))) warnings.push(`Pin ${name} sits on the end of an existing wire at ${where} and is now connected to it. Move ${symbol.ref} if that is not intended.`);
		else if (wires.some((wire) => insideSegment(pin.at, wire))) {
			warnings.push(`Pin ${name} sits on the middle of a wire at ${where}: it looks connected, but KiCad connects a pin only at a wire end. Move ${symbol.ref}, or join them on purpose with sch_connect from ${name} to an end of that wire.`);
		}
	}
}

/** Rough extents of a power symbol as drawn: its body and each visible text (centred, horizontal). */
function powerBoxes(entry: SymbolEntry): Box[] {
	const { placed, node, model } = entry;
	const body = model ? placeBody(model, placed.at, placed.rotation, placed.mirror) : undefined;
	const texts = children(node, "property")
		.filter((property) => stringValue(child(property, "hide")) !== "yes")
		.map((property): Box => {
			const centre = pointOf(child(property, "at"));
			const half = (Math.max(1, (stringValue(property, 1) ?? "").length) * CHAR_MM) / 2;
			return { x1: centre.x - half, y1: centre.y - TEXT_SIZE_MM / 2, x2: centre.x + half, y2: centre.y + TEXT_SIZE_MM / 2 };
		});
	return [...(body ? [body] : []), ...texts];
}

/** Rough extent of a label's text: it runs from the anchor in the label's direction; a local label sits beside its wire. */
function labelBox(label: LabelItem): Box {
	const length = Math.max(1, label.text.length) * CHAR_MM + (label.kind === "local" ? 0 : 2.54);
	const direction = label.rotation === 0 ? { x: 1, y: 0 } : label.rotation === 180 ? { x: -1, y: 0 } : label.rotation === 90 ? { x: 0, y: -1 } : { x: 0, y: 1 };
	const box = normaliseBox(label.at, add(label.at, scale(direction, length)));
	const [before, after] = label.kind === "local" ? [1.2 * TEXT_SIZE_MM, 0] : [0.7 * TEXT_SIZE_MM, 0.7 * TEXT_SIZE_MM];
	return direction.y === 0 ? { ...box, y1: box.y1 - before, y2: box.y2 + after } : { ...box, x1: box.x1 - before, x2: box.x2 + after };
}

/**
 * Warns when a new power symbol or label is drawn over another one (text printing over text), or a power symbol
 * over a pin it is not on. Symbol bodies of parts are covered by `overlapWarnings`.
 */
function clutterWarnings(context: ProjectSchematics, sheet: SheetEntry, item: { what: string; uuid: string; boxes: readonly Box[]; own?: readonly Point[] }, warnings: string[]): void {
	const overlaps = (other: Box): boolean => item.boxes.some((box) => boxesOverlap(box, other));
	const covers = (point: Point): boolean => item.boxes.some((box) => point.x > box.x1 + 0.01 && point.x < box.x2 - 0.01 && point.y > box.y1 + 0.01 && point.y < box.y2 - 0.01);
	const hit: string[] = [];
	for (const entry of context.symbols(sheet)) {
		if (entry.placed.uuid === item.uuid) continue;
		if (entry.model?.flags.power) {
			if (powerBoxes(entry).some(overlaps)) hit.push(`the ${entry.placed.value} symbol at ${showPoint(entry.placed.at)}`);
		} else if (item.own) {
			for (const pin of entry.placed.pins) if (covers(pin.at) && !item.own.some((point) => samePoint(point, pin.at))) hit.push(`pin ${entry.placed.ref}.${pin.number}`);
		}
	}
	for (const label of sheet.doc.labels()) if (label.uuid !== item.uuid && overlaps(labelBox(label))) hit.push(`the label "${label.text}" at ${showPoint(label.at)}`);
	if (hit.length > 0) warnings.push(`${item.what} is drawn over ${hit.join(", ")}; they will print on top of each other. Make room: a longer label stub (stubMm), or a wire from the pin into free space (sch_connect) with the power symbol at its end.`);
}

// ── sheets ───────────────────────────────────────────────────────────

function findSheetNode(context: ProjectSchematics, name: string): { parent: SheetEntry; node: List } | undefined {
	for (const parent of context.sheets) {
		const node = parent.doc.items("sheet").find((entry) => propertyValue(entry, "Sheetname") === name);
		if (node) return { parent, node };
	}
	return undefined;
}

/** Adds (or retypes) the pin on the parent's sheet symbol that pairs with a hierarchical label in the child. */
function ensureSheetPin(context: ProjectSchematics, sheet: SheetEntry, name: string, shape: LabelShape): void {
	const found = sheet.parent ? findSheetNode(context, sheet.name) : undefined;
	if (!found) throw new Error(`Hierarchical labels belong on a sub-sheet; ${sheet.path} has no parent sheet. Use kind "global" or "local" here.`);
	const { node } = found;
	const existing = children(node, "pin").find((pin) => stringValue(pin) === name);
	if (existing) {
		if (stringValue(existing, 1) !== shape) existing.children[1] = { kind: "symbol", value: shape };
		return;
	}
	const at = pointOf(child(node, "at"));
	const size = { w: numberValue(child(node, "size"), 0) ?? 0, h: numberValue(child(node, "size"), 1) ?? 0 };
	const side = shape === "output" ? "right" : "left";
	const x = side === "left" ? at.x : snap(at.x + size.w, 0.0001);
	const taken = new Set(children(node, "pin").map((pin) => pointKey(pointOf(child(pin, "at")))));
	for (let y = at.y + SHEET_PIN_PITCH_MM; y < at.y + size.h - 0.01; y += SHEET_PIN_PITCH_MM) {
		const position = { x, y: snap(y, 0.0001) };
		if (taken.has(pointKey(position))) continue;
		const pin = sheetPinNode({ name, shape, at: position, side, uuid: context.uuid("sch.sheet-pin", sheet.name, name) });
		const instances = node.children.findIndex((entry) => entry.kind === "list" && entry.tag === "instances");
		node.children.splice(instances === -1 ? node.children.length : instances, 0, pin);
		return;
	}
	throw new Error(`The sheet symbol "${sheet.name}" has no room for another pin on its ${side} edge. Call sch_add_sheet again with the same name and a taller size, then repeat this call.`);
}

function removeSheetPinIfUnused(context: ProjectSchematics, sheet: SheetEntry, name: string): void {
	if (sheet.doc.labels().some((label) => label.kind === "hierarchical" && label.text === name)) return;
	const found = sheet.parent ? findSheetNode(context, sheet.name) : undefined;
	if (found) found.node.children = found.node.children.filter((entry) => !(entry.kind === "list" && entry.tag === "pin" && stringValue(entry) === name));
}

/**
 * After a label is removed from `at`: the wire stub that sch_label drew from a pin goes with it; any other wire
 * left with a free end there is reported, because KiCad's ERC treats an unconnected wire end as an error.
 */
function removeLabelStub(context: ProjectSchematics, sheet: SheetEntry, at: Point, warnings: string[]): void {
	const { doc } = sheet;
	const pins = connectionPoints(context, sheet);
	const onPin = (point: Point): boolean => pins.some((pin) => samePoint(pin, point));
	const ending = doc.items("wire").filter((node) => samePoint(wirePoints(node).from, at) || samePoint(wirePoints(node).to, at));
	const stub = ending[0];
	if (!stub || ending.length !== 1 || onPin(at) || doc.labels().some((label) => samePoint(label.at, at)) || doc.wires().some((wire) => insideSegment(at, wire))) return;
	const { from, to } = wirePoints(stub);
	const far = samePoint(from, at) ? to : from;
	const leadsOn = doc.items("wire").some((node) => node !== stub && onSegment(far, wirePoints(node)));
	if (onPin(far) && !leadsOn) doc.remove(stub);
	else warnings.push(`The wire that carried the label now has a free end at ${showPoint(at)} on ${sheet.path}; KiCad's ERC reports an unconnected wire end (wire_dangling). Remove it (sch_remove_wire) or connect it.`);
}

// ── title block ──────────────────────────────────────────────────────

function readTitleBlock(root: List): TitleBlock {
	const block = child(root, "title_block");
	if (!block) return {};
	const comments: string[] = [];
	for (const comment of children(block, "comment")) comments[(numberValue(comment, 0) ?? 1) - 1] = stringValue(comment, 1) ?? "";
	const result: TitleBlock = { comments: Array.from(comments, (comment) => comment ?? "") };
	const set = (key: "title" | "date" | "revision" | "company", tag: string): void => {
		const text = stringValue(child(block, tag));
		if (text !== undefined) result[key] = text;
	};
	set("title", "title");
	set("date", "date");
	set("revision", "rev");
	set("company", "company");
	return result;
}

function applyTitleBlock(root: List, change: TitleBlock): void {
	const current = readTitleBlock(root);
	const merged: TitleBlock = { ...current, ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)) };
	const node = titleBlockNode(merged);
	root.children = root.children.filter((entry) => !(entry.kind === "list" && entry.tag === "title_block"));
	if (node.children.length > 0) setChild(root, node, { after: ["paper"] });
}

// ── the editor ───────────────────────────────────────────────────────

export function createSchematicEditor(project: ProjectPaths, deps: SchematicDeps): SchematicEditor {
	/** Load, change, save. Nothing is written when `work` throws. */
	async function edit<Extra extends object>(work: (context: ProjectSchematics, warnings: string[]) => Promise<Extra> | Extra): Promise<Changed & Extra> {
		const context = await loadProject(project, { restoreMissing: true });
		const warnings: string[] = [];
		for (const sheet of context.restored) warnings.push(`${projectRelative(project, sheet.doc.path)} (sheet ${sheet.path}) was missing and has been recreated empty.`);
		const extra = await work(context, warnings);
		const files = await context.save();
		return { changed: files.length > 0, files, warnings, ...extra };
	}

	async function librarySymbol(context: ProjectSchematics, name: string, power: boolean): Promise<SymbolModel> {
		const model = (await context.librarySymbols()).get(name);
		if (!model) throw new Error(missingSymbolMessage(name, power));
		return model;
	}

	/** Field values of a new or re-placed symbol: the part's data, then caller overrides, then fields already on it. */
	async function symbolFields(input: AddSymbolInput, model: SymbolModel, part: PartInfo | undefined, existing: SymbolEntry | undefined): Promise<[string, string][]> {
		const libraryFootprint = model.properties.Footprint ?? "";
		const values = new Map<string, string>([
			["Reference", existing && input.ref.endsWith("?") ? existing.placed.ref : input.ref],
			["Value", input.value ?? part?.value ?? model.properties.Value ?? model.name],
			["Footprint", part ? libId(part.footprint) : libraryFootprint && !libraryFootprint.includes(":") ? libId(libraryFootprint) : libraryFootprint],
			["Datasheet", part?.datasheet ?? model.properties.Datasheet ?? ""],
			["Description", part?.description ?? model.properties.Description ?? ""],
		]);
		if (part) {
			values.set(PART_FIELDS.ipn, part.ipn);
			if (part.mpn) values.set(PART_FIELDS.mpn, part.mpn);
			if (part.manufacturer) values.set(PART_FIELDS.manufacturer, part.manufacturer);
		}
		for (const [name, text] of existing ? fieldValues(existing.node) : []) if (!values.has(name)) values.set(name, text);
		for (const [name, text] of Object.entries(input.fields ?? {})) {
			if (name === "Reference") throw new Error(`The reference is set with "ref", not through fields.`);
			values.set(name, String(text));
		}
		return [...values];
	}

	return {
		async createProject(input) {
			const title = requireText(input.title, "title");
			if (input.paper !== undefined && !(input.paper in PAPER_SIZES)) throw new Error(`paper must be "A4" or "A3", got ${JSON.stringify(input.paper)}.`);
			const files: string[] = [];
			if (!existsSync(project.kicadProject)) {
				await writeFileAtomic(project.kicadProject, writeProject(newProject(project.slug)));
				files.push(projectRelative(project, project.kicadProject));
			}
			const doc = existsSync(project.kicadSchematic)
				? (await loadProject(project)).root.doc
				: new Schematic(project.kicadSchematic, newSchematicRoot({ uuid: deterministicUuid(project.slug, "sch.root"), paper: input.paper ?? "A4", isRoot: true }));
			// A repeat call without "paper" keeps the paper the schematic has.
			if (input.paper !== undefined) setChild(doc.root, list("paper", input.paper), { after: ["uuid"] });
			const block: TitleBlock = { title };
			if (input.company !== undefined) block.company = input.company;
			if (input.revision !== undefined) block.revision = input.revision;
			applyTitleBlock(doc.root, block);
			const text = doc.text();
			if (text !== doc.loadedText) {
				await writeFileAtomic(doc.path, text);
				files.push(projectRelative(project, doc.path));
			}
			return { changed: files.length > 0, files, warnings: [], focus: { sheet: "/", file: projectRelative(project, doc.path) } };
		},

		addSheet(input) {
			return edit((context, warnings) => {
				const name = requireText(input.name, "name");
				if (/[/\\]/.test(name) || name === ".") throw new Error(`Sheet name "${name}" must not contain a slash.`);
				const file = input.file ?? `${name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")}.kicad_sch`;
				if (file !== basename(file) || !file.endsWith(".kicad_sch")) throw new Error(`file must be a bare file name ending in .kicad_sch (it is created beside the root schematic), got "${file}".`);
				const parent = context.sheet(input.parent);
				const filePath = join(dirname(project.kicadSchematic), file);
				if (filePath === project.kicadSchematic) throw new Error(`"${file}" is the root schematic; give the sheet its own file.`);
				const at = snapped(input.at, "Sheet position", warnings);
				const size = { w: snap(input.size?.w ?? 30.48), h: snap(input.size?.h ?? 20.32) };
				if (size.w < 2 * GRID_MM || size.h < 2 * GRID_MM) throw new Error(`Sheet size must be at least ${2 * GRID_MM} mm each way.`);
				const existing = findSheetNode(context, name);
				if (existing && existing.parent !== parent) throw new Error(`A sheet named "${name}" already exists on ${existing.parent.path}; sheet names are unique in a project.`);
				const owner = context.sheets.find((sheet) => sheet.doc.path === filePath && sheet.name !== name);
				if (owner) throw new Error(`${file} is already the file of sheet "${owner.name}"; using one file for several sheets is not supported.`);
				if (existing && propertyValue(existing.node, "Sheetfile") !== file) throw new Error(`Sheet "${name}" already exists with file ${propertyValue(existing.node, "Sheetfile")}; its file cannot be changed.`);

				const pages = context.sheets.map((sheet) => Number(sheet.page)).filter(Number.isFinite);
				const page = existing ? (context.sheets.find((sheet) => sheet.name === name)?.page ?? "") : String(Math.max(1, ...pages) + 1);
				const node = sheetNode({ name, file, at, size, uuid: existing ? uuidOf(existing.node) : context.uuid("sch.sheet", name), project: project.slug, parentPath: parent.instancePath, page });
				if (existing) {
					const oldAt = pointOf(child(existing.node, "at"));
					const left: string[] = [];
					const pins = children(existing.node, "pin").map((pin) => {
						const position = pointOf(child(pin, "at"));
						const side = samePoint({ x: position.x, y: 0 }, { x: oldAt.x, y: 0 }) ? ("left" as const) : ("right" as const);
						const moved = { x: side === "left" ? at.x : snap(at.x + size.w, 0.0001), y: snap(position.y - oldAt.y + at.y, 0.0001) };
						if (moved.y >= at.y + size.h) throw new Error(`The new size is too small for the pin "${stringValue(pin)}" of sheet "${name}".`);
						const used = parent.doc.wires().some((wire) => samePoint(wire.from, position) || samePoint(wire.to, position)) || parent.doc.labels().some((label) => samePoint(label.at, position));
						if (used && !samePoint(position, moved)) left.push(stringValue(pin) ?? "");
						return sheetPinNode({ name: stringValue(pin) ?? "", shape: (stringValue(pin, 1) ?? "passive") as LabelShape, at: moved, side, uuid: uuidOf(pin) });
					});
					node.children.splice(node.children.length - 1, 0, ...pins);
					parent.doc.replace(existing.node, node);
					if (left.length > 0) warnings.push(`Wires or labels that ended on pin(s) ${left.join(", ")} of sheet "${name}" were left where they were and no longer connect. Remove them (sch_remove_wire, sch_remove_label) and connect again to "${name}.<pin>".`);
				} else {
					parent.doc.add(node);
					if (!existsSync(filePath)) {
						const paper = stringValue(child(context.root.doc.root, "paper")) ?? "A4";
						const path = `${parent.path}${name}/`;
						const doc = new Schematic(filePath, newSchematicRoot({ uuid: context.uuid("sch.file", file), paper, isRoot: false }), path);
						context.addSheet({ path, name, doc, instancePath: `${parent.instancePath}/${uuidOf(node)}`, parent, page });
					}
				}
				offPageWarning(parent, { x1: at.x, y1: at.y, x2: at.x + size.w, y2: at.y + size.h }, `Sheet symbol "${name}"`, warnings);
				return focusOn(context, parent, at);
			});
		},

		addSymbol(input) {
			return edit(async (context, warnings) => {
				const ref = requireText(input.ref, "ref");
				if (/[\s.]/.test(ref)) throw new Error(`ref "${ref}" must not contain spaces or dots.`);
				if (input.ipn === undefined && input.symbol === undefined) throw new Error(`Give "ipn" (a part from the parts database) or "symbol" (a library symbol that is not a part: power symbol, mounting hole).`);
				const part = input.ipn !== undefined ? await deps.resolvePart(input.ipn) : undefined;
				if (input.ipn !== undefined && !part) throw new Error(`No part with IPN "${input.ipn}" in the parts database. Use parts_search to find it or parts_create to add it.`);
				const symbolName = input.symbol ?? (part as PartInfo).symbol;
				const model = await librarySymbol(context, symbolName, false);
				const unit = input.unit ?? 1;
				if (!Number.isInteger(unit) || unit < 1 || unit > model.unitCount) throw new Error(`Symbol ${symbolName} has ${model.unitCount} unit(s); unit ${unit} does not exist.`);
				const mirror = requireMirror(input.mirror);
				if ((input.at === undefined) === (input.attach === undefined)) throw new Error(`Give either "at" (a position) or "attach" (a pin to place the part against), not ${input.at === undefined ? "neither" : "both"}.`);
				const plan = input.attach ? planAttach(context, model, unit, mirror, input.rotation === undefined ? undefined : requireRotation(input.rotation), input.attach) : undefined;
				if (plan && input.sheet !== undefined && context.sheet(input.sheet) !== plan.sheet) throw new Error(`${input.attach?.to} is on sheet ${plan.sheet.path}, not on "${input.sheet}"; an attached part goes on the sheet of its pin.`);
				const sheet = plan?.sheet ?? context.sheet(input.sheet);
				const at = plan ? snapped(plan.at, "Attached position", warnings) : snapped(input.at as Point, "Symbol position", warnings);
				const rotation = plan?.rotation ?? requireRotation(input.rotation);
				const unannotated = ref.endsWith("?");
				if (unannotated && model.unitCount > 1) throw new Error(`${symbolName} has ${model.unitCount} units, and its units must share one reference: sch_annotate numbers every "?" symbol on its own. Give a numbered ref (for example "${ref.replace(/\?+$/, "")}1") in each unit's call.`);
				const uuid = unannotated ? context.uuid("sch.symbol", ref, sheet.path, pointKey(at)) : context.uuid("sch.symbol", ref, String(unit));
				const existing = unannotated ? context.symbols().find((entry) => entry.placed.uuid === uuid) : context.units(ref).find((entry) => entry.placed.unit === unit);
				if (existing && existing.sheet !== sheet) throw new Error(`${ref} is already placed on sheet ${existing.sheet.path}. Remove it there first (sch_remove_symbol) to place it on ${sheet.path}.`);
				const sameRef = context.units(ref).find((entry) => entry !== existing && libIdOf(entry.node) !== libId(symbolName));
				if (sameRef && !unannotated) throw new Error(`${ref} is already used by a ${sameRef.placed.libId} symbol; units of one reference must share one symbol.`);

				embedSymbol(sheet.doc, model);
				const spec: SymbolSpec = {
					ref,
					unit,
					at,
					rotation,
					dnp: input.dnp ?? existing?.placed.dnp ?? false,
					libId: libId(model.name),
					inBom: model.flags.inBom,
					onBoard: model.flags.onBoard,
					values: await symbolFields(input, model, part, existing),
					uuid: existing?.placed.uuid ?? uuid,
					pinUuids: existing ? pinUuids(existing.node) : new Map(),
				};
				if (mirror) spec.mirror = mirror;
				const node = buildSymbolNode(context, sheet, model, spec);
				// Re-placing in the same orientation keeps field positions set by hand (sch_move_field), shifted with the part.
				if (existing && existing.placed.rotation === rotation && existing.placed.mirror === canonicalOrientation(rotation, mirror).mirror) carryFields(existing.node, node, { x: at.x - existing.placed.at.x, y: at.y - existing.placed.at.y });
				if (existing) sheet.doc.replace(existing.node, node);
				else sheet.doc.add(node);
				if (plan && !samePoint(plan.from, plan.to)) drawPath(context, sheet, [plan.from, plan.to]);
				const symbol = { ref: spec.values[0]?.[1] ?? ref, uuid: spec.uuid };
				const body = placeBody(model, at, rotation, mirror);
				const pins = placePins(model, unit, at, rotation, mirror).map((pin) => ({ number: pin.number, name: pin.name, at: pin.at }));
				overlapWarnings(context, sheet, symbol, body, warnings);
				// Only pins that arrive somewhere: a repeat of the same placement reports nothing about wires drawn since.
				const arrived = pins.filter((pin) => !existing?.placed.pins.some((before) => before.number === pin.number && samePoint(before.at, pin.at)));
				touchWarnings(context, sheet, symbol, arrived, sheet.doc.wires(), warnings);
				offPageWarning(sheet, unionBox([...(body ? [body] : []), ...[at, ...pins.map((pin) => pin.at)].map((point) => normaliseBox(point, point))]), symbol.ref, warnings);
				if (model.unitCount > 1) warnings.push(`${symbolName} has ${model.unitCount} units; place each with its own call (same ref, unit 1…${model.unitCount}).`);
				return { pins, ...(plan ? { attached: plan.describe } : {}), ...focusOn(context, sheet, at) };
			});
		},

		moveSymbol(input) {
			return edit((context, warnings) => {
				const entry = pickUnit(context, input.ref, input.unit);
				const model = requireModel(entry);
				const before = placePins(model, entry.placed.unit, entry.placed.at, entry.placed.rotation, entry.placed.mirror);
				const spec = specOf(entry);
				spec.at = snapped(input.at, "Symbol position", warnings);
				if (input.rotation !== undefined) spec.rotation = requireRotation(input.rotation);
				if (input.mirror === "none") delete spec.mirror;
				else if (input.mirror !== undefined) spec.mirror = requireMirror(input.mirror) as Mirror;
				const { doc } = entry.sheet;
				const rebuilt = buildSymbolNode(context, entry.sheet, model, spec);
				if (spec.rotation === entry.placed.rotation && canonicalOrientation(spec.rotation, spec.mirror).mirror === entry.placed.mirror) carryFields(entry.node, rebuilt, { x: spec.at.x - entry.placed.at.x, y: spec.at.y - entry.placed.at.y });
				doc.replace(entry.node, rebuilt);
				const after = placePins(model, spec.unit, spec.at, spec.rotation, spec.mirror);
				const moves = before.map((pin, index) => ({ from: pin.at, to: (after[index] as (typeof after)[number]).at, number: pin.number })).filter((move) => !samePoint(move.from, move.to));
				const attached = moves.filter((move) => doc.wires().some((wire) => samePoint(wire.from, move.from) || samePoint(wire.to, move.from)));
				// Wires that stay where they are; with dragWires the ones on this symbol's pins travel along and are not "met".
				const staying = doc.wires().filter((wire) => !input.dragWires || !moves.some((move) => samePoint(move.from, wire.from) || samePoint(move.from, wire.to)));
				if (attached.length > 0 && !input.dragWires) {
					warnings.push(`Wires that ended on pin(s) ${attached.map((move) => move.number).join(", ")} of ${input.ref} were left where they were and no longer connect. Reconnect them, or repeat with dragWires: true.`);
				}
				if (input.dragWires) {
					const target = (point: Point): Point => moves.find((move) => samePoint(move.from, point))?.to ?? point;
					const diagonal: { pin: Point; far: Point; outward?: Point }[] = [];
					for (const node of doc.items("wire")) {
						const { from, to } = wirePoints(node);
						const [newFrom, newTo] = [target(from), target(to)];
						if (samePoint(from, newFrom) && samePoint(to, newTo)) continue;
						doc.remove(node);
						if (samePoint(newFrom, newTo)) continue;
						if (Math.abs(newFrom.x - newTo.x) > 1e-4 && Math.abs(newFrom.y - newTo.y) > 1e-4) {
							// Re-routed below, once every other wire has followed the part.
							const pinEnd = samePoint(newFrom, target(from)) && !samePoint(from, newFrom) ? newFrom : newTo;
							const moved = after.find((pin) => samePoint(pin.at, pinEnd));
							diagonal.push({ pin: pinEnd, far: samePoint(pinEnd, newFrom) ? newTo : newFrom, ...(moved ? { outward: moved.outward } : {}) });
							continue;
						}
						doc.add(wireNode(newFrom, newTo, context.uuid("sch.wire", entry.sheet.path, ...[pointKey(newFrom), pointKey(newTo)].sort())));
					}
					for (const wire of diagonal) {
						let path = findRoute(context, entry.sheet, { at: wire.pin, ...(wire.outward ? { outward: wire.outward } : {}) }, { at: wire.far });
						if (path) {
							try {
								drawPath(context, entry.sheet, path);
								continue;
							} catch (error) {
								if (!(error instanceof ObstructionError)) throw error;
								path = undefined;
							}
						}
						doc.add(wireNode(wire.pin, wire.far, context.uuid("sch.wire", entry.sheet.path, ...[pointKey(wire.pin), pointKey(wire.far)].sort())));
						warnings.push(`The wire ${showPoint(wire.pin)} → ${showPoint(wire.far)} could not be re-routed and is now diagonal; remove it (sch_remove_wire) and reconnect.`);
					}
					for (const tag of ["junction", "no_connect", ...Object.values(LABEL_TAGS)]) {
						for (const node of doc.items(tag)) {
							const position = child(node, "at");
							const moved = target(pointOf(position));
							if (position && !samePoint(moved, pointOf(position))) position.children.splice(0, 2, ...list("at", moved.x, moved.y).children);
						}
					}
				}
				pruneJunctions(context, entry.sheet);
				const symbol = { ref: input.ref, uuid: spec.uuid };
				const body = placeBody(model, spec.at, spec.rotation, spec.mirror);
				overlapWarnings(context, entry.sheet, symbol, body, warnings);
				touchWarnings(context, entry.sheet, symbol, moves.map((move) => ({ number: move.number, at: move.to })), staying, warnings);
				offPageWarning(entry.sheet, unionBox([...(body ? [body] : []), ...[spec.at, ...after.map((pin) => pin.at)].map((point) => normaliseBox(point, point))]), input.ref, warnings);
				return focusOn(context, entry.sheet, spec.at);
			});
		},

		moveField(input) {
			return edit((context) => {
				const entry = pickUnit(context, requireText(input.ref, "ref"), input.unit);
				const model = requireModel(entry);
				const { placed, node } = entry;
				const justify = input.justify ?? "left";
				if (input.side !== undefined) {
					if (input.field !== undefined || input.at !== undefined) throw new Error(`Give "side" to place Reference and Value together, or "field" with "at" for one field, not both.`);
					const body = placeBody(model, placed.at, placed.rotation, placed.mirror) ?? normaliseBox(placed.at, placed.at);
					const centre = { x: (body.x1 + body.x2) / 2, y: (body.y1 + body.y2) / 2 };
					const gap = FIELD_GAP_MM;
					const power = model.flags.power;
					const spots: Record<FieldSide, { reference: Point; value: Point; justify: "left" | "right" | "center" }> = {
						right: { reference: { x: body.x2 + gap, y: centre.y - gap }, value: { x: body.x2 + gap, y: centre.y + gap }, justify: "left" },
						left: { reference: { x: body.x1 - gap, y: centre.y - gap }, value: { x: body.x1 - gap, y: centre.y + gap }, justify: "right" },
						above: { reference: { x: centre.x, y: body.y1 - 3 * gap }, value: { x: centre.x, y: body.y1 - gap }, justify: "center" },
						below: { reference: { x: centre.x, y: body.y2 + gap }, value: { x: centre.x, y: body.y2 + 3 * gap }, justify: "center" },
					};
					const spot = spots[input.side];
					if (!spot) throw new Error(`side must be "left", "right", "above" or "below", got ${JSON.stringify(input.side)}.`);
					const orientation = fieldOrientation(placed.rotation, placed.mirror, false, spot.justify);
					if (power) placeField(node, "Value", { at: input.side === "above" || input.side === "below" ? spot.value : { x: spot.value.x, y: centre.y }, ...orientation });
					else {
						placeField(node, "Reference", { at: spot.reference, ...orientation });
						placeField(node, "Value", { at: spot.value, ...orientation });
					}
				} else {
					if (input.field === undefined || input.at === undefined) throw new Error(`Give "side" (Reference and Value together), or "field" and "at" for one field.`);
					const at = requirePoint(input.at, "at");
					placeField(node, input.field, { at, ...fieldOrientation(placed.rotation, placed.mirror, input.vertical ?? false, justify), ...(input.hide === undefined ? {} : { hide: input.hide }) });
				}
				return focusOn(context, entry.sheet, placed.at);
			});
		},

		setFields(input) {
			return edit((context) => {
				const units = context.requireUnits(input.ref);
				// Edited in place: the symbol's library id, flags and field positions stay as they are.
				for (const { node } of units) {
					if (input.value !== undefined) setField(node, "Value", input.value);
					for (const [name, text] of Object.entries(input.fields ?? {})) {
						if (name === "Reference") throw new Error(`The reference cannot be changed with sch_set_fields; remove the symbol and add it under the new reference.`);
						setField(node, name, String(text));
					}
					if (input.dnp !== undefined) setChild(node, list("dnp", yesNo(input.dnp)), { after: ["in_pos_files", "on_board", "in_bom", "unit"] });
				}
				const first = units[0] as SymbolEntry;
				return focusOn(context, first.sheet, first.placed.at);
			});
		},

		removeSymbol(input) {
			return edit((context, warnings) => {
				const units = context.units(input.ref);
				if (units.length === 0) {
					// Removing what is not there is the state the call asks for: a rerun after a crash must not turn into an error.
					warnings.push(`Nothing to remove: no symbol has the reference "${input.ref}" (already removed, or check the spelling with sch_describe).`);
					return {};
				}
				const first = units[0] as SymbolEntry;
				for (const entry of units) {
					const { doc } = entry.sheet;
					const pins = entry.model ? placePins(entry.model, entry.placed.unit, entry.placed.at, entry.placed.rotation, entry.placed.mirror).map((pin) => pin.at) : [];
					doc.remove(entry.node);
					const onPin = (point: Point): boolean => pins.some((pin) => samePoint(pin, point));
					const otherPins = context.pinsOn(entry.sheet);
					const busy = (point: Point, self: List): boolean =>
						otherPins.some((pin) => samePoint(pin.at, point)) || doc.items("wire").some((node) => node !== self && onSegment(point, wirePoints(node)));
					const stubs = doc.items("wire").filter((node) => {
						const { from, to } = wirePoints(node);
						return (onPin(from) && !busy(to, node)) || (onPin(to) && !busy(from, node));
					});
					const attached = doc.items("wire").filter((node) => onPin(wirePoints(node).from) || onPin(wirePoints(node).to));
					for (const node of doc.items("no_connect")) if (onPin(pointOf(child(node, "at")))) doc.remove(node);
					if (!input.cascade) {
						if (attached.length > 0) warnings.push(`${attached.length} wire(s) that ended on ${input.ref} were left in place and now dangle. Remove them (sch_remove_wire) or repeat with cascade: true.`);
						continue;
					}
					for (const node of stubs) {
						const { from, to } = wirePoints(node);
						doc.remove(node);
						for (const tag of Object.values(LABEL_TAGS)) {
							for (const label of doc.items(tag)) {
								const at = pointOf(child(label, "at"));
								if ((samePoint(at, from) || samePoint(at, to)) && !doc.items("wire").some((wire) => onSegment(at, wirePoints(wire)))) doc.remove(label);
							}
						}
					}
					if (attached.length > stubs.length) warnings.push(`${attached.length - stubs.length} wire(s) from ${input.ref} lead on to other things and were kept; they now dangle at the removed pins.`);
					pruneJunctions(context, entry.sheet);
				}
				return focusOn(context, first.sheet, first.placed.at);
			});
		},

		addPower(input) {
			return edit(async (context, warnings) => {
				const net = requireText(input.net, "net");
				const model = await librarySymbol(context, net, true);
				if (!model.flags.power) throw new Error(`Library symbol "${net}" is not a power symbol. Create power symbols with sym_create({ name: "${net}", power: true, … }).`);
				const target = context.resolve(input.at, input.sheet);
				const sheet = target.sheet;
				const symbolAt = target.outward ? add(target.at, scale(target.outward, DEFAULT_STUB_MM)) : snapped(target.at, "Power symbol position", warnings);
				let rotation = requireRotation(input.rotation);
				if (input.rotation === undefined && target.outward && target.outward.y !== 0) {
					const pointsUp = (model.bodyBox.y1 + model.bodyBox.y2) / 2 >= (model.pins[0]?.at.y ?? 0);
					if ((pointsUp && target.outward.y > 0) || (!pointsUp && target.outward.y < 0)) {
						rotation = 180;
						warnings.push(`${net} was drawn upside down because pin ${target.pin} leaves the other way. For an upright symbol, place it at a point beside the pin and use sch_connect.`);
					}
				}
				const uuid = context.uuid("sch.power", sheet.path, net, pointKey(symbolAt));
				const existing = context.symbols(sheet).find((entry) => entry.placed.uuid === uuid);
				const prefix = (model.properties.Reference ?? "#PWR").replace(/\?+$/, "");
				const numbers = context.symbols().map((entry) => entry.placed.ref).filter((ref) => ref.startsWith(prefix)).map((ref) => Number(ref.slice(prefix.length))).filter(Number.isInteger);
				const ref = existing?.placed.ref ?? `${prefix}${String(Math.max(0, ...numbers) + 1).padStart(2, "0")}`;
				const pin = placePins(model, 1, symbolAt, rotation)[0];
				if (!pin) throw new Error(`Power symbol "${net}" has no pin.`);
				if (target.outward && !existing) checkStubEnd(context, sheet, target.at, pin.at, "power symbol");
				embedSymbol(sheet.doc, model);
				const spec: SymbolSpec = {
					ref,
					unit: 1,
					at: symbolAt,
					rotation,
					dnp: false,
					libId: libId(model.name),
					inBom: model.flags.inBom,
					onBoard: model.flags.onBoard,
					values: [["Reference", ref], ["Value", net], ["Footprint", ""], ["Datasheet", ""], ["Description", model.properties.Description ?? ""]],
					uuid,
					pinUuids: existing ? pinUuids(existing.node) : new Map(),
				};
				const node = buildSymbolNode(context, sheet, model, spec);
				if (existing) sheet.doc.replace(existing.node, node);
				else sheet.doc.add(node);
				const placed = context.symbols(sheet).find((entry) => entry.node === node);
				if (target.outward) drawPath(context, sheet, [target.at, pin.at]);
				else settleJunction(context, sheet, pin.at, false);
				checkNetNames(context, sheet, pin.at, warnings);
				if (placed) clutterWarnings(context, sheet, { what: `${net} at ${showPoint(symbolAt)}`, uuid, boxes: powerBoxes(placed), own: [target.at, pin.at] }, warnings);
				return focusOn(context, sheet, symbolAt);
			});
		},

		connect(input) {
			return edit((context, warnings) => {
				const from = context.resolve(input.from, input.sheet);
				const to = context.resolve(input.to, input.sheet);
				if (from.sheet !== to.sheet) throw new Error(`The two ends are on different sheets (${from.sheet.path} and ${to.sheet.path}). Wires stay on one sheet; join nets across sheets with labels (sch_label, kind "global" or "hierarchical").`);
				const tidy = (end: ResolvedPoint, what: string): ResolvedPoint => (end.pin ? end : { ...end, at: snapped(end.at, what, warnings) });
				const via = (input.via ?? []).map((point, index) => snapped(context.resolve(point).at, `via[${index}]`, warnings));
				const start = tidy(from, "from");
				const end = tidy(to, "to");
				const path = orthogonalPath(start, end, via);
				if (path.length < 2) throw new Error(`"from" and "to" are the same point ${showPoint(from.at)}; nothing to connect.`);
				try {
					drawPath(context, from.sheet, path);
				} catch (error) {
					// The direct route is blocked: search for one around the obstacles, unless the caller fixed the route with via points.
					if (!(error instanceof ObstructionError) || via.length > 0) throw error;
					const routed = findRoute(context, from.sheet, start, end);
					if (!routed) throw new ObstructionError(`${error.message} No route around it was found within 50 mm either.`, error.obstruction);
					drawPath(context, from.sheet, routed);
					warnings.push(`The direct route was blocked (${error.obstruction.kind}${error.obstruction.what ? ` ${error.obstruction.what}` : ""}); routed around it through ${routed.slice(1, -1).map(showPoint).join(", ")}.`);
				}
				checkNetNames(context, from.sheet, path[0] as Point, warnings);
				return focusOn(context, from.sheet, path[0]);
			});
		},

		label(input) {
			return edit((context, warnings) => {
				const net = requireText(input.net, "net");
				const kind = input.kind ?? "local";
				if (!(kind in LABEL_TAGS)) throw new Error(`kind must be "local", "global" or "hierarchical", got ${JSON.stringify(kind)}.`);
				const shape = input.shape ?? "passive";
				const target = context.resolve(input.at, input.sheet);
				const { sheet } = target;
				const { doc } = sheet;
				if (kind === "hierarchical") ensureSheetPin(context, sheet, net, shape);
				let at: Point;
				let direction: Point | undefined = target.outward;
				if (target.outward) {
					const stub = input.stubMm ?? DEFAULT_STUB_MM;
					if (stub < 0) throw new Error("stubMm must not be negative.");
					at = add(target.at, scale(target.outward, snap(stub)));
					checkStubEnd(context, sheet, target.at, at, "label");
					if (!samePoint(at, target.at)) drawPath(context, sheet, [target.at, at]);
				} else {
					at = snapped(target.at, "Label position", warnings);
					const ending = doc.wires().filter((wire) => samePoint(wire.from, at) || samePoint(wire.to, at));
					const through = doc.wires().some((wire) => onSegment(at, wire));
					if (ending.length === 1 && ending[0]) {
						const other = samePoint(ending[0].from, at) ? ending[0].to : ending[0].from;
						direction = { x: Math.sign(snap(at.x - other.x, 0.0001)), y: Math.sign(snap(at.y - other.y, 0.0001)) };
					}
					if (!through && !context.pinsOn(sheet).some((pin) => samePoint(pin.at, at))) warnings.push(`The label "${net}" at ${showPoint(at)} is on no wire and no pin, so it names nothing yet.`);
				}
				const rotation: Rotation = !direction || direction.x > 0 ? 0 : direction.x < 0 ? 180 : direction.y < 0 ? 90 : 270;
				const tag = LABEL_TAGS[kind];
				const node = labelNode({ kind, text: net, at, rotation, shape, uuid: context.uuid("sch.label", sheet.path, kind, net, pointKey(at)) });
				const existing = doc.items(tag).find((entry) => stringValue(entry) === net && samePoint(pointOf(child(entry, "at")), at));
				const drawn = { kind, text: net, at, rotation, uuid: existing ? uuidOf(existing) : uuidOf(node) };
				if (existing) {
					const keep = labelNode({ kind, text: net, at, rotation, shape, uuid: uuidOf(existing) });
					doc.replace(existing, keep);
				} else {
					const clash = doc.labels().find((label) => samePoint(label.at, at) && label.text !== net);
					if (clash) throw new Error(`Refused: the label "${clash.text}" is already at ${showPoint(at)}; two names on one point would short the nets "${clash.text}" and "${net}". Remove it first (sch_remove_label) if that is intended.`);
					doc.add(node);
				}
				checkNetNames(context, sheet, at, warnings);
				clutterWarnings(context, sheet, { what: `The label "${net}" at ${showPoint(at)}`, uuid: drawn.uuid, boxes: [labelBox(drawn)] }, warnings);
				return focusOn(context, sheet, at);
			});
		},

		noConnect(input) {
			return edit((context) => {
				const target = context.pin(input.pin);
				const { doc } = target.sheet;
				if (doc.wires().some((wire) => onSegment(target.at, wire))) throw new Error(`Refused: ${target.pin} already has a wire on it; a no-connect marker belongs on an unconnected pin.`);
				if (!doc.noConnects().some((point) => samePoint(point, target.at))) doc.add(noConnectNode(target.at, context.uuid("sch.no-connect", target.sheet.path, pointKey(target.at))));
				return focusOn(context, target.sheet, target.at);
			});
		},

		removeWire(input) {
			return edit((context, warnings) => {
				let found: SheetEntry | undefined;
				const at = "uuid" in input ? undefined : requirePoint(input.at, "at");
				const sheets = "uuid" in input ? context.sheets : [context.sheet(input.sheet)];
				for (const sheet of sheets) {
					for (const node of sheet.doc.items("wire")) {
						const hit = "uuid" in input ? uuidOf(node) === input.uuid : at !== undefined && onSegment(at, wirePoints(node));
						if (!hit) continue;
						sheet.doc.remove(node);
						found = sheet;
					}
					pruneJunctions(context, sheet);
				}
				// A wire that is already gone is the state the call asks for; say so instead of failing a rerun.
				if (!found && "uuid" in input) warnings.push(`Nothing to remove: no wire has the uuid ${input.uuid} (already removed?).`);
				const where = found ?? ("uuid" in input ? undefined : sheets[0]);
				return where ? focusOn(context, where, at) : {};
			});
		},

		removeLabel(input) {
			return edit((context, warnings) => {
				const net = requireText(input.net, "net");
				const only = input.at === undefined ? undefined : snapPoint(requirePoint(input.at, "at"));
				const sheets = input.sheet === undefined && only === undefined ? context.sheets : [context.sheet(input.sheet)];
				for (const sheet of sheets) {
					for (const tag of Object.values(LABEL_TAGS)) {
						for (const node of sheet.doc.items(tag)) {
							const at = pointOf(child(node, "at"));
							if (stringValue(node) !== net || (only && !samePoint(at, only))) continue;
							sheet.doc.remove(node);
							removeLabelStub(context, sheet, at, warnings);
						}
					}
					removeSheetPinIfUnused(context, sheet, net);
				}
				return sheets.length === 1 ? focusOn(context, sheets[0] as SheetEntry, only) : {};
			});
		},

		addText(input) {
			return edit((context, warnings) => {
				const key = requireText(input.key, "key");
				const sheet = context.sheet(input.sheet);
				const uuid = context.uuid("sch.text", key);
				const at = snapped(input.at, "Text position", warnings);
				const node = textNode({ text: requireText(input.text, "text"), at, size: input.sizeMm ?? TEXT_SIZE_MM, uuid });
				for (const other of context.sheets) for (const existing of other.doc.items("text")) if (uuidOf(existing) === uuid) other.doc.remove(existing);
				sheet.doc.add(node);
				offPageWarning(sheet, normaliseBox(at, at), "The text", warnings);
				return focusOn(context, sheet, at);
			});
		},

		annotate(input) {
			return edit((context) => {
				const assigned: Record<string, string> = {};
				const used = new Set(context.symbols().map((entry) => entry.placed.ref));
				const sheets = input?.sheet === undefined ? context.sheets : [context.sheet(input.sheet)];
				for (const sheet of sheets) {
					const pending = context.symbols(sheet).filter((entry) => entry.placed.ref.endsWith("?"));
					pending.sort((a, b) => a.placed.at.x - b.placed.at.x || a.placed.at.y - b.placed.at.y);
					for (const entry of pending) {
						const prefix = entry.placed.ref.replace(/\?+$/, "");
						let number = 1;
						while (used.has(`${prefix}${number}`)) number++;
						const ref = `${prefix}${number}`;
						used.add(ref);
						setReference(entry.node, ref);
						assigned[`${entry.placed.ref} at ${showPoint(entry.placed.at)} on ${sheet.path}`] = ref;
					}
				}
				return { assigned };
			});
		},

		setTitleBlock(input) {
			return edit((context) => {
				const change: TitleBlock = {};
				if (input.title !== undefined) change.title = input.title;
				if (input.revision !== undefined) change.revision = input.revision;
				if (input.date !== undefined) change.date = input.date;
				if (input.company !== undefined) change.company = input.company;
				if (input.comments !== undefined) change.comments = input.comments;
				const sheet = context.sheet(input.sheet);
				applyTitleBlock(sheet.doc.root, change);
				return focusOn(context, sheet);
			});
		},
	};
}

