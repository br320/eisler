import { child, isList, numberValue, stringValue } from "@eisler/kicad-core";
import type { List, Node } from "@eisler/kicad-core";
import { footprintPose, netOf, toBoard, uuidOf, xy } from "./board.js";
import { boxOf, pointInPolygon, pointSegmentDistance, rotate } from "./geom.js";
import type { Box, Pt } from "./types.js";

/**
 * Copper and hole outlines as signed-distance shapes (negative inside): a rounded rectangle turned by an angle
 * (pads), a capsule (tracks, vias, drills; a disc is a capsule with equal ends) and a filled polygon (keepouts).
 */
export type Shape =
	| { kind: "box"; c: Pt; hx: number; hy: number; r: number; cos: number; sin: number }
	| { kind: "capsule"; a: Pt; b: Pt; r: number }
	| { kind: "polygon"; points: Pt[]; box: Box };

export const disc = (c: Pt, r: number): Shape => ({ kind: "capsule", a: c, b: c, r });

/** A rectangle of half sizes `hx`, `hy` with corner radius `r`, centred on `c` and turned by `degrees` (KiCad's sense). */
export function roundedBox(c: Pt, hx: number, hy: number, r: number, degrees: number): Shape {
	const radians = (degrees * Math.PI) / 180;
	return { kind: "box", c, hx, hy, r: Math.min(r, hx, hy), cos: Math.cos(radians), sin: Math.sin(radians) };
}

function polygonDistance(points: readonly Pt[], p: Pt): number {
	let best = Number.POSITIVE_INFINITY;
	for (let i = 0; i < points.length; i++) best = Math.min(best, pointSegmentDistance(p, points[i] as Pt, points[(i + 1) % points.length] as Pt));
	return pointInPolygon(p, points) ? -best : best;
}

/** Distance from `p` to the shape's outline, negative inside. */
export function signedDistance(shape: Shape, p: Pt): number {
	if (shape.kind === "capsule") return pointSegmentDistance(p, shape.a, shape.b) - shape.r;
	if (shape.kind === "polygon") return polygonDistance(shape.points, p);
	// Into the box's own frame: the inverse of KiCad's rotation (see `rotate` in geom.ts).
	const [ox, oy] = [p.x - shape.c.x, p.y - shape.c.y];
	const qx = Math.abs(ox * shape.cos - oy * shape.sin) - (shape.hx - shape.r);
	const qy = Math.abs(ox * shape.sin + oy * shape.cos) - (shape.hy - shape.r);
	return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - shape.r;
}

export function shapeBox(shape: Shape): Box {
	if (shape.kind === "polygon") return shape.box;
	if (shape.kind === "capsule") {
		return { x1: Math.min(shape.a.x, shape.b.x) - shape.r, y1: Math.min(shape.a.y, shape.b.y) - shape.r, x2: Math.max(shape.a.x, shape.b.x) + shape.r, y2: Math.max(shape.a.y, shape.b.y) + shape.r };
	}
	const ex = Math.abs(shape.hx * shape.cos) + Math.abs(shape.hy * shape.sin);
	const ey = Math.abs(shape.hx * shape.sin) + Math.abs(shape.hy * shape.cos);
	return { x1: shape.c.x - ex, y1: shape.c.y - ey, x2: shape.c.x + ex, y2: shape.c.y + ey };
}

export function polygonShape(points: Pt[]): Shape {
	return { kind: "polygon", points, box: boxOf(points) ?? { x1: 0, y1: 0, x2: 0, y2: 0 } };
}

/** Points on the outline of a box or capsule, for measuring the gap to another shape. */
export function outlinePoints(shape: Shape): Pt[] {
	if (shape.kind === "polygon") return shape.points;
	if (shape.kind === "capsule") {
		const steps = 24;
		return Array.from({ length: steps }, (_, i) => {
			const angle = (2 * Math.PI * i) / steps;
			const end = Math.cos(angle) * (shape.b.x - shape.a.x) + Math.sin(angle) * (shape.b.y - shape.a.y) >= 0 ? shape.b : shape.a;
			return { x: end.x + shape.r * Math.cos(angle), y: end.y + shape.r * Math.sin(angle) };
		});
	}
	const local: Pt[] = [];
	const [ix, iy] = [shape.hx - shape.r, shape.hy - shape.r];
	for (let i = 0; i <= 8; i++) {
		const t = -1 + i / 4;
		local.push({ x: ix * t, y: -shape.hy }, { x: ix * t, y: shape.hy }, { x: -shape.hx, y: iy * t }, { x: shape.hx, y: iy * t });
	}
	for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
		for (let i = 0; i <= 4; i++) {
			const angle = (Math.PI / 8) * i;
			local.push({ x: sx * (ix + shape.r * Math.cos(angle)), y: sy * (iy + shape.r * Math.sin(angle)) });
		}
	}
	const degrees = (Math.atan2(shape.sin, shape.cos) * 180) / Math.PI;
	return local.map((point) => {
		const turned = rotate(point, degrees);
		return { x: shape.c.x + turned.x, y: shape.c.y + turned.y };
	});
}

/** Smallest copper-to-copper gap between two shapes (0 when they touch), from sampled outline points. */
export function gapBetween(a: Shape, b: Shape): number {
	const fromA = Math.min(...outlinePoints(a).map((point) => signedDistance(b, point)));
	const fromB = Math.min(...outlinePoints(b).map((point) => signedDistance(a, point)));
	return Math.max(0, Math.min(fromA, fromB));
}

const atomText = (node: Node | undefined): string | undefined => (node !== undefined && !isList(node) ? String(node.value) : undefined);

/** A pad's copper and hole on the board, read from the footprint node. */
export interface PadGeometry {
	ref: string;
	number: string;
	net: string;
	uuid: string;
	/** `smd`, `thru_hole`, `np_thru_hole` or `connect`. */
	type: string;
	at: Pt;
	/** Undefined when the pad has no copper (a non-plated hole no larger than its pad). */
	copper?: Shape;
	/** Copper layers the pad is on (`*.Cu` resolved against the board). */
	layers: string[];
	hole?: Shape;
}

/** `*.Cu` → every copper layer, `F&B.Cu` → the outer two, a named layer → itself if the board has it. */
function copperLayersOf(pad: List, boardCopper: readonly string[]): string[] {
	const names = (child(pad, "layers")?.children ?? []).map((entry) => atomText(entry) ?? "");
	const layers = new Set<string>();
	for (const name of names) {
		if (name === "*.Cu") boardCopper.forEach((layer) => layers.add(layer));
		else if (name === "F&B.Cu") ["F.Cu", "B.Cu"].forEach((layer) => layers.add(layer));
		else if (boardCopper.includes(name)) layers.add(name);
	}
	return boardCopper.filter((layer) => layers.has(layer));
}

function padShape(pad: List, at: Pt, angle: number): Shape {
	const size = child(pad, "size");
	const [w, h] = [numberValue(size, 0) ?? 0, numberValue(size, 1) ?? numberValue(size, 0) ?? 0];
	const kind = atomText(pad.children[2]) ?? "rect";
	if (kind === "circle") return disc(at, w / 2);
	// Trapezoids and chamfered corners are taken as the full rectangle; a custom pad as its anchor alone.
	const radius = kind === "oval" ? Math.min(w, h) / 2 : kind === "roundrect" ? (numberValue(child(pad, "roundrect_rratio")) ?? 0.25) * Math.min(w, h) : 0;
	return roundedBox(at, w / 2, h / 2, radius, angle);
}

function holeShape(pad: List, at: Pt, angle: number): Shape | undefined {
	const drill = child(pad, "drill");
	if (!drill) return undefined;
	const sizes = drill.children.filter((entry) => !isList(entry) && entry.kind === "number").map((entry) => Number((entry as { value: number }).value));
	if (sizes.length === 0 || !((sizes[0] as number) > 0)) return undefined;
	const offset = child(drill, "offset");
	const shift = offset ? rotate(xy(offset), angle) : { x: 0, y: 0 };
	const centre = { x: at.x + shift.x, y: at.y + shift.y };
	const [w, h] = [sizes[0] as number, sizes[1] ?? (sizes[0] as number)];
	if (Math.abs(w - h) < 1e-9) return disc(centre, w / 2);
	// An oval drill is a slot: a capsule along its longer side, turned with the pad.
	const half = Math.abs(w - h) / 2;
	const along = rotate(w > h ? { x: half, y: 0 } : { x: 0, y: half }, angle);
	return { kind: "capsule", a: { x: centre.x - along.x, y: centre.y - along.y }, b: { x: centre.x + along.x, y: centre.y + along.y }, r: Math.min(w, h) / 2 };
}

/** Every pad of a board footprint with its copper outline and hole. */
export function readPadGeometry(footprint: List, ref: string, boardCopper: readonly string[]): PadGeometry[] {
	const pose = footprintPose(footprint);
	const pads: PadGeometry[] = [];
	for (const pad of footprint.children) {
		if (!isList(pad) || pad.tag !== "pad") continue;
		const atNode = child(pad, "at");
		const at = toBoard(pose, xy(atNode));
		// The stored pad angle already includes the footprint's rotation.
		const angle = numberValue(atNode, 2) ?? 0;
		const type = atomText(pad.children[1]) ?? "smd";
		const hole = holeShape(pad, at, angle);
		const copper = padShape(pad, at, angle);
		const size = child(pad, "size");
		const drill = child(pad, "drill");
		const plainHole = type === "np_thru_hole" && Math.min(numberValue(size, 0) ?? 0, numberValue(size, 1) ?? Number.POSITIVE_INFINITY) <= (numberValue(drill, 0) ?? numberValue(drill, 1) ?? 0) + 1e-6;
		const layers = copperLayersOf(pad, boardCopper);
		const geometry: PadGeometry = { ref, number: atomText(pad.children[0]) ?? "", net: netOf(pad), uuid: uuidOf(pad), type, at, layers };
		if (!plainHole && layers.length > 0) geometry.copper = copper;
		if (hole) geometry.hole = hole;
		pads.push(geometry);
	}
	return pads;
}

/** `(keepout (tracks not_allowed) (vias not_allowed) …)` of a rule area. */
export function keepoutRules(zone: List): { tracks: boolean; vias: boolean } {
	const keepout = child(zone, "keepout");
	const forbids = (tag: string): boolean => stringValue(child(keepout ?? zone, tag)) === "not_allowed";
	return { tracks: keepout !== undefined && forbids("tracks"), vias: keepout !== undefined && forbids("vias") };
}
