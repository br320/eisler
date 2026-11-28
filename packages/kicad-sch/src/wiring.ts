import { child, numberValue } from "@eisler/kicad-core";
import type { ProjectSchematics, ResolvedPoint, SheetEntry } from "./context.js";
import { placePins, wirePoints } from "./doc.js";
import type { WireItem } from "./doc.js";
import { collinearOverlap, insideSegment, isHorizontal, isVertical, normaliseBox, onSegment, pointKey, samePoint, segmentCrossesBox, showPoint, snap, uncovered } from "./geometry.js";
import type { Box, Point, Segment } from "./geometry.js";
import { junctionNode, wireNode } from "./nodes.js";
import type { LabelKind } from "./nodes.js";

/** What stands in the way of a wire. Returned to the agent so it can pick `via` points around it. */
export interface Obstruction {
	kind: "pin" | "body" | "sheet" | "wire-end" | "wire" | "four-way";
	/** `U3.7`, `U3`, a sheet name, or empty for wires. */
	what: string;
	at?: Point;
	box?: Box;
}

export class ObstructionError extends Error {
	readonly obstruction: Obstruction;
	constructor(message: string, obstruction: Obstruction) {
		super(message);
		this.name = "ObstructionError";
		this.obstruction = obstruction;
	}
}

type Axis = "h" | "v" | undefined;
const axisOf = (point: { outward?: Point }): Axis => (point.outward ? (Math.abs(point.outward.x) > 0.5 ? "h" : "v") : undefined);

/** Corner points that join two unaligned points with horizontal and vertical segments, leaving pins along their own direction. */
function corners(from: { at: Point; outward?: Point }, to: { at: Point; outward?: Point }): Point[] {
	const a = from.at;
	const b = to.at;
	if (Math.abs(a.x - b.x) < 1e-4 || Math.abs(a.y - b.y) < 1e-4) return [];
	const fromAxis = axisOf(from);
	const toAxis = axisOf(to);
	if (fromAxis === "h" && toAxis === "h") {
		const middle = snap((a.x + b.x) / 2);
		if (Math.abs(middle - a.x) > 1e-4 && Math.abs(middle - b.x) > 1e-4) return [{ x: middle, y: a.y }, { x: middle, y: b.y }];
	}
	if (fromAxis === "v" && toAxis === "v") {
		const middle = snap((a.y + b.y) / 2);
		if (Math.abs(middle - a.y) > 1e-4 && Math.abs(middle - b.y) > 1e-4) return [{ x: a.x, y: middle }, { x: b.x, y: middle }];
	}
	const verticalFirst = fromAxis === "v" || (fromAxis === undefined && toAxis === "h");
	return [verticalFirst ? { x: a.x, y: b.y } : { x: b.x, y: a.y }];
}

/** Vertices of the orthogonal path from → via… → to, without repeated or collinear middle points. */
export function orthogonalPath(from: ResolvedPoint, to: ResolvedPoint, via: readonly Point[]): Point[] {
	const stops: { at: Point; outward?: Point }[] = [from, ...via.map((at) => ({ at })), to];
	const points: Point[] = [];
	stops.forEach((stop, index) => {
		const previous = stops[index - 1];
		if (previous) points.push(...corners(previous, stop));
		points.push(stop.at);
	});
	const path: Point[] = [];
	for (const point of points) {
		const last = path[path.length - 1];
		if (last && samePoint(last, point)) continue;
		const beforeLast = path[path.length - 2];
		if (last && beforeLast && ((isHorizontal({ from: beforeLast, to: last }) && isHorizontal({ from: last, to: point })) || (isVertical({ from: beforeLast, to: last }) && isVertical({ from: last, to: point })))) path.pop();
		path.push(point);
	}
	return path;
}

function sheetBoxes(sheet: SheetEntry): { name: string; box: Box }[] {
	return sheet.doc.sheets().map((entry) => ({ name: entry.name, box: normaliseBox(entry.at, { x: entry.at.x + entry.size.w, y: entry.at.y + entry.size.h }) }));
}

/** Throws an ObstructionError when the path would touch something it is not meant to connect. */
function checkPath(context: ProjectSchematics, sheet: SheetEntry, path: readonly Point[]): void {
	const ends = [path[0] as Point, path[path.length - 1] as Point];
	const isEnd = (point: Point): boolean => ends.some((end) => samePoint(end, point));
	const pins = context.pinsOn(sheet);
	const bodies = context.shapesOn(sheet);
	const sheets = sheetBoxes(sheet);
	const wires = sheet.doc.wires();
	for (let index = 1; index < path.length; index++) {
		const segment: Segment = { from: path[index - 1] as Point, to: path[index] as Point };
		const where = `the wire segment ${showPoint(segment.from)} → ${showPoint(segment.to)}`;
		// Only new copper can obstruct: stretches an existing wire already covers were accepted when it was drawn.
		const covering = wires.filter((wire) => collinearOverlap(segment, wire));
		const fresh = uncovered(segment, covering);
		const onFresh = (at: Point): boolean => fresh.some((part) => onSegment(at, part)) && !covering.some((wire) => onSegment(at, wire));
		for (const pin of pins) {
			if (!onFresh(pin.at) || isEnd(pin.at)) continue;
			throw new ObstructionError(`Refused: ${where} would run over pin ${pin.ref}.${pin.number} at ${showPoint(pin.at)} and connect it. Route around it with via points, or connect to that pin on purpose.`, { kind: "pin", what: `${pin.ref}.${pin.number}`, at: pin.at });
		}
		for (const body of bodies) {
			if (!fresh.some((part) => segmentCrossesBox(part, body.box))) continue;
			throw new ObstructionError(`Refused: ${where} would run over the body of ${body.ref} (graphic at x ${body.box.x1}…${body.box.x2}, y ${body.box.y1}…${body.box.y2}). Give via points that go around it.`, { kind: "body", what: body.ref, box: body.box });
		}
		for (const entry of sheets) {
			if (!fresh.some((part) => segmentCrossesBox(part, entry.box))) continue;
			throw new ObstructionError(`Refused: ${where} would run over the sheet symbol "${entry.name}". Give via points that go around it.`, { kind: "sheet", what: entry.name, box: entry.box });
		}
		for (const wire of wires) {
			if (collinearOverlap(segment, wire)) continue;
			for (const end of [wire.from, wire.to]) {
				if (!onSegment(end, segment) || isEnd(end)) continue;
				throw new ObstructionError(`Refused: ${where} would pass over the end of another wire at ${showPoint(end)} and join the two nets. End the wire exactly there to join them, or route around it.`, { kind: "wire-end", what: "", at: end });
			}
			for (const corner of [segment.from, segment.to]) {
				if (isEnd(corner) || !insideSegment(corner, wire)) continue;
				throw new ObstructionError(`Refused: the path turns on top of another wire at ${showPoint(corner)}, which would look connected without being so. End the wire there to join them, or move the corner.`, { kind: "wire", what: "", at: corner });
			}
		}
	}
}

const wireUuid = (context: ProjectSchematics, sheet: SheetEntry, a: Point, b: Point): string => context.uuid("sch.wire", sheet.path, ...[pointKey(a), pointKey(b)].sort());

function addWire(context: ProjectSchematics, sheet: SheetEntry, from: Point, to: Point): void {
	sheet.doc.add(wireNode(from, to, wireUuid(context, sheet, from, to)));
}

/**
 * Makes the connection at `point` explicit the way KiCad's editor does: wires passing through are split there and a
 * junction is added where three or more wire ends (or two and a pin) meet. `newEnd` marks a point this call ended a
 * wire on, where a fourth wire is refused.
 */
export function settleJunction(context: ProjectSchematics, sheet: SheetEntry, point: Point, newEnd: boolean): boolean {
	const doc = sheet.doc;
	let changed = false;
	const touching = doc.wires().filter((wire) => samePoint(wire.from, point) || samePoint(wire.to, point)).length;
	const hasPin = context.pinsOn(sheet).some((pin) => samePoint(pin.at, point));
	const through = doc.items("wire").filter((node) => insideSegment(point, wirePoints(node)));
	// Two wires that merely cross are not a connection; a wire end or a pin on a wire is.
	if (through.length > 0 && (touching > 0 || hasPin)) {
		for (const node of through) {
			const { from, to } = wirePoints(node);
			doc.remove(node);
			addWire(context, sheet, from, point);
			addWire(context, sheet, point, to);
			changed = true;
		}
	}
	const ends = doc.wires().filter((wire) => samePoint(wire.from, point) || samePoint(wire.to, point)).length;
	if (newEnd && ends >= 4) {
		throw new ObstructionError(`Refused: ending a wire at ${showPoint(point)} would make a four-way junction, which reads ambiguously and fails KiCad's four_way_junction check. Offset one of the wires so it joins at its own point.`, { kind: "four-way", what: "", at: point });
	}
	const needed = ends >= 3 || (ends >= 2 && hasPin);
	if (needed && !doc.junctions().some((junction) => samePoint(junction, point))) {
		doc.add(junctionNode(point, context.uuid("sch.junction", sheet.path, pointKey(point))));
		changed = true;
	}
	return changed;
}

/** Removes junctions that no longer join three connections. */
export function pruneJunctions(context: ProjectSchematics, sheet: SheetEntry): boolean {
	const doc = sheet.doc;
	const wires = doc.wires();
	const pins = context.pinsOn(sheet);
	let changed = false;
	for (const node of doc.items("junction")) {
		const at = { x: numberValue(child(node, "at"), 0) ?? 0, y: numberValue(child(node, "at"), 1) ?? 0 };
		const ends = wires.filter((wire) => samePoint(wire.from, at) || samePoint(wire.to, at)).length;
		const hasPin = pins.some((pin) => samePoint(pin.at, at));
		if (ends >= 3 || (ends >= 2 && hasPin)) continue;
		doc.remove(node);
		changed = true;
	}
	return changed;
}

/** Draws the path as wires (skipping stretches a wire already covers) and settles junctions. Returns true when anything changed. */
export function drawPath(context: ProjectSchematics, sheet: SheetEntry, path: readonly Point[]): boolean {
	if (path.length < 2) return false;
	checkPath(context, sheet, path);
	let changed = false;
	const touched: Point[] = [path[0] as Point, path[path.length - 1] as Point];
	for (let index = 1; index < path.length; index++) {
		const segment: Segment = { from: path[index - 1] as Point, to: path[index] as Point };
		const forward = segment.from.x < segment.to.x - 1e-4 || segment.from.y < segment.to.y - 1e-4;
		for (const part of uncovered(segment, sheet.doc.wires())) {
			const [from, to] = forward ? [part.from, part.to] : [part.to, part.from];
			addWire(context, sheet, from, to);
			touched.push(from, to);
			changed = true;
		}
	}
	const seen = new Set<string>();
	for (const point of touched) {
		if (seen.has(pointKey(point))) continue;
		seen.add(pointKey(point));
		const isPathEnd = samePoint(point, path[0] as Point) || samePoint(point, path[path.length - 1] as Point);
		if (settleJunction(context, sheet, point, changed && isPathEnd)) changed = true;
	}
	return changed;
}

/** A name drawn on a net: a label, or a power symbol whose power-input pin names the net it sits on. */
export interface NetName {
	name: string;
	kind: "power" | LabelKind;
	at: Point;
}

/** Wires of the sheet joined to `start`: touching it, or touching (end on wire) a wire already reached. Crossings do not join. */
function wiresJoinedTo(wires: readonly WireItem[], start: Point): WireItem[] {
	const reached: WireItem[] = [];
	const points: Point[] = [start];
	const pending = new Set(wires);
	for (let grew = true; grew; ) {
		grew = false;
		for (const wire of pending) {
			const joins = points.some((point) => onSegment(point, wire)) || reached.some((other) => onSegment(wire.from, other) || onSegment(wire.to, other));
			if (!joins) continue;
			pending.delete(wire);
			reached.push(wire);
			points.push(wire.from, wire.to);
			grew = true;
		}
	}
	return reached;
}

/** Every name drawn on the wires and at the point that `start` is joined to on its sheet. */
export function netNamesAt(context: ProjectSchematics, sheet: SheetEntry, start: Point): NetName[] {
	const wires = wiresJoinedTo(sheet.doc.wires(), start);
	const ends = [start, ...wires.flatMap((wire) => [wire.from, wire.to])];
	const names: NetName[] = sheet.doc.labels().filter((label) => samePoint(label.at, start) || wires.some((wire) => onSegment(label.at, wire))).map((label) => ({ name: label.text, kind: label.kind, at: label.at }));
	for (const entry of context.symbols(sheet)) {
		if (!entry.model?.flags.power) continue;
		for (const pin of placePins(entry.model, entry.placed.unit, entry.placed.at, entry.placed.rotation, entry.placed.mirror)) {
			// A power symbol names its net through a power-input pin; PWR_FLAG (power output) names nothing.
			if (pin.pin.electrical === "power_in" && ends.some((end) => samePoint(end, pin.at))) names.push({ name: entry.placed.value, kind: "power", at: pin.at });
		}
	}
	return names;
}

/**
 * Call after a change that touches the net at `point`. Two different project-wide names (power symbols, global
 * labels) on one net are a short between those nets, which KiCad's ERC only warns about: refused. Any other second
 * name is reported as a warning.
 */
export function checkNetNames(context: ProjectSchematics, sheet: SheetEntry, point: Point, warnings: string[]): void {
	const names = netNamesAt(context, sheet, point);
	const describe = (entry: NetName): string => `"${entry.name}" (${entry.kind === "power" ? "power symbol" : `${entry.kind} label`} at ${showPoint(entry.at)})`;
	const distinct = (entries: readonly NetName[]): NetName[] => entries.filter((entry, index) => entries.findIndex((other) => other.name === entry.name) === index);
	const projectWide = distinct(names.filter((entry) => entry.kind === "power" || entry.kind === "global"));
	if (projectWide.length > 1) {
		throw new Error(`Refused: this would short the nets ${projectWide.map(describe).join(" and ")} on sheet ${sheet.path} — one net would carry both names, and every pin on either net in the project would be joined. Remove the one that is wrong first (sch_remove_symbol for a power symbol, sch_remove_label for a label, sch_remove_wire for the wire that joins them).`);
	}
	const all = distinct(names);
	if (all.length > 1) warnings.push(`The net at ${showPoint(point)} on ${sheet.path} now carries ${all.length} names: ${all.map(describe).join(", ")}. KiCad uses one of them and reports multiple_net_names; remove the others unless this is intended.`);
}

/**
 * A stub drawn from a pin for a label or a power symbol must end in free space: ending on another pin or on a wire
 * would join nets nobody asked to join. A stub that is already drawn is accepted as it is.
 */
export function checkStubEnd(context: ProjectSchematics, sheet: SheetEntry, from: Point, end: Point, purpose: string): void {
	const wires = sheet.doc.wires();
	if (samePoint(from, end) || uncovered({ from, to: end }, wires).length === 0) return;
	const advice = `Use another stub length, or place the ${purpose} at a free point and wire it with sch_connect.`;
	const sheetPins = sheet.doc.sheets().flatMap((entry) => entry.pins.map((pin) => ({ ref: entry.name, number: pin.name, at: pin.at })));
	const pin = [...context.pinsOn(sheet), ...sheetPins].find((candidate) => samePoint(candidate.at, end));
	if (pin) throw new ObstructionError(`Refused: the ${purpose} stub from ${showPoint(from)} would end on pin ${pin.ref}.${pin.number} at ${showPoint(end)} and connect it. ${advice}`, { kind: "pin", what: `${pin.ref}.${pin.number}`, at: pin.at });
	if (wires.some((wire) => onSegment(end, wire))) throw new ObstructionError(`Refused: the ${purpose} stub from ${showPoint(from)} would end on another wire at ${showPoint(end)} and join the two nets. ${advice}`, { kind: "wire-end", what: "", at: end });
}
