import { deterministicUuid, list, sym } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import { boxContainsPoint, boxOf, pt } from "./geom.js";
import type { OutlineCutout, OutlineShape, Pt, SetOutlineInput } from "./types.js";

const EDGE_WIDTH = 0.1;
const edge = (): List[] => [list("stroke", list("width", EDGE_WIDTH), list("type", sym("default")))];
const onEdge = (uuid: string): List[] => [list("layer", "Edge.Cuts"), list("uuid", uuid)];
const at = (tag: string, point: Pt): List => list(tag, point.x, point.y);

/** Emits `Edge.Cuts` items with uuids derived from the project, the part of the outline and the item's place in it. */
class OutlineBuilder {
	readonly nodes: List[] = [];
	private count = 0;
	constructor(private readonly slug: string, private readonly part: string) {}
	private uuid(): string {
		return deterministicUuid("eisler.pcb.outline", this.slug, this.part, String(this.count++));
	}
	line(a: Pt, b: Pt): void {
		this.nodes.push(list("gr_line", at("start", a), at("end", b), ...edge(), ...onEdge(this.uuid())));
	}
	arc(start: Pt, mid: Pt, end: Pt): void {
		this.nodes.push(list("gr_arc", at("start", start), at("mid", mid), at("end", end), ...edge(), ...onEdge(this.uuid())));
	}
	circle(center: Pt, radius: number): void {
		this.nodes.push(list("gr_circle", at("center", center), at("end", pt(center.x + radius, center.y)), ...edge(), list("fill", sym("no")), ...onEdge(this.uuid())));
	}
	rect(a: Pt, b: Pt): void {
		this.nodes.push(list("gr_rect", at("start", a), at("end", b), ...edge(), list("fill", sym("no")), ...onEdge(this.uuid())));
	}
	polygon(points: Pt[]): void {
		this.nodes.push(list("gr_poly", list("pts", ...points.map((point) => at("xy", point))), ...edge(), list("fill", sym("no")), ...onEdge(this.uuid())));
	}
}

function positive(value: number, name: string): void {
	if (!(Number.isFinite(value) && value > 0)) throw new Error(`${name} must be a positive number of millimetres, got ${value}`);
}
function polygonPoints(points: Pt[], name: string): Pt[] {
	if (!Array.isArray(points) || points.length < 3) throw new Error(`${name} needs at least 3 points`);
	return points.map((point) => pt(point.x, point.y));
}

/** A rectangle with four tangent corner arcs, drawn clockwise from the top edge. */
function roundedRect(builder: OutlineBuilder, x: number, y: number, w: number, h: number, r: number): void {
	const [x2, y2] = [x + w, y + h];
	const k = r * (1 - Math.SQRT1_2);
	const straight = (a: Pt, b: Pt): void => {
		if (a.x !== b.x || a.y !== b.y) builder.line(a, b);
	};
	straight(pt(x + r, y), pt(x2 - r, y));
	builder.arc(pt(x2 - r, y), pt(x2 - k, y + k), pt(x2, y + r));
	straight(pt(x2, y + r), pt(x2, y2 - r));
	builder.arc(pt(x2, y2 - r), pt(x2 - k, y2 - k), pt(x2 - r, y2));
	straight(pt(x2 - r, y2), pt(x + r, y2));
	builder.arc(pt(x + r, y2), pt(x + k, y2 - k), pt(x, y2 - r));
	straight(pt(x, y2 - r), pt(x, y + r));
	builder.arc(pt(x, y + r), pt(x + k, y + k), pt(x + r, y));
}

function shapeExtent(shape: OutlineShape | OutlineCutout): Pt[] {
	if (shape.kind === "rect") return [pt(shape.x, shape.y), pt(shape.x + shape.w, shape.y + shape.h)];
	if (shape.kind === "circle") return [pt(shape.center.x - shape.radius, shape.center.y - shape.radius), pt(shape.center.x + shape.radius, shape.center.y + shape.radius)];
	return shape.points;
}

/** The `Edge.Cuts` items for an outline and its cutouts. Throws on a shape that cannot be a board edge. */
export function outlineNodes(slug: string, input: SetOutlineInput): List[] {
	const outer = new OutlineBuilder(slug, "outer");
	const shape = input.shape;
	if (shape.kind === "rect") {
		positive(shape.w, "shape.w");
		positive(shape.h, "shape.h");
		const radius = shape.cornerRadius ?? 0;
		if (radius < 0 || radius > Math.min(shape.w, shape.h) / 2) throw new Error(`cornerRadius ${radius} must be between 0 and half the shorter side (${Math.min(shape.w, shape.h) / 2})`);
		if (radius === 0) outer.rect(pt(shape.x, shape.y), pt(shape.x + shape.w, shape.y + shape.h));
		else roundedRect(outer, shape.x, shape.y, shape.w, shape.h, radius);
	} else if (shape.kind === "circle") {
		positive(shape.radius, "shape.radius");
		outer.circle(pt(shape.center.x, shape.center.y), shape.radius);
	} else if (shape.kind === "polygon") outer.polygon(polygonPoints(shape.points, "shape.points"));
	else throw new Error(`Unknown outline shape kind "${(shape as { kind: string }).kind}" (rect, polygon or circle)`);

	const bounds = boxOf(shapeExtent(shape));
	const nodes = [...outer.nodes];
	(input.cutouts ?? []).forEach((cutout, index) => {
		const builder = new OutlineBuilder(slug, `cutout-${index}`);
		if (cutout.kind === "circle") {
			positive(cutout.radius, `cutouts[${index}].radius`);
			builder.circle(pt(cutout.center.x, cutout.center.y), cutout.radius);
		} else if (cutout.kind === "polygon") builder.polygon(polygonPoints(cutout.points, `cutouts[${index}].points`));
		else throw new Error(`Unknown cutout kind "${(cutout as { kind: string }).kind}" (circle or polygon)`);
		if (bounds && !shapeExtent(cutout).every((point) => boxContainsPoint(bounds, point))) throw new Error(`cutouts[${index}] reaches outside the board outline`);
		nodes.push(...builder.nodes);
	});
	return nodes;
}
