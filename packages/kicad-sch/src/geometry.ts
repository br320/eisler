import { formatNumber } from "@eisler/kicad-core";

/** mm, schematic coordinates (Y down). */
export interface Point {
	x: number;
	y: number;
}
export type Rotation = 0 | 90 | 180 | 270;
export type Mirror = "x" | "y";
export interface Box {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
}
export interface Segment {
	from: Point;
	to: Point;
}

/** Connection grid of KiCad schematics: 50 mil. */
export const GRID_MM = 1.27;
const EPSILON = 1e-4;

const round6 = (value: number): number => Number(value.toFixed(6));

export function snap(value: number, grid = GRID_MM): number {
	return round6(Math.round(value / grid) * grid);
}

export function snapPoint(point: Point, grid = GRID_MM): Point {
	return { x: snap(point.x, grid), y: snap(point.y, grid) };
}

export const isOnGrid = (point: Point, grid = GRID_MM): boolean => samePoint(point, snapPoint(point, grid));
export const near = (a: number, b: number): boolean => Math.abs(a - b) < EPSILON;
export const samePoint = (a: Point, b: Point): boolean => near(a.x, b.x) && near(a.y, b.y);
export const pointKey = (point: Point): string => `${formatNumber(point.x)},${formatNumber(point.y)}`;
export const showPoint = (point: Point): string => `(${formatNumber(point.x)}, ${formatNumber(point.y)})`;
export const add = (a: Point, b: Point): Point => ({ x: round6(a.x + b.x), y: round6(a.y + b.y) });
export const scale = (a: Point, factor: number): Point => ({ x: round6(a.x * factor), y: round6(a.y * factor) });

export function isRotation(value: unknown): value is Rotation {
	return value === 0 || value === 90 || value === 180 || value === 270;
}

/**
 * Maps a vector in library symbol coordinates (Y up) to schematic coordinates (Y down) for a placed symbol.
 * KiCad's order, verified against ERC pin positions on 10.0.5: flip Y, rotate counter-clockwise on screen by the
 * `(at … angle)`, then apply `(mirror x)` (flip top/bottom) or `(mirror y)` (flip left/right) in schematic space.
 */
export function placeVector(vector: Point, rotation: Rotation, mirror?: Mirror): Point {
	const q = { x: vector.x, y: -vector.y };
	let r: Point;
	if (rotation === 90) r = { x: q.y, y: -q.x };
	else if (rotation === 180) r = { x: -q.x, y: -q.y };
	else if (rotation === 270) r = { x: -q.y, y: q.x };
	else r = q;
	if (mirror === "x") r = { x: r.x, y: -r.y };
	if (mirror === "y") r = { x: -r.x, y: r.y };
	return { x: round6(r.x) + 0, y: round6(r.y) + 0 };
}

export function normaliseBox(a: Point, b: Point): Box {
	return { x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) };
}

export function unionBox(boxes: readonly Box[]): Box | undefined {
	if (boxes.length === 0) return undefined;
	return {
		x1: Math.min(...boxes.map((box) => box.x1)),
		y1: Math.min(...boxes.map((box) => box.y1)),
		x2: Math.max(...boxes.map((box) => box.x2)),
		y2: Math.max(...boxes.map((box) => box.y2)),
	};
}

export const growBox = (box: Box, by: number): Box => ({ x1: box.x1 - by, y1: box.y1 - by, x2: box.x2 + by, y2: box.y2 + by });
export const boxesOverlap = (a: Box, b: Box): boolean => a.x1 < b.x2 - EPSILON && b.x1 < a.x2 - EPSILON && a.y1 < b.y2 - EPSILON && b.y1 < a.y2 - EPSILON;
export const segmentBox = (segment: Segment): Box => normaliseBox(segment.from, segment.to);
export const isHorizontal = (segment: Segment): boolean => near(segment.from.y, segment.to.y);
export const isVertical = (segment: Segment): boolean => near(segment.from.x, segment.to.x);
export const segmentLength = (segment: Segment): number => Math.hypot(segment.to.x - segment.from.x, segment.to.y - segment.from.y);

/** True when `point` lies on the segment, ends included. Works for any direction. */
export function onSegment(point: Point, segment: Segment): boolean {
	const { from, to } = segment;
	const cross = (to.x - from.x) * (point.y - from.y) - (to.y - from.y) * (point.x - from.x);
	if (Math.abs(cross) > EPSILON * Math.max(1, segmentLength(segment))) return false;
	return point.x >= Math.min(from.x, to.x) - EPSILON && point.x <= Math.max(from.x, to.x) + EPSILON && point.y >= Math.min(from.y, to.y) - EPSILON && point.y <= Math.max(from.y, to.y) + EPSILON;
}

/** On the segment but at neither end. */
export function insideSegment(point: Point, segment: Segment): boolean {
	return onSegment(point, segment) && !samePoint(point, segment.from) && !samePoint(point, segment.to);
}

/**
 * True when an axis-aligned segment passes through the box. Touching its edge does not count, so a wire may end on
 * a pin that sits on the outline; a box with no width or height (a single graphic line) counts when crossed or run along.
 */
export function segmentCrossesBox(segment: Segment, box: Box): boolean {
	const margin = 0.01;
	const shrinkX = box.x2 - box.x1 > 2 * margin ? margin : 0;
	const shrinkY = box.y2 - box.y1 > 2 * margin ? margin : 0;
	if (shrinkX === 0 && shrinkY === 0) return false;
	const inner = { x1: box.x1 + shrinkX, y1: box.y1 + shrinkY, x2: box.x2 - shrinkX, y2: box.y2 - shrinkY };
	const wire = segmentBox(segment);
	return wire.x1 <= inner.x2 && inner.x1 <= wire.x2 && wire.y1 <= inner.y2 && inner.y1 <= wire.y2;
}

/** Same line and sharing more than a point (axis-aligned segments only). */
export function collinearOverlap(a: Segment, b: Segment): boolean {
	if (isHorizontal(a) && isHorizontal(b) && near(a.from.y, b.from.y)) {
		return Math.min(a.from.x, a.to.x) < Math.max(b.from.x, b.to.x) - EPSILON && Math.min(b.from.x, b.to.x) < Math.max(a.from.x, a.to.x) - EPSILON;
	}
	if (isVertical(a) && isVertical(b) && near(a.from.x, b.from.x)) {
		return Math.min(a.from.y, a.to.y) < Math.max(b.from.y, b.to.y) - EPSILON && Math.min(b.from.y, b.to.y) < Math.max(a.from.y, a.to.y) - EPSILON;
	}
	return false;
}

/** The parts of axis-aligned `segment` not already covered by the collinear segments in `covers`. */
export function uncovered(segment: Segment, covers: readonly Segment[]): Segment[] {
	const horizontal = isHorizontal(segment);
	const along = (point: Point): number => (horizontal ? point.x : point.y);
	const fixed = horizontal ? segment.from.y : segment.from.x;
	const make = (a: number, b: number): Segment => (horizontal ? { from: { x: a, y: fixed }, to: { x: b, y: fixed } } : { from: { x: fixed, y: a }, to: { x: fixed, y: b } });
	let free: [number, number][] = [[Math.min(along(segment.from), along(segment.to)), Math.max(along(segment.from), along(segment.to))]];
	for (const cover of covers) {
		if (!collinearOverlap(segment, cover)) continue;
		const lo = Math.min(along(cover.from), along(cover.to));
		const hi = Math.max(along(cover.from), along(cover.to));
		free = free.flatMap(([a, b]): [number, number][] => {
			if (hi <= a + EPSILON || lo >= b - EPSILON) return [[a, b]];
			const parts: [number, number][] = [];
			if (lo > a + EPSILON) parts.push([a, lo]);
			if (hi < b - EPSILON) parts.push([hi, b]);
			return parts;
		});
	}
	return free.filter(([a, b]) => b - a > EPSILON).map(([a, b]) => make(a, b));
}

export const PAPER_SIZES: Record<string, { w: number; h: number }> = { A4: { w: 297, h: 210 }, A3: { w: 420, h: 297 } };
