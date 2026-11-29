/** Pan/zoom mathematics, kept free of the DOM so it can be reasoned about and tested. */

export interface Point {
	x: number;
	y: number;
}

export interface Box extends Point {
	width: number;
	height: number;
}

export interface Size {
	width: number;
	height: number;
}

/**
 * screen = user × scale + (tx, ty). With `mirrorAxis` set the drawing is flipped left-to-right about the
 * vertical line x = mirrorAxis before that mapping (the view of a board from its bottom side).
 */
export interface View {
	scale: number;
	tx: number;
	ty: number;
}

export const FIT_PADDING = 24;

function mirrored(x: number, mirrorAxis: number | null): number {
	return mirrorAxis === null ? x : 2 * mirrorAxis - x;
}

export function toScreen(view: View, point: Point, mirrorAxis: number | null = null): Point {
	return { x: mirrored(point.x, mirrorAxis) * view.scale + view.tx, y: point.y * view.scale + view.ty };
}

export function toUser(view: View, point: Point, mirrorAxis: number | null = null): Point {
	return { x: mirrored((point.x - view.tx) / view.scale, mirrorAxis), y: (point.y - view.ty) / view.scale };
}

export function boxToScreen(view: View, box: Box, mirrorAxis: number | null = null): Box {
	const a = toScreen(view, box, mirrorAxis);
	const b = toScreen(view, { x: box.x + box.width, y: box.y + box.height }, mirrorAxis);
	return boxFromCorners(a, b);
}

export function boxFromCorners(a: Point, b: Point): Box {
	return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

/** The view that shows `box` centred in the viewport with a margin. */
export function fitView(box: Box, viewport: Size, mirrorAxis: number | null = null, padding = FIT_PADDING): View {
	const width = Math.max(box.width, 1e-6);
	const height = Math.max(box.height, 1e-6);
	const availableWidth = Math.max(viewport.width - 2 * padding, 1);
	const availableHeight = Math.max(viewport.height - 2 * padding, 1);
	const scale = Math.min(availableWidth / width, availableHeight / height);
	const left = mirrorAxis === null ? box.x : 2 * mirrorAxis - (box.x + box.width);
	return {
		scale,
		tx: (viewport.width - width * scale) / 2 - left * scale,
		ty: (viewport.height - height * scale) / 2 - box.y * scale,
	};
}

/** Zooms by `factor` keeping the screen point `at` fixed. */
export function zoomAt(view: View, at: Point, factor: number, limits: { min: number; max: number }): View {
	const scale = Math.min(limits.max, Math.max(limits.min, view.scale * factor));
	const applied = scale / view.scale;
	return { scale, tx: at.x - (at.x - view.tx) * applied, ty: at.y - (at.y - view.ty) * applied };
}

export function panBy(view: View, dx: number, dy: number): View {
	return { scale: view.scale, tx: view.tx + dx, ty: view.ty + dy };
}

/** Keeps the scale and moves the user-space `point` to the centre of the viewport. */
export function centreOn(view: View, point: Point, viewport: Size, mirrorAxis: number | null = null): View {
	const x = mirrored(point.x, mirrorAxis);
	return { scale: view.scale, tx: viewport.width / 2 - x * view.scale, ty: viewport.height / 2 - point.y * view.scale };
}

export function expand(box: Box, margin: number): Box {
	return { x: box.x - margin, y: box.y - margin, width: box.width + 2 * margin, height: box.height + 2 * margin };
}

/** Two touch points. */
export interface Pair {
	a: Point;
	b: Point;
}

/**
 * One step of a two-finger gesture: zooms by the change in finger distance about the previous midpoint, then
 * pans by the midpoint's movement, so the drawing stays under both fingers.
 */
export function pinchStep(view: View, previous: Pair, next: Pair, limits: { min: number; max: number }): View {
	const before = Math.hypot(previous.a.x - previous.b.x, previous.a.y - previous.b.y);
	const after = Math.hypot(next.a.x - next.b.x, next.a.y - next.b.y);
	const factor = before > 0 ? after / before : 1;
	const from = { x: (previous.a.x + previous.b.x) / 2, y: (previous.a.y + previous.b.y) / 2 };
	const to = { x: (next.a.x + next.b.x) / 2, y: (next.a.y + next.b.y) / 2 };
	return panBy(zoomAt(view, from, factor, limits), to.x - from.x, to.y - from.y);
}

/** A finished touch that did not move: where and when it ended. */
export interface Tap extends Point {
	at: number;
}

export const DOUBLE_TAP_MS = 320;
export const DOUBLE_TAP_PX = 32;

/** Whether `next` completes a double tap begun by `previous`. */
export function isDoubleTap(previous: Tap | null, next: Tap): boolean {
	return previous !== null && next.at - previous.at <= DOUBLE_TAP_MS && Math.hypot(next.x - previous.x, next.y - previous.y) <= DOUBLE_TAP_PX;
}
