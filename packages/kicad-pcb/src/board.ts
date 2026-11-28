import { readFile } from "node:fs/promises";
import { child, children, isList, numberValue, parse, serialize, stringValue } from "@eisler/kicad-core";
import type { List, Node } from "@eisler/kicad-core";
import { writeFileAtomic } from "@eisler/store";
import { arcPoints, boxOf, circlePoints, EPS, normalizeAngle, polygonArea, pt, rotate, round6, samePoint } from "./geom.js";
import type { BoardDoc, BoardFootprint, BoardOutline, BoardPad, BoardTrack, BoardVia, BoardZone, Box, Pt } from "./types.js";

/** Top-level sections in the order KiCad writes them; a new item is inserted at the end of its section. */
const SECTION_RANK: Record<string, number> = {
	footprint: 1,
	gr_line: 2, gr_rect: 2, gr_arc: 2, gr_circle: 2, gr_poly: 2, gr_curve: 2, gr_text: 2, gr_text_box: 2, dimension: 2, image: 2, table: 2, barcode: 2,
	segment: 3, via: 3, arc: 3,
	zone: 4,
	group: 5, generated: 5,
	embedded_fonts: 9, embedded_files: 9,
};
const TRAILING_RANK = 9;
export const EDGE_LAYER = "Edge.Cuts";
export const OUTLINE_TAGS = ["gr_line", "gr_arc", "gr_circle", "gr_rect", "gr_poly"] as const;

const atomText = (node: Node | undefined): string | undefined => (node !== undefined && !isList(node) ? String(node.value) : undefined);
export const xy = (node: List | undefined): Pt => ({ x: numberValue(node, 0) ?? 0, y: numberValue(node, 1) ?? 0 });
export const uuidOf = (node: List): string => stringValue(child(node, "uuid")) ?? "";
export const netOf = (node: List): string => {
	const net = child(node, "net");
	// KiCad 10 writes (net "NAME"); boards of older formats have (net 3 "NAME") until KiCad re-saves them.
	const names = (net?.children ?? []).filter((entry) => !isList(entry) && entry.kind === "string");
	return atomText(names[0]) ?? "";
};
const flagIs = (node: List, tag: string): boolean => atomText(child(node, tag)?.children[0]) === "yes";

/** `(property "Name" "value" …)` of a footprint. */
export function propertyNode(footprint: List, name: string): List | undefined {
	return children(footprint, "property").find((entry) => atomText(entry.children[0]) === name);
}
export const propertyValue = (footprint: List, name: string): string => atomText(propertyNode(footprint, name)?.children[1]) ?? "";
export const footprintRef = (footprint: List): string => propertyValue(footprint, "Reference");

export interface FootprintPose {
	at: Pt;
	rotation: number;
	back: boolean;
}
export function footprintPose(footprint: List): FootprintPose {
	const at = child(footprint, "at");
	return { at: xy(at), rotation: numberValue(at, 2) ?? 0, back: stringValue(child(footprint, "layer")) === "B.Cu" };
}
export const toBoard = (pose: FootprintPose, local: Pt): Pt => {
	const turned = rotate(local, pose.rotation);
	return pt(pose.at.x + turned.x, pose.at.y + turned.y);
};

function readPad(pad: List, pose: FootprintPose): BoardPad {
	const at = child(pad, "at");
	const size = child(pad, "size");
	const [width, height] = [numberValue(size, 0) ?? 0, numberValue(size, 1) ?? numberValue(size, 0) ?? 0];
	// The stored pad angle already includes the footprint rotation.
	const quarterTurned = Math.abs(normalizeAngle(numberValue(at, 2) ?? 0) % 180) === 90;
	const drillNumbers = (child(pad, "drill")?.children ?? []).filter((entry) => !isList(entry) && entry.kind === "number").map((entry) => (entry as { value: number }).value);
	const result: BoardPad = {
		number: atomText(pad.children[0]) ?? "",
		net: netOf(pad),
		at: toBoard(pose, xy(at)),
		size: quarterTurned ? { x: height, y: width } : { x: width, y: height },
		layers: (child(pad, "layers")?.children ?? []).map((entry) => atomText(entry) ?? ""),
		uuid: uuidOf(pad),
	};
	if (drillNumbers.length > 0) result.drill = Math.min(...drillNumbers);
	return result;
}

/** Points that bound a footprint graphic, footprint-local. */
function graphicExtent(graphic: List): Pt[] {
	if (graphic.tag === "fp_poly") return children(child(graphic, "pts") ?? graphic, "xy").map(xy);
	if (graphic.tag === "fp_circle") {
		const [centre, on] = [xy(child(graphic, "center")), xy(child(graphic, "end"))];
		const r = Math.hypot(on.x - centre.x, on.y - centre.y);
		return [pt(centre.x - r, centre.y - r), pt(centre.x + r, centre.y - r), pt(centre.x + r, centre.y + r), pt(centre.x - r, centre.y + r)];
	}
	if (graphic.tag === "fp_arc") return arcPoints(xy(child(graphic, "start")), xy(child(graphic, "mid")), xy(child(graphic, "end")));
	if (graphic.tag === "fp_rect") {
		const [a, b] = [xy(child(graphic, "start")), xy(child(graphic, "end"))];
		return [a, pt(b.x, a.y), b, pt(a.x, b.y)];
	}
	return [xy(child(graphic, "start")), xy(child(graphic, "end"))];
}

/** Absolute bounding box of a footprint's graphics on layers matching `layerSuffix` (e.g. `.CrtYd`). */
export function footprintLayerBox(footprint: List, layerSuffix: string): Box | undefined {
	const pose = footprintPose(footprint);
	const points: Pt[] = [];
	for (const entry of footprint.children) {
		if (!isList(entry) || !entry.tag.startsWith("fp_") || entry.tag === "fp_text") continue;
		if (!(stringValue(child(entry, "layer")) ?? "").endsWith(layerSuffix)) continue;
		points.push(...graphicExtent(entry).map((point) => toBoard(pose, point)));
	}
	return boxOf(points);
}

export function readFootprintNode(footprint: List): BoardFootprint {
	const pose = footprintPose(footprint);
	const result: BoardFootprint = {
		ref: footprintRef(footprint),
		value: propertyValue(footprint, "Value"),
		libId: atomText(footprint.children[0]) ?? "",
		at: pose.at,
		rotation: pose.rotation,
		side: pose.back ? "back" : "front",
		uuid: uuidOf(footprint),
		schematicPath: stringValue(child(footprint, "path")) ?? "",
		pads: children(footprint, "pad").map((pad) => readPad(pad, pose)),
		locked: flagIs(footprint, "locked") || footprint.children.some((entry) => !isList(entry) && entry.value === "locked"),
	};
	const courtyard = footprintLayerBox(footprint, ".CrtYd");
	if (courtyard) result.courtyard = courtyard;
	return result;
}

/** The box a footprint occupies: its courtyard, or its pads when it has none. */
export function footprintExtent(footprint: BoardFootprint): Box {
	if (footprint.courtyard) return footprint.courtyard;
	const corners = footprint.pads.flatMap((pad) => [pt(pad.at.x - pad.size.x / 2, pad.at.y - pad.size.y / 2), pt(pad.at.x + pad.size.x / 2, pad.at.y + pad.size.y / 2)]);
	return boxOf(corners) ?? { x1: footprint.at.x, y1: footprint.at.y, x2: footprint.at.x, y2: footprint.at.y };
}

function layersOf(node: List): string[] {
	const many = child(node, "layers");
	if (many) return many.children.map((entry) => atomText(entry) ?? "");
	const one = stringValue(child(node, "layer"));
	return one === undefined ? [] : [one];
}

function readZone(zone: List): BoardZone {
	const name = stringValue(child(zone, "name"));
	const polygon = child(zone, "polygon");
	const result: BoardZone = {
		net: netOf(zone),
		layers: layersOf(zone),
		priority: numberValue(child(zone, "priority")) ?? 0,
		outline: children((polygon && child(polygon, "pts")) ?? zone, "xy").map(xy),
		filled: child(zone, "filled_polygon") !== undefined,
		keepout: child(zone, "keepout") !== undefined,
		uuid: uuidOf(zone),
	};
	if (name !== undefined && name !== "") result.name = name;
	return result;
}

interface Chain {
	points: Pt[];
}

/** Joins lines and arcs end to end (1 µm) into chains; returns the closed loops and whether any chain stayed open. */
function joinChains(pieces: Pt[][]): { loops: Pt[][]; open: number } {
	const chains: Chain[] = pieces.map((points) => ({ points: [...points] }));
	const loops: Pt[][] = [];
	let open = 0;
	while (chains.length > 0) {
		const current = chains.shift() as Chain;
		let extended = true;
		while (extended && !samePoint(current.points[0] as Pt, current.points[current.points.length - 1] as Pt)) {
			extended = false;
			const tail = current.points[current.points.length - 1] as Pt;
			for (let i = 0; i < chains.length; i++) {
				const candidate = (chains[i] as Chain).points;
				const forward = samePoint(candidate[0] as Pt, tail);
				if (!forward && !samePoint(candidate[candidate.length - 1] as Pt, tail)) continue;
				current.points.push(...(forward ? candidate : [...candidate].reverse()).slice(1));
				chains.splice(i, 1);
				extended = true;
				break;
			}
		}
		const closed = current.points.length > 2 && samePoint(current.points[0] as Pt, current.points[current.points.length - 1] as Pt);
		if (closed) loops.push(current.points.slice(0, -1));
		else open += 1;
	}
	return { loops, open };
}

/** A loaded `.kicad_pcb`: the parsed tree plus readers. Editors mutate `root` and call {@link Board.save}. */
export class Board implements BoardDoc {
	readonly path: string;
	readonly root: List;
	private readonly originalText: string;

	constructor(path: string, text: string) {
		this.path = path;
		this.originalText = text;
		this.root = parse(text, { file: path });
		if (this.root.tag !== "kicad_pcb") throw new Error(`${path} is not a KiCad board (root token "${this.root.tag}")`);
	}

	static async load(path: string): Promise<Board> {
		let text: string;
		try {
			text = await readFile(path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`No board at ${path}: create it first (pcb_create_board)`);
			throw error;
		}
		return new Board(path, text);
	}

	items(...tags: string[]): List[] {
		return this.root.children.filter((entry): entry is List => isList(entry) && tags.includes(entry.tag));
	}

	text(): string {
		return serialize(this.root);
	}

	/** Writes the board when its text differs from what was loaded. Returns whether it wrote. */
	async save(): Promise<boolean> {
		const next = this.text();
		if (next === this.originalText) return false;
		await writeFileAtomic(this.path, next);
		return true;
	}

	/** Adds a top-level item at the end of its section, or replaces the item with the same uuid in place. */
	upsert(node: List): void {
		const uuid = uuidOf(node);
		const index = uuid === "" ? -1 : this.root.children.findIndex((entry) => isList(entry) && uuidOf(entry) === uuid);
		if (index >= 0) {
			this.root.children[index] = node;
			return;
		}
		this.insert(node);
	}

	insert(node: List): void {
		const rank = SECTION_RANK[node.tag] ?? 2;
		let position = this.root.children.length;
		for (let i = this.root.children.length - 1; i >= 0; i--) {
			const entry = this.root.children[i] as Node;
			const entryRank = isList(entry) ? (SECTION_RANK[entry.tag] ?? 0) : 0;
			if (entryRank <= rank && entryRank !== TRAILING_RANK) break;
			position = i;
		}
		this.root.children.splice(position, 0, node);
	}

	/** Removes top-level items; returns how many went. */
	removeWhere(predicate: (node: List) => boolean): number {
		const before = this.root.children.length;
		this.root.children = this.root.children.filter((entry) => !(isList(entry) && predicate(entry)));
		return before - this.root.children.length;
	}

	findByUuid(uuid: string): List | undefined {
		return this.root.children.find((entry): entry is List => isList(entry) && uuidOf(entry) === uuid);
	}

	footprintNodes(): List[] {
		return this.items("footprint");
	}
	footprintNode(ref: string): List | undefined {
		return this.footprintNodes().find((entry) => footprintRef(entry) === ref);
	}

	thickness(): number {
		return numberValue(child(child(this.root, "general") ?? this.root, "thickness")) ?? 1.6;
	}

	layers(): { id: number; name: string; type: string }[] {
		return (child(this.root, "layers")?.children ?? []).filter(isList).map((entry) => ({ id: Number(entry.tag), name: atomText(entry.children[0]) ?? "", type: atomText(entry.children[1]) ?? "" }));
	}
	copperLayers(): string[] {
		return this.layers().filter((layer) => layer.name.endsWith(".Cu")).map((layer) => layer.name);
	}

	outline(): BoardOutline {
		const loops: Pt[][] = [];
		const pieces: Pt[][] = [];
		for (const item of this.items(...OUTLINE_TAGS)) {
			if (stringValue(child(item, "layer")) !== EDGE_LAYER) continue;
			if (item.tag === "gr_line") pieces.push([xy(child(item, "start")), xy(child(item, "end"))]);
			else if (item.tag === "gr_arc") pieces.push(arcPoints(xy(child(item, "start")), xy(child(item, "mid")), xy(child(item, "end"))));
			else if (item.tag === "gr_circle") {
				const [centre, on] = [xy(child(item, "center")), xy(child(item, "end"))];
				loops.push(circlePoints(centre, Math.hypot(on.x - centre.x, on.y - centre.y)));
			} else if (item.tag === "gr_rect") {
				const [a, b] = [xy(child(item, "start")), xy(child(item, "end"))];
				loops.push([a, pt(b.x, a.y), b, pt(a.x, b.y)]);
			} else loops.push(children(child(item, "pts") ?? item, "xy").map(xy));
		}
		const joined = joinChains(pieces.filter((piece) => !samePoint(piece[0] as Pt, piece[piece.length - 1] as Pt) || piece.length > 2));
		loops.push(...joined.loops);
		loops.sort((a, b) => Math.abs(polygonArea(b)) - Math.abs(polygonArea(a)));
		const result: BoardOutline = { closed: loops.length > 0 && joined.open === 0, loops };
		const bbox = loops[0] ? boxOf(loops[0]) : undefined;
		if (bbox) result.bbox = bbox;
		return result;
	}

	footprints(): BoardFootprint[] {
		return this.footprintNodes().map(readFootprintNode);
	}

	tracks(): BoardTrack[] {
		return this.items("segment", "arc").map((node) => ({
			net: netOf(node),
			layer: stringValue(child(node, "layer")) ?? "",
			width: numberValue(child(node, "width")) ?? 0,
			from: xy(child(node, "start")),
			to: xy(child(node, "end")),
			uuid: uuidOf(node),
		}));
	}

	vias(): BoardVia[] {
		return this.items("via").map((node) => {
			const layers = layersOf(node);
			return { net: netOf(node), at: xy(child(node, "at")), size: numberValue(child(node, "size")) ?? 0, drill: numberValue(child(node, "drill")) ?? 0, layers: [layers[0] ?? "F.Cu", layers[1] ?? "B.Cu"], uuid: uuidOf(node) };
		});
	}

	zones(): BoardZone[] {
		return this.items("zone").map(readZone);
	}

	nets(): string[] {
		const names = new Set<string>();
		for (const footprint of this.footprintNodes()) for (const pad of children(footprint, "pad")) names.add(netOf(pad));
		for (const node of this.items("segment", "arc", "via", "zone")) names.add(netOf(node));
		names.delete("");
		return [...names].sort();
	}
}

/** Reads a board. The result is a snapshot: open it again after any edit or KiCad run. */
export async function openBoard(path: string): Promise<BoardDoc> {
	return Board.load(path);
}

/** The filled polygons of a zone per layer, as KiCad wrote them. */
export function zoneFills(zone: List): { layer: string; points: Pt[] }[] {
	return children(zone, "filled_polygon").map((fill) => ({ layer: stringValue(child(fill, "layer")) ?? "", points: children(child(fill, "pts") ?? fill, "xy").map(xy) }));
}

export { EPS, round6 };
