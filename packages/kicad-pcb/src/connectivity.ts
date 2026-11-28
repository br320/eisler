import { child, stringValue } from "@eisler/kicad-core";
import { Board, zoneFills } from "./board.js";
import { dist, pointBoxDistance, pointInPolygon, pointSegmentDistance, round6, segmentBoxDistance, segmentDistance } from "./geom.js";
import type { BoardPad, BoardTrack, BoardVia, Box, Pt } from "./types.js";

/** A piece of copper of one net: a pad, a track segment, a via or a filled zone. */
interface Item {
	kind: "pad" | "track" | "via" | "zone";
	label: string;
	/** Points an airwire may attach to. */
	anchors: Pt[];
	pad?: BoardPad;
	track?: BoardTrack;
	via?: BoardVia;
	fills?: { layer: string; points: Pt[] }[];
}

export interface Airwire {
	from: string;
	to: string;
	fromAt: Pt;
	toAt: Pt;
	lengthMm: number;
}

export interface NetConnectivity {
	name: string;
	/** `REF.PAD` of every pad on the net. */
	pads: string[];
	routedLengthMm: number;
	viaCount: number;
	/** Groups of pads already joined by copper; one group means the net is complete. */
	groups: string[][];
	airwires: Airwire[];
}

const padBox = (pad: BoardPad): Box => ({ x1: pad.at.x - pad.size.x / 2, y1: pad.at.y - pad.size.y / 2, x2: pad.at.x + pad.size.x / 2, y2: pad.at.y + pad.size.y / 2 });
const padOn = (pad: BoardPad, layer: string): boolean => pad.layers.includes(layer) || pad.layers.includes("*.Cu");

function viaSpans(via: BoardVia, layer: string, copper: readonly string[]): boolean {
	const [from, to, at] = [copper.indexOf(via.layers[0]), copper.indexOf(via.layers[1]), copper.indexOf(layer)];
	return at >= Math.min(from, to) && at <= Math.max(from, to);
}

/** Whether two items of one net touch. Shapes are simplified (pads as boxes), which is enough for guidance. */
function touches(a: Item, b: Item, copper: readonly string[]): boolean {
	const order = ["pad", "track", "via", "zone"];
	if (order.indexOf(a.kind) > order.indexOf(b.kind)) return touches(b, a, copper);
	if (a.pad && b.pad) return false;
	if (a.pad && b.track) return padOn(a.pad, b.track.layer) && segmentBoxDistance(b.track.from, b.track.to, padBox(a.pad)) <= b.track.width / 2;
	if (a.pad && b.via) return copper.some((layer) => padOn(a.pad as BoardPad, layer) && viaSpans(b.via as BoardVia, layer, copper)) && pointBoxDistance(b.via.at, padBox(a.pad)) <= b.via.size / 2;
	if (a.pad && b.fills) return b.fills.some((fill) => padOn(a.pad as BoardPad, fill.layer) && fillReachesPad(fill.points, a.pad as BoardPad));
	if (a.track && b.track) return a.track.layer === b.track.layer && segmentDistance(a.track.from, a.track.to, b.track.from, b.track.to) <= (a.track.width + b.track.width) / 2;
	if (a.track && b.via) return viaSpans(b.via, a.track.layer, copper) && pointSegmentDistance(b.via.at, a.track.from, a.track.to) <= (a.track.width + b.via.size) / 2;
	if (a.track && b.fills) return b.fills.some((fill) => fill.layer === (a.track as BoardTrack).layer && (pointInPolygon((a.track as BoardTrack).from, fill.points) || pointInPolygon((a.track as BoardTrack).to, fill.points)));
	if (a.via && b.via) return dist(a.via.at, b.via.at) <= (a.via.size + b.via.size) / 2 && copper.some((layer) => viaSpans(a.via as BoardVia, layer, copper) && viaSpans(b.via as BoardVia, layer, copper));
	if (a.via && b.fills) return b.fills.some((fill) => viaSpans(a.via as BoardVia, fill.layer, copper) && pointInPolygon((a.via as BoardVia).at, fill.points));
	return false;
}

/**
 * A pad is joined to a fill when its centre is in the copper (solid connection) or when the fill's edge runs into
 * the pad: with thermal relief the pad sits in a hole of the fill and only the spokes cross its boundary.
 */
function fillReachesPad(fill: readonly Pt[], pad: BoardPad): boolean {
	if (pointInPolygon(pad.at, fill)) return true;
	const box = padBox(pad);
	return fill.some((point, index) => segmentBoxDistance(point, fill[(index + 1) % fill.length] as Pt, box) === 0);
}

class Groups {
	private readonly parent: number[];
	constructor(size: number) {
		this.parent = Array.from({ length: size }, (_, index) => index);
	}
	find(index: number): number {
		let root = index;
		while (this.parent[root] !== root) root = this.parent[root] as number;
		this.parent[index] = root;
		return root;
	}
	join(a: number, b: number): void {
		this.parent[this.find(a)] = this.find(b);
	}
}

function closest(a: Item[], b: Item[]): Airwire {
	let best: Airwire | undefined;
	for (const from of a) {
		for (const to of b) {
			for (const fromAt of from.anchors) {
				for (const toAt of to.anchors) {
					const length = dist(fromAt, toAt);
					// Prefer pad-to-pad names: at equal length a pad end reads better than "track at …".
					if (!best || length < best.lengthMm - 1e-9) best = { from: from.label, to: to.label, fromAt, toAt, lengthMm: length };
				}
			}
		}
	}
	return best as Airwire;
}

/** Minimum spanning tree over the copper islands of one net (Prim's algorithm on island-to-island distances). */
function spanningAirwires(islands: Item[][]): Airwire[] {
	if (islands.length < 2) return [];
	const joined = [islands[0] as Item[]];
	const waiting = islands.slice(1);
	const airwires: Airwire[] = [];
	while (waiting.length > 0) {
		let best: { wire: Airwire; index: number } | undefined;
		waiting.forEach((island, index) => {
			for (const done of joined) {
				const wire = closest(done, island);
				if (!best || wire.lengthMm < best.wire.lengthMm) best = { wire, index };
			}
		});
		const chosen = best as { wire: Airwire; index: number };
		airwires.push({ ...chosen.wire, lengthMm: Math.round(chosen.wire.lengthMm * 100) / 100 });
		joined.push(...waiting.splice(chosen.index, 1));
	}
	return airwires;
}

const at = (point: Pt): string => `(${round6(point.x)}, ${round6(point.y)})`;

/**
 * Connectivity of every net as this package sees it: pads, tracks and vias that touch, plus filled zones (by
 * KiCad's own fill polygons; an unfilled zone connects nothing). It is guidance for what to route next — the
 * authoritative unconnected list is DRC's `unconnected_items`.
 */
export function netConnectivity(board: Board): NetConnectivity[] {
	const copper = board.copperLayers();
	const byNet = new Map<string, Item[]>();
	const add = (net: string, item: Item): void => {
		if (net === "") return;
		byNet.set(net, [...(byNet.get(net) ?? []), item]);
	};
	for (const footprint of board.footprints()) {
		for (const pad of footprint.pads) {
			if (pad.number === "" || !pad.layers.some((layer) => layer.endsWith(".Cu"))) continue;
			add(pad.net, { kind: "pad", label: `${footprint.ref}.${pad.number}`, anchors: [pad.at], pad });
		}
	}
	for (const track of board.tracks()) add(track.net, { kind: "track", label: `track end ${at(track.from)}`, anchors: [track.from, track.to], track });
	for (const via of board.vias()) add(via.net, { kind: "via", label: `via ${at(via.at)}`, anchors: [via.at], via });
	for (const node of board.items("zone")) {
		const fills = zoneFills(node);
		const net = stringValue(child(node, "net")) ?? "";
		if (fills.length > 0) add(net, { kind: "zone", label: `zone ${stringValue(child(node, "name")) ?? ""}`.trim(), anchors: [], fills });
	}

	const result: NetConnectivity[] = [];
	for (const [name, items] of byNet) {
		const groups = new Groups(items.length);
		for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) if (touches(items[i] as Item, items[j] as Item, copper)) groups.join(i, j);
		const islands = new Map<number, Item[]>();
		items.forEach((item, index) => islands.set(groups.find(index), [...(islands.get(groups.find(index)) ?? []), item]));
		// Only islands that hold a pad need joining; a stray track or via is DRC's business (dangling copper).
		const withPads = [...islands.values()].filter((island) => island.some((item) => item.kind === "pad"));
		const pads = items.filter((item) => item.kind === "pad").map((item) => item.label);
		if (pads.length === 0) continue;
		result.push({
			name,
			pads,
			routedLengthMm: Math.round(items.reduce((sum, item) => sum + (item.track ? dist(item.track.from, item.track.to) : 0), 0) * 1000) / 1000,
			viaCount: items.filter((item) => item.kind === "via").length,
			groups: withPads.map((island) => island.filter((item) => item.kind === "pad").map((item) => item.label)),
			airwires: spanningAirwires(withPads.map((island) => island.filter((item) => item.anchors.length > 0))),
		});
	}
	return result;
}
