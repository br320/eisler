import { join } from "node:path";
import { KICAD_FORMAT } from "@eisler/contracts";
import type { LibraryPaths } from "@eisler/contracts";
import { deterministicUuid, list, serialize, sym, yesNo } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import { boxOf, padBox } from "./footprint-read.js";
import type { Point } from "./footprint-read.js";
import { houseStyle } from "./style.js";
import { naturalCompare } from "./symbol-build.js";
import type { Box, FootprintOptions, FootprintSpec, Pad, ThermalPadSpec } from "./types.js";
import { assertItemName, writeIfChanged } from "./write.js";
import type { WriteResult } from "./write.js";

/** KiCad library convention for SMD pads: corner radius 25 % of the short side, at most 0.25 mm. */
const ROUNDRECT_MAX_RATIO = 0.25;
const ROUNDRECT_MAX_RADIUS = 0.25;
/** fp.thermal-pad-paste asks for 50–80 % paste coverage of an exposed pad; windows are scaled to this share. */
const THERMAL_PASTE_COVERAGE = 0.64;
/** Silkscreen pieces shorter than this are not worth drawing. */
const MIN_SILK_SEGMENT = 0.2;
/** Gap between the courtyard (or the pin-1 dot) and the Reference / Value text line. */
const TEXT_GAP = 0.25;
const SMD_LAYERS = ["F.Cu", "F.Mask", "F.Paste"];
const THT_LAYERS = ["*.Cu", "*.Mask"];

/** What the kind-specific code decides; one renderer turns it into a footprint in the house style. */
export interface FootprintPlan {
	name: string;
	attr: "smd" | "through_hole" | "unspecified";
	flags: string[];
	pads: Pad[];
	/** Nominal body outline (F.Fab). */
	body: Box;
	outline: "rect" | "circle";
	/** `pin1`: silk dot beside pad 1 and chamfered F.Fab corner. `polarity`: bar at the pad-1 end. */
	marking: "pin1" | "polarity" | "none";
	/** Centre of pad 1 for the pin-1 marking; default: the pad numbered `1` or `A1`. */
	pin1?: Point;
	/** Courtyard circle diameter for round mechanical footprints. */
	courtyardDiameter?: number;
	hasModel: boolean;
}

const EPSILON = 1e-7;
const fix = (value: number): number => Math.round(value * 1e6) / 1e6;

/** Rounds to the grid, halves away from zero, so mirrored pads stay mirrored. */
export function snap(value: number, grid: number): number {
	return fix(Math.sign(value) * Math.round(Math.abs(value) / grid + EPSILON) * grid);
}
const snapDown = (value: number, grid: number): number => fix(Math.floor(value / grid + EPSILON) * grid);
const snapUp = (value: number, grid: number): number => fix(Math.ceil(value / grid - EPSILON) * grid);

function positive(spec: FootprintSpec, values: Record<string, number>): void {
	for (const [name, value] of Object.entries(values)) {
		if (!(Number.isFinite(value) && value > 0)) throw new Error(`buildFootprint: "${spec.name}" (${spec.kind}) needs ${name} > 0, got ${value}`);
	}
}

function smdPad(number: string, x: number, y: number, width: number, height: number, shape: Pad["shape"] = "roundrect", layers: string[] = SMD_LAYERS): Pad {
	const grid = houseStyle().footprint.padGrid;
	const size = { x: snap(width, grid), y: snap(height, grid) };
	const pad: Pad = { number, type: "smd", shape, at: { x: snap(x, grid), y: snap(y, grid) }, angle: 0, size, layers: [...layers] };
	if (shape === "roundrect") pad.roundrectRatio = fix(Math.min(ROUNDRECT_MAX_RATIO, ROUNDRECT_MAX_RADIUS / Math.min(size.x, size.y)));
	return pad;
}

/**
 * Exposed pad: copper and mask as one pad. With `pasteGrid` the paste is split into `[columns, rows]` windows
 * covering 64 % of the pad, written as paste-only pads. Those carry no number: KiCad 10 clears the number of a
 * pad that has no copper layer when it saves the footprint, so fp.pad-numbers cannot hold for them.
 */
function thermalPads(number: string, thermal: ThermalPadSpec): Pad[] {
	if (!thermal.pasteGrid) return [smdPad(number, 0, 0, thermal.x, thermal.y, "rect")];
	const [columns, rows] = thermal.pasteGrid;
	if (!(Number.isInteger(columns) && Number.isInteger(rows) && columns >= 1 && rows >= 1)) throw new Error(`buildFootprint: thermalPad.pasteGrid must be two positive integers, got [${thermal.pasteGrid.join(", ")}]`);
	const pads = [smdPad(number, 0, 0, thermal.x, thermal.y, "rect", ["F.Cu", "F.Mask"])];
	const scale = Math.sqrt(THERMAL_PASTE_COVERAGE);
	for (let row = 0; row < rows; row++) {
		for (let column = 0; column < columns; column++) {
			const x = ((column + 0.5) / columns - 0.5) * thermal.x;
			const y = ((row + 0.5) / rows - 0.5) * thermal.y;
			pads.push(smdPad("", x, y, (thermal.x / columns) * scale, (thermal.y / rows) * scale, "rect", ["F.Paste"]));
		}
	}
	return pads;
}

const centred = (width: number, height: number, cx = 0, cy = 0): Box => ({ x1: fix(cx - width / 2), y1: fix(cy - height / 2), x2: fix(cx + width / 2), y2: fix(cy + height / 2) });

/** `count` positions with the given pitch, centred on zero. */
const row = (count: number, pitch: number): number[] => Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * pitch);

/**
 * Land pattern of each footprint kind. The spec carries the manufacturer's recommended land pattern; nothing is
 * looked up or derived from an IPC density level. All positions and sizes are rounded to the pad grid (fp.pad-grid).
 *
 * - `chip`: pads `1` (left) and `2` (right) at x = ∓`pad.pitch`/2, each `pad.x` × `pad.y`; body `bodyMm.l` along X,
 *   `bodyMm.w` along Y.
 * - `gullwing-dual` / `noleads-dual`: two columns at x = ∓`span`/2 (`span` = pad centre to pad centre across the
 *   body), `pitch` along Y; `1 … n/2` down the left column, the rest up the right; each pad `pad.x` (across) ×
 *   `pad.y` (along the row). Body `body.w` along X, `body.l` along Y. `thermalPad` gets number `pins + 1`.
 * - `quad`: `pinsPerSide` = [pins on the left and on the right side, pins on the top and on the bottom side];
 *   `span` = [centre-to-centre between the left and right columns, between the top and bottom rows]; numbering
 *   counter-clockwise from the top of the left side. Left/right pads are `pad.x` × `pad.y`, top/bottom pads the
 *   same turned by 90°. `thermalPad` gets the next number.
 * - `sot`: pads exactly as listed (`x`, `y` centre, `w` × `h`); body `body.w` along X, `body.l` along Y.
 * - `header-tht`: `cols` × `rows` holes on `pitch`, pad 1 at the origin, columns towards +X and rows towards +Y;
 *   numbering runs across the shorter direction first (a 2 × N header counts 1-2 across, then the next pair).
 *   Round pads of diameter `pad` (pad 1 square), body centred on the hole pattern.
 * - `mounting-hole`: one hole at the origin; plated holes get pad `1` of diameter `pad` (default 2 × drill).
 * - `custom`: pads as given.
 */
export function footprintPlan(spec: FootprintSpec): FootprintPlan {
	if (typeof spec !== "object" || spec === null) throw new Error("buildFootprint: the footprint spec must be an object with `kind` and `name`");
	assertItemName("footprint", spec.name);
	if (!FOOTPRINT_KINDS.includes(spec.kind)) throw new Error(`buildFootprint: "${spec.name}" has unknown kind ${JSON.stringify(spec.kind)}; use one of ${FOOTPRINT_KINDS.join(", ")}`);
	try {
		return planOfKind(spec);
	} catch (error) {
		// A field object the kind needs (`pad`, `body`, `span` …) is absent: say which spec, not which property read failed.
		if (error instanceof TypeError) throw new Error(`buildFootprint: "${spec.name}" (${spec.kind}) lacks a field its kind needs or has one of the wrong type (${error.message}). The fields of each kind are listed in the fp_create description and on footprintPlan.`);
		throw error;
	}
}

const FOOTPRINT_KINDS: readonly FootprintSpec["kind"][] = ["chip", "gullwing-dual", "noleads-dual", "quad", "sot", "header-tht", "mounting-hole", "custom"];

function planOfKind(spec: FootprintSpec): FootprintPlan {
	const grid = houseStyle().footprint.padGrid;
	const base = { name: spec.name, flags: [] as string[], outline: "rect" as const, hasModel: true };
	switch (spec.kind) {
		case "chip": {
			positive(spec, { "bodyMm.l": spec.bodyMm.l, "bodyMm.w": spec.bodyMm.w, "pad.x": spec.pad.x, "pad.y": spec.pad.y, "pad.pitch": spec.pad.pitch });
			const pads = [smdPad("1", -spec.pad.pitch / 2, 0, spec.pad.x, spec.pad.y), smdPad("2", spec.pad.pitch / 2, 0, spec.pad.x, spec.pad.y)];
			return { ...base, attr: "smd", pads, body: centred(spec.bodyMm.l, spec.bodyMm.w), marking: spec.polarized ? "polarity" : "none" };
		}
		case "gullwing-dual":
		case "noleads-dual": {
			positive(spec, { pins: spec.pins, pitch: spec.pitch, span: spec.span, "pad.x": spec.pad.x, "pad.y": spec.pad.y, "body.l": spec.body.l, "body.w": spec.body.w });
			if (!Number.isInteger(spec.pins) || spec.pins % 2 !== 0) throw new Error(`buildFootprint: "${spec.name}" needs an even pin count, got ${spec.pins}`);
			const perSide = spec.pins / 2;
			const ys = row(perSide, spec.pitch);
			const pads: Pad[] = [];
			ys.forEach((y, i) => pads.push(smdPad(String(i + 1), -spec.span / 2, y, spec.pad.x, spec.pad.y)));
			[...ys].reverse().forEach((y, i) => pads.push(smdPad(String(perSide + i + 1), spec.span / 2, y, spec.pad.x, spec.pad.y)));
			if (spec.thermalPad) pads.push(...thermalPads(String(spec.pins + 1), spec.thermalPad));
			return { ...base, attr: "smd", pads, body: centred(spec.body.w, spec.body.l), marking: spec.pins > 2 ? "pin1" : "none" };
		}
		case "quad": {
			const [vertical, horizontal] = spec.pinsPerSide;
			positive(spec, { "pinsPerSide[0]": vertical, "pinsPerSide[1]": horizontal, pitch: spec.pitch, "span[0]": spec.span[0], "span[1]": spec.span[1], "pad.x": spec.pad.x, "pad.y": spec.pad.y });
			const [ys, xs] = [row(vertical, spec.pitch), row(horizontal, spec.pitch)];
			const pads: Pad[] = [];
			let number = 0;
			const add = (x: number, y: number, width: number, height: number): void => void pads.push(smdPad(String(++number), x, y, width, height));
			for (const y of ys) add(-spec.span[0] / 2, y, spec.pad.x, spec.pad.y);
			for (const x of xs) add(x, spec.span[1] / 2, spec.pad.y, spec.pad.x);
			for (const y of [...ys].reverse()) add(spec.span[0] / 2, y, spec.pad.x, spec.pad.y);
			for (const x of [...xs].reverse()) add(x, -spec.span[1] / 2, spec.pad.y, spec.pad.x);
			if (spec.thermalPad) pads.push(...thermalPads(String(number + 1), spec.thermalPad));
			return { ...base, attr: "smd", pads, body: centred(spec.body.w, spec.body.l), marking: "pin1" };
		}
		case "sot": {
			if (spec.pads.length === 0) throw new Error(`buildFootprint: "${spec.name}" (sot) needs pads`);
			const pads = spec.pads.map((pad) => smdPad(pad.number, pad.x, pad.y, pad.w, pad.h));
			return { ...base, attr: "smd", pads, body: centred(spec.body.w, spec.body.l), marking: pads.length > 2 ? "pin1" : "none" };
		}
		case "header-tht": {
			positive(spec, { rows: spec.rows, cols: spec.cols, pitch: spec.pitch, drill: spec.drill, pad: spec.pad, "body.l": spec.body.l, "body.w": spec.body.w });
			if (spec.pad <= spec.drill) throw new Error(`buildFootprint: "${spec.name}" pad diameter ${spec.pad} must exceed the drill ${spec.drill}`);
			const pads: Pad[] = [];
			const columnsFirst = spec.rows <= spec.cols;
			const [outer, inner] = columnsFirst ? [spec.cols, spec.rows] : [spec.rows, spec.cols];
			for (let o = 0; o < outer; o++) {
				for (let i = 0; i < inner; i++) {
					const [column, rowIndex] = columnsFirst ? [o, i] : [i, o];
					const first = pads.length === 0;
					pads.push({
						number: String(pads.length + 1),
						type: "thru_hole",
						shape: first ? "rect" : "circle",
						at: { x: snap(column * spec.pitch, grid), y: snap(rowIndex * spec.pitch, grid) },
						angle: 0,
						size: { x: snap(spec.pad, grid), y: snap(spec.pad, grid) },
						drill: { x: spec.drill },
						layers: [...THT_LAYERS],
					});
				}
			}
			const body = centred(spec.body.w, spec.body.l, ((spec.cols - 1) * spec.pitch) / 2, ((spec.rows - 1) * spec.pitch) / 2);
			return { ...base, attr: "through_hole", pads, body, marking: pads.length > 1 ? "pin1" : "none" };
		}
		case "mounting-hole": {
			positive(spec, { drill: spec.drill });
			const land = spec.plated ? (spec.pad ?? spec.drill * 2) : spec.drill;
			if (spec.plated && land <= spec.drill) throw new Error(`buildFootprint: "${spec.name}" pad diameter ${land} must exceed the drill ${spec.drill}`);
			const size = { x: snap(land, grid), y: snap(land, grid) };
			const pad: Pad = { number: spec.plated ? "1" : "", type: spec.plated ? "thru_hole" : "np_thru_hole", shape: "circle", at: { x: 0, y: 0 }, angle: 0, size, drill: { x: spec.drill }, layers: [...THT_LAYERS] };
			const clearance = houseStyle().footprint.courtyardClearance;
			const courtyardDiameter = Math.max(spec.keepout ?? 0, land + 2 * clearance);
			return { ...base, attr: "unspecified", flags: ["exclude_from_pos_files", "exclude_from_bom"], pads: [pad], body: centred(land, land), outline: "circle", marking: "none", courtyardDiameter, hasModel: false };
		}
		case "custom": {
			if (spec.pads.length === 0) throw new Error(`buildFootprint: "${spec.name}" (custom) needs pads`);
			const pads = spec.pads.map((pad) => ({ ...pad, at: { x: snap(pad.at.x, grid), y: snap(pad.at.y, grid) }, size: { x: snap(pad.size.x, grid), y: snap(pad.size.y, grid) }, layers: [...pad.layers] }));
			const body = { x1: Math.min(spec.body.x1, spec.body.x2), y1: Math.min(spec.body.y1, spec.body.y2), x2: Math.max(spec.body.x1, spec.body.x2), y2: Math.max(spec.body.y1, spec.body.y2) };
			const numbered = new Set(pads.map((pad) => pad.number).filter((number) => number !== ""));
			const plan: FootprintPlan = { ...base, attr: spec.attr, pads, body, marking: spec.pin1 || numbered.size > 2 ? "pin1" : "none" };
			if (spec.pin1) plan.pin1 = spec.pin1;
			return plan;
		}
	}
}

// ── graphics ─────────────────────────────────────────────────────────

interface Graphic {
	kind: "line" | "rect" | "circle" | "poly";
	layer: "F.SilkS" | "F.CrtYd" | "F.Fab";
	width: number;
	filled?: boolean;
	points: Point[];
}

/** KiCad 10 layer ids of the layers the builder draws on; graphics are saved in this order. */
const LAYER_ORDER: Record<Graphic["layer"], number> = { "F.SilkS": 5, "F.CrtYd": 31, "F.Fab": 35 };
const SHAPE_ORDER: Record<Graphic["kind"], number> = { line: 0, rect: 1, circle: 3, poly: 4 };

/**
 * The order KiCad saves footprint graphics in (measured with `fp upgrade --force`): by layer id, then shape type
 * (segment, rectangle, circle, polygon), then start and end point.
 */
function compareGraphics(a: Graphic, b: Graphic): number {
	const key = (g: Graphic): number[] => [LAYER_ORDER[g.layer], SHAPE_ORDER[g.kind], ...g.points.flatMap((p) => [p.x, p.y])];
	const [keyA, keyB] = [key(a), key(b)];
	for (let i = 0; i < Math.min(keyA.length, keyB.length); i++) {
		const difference = (keyA[i] as number) - (keyB[i] as number);
		if (Math.abs(difference) > 1e-9) return difference;
	}
	return keyA.length - keyB.length;
}

function primaryPad(plan: FootprintPlan): Pad | undefined {
	const candidates = plan.pads.filter((pad) => pad.number === "1" || pad.number === "A1");
	return candidates.sort((a, b) => a.at.x + a.at.y - (b.at.x + b.at.y))[0];
}

function pin1Point(plan: FootprintPlan): Point {
	return plan.pin1 ?? primaryPad(plan)?.at ?? { x: plan.body.x1, y: plan.body.y1 };
}

/** F.Fab: the nominal body, with the pin-1 corner chamfered or a polarity line 25 % in from the pad-1 end. */
function fabGraphics(plan: FootprintPlan): Graphic[] {
	const style = houseStyle().footprint;
	const { body } = plan;
	const base = { layer: "F.Fab" as const, width: style.fabLine };
	const [width, height] = [body.x2 - body.x1, body.y2 - body.y1];
	if (plan.outline === "circle") {
		const centre = { x: fix((body.x1 + body.x2) / 2), y: fix((body.y1 + body.y2) / 2) };
		return [{ ...base, kind: "circle", points: [centre, { x: fix(centre.x + width / 2), y: centre.y }] }];
	}
	if (plan.marking !== "pin1") {
		const outline: Graphic = { ...base, kind: "rect", points: [{ x: body.x1, y: body.y1 }, { x: body.x2, y: body.y2 }] };
		if (plan.marking !== "polarity") return [outline];
		const x = fix(body.x1 + width * style.pin1ChamferMaxRatio);
		return [outline, { ...base, kind: "line", points: [{ x, y: body.y1 }, { x, y: body.y2 }] }];
	}
	const chamfer = fix(Math.min(style.pin1Chamfer, style.pin1ChamferMaxRatio * Math.min(width, height)));
	const target = pin1Point(plan);
	const left = Math.abs(target.x - body.x1) <= Math.abs(target.x - body.x2);
	const top = Math.abs(target.y - body.y1) <= Math.abs(target.y - body.y2);
	const corners: (Point & { cut: boolean })[] = [
		{ x: body.x1, y: body.y1, cut: left && top },
		{ x: body.x2, y: body.y1, cut: !left && top },
		{ x: body.x2, y: body.y2, cut: !left && !top },
		{ x: body.x1, y: body.y2, cut: left && !top },
	];
	const points: Point[] = [];
	corners.forEach((corner, i) => {
		if (!corner.cut) return void points.push({ x: corner.x, y: corner.y });
		const previous = corners[(i + 3) % 4] as Point;
		const next = corners[(i + 1) % 4] as Point;
		const towards = (other: Point): Point => ({ x: fix(corner.x + Math.sign(other.x - corner.x) * chamfer), y: fix(corner.y + Math.sign(other.y - corner.y) * chamfer) });
		points.push(towards(previous), towards(next));
	});
	return [{ ...base, kind: "poly", points }];
}

/** Pads with exposed copper or a hole; paste-only windows do not count for silkscreen and courtyard. */
const solidPads = (plan: FootprintPlan): Pad[] => plan.pads.filter((pad) => pad.layers.some((layer) => layer.endsWith(".Cu") || layer.endsWith(".Mask")));

function courtyardGraphic(plan: FootprintPlan, margin: number): Graphic {
	const style = houseStyle().footprint;
	const base = { layer: "F.CrtYd" as const, width: style.courtyardLine };
	if (plan.courtyardDiameter !== undefined) {
		const radius = snapUp(plan.courtyardDiameter / 2, style.courtyardGrid);
		return { ...base, kind: "circle", points: [{ x: 0, y: 0 }, { x: radius, y: 0 }] };
	}
	const boxes = [plan.body, ...solidPads(plan).map(padBox)];
	const x1 = snapDown(Math.min(...boxes.map((b) => b.x1)) - margin, style.courtyardGrid);
	const y1 = snapDown(Math.min(...boxes.map((b) => b.y1)) - margin, style.courtyardGrid);
	const x2 = snapUp(Math.max(...boxes.map((b) => b.x2)) + margin, style.courtyardGrid);
	const y2 = snapUp(Math.max(...boxes.map((b) => b.y2)) + margin, style.courtyardGrid);
	return { ...base, kind: "rect", points: [{ x: x1, y: y1 }, { x: x2, y: y2 }] };
}

/** Removes from [from, to] every interval in `blocked`; returns the pieces that remain. */
function subtract(from: number, to: number, blocked: readonly [number, number][]): [number, number][] {
	let pieces: [number, number][] = [[from, to]];
	for (const [a, b] of blocked) {
		pieces = pieces.flatMap(([start, end]): [number, number][] => {
			if (b <= start || a >= end) return [[start, end]];
			const kept: [number, number][] = [];
			if (a > start) kept.push([start, a]);
			if (b < end) kept.push([b, end]);
			return kept;
		});
	}
	return pieces;
}

/**
 * F.SilkS: the body outline 0.11 mm outside F.Fab, cut back wherever a line would come within 0.2 mm of a pad
 * (fp.silk-outline, fp.silk-pad-clearance), plus the pin-1 dot or the polarity bar.
 */
function silkGraphics(plan: FootprintPlan): Graphic[] {
	if (plan.outline === "circle") return [];
	const style = houseStyle().footprint;
	const base = { layer: "F.SilkS" as const, width: style.silkLine };
	const keepOut = style.silkPadClearance + style.silkLine / 2 + 0.005;
	const pads = solidPads(plan).map(padBox);
	const outline = { x1: fix(plan.body.x1 - style.silkOutlineOffset), y1: fix(plan.body.y1 - style.silkOutlineOffset), x2: fix(plan.body.x2 + style.silkOutlineOffset), y2: fix(plan.body.y2 + style.silkOutlineOffset) };
	const graphics: Graphic[] = [];
	const grid = style.courtyardGrid;
	const pieces = (from: number, to: number, blocked: [number, number][]): [number, number][] =>
		subtract(from, to, blocked)
			.map(([a, b]): [number, number] => [a === from ? a : snapUp(a, grid), b === to ? b : snapDown(b, grid)])
			.filter(([a, b]) => b - a >= MIN_SILK_SEGMENT);
	for (const y of [outline.y1, outline.y2]) {
		const blocked = pads.filter((p) => y > p.y1 - keepOut && y < p.y2 + keepOut).map((p): [number, number] => [p.x1 - keepOut, p.x2 + keepOut]);
		for (const [a, b] of pieces(outline.x1, outline.x2, blocked)) graphics.push({ ...base, kind: "line", points: [{ x: a, y }, { x: b, y }] });
	}
	for (const x of [outline.x1, outline.x2]) {
		const blocked = pads.filter((p) => x > p.x1 - keepOut && x < p.x2 + keepOut).map((p): [number, number] => [p.y1 - keepOut, p.y2 + keepOut]);
		for (const [a, b] of pieces(outline.y1, outline.y2, blocked)) graphics.push({ ...base, kind: "line", points: [{ x, y: a }, { x, y: b }] });
	}
	if (plan.marking === "polarity") {
		const first = primaryPad(plan);
		if (first) {
			const box = padBox(first);
			const x = snapDown(Math.min(box.x1 - keepOut, outline.x1), grid);
			const reach = Math.max(outline.y2, box.y2);
			graphics.push({ ...base, kind: "line", points: [{ x, y: fix(-reach) }, { x, y: fix(reach) }] });
		}
	}
	if (plan.marking === "pin1") {
		const dot = pin1Dot(plan, outline);
		if (dot) graphics.push({ layer: "F.SilkS", kind: "circle", width: 0, filled: true, points: [dot, { x: fix(dot.x + style.pin1DotDiameter / 2), y: dot.y }] });
	}
	return graphics;
}

function distanceToBox(point: Point, box: Box): number {
	const dx = Math.max(box.x1 - point.x, 0, point.x - box.x2);
	const dy = Math.max(box.y1 - point.y, 0, point.y - box.y2);
	return Math.hypot(dx, dy);
}

/**
 * Centre of the pin-1 dot (fp.pin1-silk): moved from pad 1 straight up, left, down or right until it is 0.2 mm
 * clear of the pad and outside the silkscreen outline; the nearest position that also clears every other pad wins
 * (up and left are preferred on a tie).
 */
function pin1Dot(plan: FootprintPlan, outline: Box): Point | undefined {
	const style = houseStyle().footprint;
	const radius = style.pin1DotDiameter / 2;
	const clear = style.silkPadClearance + radius + 0.005;
	const beyond = style.silkLine / 2 + radius + 0.05;
	const grid = style.courtyardGrid;
	const start = pin1Point(plan);
	const pads = solidPads(plan).map(padBox);
	const own = plan.pin1 ? { x1: start.x, y1: start.y, x2: start.x, y2: start.y } : (pads.find((box) => start.x >= box.x1 && start.x <= box.x2 && start.y >= box.y1 && start.y <= box.y2) ?? { x1: start.x, y1: start.y, x2: start.x, y2: start.y });
	const insideX = start.x > outline.x1 - beyond && start.x < outline.x2 + beyond;
	const insideY = start.y > outline.y1 - beyond && start.y < outline.y2 + beyond;
	const candidates: Point[] = [
		{ x: start.x, y: snapDown(Math.min(own.y1 - clear, insideX ? outline.y1 - beyond : Infinity), grid) },
		{ x: snapDown(Math.min(own.x1 - clear, insideY ? outline.x1 - beyond : Infinity), grid), y: start.y },
		{ x: start.x, y: snapUp(Math.max(own.y2 + clear, insideX ? outline.y2 + beyond : -Infinity), grid) },
		{ x: snapUp(Math.max(own.x2 + clear, insideY ? outline.x2 + beyond : -Infinity), grid), y: start.y },
	];
	const valid = candidates.filter((candidate) => pads.every((box) => distanceToBox(candidate, box) >= clear - 1e-9));
	const distance = (candidate: Point): number => Math.hypot(candidate.x - start.x, candidate.y - start.y);
	return valid.sort((a, b) => distance(a) - distance(b) || candidates.indexOf(a) - candidates.indexOf(b))[0];
}

// ── nodes ────────────────────────────────────────────────────────────

/** Gives every item a uuid that depends only on the footprint name and the item's own content. */
class UuidSource {
	private readonly seen = new Map<string, number>();
	constructor(private readonly footprint: string) {}

	stamp(node: List, before?: string): List {
		const content = serialize(node, { style: "compact" });
		const occurrence = this.seen.get(content) ?? 0;
		this.seen.set(content, occurrence + 1);
		const uuid = list("uuid", deterministicUuid("eisler.footprint", this.footprint, content, String(occurrence)));
		const index = before === undefined ? -1 : node.children.findIndex((entry) => entry.kind === "list" && entry.tag === before);
		if (index < 0) node.children.push(uuid);
		else node.children.splice(index, 0, uuid);
		return node;
	}
}

function graphicNode(graphic: Graphic): List {
	const stroke = list("stroke", list("width", graphic.width), list("type", sym("solid")));
	const layer = list("layer", graphic.layer);
	const fill = list("fill", yesNo(graphic.filled ?? false));
	const [a, b] = graphic.points as [Point, Point];
	switch (graphic.kind) {
		case "line":
			return list("fp_line", list("start", a.x, a.y), list("end", b.x, b.y), stroke, layer);
		case "rect":
			return list("fp_rect", list("start", a.x, a.y), list("end", b.x, b.y), stroke, fill, layer);
		case "circle":
			return list("fp_circle", list("center", a.x, a.y), list("end", b.x, b.y), stroke, fill, layer);
		case "poly":
			return list("fp_poly", list("pts", ...graphic.points.map((p) => list("xy", p.x, p.y))), stroke, fill, layer);
	}
}

function textEffects(height: number, thickness: number): List {
	return list("effects", list("font", list("size", height, height), list("thickness", fix(thickness))));
}

function field(name: string, value: string, at: Point, layer: string, height: number, thickness: number, hidden = false): List {
	return list("property", name, value, list("at", at.x, at.y, 0), list("layer", layer), hidden ? list("hide", yesNo(true)) : undefined, textEffects(height, thickness));
}

function padNode(pad: Pad): List {
	const drill = pad.drill ? list("drill", pad.drill.oval ? sym("oval") : undefined, pad.drill.x, pad.drill.oval ? (pad.drill.y ?? pad.drill.x) : undefined) : undefined;
	return list(
		"pad",
		pad.number,
		sym(pad.type),
		sym(pad.shape),
		pad.angle ? list("at", pad.at.x, pad.at.y, pad.angle) : list("at", pad.at.x, pad.at.y),
		list("size", pad.size.x, pad.size.y),
		drill,
		list("layers", ...pad.layers),
		pad.type === "thru_hole" ? list("remove_unused_layers", yesNo(false)) : undefined,
		pad.shape === "roundrect" ? list("roundrect_rratio", pad.roundrectRatio ?? ROUNDRECT_MAX_RATIO) : undefined,
		pad.maskMargin !== undefined ? list("solder_mask_margin", pad.maskMargin) : undefined,
		pad.pasteMarginRatio !== undefined ? list("solder_paste_margin_ratio", pad.pasteMarginRatio) : undefined,
	);
}

/** KiCad saves pads by number in natural order, then by position. */
function comparePads(a: Pad, b: Pad): number {
	return naturalCompare(a.number, b.number) || a.at.x - b.at.x || a.at.y - b.at.y;
}

/** Height of the `${REFERENCE}` text on F.Fab: 1.0 mm where the body allows it, never below 0.5 mm (fp.fab-text-*). */
function fabTextHeight(body: Box): number {
	const style = houseStyle().footprint;
	const [long, short] = [Math.max(body.x2 - body.x1, body.y2 - body.y1), Math.min(body.x2 - body.x1, body.y2 - body.y1)];
	const fitting = Math.floor(Math.min(long / 4, short * 0.8) * 10 + EPSILON) / 10;
	return Math.min(style.fabTextMax, Math.max(style.fabTextMin, fitting));
}

/** Default model reference of an Eisler footprint inside a project (PLAN §5.6). */
export function modelReference(name: string): string {
	return `\${KIPRJMOD}/lib/3d/${name}.step`;
}

/** Turns a plan into the `(footprint …)` list in the form KiCad 10 saves it. */
export function renderFootprint(plan: FootprintPlan, options: FootprintOptions): List {
	if (typeof options !== "object" || options === null) throw new Error(`buildFootprint: "${plan.name}" needs \`options\` with at least a description`);
	if (typeof options.description !== "string" || !options.description.trim()) throw new Error(`buildFootprint: "${plan.name}" needs options.description (package, pin count, pitch, body size, source datasheet)`);
	const style = houseStyle().footprint;
	const margin = options.courtyardMarginMm ?? style.courtyardClearance;
	if (margin < style.courtyardClearance) throw new Error(`buildFootprint: courtyardMarginMm ${margin} is below the house minimum ${style.courtyardClearance} mm (fp.courtyard-clearance)`);
	const uuids = new UuidSource(plan.name);
	const courtyard = courtyardGraphic(plan, margin);
	const silk = silkGraphics(plan);
	const graphics = [...silk, courtyard, ...fabGraphics(plan)].sort(compareGraphics);

	const courtyardBox = courtyard.kind === "circle" ? centred(2 * (courtyard.points[1] as Point).x, 2 * (courtyard.points[1] as Point).x) : (boxOf(courtyard.points) as Box);
	const silkYs = silk.flatMap((graphic) => (graphic.kind === "circle" ? [(graphic.points[0] as Point).y - style.pin1DotDiameter / 2, (graphic.points[0] as Point).y + style.pin1DotDiameter / 2] : graphic.points.map((p) => p.y)));
	const top = Math.min(courtyardBox.y1, ...silkYs);
	const bottom = Math.max(courtyardBox.y2, ...silkYs);
	const centre = { x: fix((plan.body.x1 + plan.body.x2) / 2), y: fix((plan.body.y1 + plan.body.y2) / 2) };
	const textOffset = TEXT_GAP + style.silkTextHeight / 2;
	const fabHeight = fabTextHeight(plan.body);
	const upright = plan.body.y2 - plan.body.y1 > plan.body.x2 - plan.body.x1;

	const fields = [
		field("Reference", "REF**", { x: centre.x, y: snapDown(top - textOffset, style.courtyardGrid) }, "F.SilkS", style.silkTextHeight, style.silkTextThickness),
		field("Value", plan.name, { x: centre.x, y: snapUp(bottom + textOffset, style.courtyardGrid) }, "F.Fab", style.fabTextMax, style.fabTextMax * style.fabTextThicknessRatio),
		field("Datasheet", options.datasheet ?? "", { x: 0, y: 0 }, "F.Fab", style.fabTextMax, style.fabTextMax * style.fabTextThicknessRatio, true),
		field("Description", options.description, { x: 0, y: 0 }, "F.Fab", style.fabTextMax, style.fabTextMax * style.fabTextThicknessRatio, true),
	];
	const referenceText = list("fp_text", sym("user"), "${REFERENCE}", list("at", centre.x, centre.y, upright ? 90 : 0), list("layer", "F.Fab"), textEffects(fabHeight, fabHeight * style.fabTextThicknessRatio));
	const attributes = [...(plan.attr === "unspecified" ? [] : [plan.attr]), ...plan.flags];
	const model = options.model3d ?? (plan.hasModel ? modelReference(plan.name) : "");

	return list(
		"footprint",
		plan.name,
		list("version", KICAD_FORMAT.footprint),
		list("generator", KICAD_FORMAT.generator),
		list("generator_version", KICAD_FORMAT.generatorVersion),
		list("layer", "F.Cu"),
		list("descr", options.description),
		options.tags ? list("tags", options.tags) : undefined,
		...fields.map((node) => uuids.stamp(node, "effects")),
		attributes.length > 0 ? list("attr", ...attributes.map(sym)) : undefined,
		list("duplicate_pad_numbers_are_jumpers", yesNo(false)),
		...graphics.map((graphic) => uuids.stamp(graphicNode(graphic))),
		uuids.stamp(referenceText, "effects"),
		...[...plan.pads].sort(comparePads).map((pad) => uuids.stamp(padNode(pad))),
		list("embedded_fonts", yesNo(false)),
		model ? list("model", model, list("offset", list("xyz", 0, 0, 0)), list("scale", list("xyz", 1, 1, 1)), list("rotate", list("xyz", 0, 0, 0))) : undefined,
	);
}

/**
 * Pads, F.Fab body, F.CrtYd, F.SilkS, Reference / Value and the model reference for a footprint spec, in the
 * house style and in KiCad's saved form. Deterministic: the same spec and options give the same tree, uuids
 * included.
 */
export function buildFootprint(spec: FootprintSpec, options: FootprintOptions): List {
	return renderFootprint(footprintPlan(spec), options);
}

/** `<library>/footprints/eisler.pretty/<name>.kicad_mod`. */
export function footprintPath(library: LibraryPaths, name: string): string {
	assertItemName("footprint", name);
	return join(library.footprints, `${name}.kicad_mod`);
}

export async function writeFootprint(library: LibraryPaths, spec: FootprintSpec, options: FootprintOptions): Promise<WriteResult> {
	return writeIfChanged(footprintPath(library, spec.name), serialize(buildFootprint(spec, options)));
}
