import { isList, walk } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import { ruleAppliesTo, styleRules } from "@eisler/knowledge";
import type { ItemClass, RuleCheck, StyleRule } from "@eisler/knowledge";
import { boxOf, footprintGraphics, footprintTexts, graphicExtent, padBox } from "./footprint-read.js";
import type { FootprintGraphic, FootprintText, Point } from "./footprint-read.js";
import { symbolShapes } from "./symbol-read.js";
import type { SymbolShape } from "./symbol-read.js";
import type { Box, FootprintModel, LintIssue, Pad, SymbolModel } from "./types.js";

type PropertyValue = number | string;
/** Values of a property; `undefined` = not defined for this item (skip); `null` = this package cannot compute it. */
type Computed = PropertyValue[] | undefined | null;

const TOLERANCE = 1e-6;
/** Tolerance of the origin, direction and rotation comparisons, as `properties.json` states them. */
const POSITION_TOLERANCE = 0.01;
const ROTATION_TOLERANCE = 0.05;
/** KiCad draws text without an explicit thickness at one eighth of its height. */
const DEFAULT_THICKNESS_RATIO = 1 / 8;
const MAX_LISTED = 5;

// ── applying a rule's check ──────────────────────────────────────────

function toMm(value: number, check: RuleCheck): number {
	return check.unit === "mil" ? value * 0.0254 : value;
}

function passes(value: PropertyValue, check: RuleCheck): boolean {
	const expected = check.value;
	const number = (candidate: unknown): number => toMm(candidate as number, check);
	switch (check.kind) {
		case "equals":
			return typeof value === "number" && typeof expected === "number" ? Math.abs(value - number(expected)) <= TOLERANCE : value === expected;
		case "min":
			return typeof value === "number" && value >= number(expected) - TOLERANCE;
		case "max":
			return typeof value === "number" && value <= number(expected) + TOLERANCE;
		case "multiple-of": {
			if (typeof value !== "number") return false;
			const step = number(expected);
			return Math.abs(value - Math.round(value / step) * step) <= TOLERANCE;
		}
		case "one-of":
			return (Array.isArray(expected) ? expected : [expected]).some((option) => (typeof option === "number" && typeof value === "number" ? Math.abs(value - number(option)) <= TOLERANCE : option === value));
		case "pattern":
			return typeof value === "string" && new RegExp(String(expected)).test(value);
	}
}

function describeExpectation(check: RuleCheck): string {
	const unit = check.unit ? ` ${check.unit}` : "";
	const value = Array.isArray(check.value) ? check.value.join(", ") : String(check.value);
	const words: Record<RuleCheck["kind"], string> = { equals: "must equal", min: "must be at least", max: "must be at most", "multiple-of": "must be a multiple of", "one-of": "must be one of", pattern: "must match" };
	return `${words[check.kind]} ${value}${unit}`;
}

function applyRule(rule: StyleRule, computed: Computed): LintIssue[] {
	const check = rule.check as RuleCheck;
	if (computed === undefined) return [];
	if (computed === null) return [{ ruleId: rule.id, severity: "not-checked", message: `Not checked: kicad-lib does not compute "${check.property}". Rule: ${rule.statement}` }];
	// A pattern rule fails on a missing value (properties.json).
	const values = computed.length === 0 && check.kind === "pattern" ? [""] : computed;
	const failing = [...new Set(values.filter((value) => !passes(value, check)))];
	if (failing.length === 0) return [];
	const shown = failing.slice(0, MAX_LISTED).map((value) => (value === "" ? "(missing)" : String(typeof value === "number" ? Math.round(value * 1e6) / 1e6 : value)));
	const more = failing.length > MAX_LISTED ? ` and ${failing.length - MAX_LISTED} more` : "";
	return [{ ruleId: rule.id, severity: "error", message: `${check.property} ${describeExpectation(check)}; found ${shown.join(", ")}${more}. Rule: ${rule.statement}` }];
}

/** Which kind of item a check property describes, from its name in the vocabulary. */
function propertyKind(property: string): "symbol" | "footprint" | "model" | "other" {
	if (property.startsWith("symbol.") || property === "name.symbol") return "symbol";
	if (property.startsWith("footprint.") || property === "name.footprint") return "footprint";
	if (property.startsWith("model.") || property === "name.model") return "model";
	return "other";
}

/** Rules whose property describes one of `kinds`, plus rules for `item` whose property is in no known namespace (reported as not checked). */
function lintRules(item: "symbol" | "footprint", kinds: readonly string[]): StyleRule[] {
	return styleRules({ scope: "library-item", enforceable: true }).filter((rule) => {
		if (rule.check === undefined) return false;
		const kind = propertyKind(rule.check.property);
		return kinds.includes(kind) || (kind === "other" && rule.appliesTo === item);
	});
}

// ── symbols ──────────────────────────────────────────────────────────

/** Item classes of a symbol as `properties.json` `$classes` defines them. */
export function symbolClasses(symbol: SymbolModel): ItemClass[] {
	const classes: ItemClass[] = [];
	if (symbol.flags.power) classes.push("power-symbol");
	if (!symbol.flags.inBom) classes.push("non-bom-symbol");
	return classes;
}

function referencePrefix(symbol: SymbolModel): string {
	return (symbol.properties.Reference ?? "").replace(/[?\d]+$/, "");
}

function textSizes(symbol: SymbolModel): number[] {
	const sizes: number[] = [];
	const collect = (root: List): void =>
		walk(root, (node, parents) => {
			if (node.tag !== "size" || parents[parents.length - 1]?.tag !== "font") return;
			const height = node.children[0];
			if (height && !isList(height) && typeof height.value === "number") sizes.push(height.value);
		});
	collect(symbol.node);
	if (symbol.parentNode) collect(symbol.parentNode);
	return sizes;
}

function duplicatePinNumbers(symbol: SymbolModel): number {
	const seen = new Map<string, number>();
	for (const pin of symbol.pins) seen.set(`${pin.unit}\u0000${pin.number}`, (seen.get(`${pin.unit}\u0000${pin.number}`) ?? 0) + 1);
	return [...seen.values()].filter((count) => count > 1).length;
}

function shapesOfUnit(shapes: readonly SymbolShape[], unit: number): SymbolShape[] {
	return shapes.filter((shape) => shape.unit === unit || shape.unit === 0);
}

function symbolProperty(symbol: SymbolModel, property: string): Computed {
	const shapes = symbolShapes(symbol);
	const prefix = referencePrefix(symbol);
	const rectangles = shapes.filter((shape) => shape.kind === "rectangle");
	const arcs = shapes.filter((shape) => shape.kind === "arc");
	if (property.startsWith("symbol.property.")) return [symbol.properties[property.slice("symbol.property.".length)] ?? ""];
	switch (property) {
		case "name.symbol":
			return [symbol.name];
		case "symbol.pin.position":
			return symbol.pins.flatMap((pin) => [pin.at.x, pin.at.y]);
		case "symbol.pin.length":
			return symbol.pins.map((pin) => pin.length);
		case "symbol.pin.electrical-type":
			return symbol.pins.map((pin) => pin.electrical);
		case "symbol.pin.number.duplicates":
			return [duplicatePinNumbers(symbol)];
		case "symbol.pin.hidden-power":
			return [symbol.pins.filter((pin) => pin.hidden && (pin.electrical === "power_in" || pin.electrical === "power_out")).length];
		case "symbol.text.size":
			return textSizes(symbol);
		case "symbol.body.stroke-width":
			return shapes.map((shape) => shape.strokeWidth);
		case "symbol.body.corner":
			return rectangles.flatMap((shape) => shape.points.flatMap((point) => [point.x, point.y]));
		case "symbol.body.center-offset":
			return shapes.length === 0 ? [] : [Math.max(Math.abs((symbol.bodyBox.x1 + symbol.bodyBox.x2) / 2), Math.abs((symbol.bodyBox.y1 + symbol.bodyBox.y2) / 2))];
		case "symbol.reference.prefix":
			return [prefix];
		case "symbol.shape.resistor":
			if (prefix !== "R") return undefined;
			return [shapes.some((shape) => shape.kind === "polyline" && shape.points.length >= 6) ? "zigzag" : rectangles.length === 1 ? "rectangle" : "other"];
		case "symbol.shape.capacitor":
			return prefix === "C" ? [arcs.length > 0 ? "curved-plate" : "straight-plates"] : undefined;
		case "symbol.shape.inductor":
			return prefix === "L" ? [arcs.length >= 3 && rectangles.length === 0 ? "half-circles" : "other"] : undefined;
		case "symbol.shape.ic": {
			if (prefix !== "U") return undefined;
			const units = Array.from({ length: symbol.unitCount }, (_, i) => i + 1);
			return [units.every((unit) => shapesOfUnit(shapes, unit).filter((shape) => shape.kind === "rectangle").length === 1) ? "rectangle" : "other"];
		}
		default:
			return null;
	}
}

function symbolStructure(symbol: SymbolModel): LintIssue[] {
	const issues: LintIssue[] = [];
	for (const name of ["Reference", "Value", "Footprint", "Datasheet", "Description"]) {
		if (symbol.properties[name] === undefined) issues.push({ ruleId: "lib.symbol.required-property", severity: "error", message: `Symbol "${symbol.name}" has no "${name}" property (it may be empty, but it must exist).` });
	}
	for (const name of ["Reference", "Value"]) {
		if (symbol.properties[name] === "") issues.push({ ruleId: "lib.symbol.required-property", severity: "error", message: `Symbol "${symbol.name}" has an empty "${name}".` });
	}
	const unitsOfNumber = new Map<string, Set<number>>();
	for (const pin of symbol.pins) unitsOfNumber.set(pin.number, (unitsOfNumber.get(pin.number) ?? new Set()).add(pin.unit));
	const shared = [...unitsOfNumber].filter(([, units]) => units.size > 1).map(([number]) => number);
	if (shared.length > 0) issues.push({ ruleId: "lib.symbol.pin-number-across-units", severity: "error", message: `Symbol "${symbol.name}": pin number(s) ${shared.slice(0, MAX_LISTED).join(", ")} appear in more than one unit.` });
	if (symbol.pins.length === 0 && symbol.flags.inBom && !PINLESS_REFERENCES.includes(referencePrefix(symbol))) {
		issues.push({ ruleId: "lib.symbol.no-pins", severity: "error", message: `Symbol "${symbol.name}" is a BOM item without pins: nothing can be connected to it. Only mechanical items (reference ${PINLESS_REFERENCES.join(", ")}) and non-BOM symbols may have none.` });
	}
	return [...issues, ...polarityOrientation(symbol)];
}

/** Reference prefixes of mechanical items that legitimately have no pins: mounting holes, fiducials. */
const PINLESS_REFERENCES = ["H", "MH", "FID"];

/**
 * sym.two-terminal-orientation for the parts where a mistake is invisible: on a two-pin diode (reference D) the
 * pin named K (or C) is left of the pin named A; on a two-pin capacitor (reference C) the pin named + is above
 * the pin named -. Pin names are hidden on these symbols, so a reversed one looks right and has a correct-looking
 * pin table. Checked only when the names identify both pins.
 */
function polarityOrientation(symbol: SymbolModel): LintIssue[] {
	if (symbol.pins.length !== 2) return [];
	const prefix = referencePrefix(symbol);
	const named = (names: readonly string[]) => symbol.pins.filter((pin) => names.includes(pin.name.trim().toUpperCase()));
	const issue = (message: string): LintIssue[] => [{ ruleId: "lib.symbol.polarity-orientation", severity: "error", message: `Symbol "${symbol.name}": ${message} (sym.two-terminal-orientation).` }];
	if (prefix === "D") {
		const [cathode, anode] = [named(["K", "C", "CATHODE", "KATHODE"])[0], named(["A", "ANODE"])[0]];
		if (cathode && anode && cathode !== anode && !(cathode.at.x < anode.at.x - TOLERANCE)) return issue(`the cathode pin ${cathode.number} ("${cathode.name}") must be on the left and the anode pin ${anode.number} ("${anode.name}") on the right`);
	}
	if (prefix === "C") {
		const [positive, negative] = [named(["+", "P", "POS", "POSITIVE"])[0], named(["-", "N", "NEG", "NEGATIVE"])[0]];
		if (positive && negative && positive !== negative && !(positive.at.y > negative.at.y + TOLERANCE)) return issue(`the positive pin ${positive.number} ("${positive.name}") must be at the top and the negative pin ${negative.number} ("${negative.name}") at the bottom`);
	}
	return [];
}

/**
 * Lints a symbol against the enforceable `library-item` house-style rules for symbols (skipping rules its item
 * classes are exempt from) plus structural rules: the five standard properties exist, Reference and Value are not
 * empty, no pin number is used by two units, a BOM item has pins, a named diode or polarised capacitor is the
 * right way round. Zero issues = conforms.
 */
export function lintSymbol(symbol: SymbolModel): LintIssue[] {
	if (symbol.extends !== undefined && symbol.parentNode === undefined) {
		return [{ ruleId: "lib.symbol.extends-unresolved", severity: "not-checked", message: `Symbol "${symbol.name}" extends "${symbol.extends}", which is not in the same library: pins and graphics could not be checked.` }];
	}
	const classes = symbolClasses(symbol);
	const issues: LintIssue[] = [];
	for (const rule of lintRules("symbol", ["symbol"])) {
		if (!ruleAppliesTo(rule, classes)) continue;
		issues.push(...applyRule(rule, symbolProperty(symbol, (rule.check as RuleCheck).property)));
	}
	return [...issues, ...symbolStructure(symbol)];
}

// ── footprint geometry ───────────────────────────────────────────────

interface Segment {
	a: Point;
	b: Point;
}

function graphicSegments(graphic: FootprintGraphic): Segment[] {
	const pts = graphic.points;
	const chain = (points: Point[], closed: boolean): Segment[] => {
		const segments: Segment[] = [];
		for (let i = 0; i + 1 < points.length; i++) segments.push({ a: points[i] as Point, b: points[i + 1] as Point });
		if (closed && points.length > 2) segments.push({ a: points[points.length - 1] as Point, b: points[0] as Point });
		return segments;
	};
	if (graphic.kind === "rect") {
		const [p, q] = pts as [Point, Point];
		return chain([p, { x: q.x, y: p.y }, q, { x: p.x, y: q.y }], true);
	}
	if (graphic.kind === "poly") return chain(pts, true);
	if (graphic.kind === "circle") return [];
	return chain(pts, false);
}

function pointSegmentDistance(p: Point, s: Segment): number {
	const [dx, dy] = [s.b.x - s.a.x, s.b.y - s.a.y];
	const lengthSquared = dx * dx + dy * dy;
	const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / lengthSquared));
	return Math.hypot(p.x - (s.a.x + t * dx), p.y - (s.a.y + t * dy));
}

function pointBoxDistance(p: Point, box: Box): number {
	return Math.hypot(Math.max(box.x1 - p.x, 0, p.x - box.x2), Math.max(box.y1 - p.y, 0, p.y - box.y2));
}

/** Liang–Barsky: does the segment pass through the box? */
function segmentCrossesBox(s: Segment, box: Box): boolean {
	let [t0, t1] = [0, 1];
	const [dx, dy] = [s.b.x - s.a.x, s.b.y - s.a.y];
	const edges: [number, number][] = [
		[-dx, s.a.x - box.x1],
		[dx, box.x2 - s.a.x],
		[-dy, s.a.y - box.y1],
		[dy, box.y2 - s.a.y],
	];
	for (const [p, q] of edges) {
		if (p === 0) {
			if (q < 0) return false;
			continue;
		}
		const r = q / p;
		if (p < 0) t0 = Math.max(t0, r);
		else t1 = Math.min(t1, r);
		if (t0 > t1) return false;
	}
	return true;
}

const corners = (box: Box): Point[] => [
	{ x: box.x1, y: box.y1 },
	{ x: box.x2, y: box.y1 },
	{ x: box.x2, y: box.y2 },
	{ x: box.x1, y: box.y2 },
];

function segmentBoxDistance(s: Segment, box: Box): number {
	if (segmentCrossesBox(s, box)) return 0;
	return Math.min(pointBoxDistance(s.a, box), pointBoxDistance(s.b, box), ...corners(box).map((corner) => pointSegmentDistance(corner, s)));
}

const circleOf = (graphic: FootprintGraphic): { centre: Point; radius: number } => {
	const [centre, on] = graphic.points as [Point, Point];
	return { centre, radius: Math.hypot(on.x - centre.x, on.y - centre.y) };
};

/** Distance from a ring (or, when filled, a disc) to a box. */
function circleBoxDistance(centre: Point, radius: number, filled: boolean, box: Box): number {
	const nearest = pointBoxDistance(centre, box);
	if (filled || nearest >= radius) return Math.max(0, nearest - radius);
	const farthest = Math.max(...corners(box).map((corner) => Math.hypot(corner.x - centre.x, corner.y - centre.y)));
	return Math.max(0, radius - farthest);
}

/** Distance from a graphic's drawn line (its centre line, not counting stroke width) to a box. */
function graphicBoxDistance(graphic: FootprintGraphic, box: Box): number {
	if (graphic.kind === "circle") {
		const { centre, radius } = circleOf(graphic);
		return circleBoxDistance(centre, radius, graphic.filled, box);
	}
	return Math.min(Infinity, ...graphicSegments(graphic).map((segment) => segmentBoxDistance(segment, box)));
}

/** Distance from a graphic's drawn line to a disc (a round pad or a circular body outline). */
function graphicDiscDistance(graphic: FootprintGraphic, centre: Point, radius: number): number {
	if (graphic.kind === "circle") {
		const ring = circleOf(graphic);
		const between = Math.hypot(ring.centre.x - centre.x, ring.centre.y - centre.y);
		return Math.max(0, between + radius <= ring.radius ? ring.radius - between - radius : between - radius - ring.radius);
	}
	return Math.max(0, Math.min(Infinity, ...graphicSegments(graphic).map((segment) => pointSegmentDistance(centre, segment))) - radius);
}

/** Closed outlines among graphics: every rectangle, circle and polygon, plus each loop of lines and arcs joined end to end. */
function closedOutlines(graphics: readonly FootprintGraphic[]): number {
	let count = graphics.filter((graphic) => graphic.kind === "rect" || graphic.kind === "circle" || (graphic.kind === "poly" && graphic.points.length >= 3)).length;
	const key = (p: Point): string => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;
	const parent = new Map<string, string>();
	const degree = new Map<string, number>();
	const find = (node: string): string => {
		let root = node;
		while (parent.get(root) !== root) root = parent.get(root) as string;
		parent.set(node, root);
		return root;
	};
	for (const graphic of graphics) {
		if (graphic.kind !== "line" && graphic.kind !== "arc" && graphic.kind !== "curve") continue;
		const [a, b] = [key(graphic.points[0] as Point), key(graphic.points[graphic.points.length - 1] as Point)];
		for (const node of [a, b]) {
			if (!parent.has(node)) parent.set(node, node);
			degree.set(node, (degree.get(node) ?? 0) + 1);
		}
		parent.set(find(a), find(b));
	}
	const open = new Set<string>();
	for (const [node, edges] of degree) if (edges !== 2) open.add(find(node));
	const roots = new Set([...parent.keys()].map(find));
	for (const root of roots) if (!open.has(root)) count += 1;
	return count;
}

const onLayers = (graphics: readonly FootprintGraphic[], layers: readonly string[]): FootprintGraphic[] => graphics.filter((graphic) => layers.includes(graphic.layer));
/** Pads that are copper or a hole (not paste-only windows). */
const solidPads = (fp: FootprintModel): Pad[] => fp.pads.filter((pad) => pad.layers.some((layer) => layer.endsWith(".Cu") || layer.endsWith(".Mask")));
const copperPads = (fp: FootprintModel): Pad[] => fp.pads.filter((pad) => pad.layers.some((layer) => layer.endsWith(".Cu")));

function primaryPad(fp: FootprintModel): Pad | undefined {
	return fp.pads.filter((pad) => pad.number === "1" || pad.number === "A1").sort((a, b) => a.at.x + a.at.y - (b.at.x + b.at.y))[0];
}

const isRound = (pad: Pad): boolean => (pad.shape === "circle" || pad.shape === "oval") && Math.abs(pad.size.x - pad.size.y) <= TOLERANCE;

/** Smallest distance from the courtyard line to a pad or F.Fab graphic inside it; negative when something sticks out. */
function courtyardClearances(fp: FootprintModel, graphics: readonly FootprintGraphic[]): number[] {
	const result: number[] = [];
	for (const side of ["F", "B"]) {
		const courtyard = onLayers(graphics, [`${side}.CrtYd`]).map((graphic) => ({ ...graphic, filled: false }));
		const bounds = boxOf(courtyard.flatMap(graphicExtent));
		if (!bounds) continue;
		const pads = side === "F" ? solidPads(fp) : solidPads(fp).filter((pad) => pad.layers.some((layer) => layer.startsWith("B.") || layer.startsWith("*.")));
		const fab = onLayers(graphics, [`${side}.Fab`]);
		const discs = [...pads.filter(isRound).map((pad) => ({ centre: pad.at, radius: pad.size.x / 2 })), ...fab.filter((graphic) => graphic.kind === "circle").map(circleOf)];
		const fabPoints = fab.filter((graphic) => graphic.kind !== "circle").flatMap((graphic) => graphic.points);
		const boxes = [...pads.filter((pad) => !isRound(pad)).map(padBox), ...fabPoints.map((p) => ({ x1: p.x, y1: p.y, x2: p.x, y2: p.y }))];
		const overhang = (box: Box): number => Math.max(bounds.x1 - box.x1, box.x2 - bounds.x2, bounds.y1 - box.y1, box.y2 - bounds.y2);
		for (const box of boxes) result.push(overhang(box) > TOLERANCE ? -overhang(box) : Math.min(...courtyard.map((graphic) => graphicBoxDistance(graphic, box))));
		for (const disc of discs) {
			const out = overhang({ x1: disc.centre.x - disc.radius, y1: disc.centre.y - disc.radius, x2: disc.centre.x + disc.radius, y2: disc.centre.y + disc.radius });
			result.push(out > TOLERANCE ? -out : Math.min(...courtyard.map((graphic) => graphicDiscDistance(graphic, disc.centre, disc.radius))));
		}
	}
	return result;
}

function silkPadClearances(fp: FootprintModel, graphics: readonly FootprintGraphic[]): number[] {
	const pads = solidPads(fp).map(padBox);
	return onLayers(graphics, ["F.SilkS", "B.SilkS"]).flatMap((graphic) => pads.map((box) => graphicBoxDistance(graphic, box) - graphic.strokeWidth / 2));
}

/** Layer-independent shape of a graphic for comparing a drawing with its own rotation. */
function canonical(graphic: FootprintGraphic, turn: (p: Point) => Point): { kind: string; numbers: number[] } {
	const points = graphic.points.map(turn);
	const sorted = (list: Point[]): number[] => [...list].sort((p, q) => p.x - q.x || p.y - q.y).flatMap((p) => [p.x, p.y]);
	if (graphic.kind === "circle") {
		const { radius } = circleOf(graphic);
		const centre = points[0] as Point;
		return { kind: "circle", numbers: [centre.x, centre.y, radius] };
	}
	if (graphic.kind === "rect") {
		const box = boxOf(points) as Box;
		return { kind: "rect", numbers: [box.x1, box.y1, box.x2, box.y2] };
	}
	if (graphic.kind === "arc") return { kind: "arc", numbers: [...sorted([points[0] as Point, points[2] as Point]), (points[1] as Point).x, (points[1] as Point).y] };
	return { kind: graphic.kind, numbers: sorted(points) };
}

/** `present` when the graphics are not the same set after a 180° turn about `centre` (0.05 mm tolerance). */
function orientationMark(graphics: readonly FootprintGraphic[], centre: Point): "present" | "absent" {
	if (graphics.length === 0) return "absent";
	const same = (a: { kind: string; numbers: number[] }, b: { kind: string; numbers: number[] }): boolean =>
		a.kind === b.kind && a.numbers.length === b.numbers.length && a.numbers.every((value, i) => Math.abs(value - (b.numbers[i] as number)) <= ROTATION_TOLERANCE);
	const original = graphics.map((graphic) => canonical(graphic, (p) => p));
	const turned = graphics.map((graphic) => canonical(graphic, (p) => ({ x: 2 * centre.x - p.x, y: 2 * centre.y - p.y })));
	const unmatched = [...original];
	for (const shape of turned) {
		const index = unmatched.findIndex((candidate) => same(candidate, shape));
		if (index < 0) return "present";
		unmatched.splice(index, 1);
	}
	return "absent";
}

function pad1Direction(fp: FootprintModel): string {
	const first = primaryPad(fp);
	if (!first) return "no-pad-1";
	if (fp.attr === "through_hole" && Math.abs(first.at.x) <= POSITION_TOLERANCE && Math.abs(first.at.y) <= POSITION_TOLERANCE) return "origin";
	const bounds = boxOf(solidPads(fp).flatMap((pad) => corners(padBox(pad)))) as Box;
	const [dx, dy] = [first.at.x - (bounds.x1 + bounds.x2) / 2, first.at.y - (bounds.y1 + bounds.y2) / 2];
	const horizontal = dx < -POSITION_TOLERANCE ? "left" : dx > POSITION_TOLERANCE ? "right" : "";
	const vertical = dy < -POSITION_TOLERANCE ? "top" : dy > POSITION_TOLERANCE ? "bottom" : "";
	return vertical && horizontal ? `${vertical}-${horizontal}` : vertical || horizontal || "origin";
}

const visibleTexts = (texts: readonly FootprintText[], layers: readonly string[]): FootprintText[] => texts.filter((text) => !text.hidden && layers.includes(text.layer));
const thicknessOf = (text: FootprintText): number => text.thickness ?? text.height * DEFAULT_THICKNESS_RATIO;

/** Item classes of a footprint as `properties.json` `$classes` defines them. */
export function footprintClasses(fp: FootprintModel): ItemClass[] {
	return fp.attributes.includes("exclude_from_bom") || fp.attributes.includes("board_only") ? ["mechanical-footprint"] : [];
}

function footprintProperty(fp: FootprintModel, property: string): Computed {
	const graphics = footprintGraphics(fp);
	const texts = footprintTexts(fp);
	const fab = onLayers(graphics, ["F.Fab"]);
	const bodyCentre = fp.bodyBox ? { x: (fp.bodyBox.x1 + fp.bodyBox.x2) / 2, y: (fp.bodyBox.y1 + fp.bodyBox.y2) / 2 } : { x: (fp.padBox.x1 + fp.padBox.x2) / 2, y: (fp.padBox.y1 + fp.padBox.y2) / 2 };
	const manyPads = solidPads(fp).length > 2;
	const model = fp.models[0];
	const modelFile = model?.path.split(/[\\/]/).pop() ?? "";
	switch (property) {
		case "name.footprint":
			return [fp.name];
		case "footprint.courtyard.line-width":
			return onLayers(graphics, ["F.CrtYd", "B.CrtYd"]).map((graphic) => graphic.strokeWidth);
		case "footprint.courtyard.corner":
			return onLayers(graphics, ["F.CrtYd", "B.CrtYd"]).flatMap((graphic) => graphic.points.flatMap((p) => [p.x, p.y]));
		case "footprint.courtyard.clearance":
			return courtyardClearances(fp, graphics);
		case "footprint.courtyard.closed-outlines": {
			const [front, back] = [onLayers(graphics, ["F.CrtYd"]), onLayers(graphics, ["B.CrtYd"])];
			if (front.length === 0 && back.length > 0) return [closedOutlines(back)];
			return [closedOutlines(front), ...(back.length > 0 ? [closedOutlines(back)] : [])];
		}
		case "footprint.silk.line-width":
			return onLayers(graphics, ["F.SilkS", "B.SilkS"]).filter((graphic) => !(graphic.strokeWidth === 0 && graphic.filled)).map((graphic) => graphic.strokeWidth);
		case "footprint.silk.pad-clearance":
			return silkPadClearances(fp, graphics);
		case "footprint.silk.text-height":
			return visibleTexts(texts, ["F.SilkS", "B.SilkS"]).map((text) => text.height);
		case "footprint.silk.text-thickness":
			return visibleTexts(texts, ["F.SilkS", "B.SilkS"]).map(thicknessOf);
		case "footprint.silk.orientation-mark":
			return manyPads ? [orientationMark(onLayers(graphics, ["F.SilkS"]), bodyCentre)] : undefined;
		case "footprint.fab.orientation-mark":
			return manyPads ? [orientationMark(fab, bodyCentre)] : undefined;
		case "footprint.fab.line-width":
			return fab.map((graphic) => graphic.strokeWidth);
		case "footprint.fab.outline-count":
			return [closedOutlines(fab.length > 0 ? fab : onLayers(graphics, ["B.Fab"]))];
		case "footprint.fab.reference-text-count":
			return [texts.filter((text) => text.field === undefined && text.layer === "F.Fab" && text.text === "${REFERENCE}").length];
		case "footprint.fab.text-height":
			return visibleTexts(texts, ["F.Fab", "B.Fab"]).map((text) => text.height);
		case "footprint.fab.text-thickness-ratio":
			return visibleTexts(texts, ["F.Fab", "B.Fab"]).map((text) => (text.height > 0 ? Math.round((thicknessOf(text) / text.height) * 100) / 100 : 0));
		case "footprint.reference.layer":
			return [texts.find((text) => text.field === "Reference")?.layer ?? ""];
		case "footprint.value.layer":
			return [texts.find((text) => text.field === "Value")?.layer ?? ""];
		case "footprint.pad.geometry":
			return fp.pads.flatMap((pad) => [pad.at.x, pad.at.y, pad.size.x, pad.size.y]);
		case "footprint.smd.origin":
			if (fp.attr !== "smd") return undefined;
			return [fp.bodyBox && Math.abs(bodyCentre.x) <= POSITION_TOLERANCE && Math.abs(bodyCentre.y) <= POSITION_TOLERANCE ? "body-center" : "other"];
		case "footprint.tht.origin": {
			if (fp.attr !== "through_hole") return undefined;
			const first = primaryPad(fp);
			return [first && Math.abs(first.at.x) <= POSITION_TOLERANCE && Math.abs(first.at.y) <= POSITION_TOLERANCE ? "pad-1" : "other"];
		}
		case "footprint.pad1.direction":
			return [pad1Direction(fp)];
		case "footprint.attribute":
			return [fp.attr];
		case "model.file.name":
			return model ? [modelFile] : undefined;
		case "model.footprint.transform": {
			if (!model) return undefined;
			const zero = (v: { x: number; y: number; z: number }, expected: number): boolean => [v.x, v.y, v.z].every((value) => Math.abs(value - expected) <= TOLERANCE);
			return [zero(model.offset, 0) && zero(model.rotate, 0) && zero(model.scale, 1) ? "identity" : "other"];
		}
		case "name.model":
			return model ? [modelFile.replace(/\.[^.]+$/, "") === fp.name ? "footprint-name" : modelFile] : undefined;
		default:
			return null;
	}
}

function sharesCopperLayer(a: Pad, b: Pad): boolean {
	const copper = (pad: Pad): string[] => pad.layers.filter((layer) => layer.endsWith(".Cu"));
	return copper(a).some((layer) => copper(b).some((other) => layer === other || layer.startsWith("*") || other.startsWith("*")));
}

function footprintStructure(fp: FootprintModel, classes: readonly ItemClass[]): LintIssue[] {
	const issues: LintIssue[] = [];
	const mechanical = classes.includes("mechanical-footprint");
	const copper = copperPads(fp);
	if (!fp.description.trim()) issues.push({ ruleId: "lib.footprint.description", severity: "error", message: `Footprint "${fp.name}" has an empty description (descr); state package, pin count, pitch, body size and the source datasheet.` });
	if (!mechanical && copper.length === 0) issues.push({ ruleId: "lib.footprint.no-pads", severity: "error", message: `Footprint "${fp.name}" has no copper pad.` });
	if (!mechanical && fp.models.length === 0) issues.push({ ruleId: "lib.footprint.model-path", severity: "error", message: `Footprint "${fp.name}" references no 3D model; set (model "\${KIPRJMOD}/lib/3d/${fp.name}.step").` });

	const overlapping: string[] = [];
	for (let i = 0; i < copper.length; i++) {
		for (let j = i + 1; j < copper.length; j++) {
			const [a, b] = [copper[i] as Pad, copper[j] as Pad];
			if (a.number === b.number || !sharesCopperLayer(a, b)) continue;
			const [boxA, boxB] = [padBox(a), padBox(b)];
			const overlap = Math.min(boxA.x2, boxB.x2) - Math.max(boxA.x1, boxB.x1) > TOLERANCE && Math.min(boxA.y2, boxB.y2) - Math.max(boxA.y1, boxB.y1) > TOLERANCE;
			if (overlap) overlapping.push(`${a.number || "(unnumbered)"}/${b.number || "(unnumbered)"}`);
		}
	}
	if (overlapping.length > 0) issues.push({ ruleId: "lib.footprint.pads-overlap", severity: "error", message: `Footprint "${fp.name}": pads of different numbers overlap: ${overlapping.slice(0, MAX_LISTED).join(", ")}.` });

	const counts = new Map<string, number>();
	for (const pad of copper) if (pad.number !== "") counts.set(pad.number, (counts.get(pad.number) ?? 0) + 1);
	const repeated = [...counts].filter(([, count]) => count > 1).map(([number]) => number);
	if (repeated.length > 0) {
		issues.push({ ruleId: "lib.footprint.pad-number-duplicate", severity: "warning", message: `Footprint "${fp.name}": pad number(s) ${repeated.slice(0, MAX_LISTED).join(", ")} are used by several copper pads; this is right only when they are one terminal (shield tabs, split exposed pad).` });
	}
	return issues;
}

/**
 * Lints a footprint against the enforceable `library-item` house-style rules for footprints, and — for its model
 * reference — the model rules (`.step` file, identity transform, model named after the footprint), plus structural
 * rules: has a description, has copper pads, pads of different numbers do not overlap, a repeated pad number is flagged for
 * confirmation (warning), a model is referenced. Mechanical footprints skip the rules that exempt them and need
 * neither pads nor a model. Hidden fields are not measured (they are never drawn).
 */
export function lintFootprint(fp: FootprintModel): LintIssue[] {
	const classes = footprintClasses(fp);
	const issues: LintIssue[] = [];
	for (const rule of lintRules("footprint", ["footprint", "model"])) {
		if (!ruleAppliesTo(rule, classes)) continue;
		issues.push(...applyRule(rule, footprintProperty(fp, (rule.check as RuleCheck).property)));
	}
	return [...issues, ...footprintStructure(fp, classes)];
}

/** Check properties from the knowledge vocabulary that lint has rules for but cannot compute (reported as not-checked). */
export function uncomputedProperties(): string[] {
	const probeSymbol = (property: string): boolean => symbolProperty({ name: "x", unitCount: 1, properties: {}, pins: [], flags: { inBom: true, onBoard: true, excludeFromSim: false, power: false }, bodyBox: { x1: 0, y1: 0, x2: 0, y2: 0 }, node: { kind: "list", tag: "symbol", children: [] } }, property) === null;
	const probeFootprint = (property: string): boolean =>
		footprintProperty({ name: "x", attr: "smd", attributes: ["smd"], description: "", tags: "", properties: {}, pads: [], padBox: { x1: 0, y1: 0, x2: 0, y2: 0 }, models: [], node: { kind: "list", tag: "footprint", children: [] } }, property) === null;
	return styleRules({ scope: "library-item", enforceable: true })
		.map((rule) => (rule.check as RuleCheck).property)
		.filter((property) => {
			const kind = propertyKind(property);
			return kind === "other" || (kind === "symbol" ? probeSymbol(property) : probeFootprint(property));
		});
}
