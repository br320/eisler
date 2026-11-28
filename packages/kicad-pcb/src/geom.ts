import type { Box, Pt } from "./types.js";

/** One micrometre: KiCad's resolution is 1 nm, and coincidence in this package is judged at 1 µm. */
export const EPS = 0.001;

export const round6 = (value: number): number => {
	const rounded = Math.round(value * 1e6) / 1e6;
	return rounded === 0 ? 0 : rounded;
};
export const pt = (x: number, y: number): Pt => ({ x: round6(x), y: round6(y) });
export const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
export const samePoint = (a: Pt, b: Pt, tolerance = EPS): boolean => dist(a, b) <= tolerance;

/**
 * KiCad's rotation (`RotatePoint`): a positive angle turns counter-clockwise on screen, where Y points down.
 * Footprint-local coordinates become board coordinates by `at + rotate(local, rotation)`.
 */
export function rotate(point: Pt, degrees: number): Pt {
	const quarter = ((degrees % 360) + 360) % 360;
	if (quarter === 0) return { x: point.x, y: point.y };
	if (quarter === 90) return pt(point.y, -point.x);
	if (quarter === 180) return pt(-point.x, -point.y);
	if (quarter === 270) return pt(-point.y, point.x);
	const radians = (degrees * Math.PI) / 180;
	const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
	return pt(point.x * cos + point.y * sin, point.y * cos - point.x * sin);
}

/** Angle in [0, 360). */
export const normalizeAngle = (degrees: number): number => round6(((degrees % 360) + 360) % 360);
/** Angle in (-180, 180], the range KiCad writes for a footprint's orientation. */
export function normalizeOrientation(degrees: number): number {
	const angle = normalizeAngle(degrees);
	return angle > 180 ? round6(angle - 360) : angle;
}

export function boxOf(points: readonly Pt[]): Box | undefined {
	if (points.length === 0) return undefined;
	let [x1, y1, x2, y2] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
	for (const point of points) {
		x1 = Math.min(x1, point.x);
		y1 = Math.min(y1, point.y);
		x2 = Math.max(x2, point.x);
		y2 = Math.max(y2, point.y);
	}
	return { x1: round6(x1), y1: round6(y1), x2: round6(x2), y2: round6(y2) };
}
export const boxCorners = (box: Box): Pt[] => [pt(box.x1, box.y1), pt(box.x2, box.y1), pt(box.x2, box.y2), pt(box.x1, box.y2)];
export const boxContainsPoint = (box: Box, point: Pt, margin = 0): boolean =>
	point.x >= box.x1 - margin && point.x <= box.x2 + margin && point.y >= box.y1 - margin && point.y <= box.y2 + margin;
export const boxesOverlap = (a: Box, b: Box): boolean => a.x1 <= b.x2 && b.x1 <= a.x2 && a.y1 <= b.y2 && b.y1 <= a.y2;
export const unionBox = (a: Box | undefined, b: Box | undefined): Box | undefined =>
	a === undefined ? b : b === undefined ? a : { x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1), x2: Math.max(a.x2, b.x2), y2: Math.max(a.y2, b.y2) };

/** Signed area; positive when the points run clockwise on screen (Y down). */
export function polygonArea(points: readonly Pt[]): number {
	let sum = 0;
	for (let i = 0; i < points.length; i++) {
		const [a, b] = [points[i] as Pt, points[(i + 1) % points.length] as Pt];
		sum += a.x * b.y - b.x * a.y;
	}
	return sum / 2;
}

export function pointInPolygon(point: Pt, polygon: readonly Pt[]): boolean {
	let inside = false;
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const [a, b] = [polygon[i] as Pt, polygon[j] as Pt];
		if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
	}
	return inside;
}

export function pointSegmentDistance(point: Pt, a: Pt, b: Pt): number {
	const [dx, dy] = [b.x - a.x, b.y - a.y];
	const lengthSquared = dx * dx + dy * dy;
	const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared));
	return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
	const side = (p: Pt, q: Pt, r: Pt): number => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
	return side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b);
}

/** Shortest distance between two segments' centre lines (0 when they cross). */
export function segmentDistance(a: Pt, b: Pt, c: Pt, d: Pt): number {
	if (segmentsCross(a, b, c, d)) return 0;
	return Math.min(pointSegmentDistance(a, c, d), pointSegmentDistance(b, c, d), pointSegmentDistance(c, a, b), pointSegmentDistance(d, a, b));
}

/** Distance from a point to an axis-aligned box (0 inside). */
export function pointBoxDistance(point: Pt, box: Box): number {
	return Math.hypot(Math.max(box.x1 - point.x, 0, point.x - box.x2), Math.max(box.y1 - point.y, 0, point.y - box.y2));
}

/** Distance from a segment's centre line to an axis-aligned box (0 when it touches or crosses it). */
export function segmentBoxDistance(a: Pt, b: Pt, box: Box): number {
	if (boxContainsPoint(box, a) || boxContainsPoint(box, b)) return 0;
	const corners = boxCorners(box);
	let best = Number.POSITIVE_INFINITY;
	for (let i = 0; i < 4; i++) best = Math.min(best, segmentDistance(a, b, corners[i] as Pt, corners[(i + 1) % 4] as Pt));
	return best;
}

/** Points along the arc through `start`, `mid`, `end` (both ends included), at most `stepDegrees` apart. */
export function arcPoints(start: Pt, mid: Pt, end: Pt, stepDegrees = 5): Pt[] {
	const d = 2 * (start.x * (mid.y - end.y) + mid.x * (end.y - start.y) + end.x * (start.y - mid.y));
	if (Math.abs(d) < 1e-12) return [start, mid, end];
	const sq = (p: Pt): number => p.x * p.x + p.y * p.y;
	const cx = (sq(start) * (mid.y - end.y) + sq(mid) * (end.y - start.y) + sq(end) * (start.y - mid.y)) / d;
	const cy = (sq(start) * (end.x - mid.x) + sq(mid) * (start.x - end.x) + sq(end) * (mid.x - start.x)) / d;
	const radius = Math.hypot(start.x - cx, start.y - cy);
	const angleOf = (p: Pt): number => Math.atan2(p.y - cy, p.x - cx);
	const [a0, a1, a2] = [angleOf(start), angleOf(mid), angleOf(end)];
	const turn = (from: number, to: number): number => (((to - from) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
	// Go the way that passes `mid`.
	const sweep = turn(a0, a1) <= turn(a0, a2) ? turn(a0, a2) : turn(a0, a2) - 2 * Math.PI;
	const steps = Math.max(2, Math.ceil(Math.abs(sweep) / ((stepDegrees * Math.PI) / 180)));
	const points: Pt[] = [start];
	for (let i = 1; i < steps; i++) points.push(pt(cx + radius * Math.cos(a0 + (sweep * i) / steps), cy + radius * Math.sin(a0 + (sweep * i) / steps)));
	points.push(end);
	return points;
}

export function circlePoints(center: Pt, radius: number, segments = 72): Pt[] {
	return Array.from({ length: segments }, (_, i) => pt(center.x + radius * Math.cos((2 * Math.PI * i) / segments), center.y + radius * Math.sin((2 * Math.PI * i) / segments)));
}
