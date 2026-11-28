import { join } from "node:path";
import { composeSymbolLibrary, list, sym, yesNo } from "@eisler/kicad-core";
import type { List, Node } from "@eisler/kicad-core";
import type { LibraryPaths } from "@eisler/contracts";
import { houseStyle, pinLengthFor } from "./style.js";
import { discreteGraphic, powerGraphic } from "./symbol-graphics.js";
import type { PlacedPin, Primitive } from "./symbol-graphics.js";
import { PIN_ELECTRICAL_TYPES, PIN_SHAPES, SYMBOL_GRAPHICS } from "./types.js";
import type { SymbolSpec, SymbolSpecPin } from "./types.js";
import { assertItemName, writeIfChanged } from "./write.js";
import type { WriteResult } from "./write.js";

/** Approximate advance of one character of KiCad's stroke font at the house text size, used to size box bodies. */
const CHARACTER_ADVANCE_RATIO = 0.9;
/** KiCad's default distance between the body edge and a pin name. */
const PIN_NAME_OFFSET = 0.508;

interface Layout {
	primitives: Primitive[];
	pins: PlacedPin[];
	box: { x1: number; y1: number; x2: number; y2: number };
}

const fix = (value: number): number => Math.round(value * 1e6) / 1e6;

function font(): List {
	const size = houseStyle().symbol.textSize;
	return list("effects", list("font", list("size", size, size)));
}

function property(name: string, value: string, at: { x: number; y: number }, options: { hide?: boolean; justify?: "left" | "right" } = {}): List {
	const effects = font();
	if (options.justify) effects.children.push(list("justify", sym(options.justify)));
	return list(
		"property",
		name,
		value,
		list("at", fix(at.x), fix(at.y), 0),
		list("show_name", yesNo(false)),
		list("do_not_autoplace", yesNo(false)),
		options.hide ? list("hide", yesNo(true)) : undefined,
		effects,
	);
}

function stroke(): List {
	return list("stroke", list("width", houseStyle().symbol.stroke), list("type", sym("default")));
}

function primitiveNode(primitive: Primitive): List {
	const fill = list("fill", list("type", sym(primitive.fill ?? "none")));
	switch (primitive.kind) {
		case "rectangle":
			return list("rectangle", list("start", fix(primitive.x1), fix(primitive.y1)), list("end", fix(primitive.x2), fix(primitive.y2)), stroke(), fill);
		case "polyline":
			return list("polyline", list("pts", ...primitive.points.map(([x, y]) => list("xy", fix(x), fix(y)))), stroke(), fill);
		case "arc":
			return list("arc", list("start", ...primitive.start.map(fix)), list("mid", ...primitive.mid.map(fix)), list("end", ...primitive.end.map(fix)), stroke(), fill);
		case "circle":
			return list("circle", list("center", fix(primitive.cx), fix(primitive.cy)), list("radius", fix(primitive.r)), stroke(), fill);
	}
}

function pinNode(pin: PlacedPin): List {
	return list(
		"pin",
		sym(pin.electrical),
		sym(pin.shape ?? "line"),
		list("at", fix(pin.x), fix(pin.y), pin.angle),
		list("length", fix(pin.length)),
		pin.hidden ? list("hide", yesNo(true)) : undefined,
		list("name", pin.name, font()),
		list("number", pin.number, font()),
	);
}

/** Text width of a pin name as drawn: overbar markup `~{…}` takes no room. */
function nameWidth(name: string): number {
	const visible = name.replace(/~\{([^}]*)\}/g, "$1").length;
	return visible === 0 ? 0 : visible * houseStyle().symbol.textSize * CHARACTER_ADVANCE_RATIO + PIN_NAME_OFFSET;
}

/** Grid slots along one side: pins in the given order with one empty slot wherever the group changes. */
function slots(pins: readonly SymbolSpecPin[]): { pin: SymbolSpecPin; slot: number }[] {
	const placed: { pin: SymbolSpecPin; slot: number }[] = [];
	let slot = 0;
	pins.forEach((pin, i) => {
		const previous = pins[i - 1];
		if (previous && previous.group !== pin.group) slot += 1;
		placed.push({ pin, slot });
		slot += 1;
	});
	return placed;
}

const slotCount = (placed: readonly { slot: number }[]): number => (placed.length === 0 ? 0 : (placed[placed.length - 1] as { slot: number }).slot + 1);
const ceilTo = (value: number, step: number): number => Math.ceil(value / step - 1e-9) * step;

/**
 * Whole grid steps to move a body whose centre is at `centre` so that it ends within half a grid step of the
 * origin — the slack sym.origin grants, and the most a body on the pin grid can need. Zero when it already is.
 */
function centringShift(centre: number, grid: number): number {
	const excess = Math.abs(centre) - grid / 2;
	return excess <= 1e-9 ? 0 : Math.sign(centre) * ceilTo(excess, grid);
}

/**
 * Rectangular body with pins on the pin grid by side.
 * Left/right pins run top to bottom, top/bottom pins left to right, one empty grid position between groups.
 * The body's half width is a multiple of the pin grid (so pin ends land on it) and wide enough for the longest
 * left and right names side by side; top and bottom edges sit one pitch beyond the outermost side pins, further
 * when top or bottom pin names need the room. The whole unit is then moved along Y by whole grid steps until the
 * body centre is within half a grid step of the origin (sym.origin), so unequal top and bottom name lengths, a
 * one-sided top or bottom row or a coarse pin pitch cannot push the origin out of the body centre. With an even
 * number of slots the body centre stays half a grid step off the origin, which sym.origin allows.
 */
function boxLayout(pins: readonly SymbolSpecPin[], pinLength: number, style: SymbolSpec["style"]): Layout {
	const grid = houseStyle().symbol.pinGrid;
	const pitch = style?.pinPitchMm ?? grid;
	if (Math.abs(pitch / grid - Math.round(pitch / grid)) > 1e-9 || pitch <= 0) throw new Error(`buildSymbol: pinPitchMm ${pitch} must be a positive multiple of the ${grid} mm pin grid`);
	const stray = pins.find((pin) => !PIN_SIDES.includes(pin.side));
	if (stray) throw new Error(`buildSymbol: pin ${stray.number} has side ${JSON.stringify(stray.side)}; a box pin needs one of ${PIN_SIDES.join(", ")}`);
	const side = (name: SymbolSpecPin["side"]): { pin: SymbolSpecPin; slot: number }[] => slots(pins.filter((pin) => pin.side === name));
	const [left, right, top, bottom] = [side("left"), side("right"), side("top"), side("bottom")];
	const rows = Math.max(slotCount(left), slotCount(right));
	const columns = Math.max(slotCount(top), slotCount(bottom));
	const widest = (placed: readonly { pin: SymbolSpecPin }[]): number => Math.max(0, ...placed.map(({ pin }) => nameWidth(pin.name)));

	const nominalRowY = Math.floor(Math.max(rows - 1, 0) / 2) * pitch;
	const firstColumnX = -Math.floor(Math.max(columns - 1, 0) / 2) * pitch;
	const lastColumnX = firstColumnX + Math.max(columns - 1, 0) * pitch;
	const nominalY2 = nominalRowY + pitch + (rows > 0 ? ceilTo(widest(top), grid) : Math.max(0, ceilTo(widest(top), grid) - pitch));
	const nominalY1 = nominalRowY - Math.max(rows - 1, 0) * pitch - pitch - (rows > 0 ? ceilTo(widest(bottom), grid) : Math.max(0, ceilTo(widest(bottom), grid) - pitch));
	const shiftY = centringShift((nominalY1 + nominalY2) / 2, grid);
	const [firstRowY, y1, y2] = [nominalRowY - shiftY, nominalY1 - shiftY, nominalY2 - shiftY];
	const namesWidth = widest(left) + widest(right) + grid;
	let halfWidth = Math.max(ceilTo(namesWidth / 2, grid), Math.max(Math.abs(firstColumnX), Math.abs(lastColumnX)) + pitch, 2 * grid);
	if (style?.bodyWidthMm !== undefined) {
		const requested = ceilTo(style.bodyWidthMm / 2, grid);
		if (requested < Math.max(Math.abs(firstColumnX), Math.abs(lastColumnX)) + pitch) throw new Error(`buildSymbol: bodyWidthMm ${style.bodyWidthMm} is too narrow for the top/bottom pins`);
		halfWidth = requested;
	}

	const placed: PlacedPin[] = [];
	const place = (entry: { pin: SymbolSpecPin; slot: number }, x: number, y: number, angle: PlacedPin["angle"]): void => {
		const { pin } = entry;
		placed.push({ number: pin.number, name: pin.name, electrical: pin.electrical, shape: pin.shape, hidden: pin.hidden, x, y, angle, length: pinLength });
	};
	for (const entry of left) place(entry, -halfWidth - pinLength, firstRowY - entry.slot * pitch, 0);
	for (const entry of right) place(entry, halfWidth + pinLength, firstRowY - entry.slot * pitch, 180);
	for (const entry of top) place(entry, firstColumnX + entry.slot * pitch, y2 + pinLength, 270);
	for (const entry of bottom) place(entry, firstColumnX + entry.slot * pitch, y1 - pinLength, 90);
	const box = { x1: -halfWidth, y1, x2: halfWidth, y2 };
	return { primitives: [{ kind: "rectangle", x1: box.x1, y1: box.y2, x2: box.x2, y2: box.y1, fill: "background" }], pins: placed, box };
}

function layoutBox(layouts: readonly Layout[]): Layout["box"] {
	const boxes = layouts.map((layout) => {
		const xs = [layout.box.x1, layout.box.x2, ...layout.pins.map((pin) => pin.x)];
		const ys = [layout.box.y1, layout.box.y2, ...layout.pins.map((pin) => pin.y)];
		return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
	});
	return {
		x1: Math.min(...boxes.map((b) => b.x1)),
		y1: Math.min(...boxes.map((b) => b.y1)),
		x2: Math.max(...boxes.map((b) => b.x2)),
		y2: Math.max(...boxes.map((b) => b.y2)),
	};
}

const PIN_SIDES: readonly SymbolSpecPin["side"][] = ["left", "right", "top", "bottom"];
const oneOf = (values: readonly string[], value: unknown): boolean => typeof value === "string" && values.includes(value);

/**
 * Refuses a pin whose electrical type, shape or side is not a known value: a pin must never be dropped or
 * written with a token KiCad does not know. `side` is required for box pins (checked in {@link boxLayout}) and
 * only has to be valid when given for the graphics that ignore it.
 */
function validatePin(where: string, pin: SymbolSpecPin): void {
	const label = `${where} pin ${JSON.stringify(pin.number)}`;
	if (typeof pin.number !== "string" || typeof pin.name !== "string") throw new Error(`buildSymbol: ${where} has a pin whose number or name is not a string (${JSON.stringify(pin)})`);
	if (!oneOf(PIN_ELECTRICAL_TYPES, pin.electrical)) throw new Error(`buildSymbol: ${label} has electrical type ${JSON.stringify(pin.electrical)}; use one of ${PIN_ELECTRICAL_TYPES.join(", ")}`);
	if (pin.shape !== undefined && !oneOf(PIN_SHAPES, pin.shape)) throw new Error(`buildSymbol: ${label} has shape ${JSON.stringify(pin.shape)}; use one of ${PIN_SHAPES.join(", ")}`);
	if (pin.side !== undefined && !oneOf(PIN_SIDES, pin.side)) throw new Error(`buildSymbol: ${label} has side ${JSON.stringify(pin.side)}; use one of ${PIN_SIDES.join(", ")}`);
}

function validate(spec: SymbolSpec): void {
	if (typeof spec !== "object" || spec === null) throw new Error("buildSymbol: the symbol spec must be an object");
	assertItemName("symbol", spec.name);
	if (typeof spec.reference !== "string" || spec.reference === "") throw new Error(`buildSymbol: "${spec.name}" needs a reference prefix (R, C, U, …)`);
	if (!Array.isArray(spec.units) || spec.units.length === 0) throw new Error(`buildSymbol: "${spec.name}" needs \`units\`: an array with at least one { pins: [...] } entry`);
	if (typeof spec.description !== "string" || !spec.description.trim()) throw new Error(`buildSymbol: "${spec.name}" needs a description (name.property.description)`);
	if (spec.graphic !== undefined && !oneOf(SYMBOL_GRAPHICS, spec.graphic)) throw new Error(`buildSymbol: "${spec.name}" has unknown graphic ${JSON.stringify(spec.graphic)}; use one of ${SYMBOL_GRAPHICS.join(", ")}`);
	spec.units.forEach((unit, index) => {
		const where = `"${spec.name}" unit ${index + 1}`;
		if (!Array.isArray(unit?.pins)) throw new Error(`buildSymbol: ${where} needs \`pins\`: an array (it may be empty only for a power symbol or a mounting hole)`);
		const seen = new Set<string>();
		for (const pin of unit.pins) {
			validatePin(where, pin);
			if (pin.number === "") throw new Error(`buildSymbol: "${spec.name}" unit ${index + 1} has a pin without a number (name "${pin.name}")`);
			if (seen.has(pin.number)) throw new Error(`buildSymbol: "${spec.name}" unit ${index + 1} uses pin number "${pin.number}" twice`);
			seen.add(pin.number);
		}
	});
}

/**
 * KiCad's natural string order (`StrNumCmp`): runs of digits compare as numbers, everything else by character.
 * It is the order KiCad saves pins (by number) and footprint pads in.
 */
export function naturalCompare(a: string, b: string): number {
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		const digitsA = /^\d+/.exec(a.slice(i))?.[0];
		const digitsB = /^\d+/.exec(b.slice(j))?.[0];
		if (digitsA !== undefined && digitsB !== undefined) {
			const difference = Number(digitsA) - Number(digitsB);
			if (difference !== 0) return difference;
			i += digitsA.length;
			j += digitsB.length;
			continue;
		}
		const difference = a.charCodeAt(i) - b.charCodeAt(j);
		if (difference !== 0) return difference;
		i += 1;
		j += 1;
	}
	return a.length - i - (b.length - j);
}

/** Arcs are saved running clockwise in symbol coordinates (Y up); KiCad swaps start and end otherwise. */
function normalized(primitive: Primitive): Primitive {
	if (primitive.kind !== "arc") return primitive;
	const [sx, sy] = primitive.start;
	const [mx, my] = primitive.mid;
	const [ex, ey] = primitive.end;
	const cross = (mx - sx) * (ey - my) - (my - sy) * (ex - mx);
	return cross > 0 ? { ...primitive, start: primitive.end, end: primitive.start } : primitive;
}

const SHAPE_ORDER: Record<Primitive["kind"], number> = { rectangle: 1, arc: 2, circle: 3, polyline: 4 };

/** Start and end as KiCad's shape comparison sees them, then every point as a tie-break. */
function shapeKey(primitive: Primitive): number[] {
	const flip = (points: [number, number][]): number[] => points.flatMap(([x, y]) => [x, -y]);
	switch (primitive.kind) {
		case "rectangle":
			return [...flip([[primitive.x1, primitive.y1], [primitive.x2, primitive.y2]]), SHAPE_ORDER.rectangle];
		case "arc":
			return [...flip([primitive.start, primitive.end]), SHAPE_ORDER.arc, ...flip([primitive.mid])];
		case "circle":
			return [...flip([[primitive.cx, primitive.cy], [primitive.cx + primitive.r, primitive.cy]]), SHAPE_ORDER.circle];
		case "polyline":
			return [...flip([primitive.points[0] as [number, number], primitive.points[primitive.points.length - 1] as [number, number]]), SHAPE_ORDER.polyline, primitive.points.length, ...flip(primitive.points)];
	}
}

/**
 * The order KiCad saves body graphics in (measured with `sym upgrade --force`): by start point, then end point —
 * X ascending, Y descending, because KiCad compares in its internal Y-down frame — then by shape type.
 */
function compareShapes(a: Primitive, b: Primitive): number {
	const [keyA, keyB] = [shapeKey(a), shapeKey(b)];
	for (let i = 0; i < Math.min(keyA.length, keyB.length); i++) {
		const difference = (keyA[i] as number) - (keyB[i] as number);
		if (Math.abs(difference) > 1e-9) return difference;
	}
	return keyA.length - keyB.length;
}

/** One `NAME_<unit>_1` sub-symbol: graphics first, then pins, each in KiCad's saved order. */
function unitNode(name: string, unit: number, unitName: string | undefined, primitives: readonly Primitive[], pins: readonly PlacedPin[]): List | undefined {
	if (primitives.length === 0 && pins.length === 0) return undefined;
	const shapes = primitives.map(normalized).sort(compareShapes);
	const sortedPins = [...pins].sort((a, b) => naturalCompare(a.number, b.number));
	const items: Node[] = [...shapes.map(primitiveNode), ...sortedPins.map(pinNode)];
	return list("symbol", `${name}_${unit}_1`, unitName ? list("unit_name", unitName) : undefined, ...items);
}

/**
 * The `(symbol "NAME" …)` list for a spec, in the form KiCad 10 saves it. Deterministic: the same spec gives the
 * same tree, and library symbols carry no uuids.
 *
 * - `graphic: "box"` (default): see {@link boxLayout}. A single-unit part keeps its rectangle in `NAME_0_1` and its
 *   pins in `NAME_1_1`; a multi-unit part has one rectangle and its pins per `NAME_<n>_1`.
 * - Discrete graphics have fixed pin positions; the spec's pins supply number, name and type (see
 *   `symbol-graphics.ts` for which spec pin goes where). `side` is ignored for them.
 * - `power: true`: `(power global)`, reference `#PWR` unless the spec's reference already starts with `#`, one
 *   zero-length pin named after the symbol, and only the Value shown.
 */
export function buildSymbol(spec: SymbolSpec): List {
	validate(spec);
	const graphic = spec.graphic ?? "box";
	const allNumbers = spec.units.flatMap((unit) => unit.pins.map((pin) => pin.number));
	const pinLength = spec.style?.pinLengthMm ?? pinLengthFor(allNumbers);
	if (!spec.power && !houseStyle().symbol.pinLengths.some((length) => Math.abs(length - pinLength) < 1e-9)) {
		throw new Error(`buildSymbol: pinLengthMm ${pinLength} is not one of the house lengths ${houseStyle().symbol.pinLengths.join(", ")} mm (sym.pin-length)`);
	}

	let layouts: Layout[];
	if (spec.power) layouts = [powerGraphic(spec)];
	else if (graphic === "box") layouts = spec.units.map((unit) => boxLayout(unit.pins, pinLength, spec.style));
	else {
		if (spec.units.length !== 1) throw new Error(`buildSymbol: graphic "${graphic}" draws one unit; "${spec.name}" has ${spec.units.length}`);
		layouts = [discreteGraphic(graphic, spec, pinLength)];
	}

	const extent = layoutBox(layouts);
	const reference = spec.power ? (spec.reference.startsWith("#") ? spec.reference : "#PWR") : spec.reference;
	const isBox = graphic === "box" && !spec.power;
	const textSize = houseStyle().symbol.textSize;
	const fields: List[] = [];
	if (spec.power) {
		const below = (layouts[0] as Layout).box.y1 < -1e-9;
		fields.push(property("Reference", reference, { x: 0, y: below ? extent.y1 - 2 * textSize : extent.y2 + 2 * textSize }, { hide: true }));
		fields.push(property("Value", spec.value ?? spec.name, { x: 0, y: below ? extent.y1 - textSize : extent.y2 + textSize }));
	} else if (isBox) {
		const box = (layouts[0] as Layout).box;
		fields.push(property("Reference", reference, { x: box.x1, y: extent.y2 + textSize }, { justify: "left" }));
		fields.push(property("Value", spec.value ?? spec.name, { x: box.x1, y: extent.y1 - textSize }, { justify: "left" }));
	} else {
		const box = (layouts[0] as Layout).box;
		fields.push(property("Reference", reference, { x: box.x2 + textSize, y: textSize }, { justify: "left" }));
		fields.push(property("Value", spec.value ?? spec.name, { x: box.x2 + textSize, y: -textSize }, { justify: "left" }));
	}
	fields.push(property("Footprint", spec.footprint ?? "", { x: 0, y: 0 }, { hide: true }));
	fields.push(property("Datasheet", spec.datasheet ?? "", { x: 0, y: 0 }, { hide: true }));
	fields.push(property("Description", spec.description, { x: 0, y: 0 }, { hide: true }));
	if (spec.keywords) fields.push(property("ki_keywords", spec.keywords, { x: 0, y: 0 }, { hide: true }));
	if (spec.footprintFilters?.length) fields.push(property("ki_fp_filters", spec.footprintFilters.join(" "), { x: 0, y: 0 }, { hide: true }));

	const units: (List | undefined)[] = [];
	if (layouts.length === 1) {
		const only = layouts[0] as Layout;
		units.push(unitNode(spec.name, 0, undefined, only.primitives, []));
		units.push(unitNode(spec.name, 1, spec.units[0]?.name, [], only.pins));
	} else {
		layouts.forEach((layout, index) => units.push(unitNode(spec.name, index + 1, spec.units[index]?.name, layout.primitives, layout.pins)));
	}

	const hideNames = !isBox;
	return list(
		"symbol",
		spec.name,
		spec.power ? list("power", sym("global")) : undefined,
		hideNames ? list("pin_numbers", list("hide", yesNo(true))) : undefined,
		hideNames ? list("pin_names", list("offset", 0), list("hide", yesNo(true))) : undefined,
		list("exclude_from_sim", yesNo(false)),
		list("in_bom", yesNo(spec.inBom !== false)),
		list("on_board", yesNo(true)),
		list("in_pos_files", yesNo(true)),
		list("duplicate_pin_numbers_are_jumpers", yesNo(false)),
		...fields,
		...units,
		list("embedded_fonts", yesNo(false)),
	);
}

/** `<library>/symbols/<name>.kicad_sym`. */
export function symbolPath(library: LibraryPaths, name: string): string {
	assertItemName("symbol", name);
	return join(library.symbols, `${name}.kicad_sym`);
}

/**
 * Writes the symbol as a single-symbol library file. `changed` is false, and nothing is written, when the file
 * already holds exactly this content. Does not commit; the tools do that through `recordChange`.
 */
export async function writeSymbol(library: LibraryPaths, spec: SymbolSpec): Promise<WriteResult> {
	return writeIfChanged(symbolPath(library, spec.name), composeSymbolLibrary([buildSymbol(spec)]));
}
