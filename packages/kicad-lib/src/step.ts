import type { Box3, Solid } from "./types.js";

/** Sides of the prism that stands in for a cylinder (the writer has planar faces only). */
export const CYLINDER_SIDES = 24;

/** Regular polygon approximating a circle of `diameter` centred on (`cx`, `cy`), counter-clockwise. */
export function circleProfile(cx: number, cy: number, diameter: number, sides: number = CYLINDER_SIDES): { x: number; y: number }[] {
	const points: { x: number; y: number }[] = [];
	for (let i = 0; i < sides; i++) {
		const angle = (2 * Math.PI * i) / sides;
		points.push({ x: round(cx + (diameter / 2) * Math.cos(angle)), y: round(cy + (diameter / 2) * Math.sin(angle)) });
	}
	return points;
}

/** Axis-aligned rectangle profile, counter-clockwise. */
export function rectProfile(x1: number, y1: number, x2: number, y2: number): { x: number; y: number }[] {
	const [xa, xb] = [Math.min(x1, x2), Math.max(x1, x2)];
	const [ya, yb] = [Math.min(y1, y2), Math.max(y1, y2)];
	return [
		{ x: xa, y: ya },
		{ x: xb, y: ya },
		{ x: xb, y: yb },
		{ x: xa, y: yb },
	];
}

const round = (value: number): number => Math.round(value * 1e6) / 1e6;

function real(value: number): string {
	const rounded = round(value);
	if (!Number.isFinite(rounded)) throw new RangeError(`writeStep: non-finite coordinate ${value}`);
	const text = String(rounded === 0 ? 0 : rounded);
	return /[.e]/.test(text) ? text.replace("e", "E") : `${text}.`;
}

const quote = (text: string): string => `'${text.replace(/[^\x20-\x7e]/g, "_").replace(/'/g, "''")}'`;

function signedArea(profile: readonly { x: number; y: number }[]): number {
	let sum = 0;
	for (let i = 0; i < profile.length; i++) {
		const a = profile[i] as { x: number; y: number };
		const b = profile[(i + 1) % profile.length] as { x: number; y: number };
		sum += a.x * b.y - b.x * a.y;
	}
	return sum / 2;
}

/** Drops repeated points and returns the profile counter-clockwise; throws when it does not enclose an area. */
function normalizedProfile(solid: Solid): { x: number; y: number }[] {
	const points: { x: number; y: number }[] = [];
	for (const point of solid.profile) {
		const last = points[points.length - 1];
		if (last && Math.abs(last.x - point.x) < 1e-6 && Math.abs(last.y - point.y) < 1e-6) continue;
		points.push({ x: round(point.x), y: round(point.y) });
	}
	const first = points[0];
	const last = points[points.length - 1];
	if (first && last && points.length > 1 && Math.abs(first.x - last.x) < 1e-6 && Math.abs(first.y - last.y) < 1e-6) points.pop();
	const area = signedArea(points);
	if (points.length < 3 || Math.abs(area) < 1e-9) throw new Error(`writeStep: solid "${solid.name}" needs a profile of at least three points enclosing an area`);
	if (!(solid.zMax > solid.zMin)) throw new Error(`writeStep: solid "${solid.name}" needs zMax > zMin (got ${solid.zMin} … ${solid.zMax})`);
	return area > 0 ? points : points.reverse();
}

class StepData {
	readonly lines: string[] = [];
	private readonly directions = new Map<string, string>();

	add(entity: string): string {
		const id = `#${this.lines.length + 1}`;
		this.lines.push(`${id}=${entity};`);
		return id;
	}

	point(x: number, y: number, z: number): string {
		return this.add(`CARTESIAN_POINT('',(${real(x)},${real(y)},${real(z)}))`);
	}

	direction(x: number, y: number, z: number): string {
		const key = `${real(x)},${real(y)},${real(z)}`;
		let id = this.directions.get(key);
		if (id === undefined) {
			id = this.add(`DIRECTION('',(${key}))`);
			this.directions.set(key, id);
		}
		return id;
	}
}

interface Vertex {
	x: number;
	y: number;
	z: number;
	id: string;
}

/** One planar face: the loop is counter-clockwise seen from outside, each entry an edge id and its sense. */
function writeFace(data: StepData, loop: readonly { edge: string; forward: boolean }[], at: Vertex, normal: [number, number, number], reference: [number, number, number]): string {
	const oriented = loop.map(({ edge, forward }) => data.add(`ORIENTED_EDGE('',*,*,${edge},${forward ? ".T." : ".F."})`));
	const bound = data.add(`FACE_OUTER_BOUND('',${data.add(`EDGE_LOOP('',(${oriented.join(",")}))`)},.T.)`);
	const placement = data.add(`AXIS2_PLACEMENT_3D('',${data.point(at.x, at.y, at.z)},${data.direction(...normal)},${data.direction(...reference)})`);
	return data.add(`ADVANCED_FACE('',(${bound}),${data.add(`PLANE('',${placement})`)},.T.)`);
}

/** Writes the prism of one solid and returns its MANIFOLD_SOLID_BREP id. */
function writeSolid(data: StepData, solid: Solid): string {
	const profile = normalizedProfile(solid);
	const count = profile.length;
	const vertex = (point: { x: number; y: number }, z: number): Vertex => {
		const id = data.add(`VERTEX_POINT('',${data.point(point.x, point.y, z)})`);
		return { x: point.x, y: point.y, z, id };
	};
	const bottom = profile.map((point) => vertex(point, solid.zMin));
	const top = profile.map((point) => vertex(point, solid.zMax));
	const edge = (from: Vertex, to: Vertex): string => {
		const length = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
		const direction = data.direction((to.x - from.x) / length, (to.y - from.y) / length, (to.z - from.z) / length);
		const line = data.add(`LINE('',${data.point(from.x, from.y, from.z)},${data.add(`VECTOR('',${direction},${real(length)})`)})`);
		return data.add(`EDGE_CURVE('',${from.id},${to.id},${line},.T.)`);
	};
	const next = (i: number): number => (i + 1) % count;
	const bottomEdges = bottom.map((v, i) => edge(v, bottom[next(i)] as Vertex));
	const topEdges = top.map((v, i) => edge(v, top[next(i)] as Vertex));
	const risers = bottom.map((v, i) => edge(v, top[i] as Vertex));

	const faces: string[] = [];
	faces.push(writeFace(data, topEdges.map((id) => ({ edge: id, forward: true })), top[0] as Vertex, [0, 0, 1], [1, 0, 0]));
	faces.push(writeFace(data, [...bottomEdges].reverse().map((id) => ({ edge: id, forward: false })), bottom[0] as Vertex, [0, 0, -1], [1, 0, 0]));
	for (let i = 0; i < count; i++) {
		const a = bottom[i] as Vertex;
		const b = bottom[next(i)] as Vertex;
		const length = Math.hypot(b.x - a.x, b.y - a.y);
		const along: [number, number, number] = [(b.x - a.x) / length, (b.y - a.y) / length, 0];
		const loop = [
			{ edge: bottomEdges[i] as string, forward: true },
			{ edge: risers[next(i)] as string, forward: true },
			{ edge: topEdges[i] as string, forward: false },
			{ edge: risers[i] as string, forward: false },
		];
		faces.push(writeFace(data, loop, a, [along[1], -along[0], 0], along));
	}
	const shell = data.add(`CLOSED_SHELL('',(${faces.join(",")}))`);
	return data.add(`MANIFOLD_SOLID_BREP(${quote(solid.name)},${shell})`);
}

function writeColour(data: StepData, solid: Solid, brep: string): string {
	for (const channel of solid.color) {
		if (!(channel >= 0 && channel <= 1)) throw new RangeError(`writeStep: solid "${solid.name}" colour channels must be 0…1, got ${solid.color.join(", ")}`);
	}
	const colour = data.add(`COLOUR_RGB('',${solid.color.map(real).join(",")})`);
	const fill = data.add(`FILL_AREA_STYLE('',(${data.add(`FILL_AREA_STYLE_COLOUR('',${colour})`)}))`);
	const side = data.add(`SURFACE_SIDE_STYLE('',(${data.add(`SURFACE_STYLE_FILL_AREA(${fill})`)}))`);
	const assignment = data.add(`PRESENTATION_STYLE_ASSIGNMENT((${data.add(`SURFACE_STYLE_USAGE(.BOTH.,${side})`)}))`);
	return data.add(`STYLED_ITEM('color',(${assignment}),${brep})`);
}

/**
 * STEP AP214 text for one product made of extruded polygons (planar faces only), each with a colour.
 * Coordinates are millimetres in KiCad's 3D model frame: X right, Y up (away from the viewer's bottom, i.e. the
 * opposite of a footprint's Y), Z up from the board surface. The output is deterministic: no timestamp, no host name.
 */
export function writeStep(solids: readonly Solid[], options: { productName: string }): string {
	if (solids.length === 0) throw new Error(`writeStep: "${options.productName}" has no solids`);
	const data = new StepData();
	const name = quote(options.productName);
	const application = data.add("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
	data.add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${application})`);
	const product = data.add(`PRODUCT(${name},${name},'',(${data.add(`PRODUCT_CONTEXT('',${application},'mechanical')`)}))`);
	data.add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${product}))`);
	const formation = data.add(`PRODUCT_DEFINITION_FORMATION('','',${product})`);
	const definition = data.add(`PRODUCT_DEFINITION('design','',${formation},${data.add(`PRODUCT_DEFINITION_CONTEXT('part definition',${application},'design')`)})`);
	const shape = data.add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`);

	const millimetre = data.add("(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))");
	const radian = data.add("(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))");
	const steradian = data.add("(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())");
	const uncertainty = data.add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),${millimetre},'distance_accuracy_value','confusion accuracy')`);
	const context = data.add(
		`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${millimetre},${radian},${steradian}))REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'))`,
	);

	const breps = solids.map((solid) => writeSolid(data, solid));
	const origin = data.add(`AXIS2_PLACEMENT_3D('',${data.point(0, 0, 0)},${data.direction(0, 0, 1)},${data.direction(1, 0, 0)})`);
	const representation = data.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${[origin, ...breps].join(",")}),${context})`);
	data.add(`SHAPE_DEFINITION_REPRESENTATION(${shape},${representation})`);
	const styled = solids.map((solid, i) => writeColour(data, solid, breps[i] as string));
	data.add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${styled.join(",")}),${context})`);

	const header = [
		"ISO-10303-21;",
		"HEADER;",
		"FILE_DESCRIPTION(('Eisler package model'),'2;1');",
		`FILE_NAME(${quote(`${options.productName}.step`)},'1970-01-01T00:00:00',('Eisler'),(''),'eisler kicad-lib','eisler kicad-lib','');`,
		"FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
		"ENDSEC;",
		"DATA;",
	];
	return `${[...header, ...data.lines, "ENDSEC;", "END-ISO-10303-21;"].join("\n")}\n`;
}

/**
 * Bounding box of a STEP file from its vertex points (the CARTESIAN_POINTs that VERTEX_POINT entities use; when a
 * file has none, from every 3D CARTESIAN_POINT). Exact for planar-faced solids such as `writeStep` output. For
 * models with curved faces it is the box of the vertices, which can be smaller than the true envelope.
 */
export function stepBoundingBox(text: string): Box3 {
	const points = new Map<string, [number, number, number]>();
	const vertexPoints: string[] = [];
	const number = "[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?";
	const pointPattern = new RegExp(`(#\\d+)\\s*=\\s*CARTESIAN_POINT\\s*\\(\\s*'[^']*'\\s*,\\s*\\(\\s*(${number})\\s*,\\s*(${number})\\s*,\\s*(${number})\\s*\\)\\s*\\)`, "g");
	for (const match of text.matchAll(pointPattern)) points.set(match[1] as string, [Number(match[2]), Number(match[3]), Number(match[4])]);
	for (const match of text.matchAll(/VERTEX_POINT\s*\(\s*'[^']*'\s*,\s*(#\d+)\s*\)/g)) vertexPoints.push(match[1] as string);
	const used = vertexPoints.length > 0 ? vertexPoints.map((id) => points.get(id)).filter((p): p is [number, number, number] => p !== undefined) : [...points.values()];
	if (used.length === 0) throw new Error("stepBoundingBox: the text holds no 3D CARTESIAN_POINT (is it a STEP file?)");
	const min = { x: Infinity, y: Infinity, z: Infinity };
	const max = { x: -Infinity, y: -Infinity, z: -Infinity };
	for (const [x, y, z] of used) {
		min.x = Math.min(min.x, x);
		min.y = Math.min(min.y, y);
		min.z = Math.min(min.z, z);
		max.x = Math.max(max.x, x);
		max.y = Math.max(max.y, y);
		max.z = Math.max(max.z, z);
	}
	return { min, max };
}
