import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectPaths } from "@eisler/contracts";
import { child, stringValue } from "@eisler/kicad-core";
import { minDrillForThickness } from "@eisler/knowledge";
import { Board, footprintRef, netOf, zoneFills } from "./board.js";
import { pointInPolygon, round6, segmentBoxDistance } from "./geom.js";
import { loadNetClasses } from "./netclass.js";
import type { NetClasses } from "./netclass.js";
import { readProjectFile } from "./rules.js";
import { disc, gapBetween, keepoutRules, polygonShape, readPadGeometry, shapeBox, signedDistance } from "./shapes.js";
import type { PadGeometry, Shape } from "./shapes.js";
import type { BoardDeps, Box, Pt } from "./types.js";

/**
 * Pad escape analysis (`pcb.escape`, `pcb_escape_check`): can a track of the net's width leave each pad that still
 * needs a connection, or can a via of the smallest legal size be placed within reach of it?
 *
 * The track is the net-class width necked down to the pad's narrow side (as any track entering a fine-pitch pin is),
 * never below the board minimum; the clearance is the larger net-class clearance of the two nets, at least the board
 * minimum. Space is sampled on a square grid. A sample is free for a track centre when every other net's copper and
 * hole, the board edge and track keepouts are far enough away. A best-first search that always grows the sample
 * farthest from the pad walks out of it; the pad escapes when it reaches a free sample `reach` away from its copper,
 * or touches copper of its own net that is already routed. Failing that, every sample it reached and every point
 * inside the pad is tried as a through-via site that must clear everything on every copper layer exactly, and from a
 * clear site the same search must get out on at least one other layer.
 *
 * Track samples are judged with a tolerance of half a grid diagonal, so a real gap is never missed: the analysis
 * only ever errs towards "escapes" (by at most 0.035 mm of corridor width), never towards a false failure.
 */

/** Grid spacing, mm. */
const GRID = 0.025;
const TOLERANCE = GRID * Math.SQRT1_2;
/** Escape reach: twice the footprint's pad pitch, at least 1 mm and at most 2 mm. */
const MIN_REACH = 1;
const MAX_REACH = 2;
/** A search that visits this many samples without a verdict is counted as escaped (and reported as undecided). */
const MAX_SAMPLES = 120_000;
/** Via sites tried per pad (each needs a search on the other layers), spread at least this far apart. */
const MAX_VIA_TRIALS = 24;
const VIA_TRIAL_SPACING = 0.2;
const BUCKET = 0.5;

export const ESCAPE_WAIVERS_FILE = "pcb/escape-waivers.json";
export const ESCAPE_CODE = "pad-no-escape";

/** Board-wide sizes the analysis works with: the smallest the project rules and the fab profile allow. */
export interface EscapeRules {
	/** Board minimum track width: the floor under a net-class width necked to a pad. */
	trackMm: number;
	viaDiameterMm: number;
	viaDrillMm: number;
	/** Board minimum clearance; a net's class clearance applies when larger. */
	minClearanceMm: number;
	edgeClearanceMm: number;
	holeClearanceMm: number;
	holeToHoleMm: number;
	gridMm: number;
}

export interface EscapeFinding {
	code: typeof ESCAPE_CODE;
	ref: string;
	pad: string;
	net: string;
	/** Copper layers of the pad. */
	layers: string[];
	at: Pt;
	uuid: string;
	/** The pad's copper extent, for marking it on a render. */
	box: Box;
	reachMm: number;
	/** The obstacle that hems the pad in nearest to it, preferring one of another footprint. */
	blocker?: { label: string; gapMm: number };
	/** `pad-no-escape:<ref>.<pad>`: the key a waiver names. */
	key: string;
	message: string;
	waived?: boolean;
	reason?: string;
}

export interface EscapeReport {
	findings: EscapeFinding[];
	/** Waiver keys that match no finding. */
	staleWaivers: string[];
	/** Set when the waiver file cannot be read; findings are then reported unwaived. */
	waiverError?: string;
	/** Pads that still need a connection and were analysed. */
	checkedPads: number;
	/** Footprints left out because they are not inside the board outline (parked). */
	offBoard: string[];
	/** Pads whose search hit the sample limit and were counted as escaping. */
	undecided: string[];
	notes: string[];
	rules: EscapeRules;
	durationMs: number;
}

export interface EscapeOptions {
	/** Only these footprints' pads. */
	refs?: readonly string[];
}

interface Waiver {
	key: string;
	reason: string;
}

type ObstacleKind = "copper" | "hole" | "edge" | "keepout";

interface Obstacle {
	kind: ObstacleKind;
	shape: Shape;
	/** Copper layers the obstacle is on; undefined = every layer (holes, board edge). */
	layer?: string;
	net: string;
	/** Net-class clearance of `net` (the Default class for copper without a net). */
	clearance: number;
	label: string;
	ref?: string;
	isPad: boolean;
	/** Own-net copper that already leads somewhere: a track, a via, or a pad joined to one. */
	routed: boolean;
	noTracks: boolean;
	noVias: boolean;
}

/** Uniform buckets over the board; an obstacle is listed in every bucket within `reach` of its box. */
class Buckets {
	private readonly cells = new Map<number, number[]>();
	constructor(private readonly reach: number) {}
	private static key(ix: number, iy: number): number {
		return (ix + 100_000) * 400_000 + (iy + 100_000);
	}
	add(id: number, box: Box): void {
		const [x1, y1] = [Math.floor((box.x1 - this.reach) / BUCKET), Math.floor((box.y1 - this.reach) / BUCKET)];
		const [x2, y2] = [Math.floor((box.x2 + this.reach) / BUCKET), Math.floor((box.y2 + this.reach) / BUCKET)];
		for (let ix = x1; ix <= x2; ix++) {
			for (let iy = y1; iy <= y2; iy++) {
				const key = Buckets.key(ix, iy);
				const list = this.cells.get(key);
				if (list) list.push(id);
				else this.cells.set(key, [id]);
			}
		}
	}
	at(p: Pt): readonly number[] {
		return this.cells.get(Buckets.key(Math.floor(p.x / BUCKET), Math.floor(p.y / BUCKET))) ?? [];
	}
}

/** What a sample point sees for a track of one net on one layer. */
interface Probe {
	margin: number;
	blocker: number;
	/** Inside copper of the searching net's pads (it does not count as having escaped). */
	inOwnPad: boolean;
	/** The track would touch own-net copper that is already routed. */
	joinsRouting: boolean;
}

/** The track being routed out: its net, the net's class clearance and half its width. */
interface Mover {
	net: string;
	clearance: number;
	half: number;
}

class Model {
	readonly obstacles: Obstacle[] = [];
	private readonly perLayer = new Map<string, Buckets>();
	private readonly everyLayer: Buckets;

	constructor(readonly copper: readonly string[], readonly rules: EscapeRules, reach: number) {
		for (const layer of copper) this.perLayer.set(layer, new Buckets(reach));
		this.everyLayer = new Buckets(reach);
	}

	add(obstacle: Obstacle): void {
		const id = this.obstacles.push(obstacle) - 1;
		const box = shapeBox(obstacle.shape);
		if (obstacle.layer === undefined) this.everyLayer.add(id, box);
		else this.perLayer.get(obstacle.layer)?.add(id, box);
	}

	private near(layer: string, p: Pt): readonly number[] {
		const own = this.perLayer.get(layer)?.at(p) ?? [];
		const all = this.everyLayer.at(p);
		return all.length === 0 ? own : own.length === 0 ? all : [...own, ...all];
	}

	private clearance(mover: Mover, obstacle: Obstacle): number {
		return Math.max(this.rules.minClearanceMm, mover.clearance, obstacle.clearance);
	}

	/** A track centre at `p` on `layer`. */
	probeTrack(layer: string, p: Pt, mover: Mover): Probe {
		const half = mover.half;
		const probe: Probe = { margin: Number.POSITIVE_INFINITY, blocker: -1, inOwnPad: false, joinsRouting: false };
		let insideOwnCopper = false;
		for (const id of this.near(layer, p)) {
			const obstacle = this.obstacles[id] as Obstacle;
			if (obstacle.kind === "keepout" && !obstacle.noTracks) continue;
			const distance = signedDistance(obstacle.shape, p);
			if (obstacle.net === mover.net && (obstacle.kind === "copper" || obstacle.kind === "hole")) {
				if (obstacle.kind !== "copper") continue;
				if (obstacle.routed && distance <= half) probe.joinsRouting = true;
				if (obstacle.isPad && distance <= 0) probe.inOwnPad = true;
				// A track that stays inside copper of its own net adds no copper: whatever clears that copper clears it.
				if (distance <= -half) insideOwnCopper = true;
				continue;
			}
			const required = obstacle.kind === "copper" ? half + this.clearance(mover, obstacle) : obstacle.kind === "hole" ? half + this.rules.holeClearanceMm : obstacle.kind === "edge" ? half + this.rules.edgeClearanceMm : half;
			const margin = distance - required;
			if (margin < probe.margin) [probe.margin, probe.blocker] = [margin, id];
		}
		if (insideOwnCopper) probe.margin = Math.max(probe.margin, 0);
		return probe;
	}

	/** A through via centred at `p`: clear on every copper layer, of every hole, of the edge and of via keepouts. */
	viaMargin(p: Pt, mover: Mover): number {
		const [radius, drill] = [this.rules.viaDiameterMm / 2, this.rules.viaDrillMm / 2];
		let margin = Number.POSITIVE_INFINITY;
		const seen = new Set<number>();
		for (const layer of this.copper) {
			for (const id of this.near(layer, p)) {
				if (seen.has(id)) continue;
				seen.add(id);
				const obstacle = this.obstacles[id] as Obstacle;
				const distance = signedDistance(obstacle.shape, p);
				let required: number;
				if (obstacle.kind === "copper") {
					if (obstacle.net === mover.net) continue;
					required = Math.max(radius + this.clearance(mover, obstacle), drill + this.rules.holeClearanceMm);
				} else if (obstacle.kind === "hole") {
					required = Math.max(drill + this.rules.holeToHoleMm, obstacle.net === mover.net ? 0 : radius + this.rules.holeClearanceMm);
				} else if (obstacle.kind === "edge") required = radius + this.rules.edgeClearanceMm;
				else if (obstacle.noVias) required = radius;
				else continue;
				margin = Math.min(margin, distance - required);
			}
		}
		return margin;
	}
}

// ── searching ─────────────────────────────────────────────────────────

interface Sample {
	p: Pt;
	margin: number;
}

interface SearchResult {
	escaped: boolean;
	undecided: boolean;
	/** Free samples reached, as via candidates. */
	reached: Sample[];
	/** Obstacle id → how many blocked samples it bounded. */
	blockers: Map<number, number>;
}

/** A max-heap of grid samples by distance from the start. */
class Heap {
	private readonly items: { s: number; i: number; j: number }[] = [];
	get size(): number {
		return this.items.length;
	}
	push(item: { s: number; i: number; j: number }): void {
		const items = this.items;
		items.push(item);
		let index = items.length - 1;
		while (index > 0) {
			const parent = (index - 1) >> 1;
			if ((items[parent] as { s: number }).s >= item.s) break;
			items[index] = items[parent] as { s: number; i: number; j: number };
			index = parent;
		}
		items[index] = item;
	}
	pop(): { s: number; i: number; j: number } {
		const items = this.items;
		const top = items[0] as { s: number; i: number; j: number };
		const last = items.pop() as { s: number; i: number; j: number };
		if (items.length === 0) return top;
		let index = 0;
		for (;;) {
			const [left, right] = [2 * index + 1, 2 * index + 2];
			let largest = index;
			const value = (at: number): number => (at === index ? last.s : (items[at] as { s: number }).s);
			if (left < items.length && value(left) > value(largest)) largest = left;
			if (right < items.length && value(right) > value(largest)) largest = right;
			if (largest === index) break;
			items[index] = items[largest] as { s: number; i: number; j: number };
			index = largest;
		}
		items[index] = last;
		return top;
	}
}

const NEIGHBOURS: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/**
 * Walks out of `start` on `layer`, always growing the free sample farthest from it. Escaped: a free sample at least
 * `reach` from the start and outside the net's pads, or a sample whose track would touch routed copper of the net.
 */
function search(model: Model, layer: string, start: Shape, mover: Mover, reach: number): SearchResult {
	const half = mover.half;
	const deepest = -(half + GRID * Math.SQRT2);
	const visited = new Set<number>();
	const heap = new Heap();
	const result: SearchResult = { escaped: false, undecided: false, reached: [], blockers: new Map() };
	const key = (i: number, j: number): number => (i + 1_000_000) * 4_000_000 + (j + 1_000_000);

	/** Looks at one sample; true when the search is decided (escaped). */
	const visit = (i: number, j: number, s: number): boolean => {
		const p = { x: i * GRID, y: j * GRID };
		// Deep inside the start shape a track adds no copper; the start shape was cleared when it was placed.
		const probe = s <= -half ? { margin: 0, blocker: -1, inOwnPad: true, joinsRouting: false } : model.probeTrack(layer, p, mover);
		if (probe.joinsRouting) return true;
		if (probe.margin < -TOLERANCE) {
			if (probe.blocker >= 0) result.blockers.set(probe.blocker, (result.blockers.get(probe.blocker) ?? 0) + 1);
			return false;
		}
		if (s >= reach && !probe.inOwnPad) return true;
		result.reached.push({ p, margin: probe.margin });
		heap.push({ s, i, j });
		return false;
	};

	const box = shapeBox(start);
	for (let i = Math.floor((box.x1 - 2 * GRID) / GRID); i <= Math.ceil((box.x2 + 2 * GRID) / GRID); i++) {
		for (let j = Math.floor((box.y1 - 2 * GRID) / GRID); j <= Math.ceil((box.y2 + 2 * GRID) / GRID); j++) {
			const s = signedDistance(start, { x: i * GRID, y: j * GRID });
			if (s > GRID * Math.SQRT2 || s < deepest) continue;
			visited.add(key(i, j));
			if (visit(i, j, s)) return { ...result, escaped: true };
		}
	}
	while (heap.size > 0) {
		const { i, j } = heap.pop();
		for (const [di, dj] of NEIGHBOURS) {
			const [ni, nj] = [i + di, j + dj];
			const k = key(ni, nj);
			if (visited.has(k)) continue;
			visited.add(k);
			if (visited.size > MAX_SAMPLES) return { ...result, escaped: true, undecided: true };
			const s = signedDistance(start, { x: ni * GRID, y: nj * GRID });
			if (s < deepest) continue;
			if (visit(ni, nj, s)) return { ...result, escaped: true };
		}
	}
	return result;
}

/** The net's track as the rules size it: its class width and the board minimum. */
interface NetTrack {
	net: string;
	clearance: number;
	classWidth: number;
	minWidth: number;
}

/** Narrowest side of a pad or via: a track is necked to it where it leaves, as at any fine-pitch pin. */
const narrowSide = (shape: Shape): number => (shape.kind === "box" ? 2 * Math.min(shape.hx, shape.hy) : shape.kind === "capsule" ? 2 * shape.r : Number.POSITIVE_INFINITY);

/** The track that leaves `start`: the class width necked to the start's narrow side, never below the board minimum. */
function moverFrom(track: NetTrack, start: Shape): Mover {
	return { net: track.net, clearance: track.clearance, half: Math.max(track.minWidth, Math.min(track.classWidth, narrowSide(start))) / 2 };
}

/** Via sites to try: grid points inside the pad first (centre outwards), then reached samples with the most room. */
function viaCandidates(pad: PadGeometry, reached: readonly Sample[], rules: EscapeRules, mover: Mover): Pt[] {
	const inPad: Pt[] = [];
	if (pad.copper) {
		const box = shapeBox(pad.copper);
		for (let i = Math.ceil(box.x1 / GRID); i * GRID <= box.x2; i++) {
			for (let j = Math.ceil(box.y1 / GRID); j * GRID <= box.y2; j++) {
				const p = { x: i * GRID, y: j * GRID };
				if (signedDistance(pad.copper, p) <= 0) inPad.push(p);
			}
		}
		inPad.sort((a, b) => Math.hypot(a.x - pad.at.x, a.y - pad.at.y) - Math.hypot(b.x - pad.at.x, b.y - pad.at.y));
	}
	// A via needs this much more room than a track centre.
	const extra = rules.viaDiameterMm / 2 - mover.half - TOLERANCE;
	const roomy = reached.filter((sample) => sample.margin >= extra).sort((a, b) => b.margin - a.margin).map((sample) => sample.p);
	return [...inPad, ...roomy];
}

/**
 * A via position that clears everything exactly, at `site` or within its grid cell. Samples are a grid step apart, so
 * a site whose margin is short by less than the sampling tolerance is searched finely around; a via is only accepted
 * where it would pass DRC.
 */
function exactViaSite(model: Model, site: Pt, mover: Mover): Pt | undefined {
	const margin = model.viaMargin(site, mover);
	if (margin >= 0) return site;
	if (margin < -TOLERANCE) return undefined;
	const step = GRID / 8;
	for (let di = -4; di <= 4; di++) {
		for (let dj = -4; dj <= 4; dj++) {
			const p = { x: site.x + di * step, y: site.y + dj * step };
			if (model.viaMargin(p, mover) >= 0) return p;
		}
	}
	return undefined;
}

interface PadVerdict {
	escaped: boolean;
	undecided: boolean;
	blockers: Map<number, number>;
}

function analysePad(model: Model, pad: PadGeometry, track: NetTrack, reach: number): PadVerdict {
	const copper = pad.copper as Shape;
	const mover = moverFrom(track, copper);
	const blockers = new Map<number, number>();
	const reached: Sample[] = [];
	for (const layer of pad.layers) {
		const result = search(model, layer, copper, mover, reach);
		if (result.escaped) return { escaped: true, undecided: result.undecided, blockers };
		for (const [id, count] of result.blockers) blockers.set(id, (blockers.get(id) ?? 0) + count);
		reached.push(...result.reached);
	}
	const onward = model.copper.filter((name) => !pad.layers.includes(name));
	if (onward.length === 0) return { escaped: false, undecided: false, blockers };
	const tried: Pt[] = [];
	for (const candidate of viaCandidates(pad, reached, model.rules, mover)) {
		if (tried.length >= MAX_VIA_TRIALS) break;
		if (tried.some((point) => Math.hypot(point.x - candidate.x, point.y - candidate.y) < VIA_TRIAL_SPACING)) continue;
		const site = exactViaSite(model, candidate, mover);
		if (site === undefined) continue;
		tried.push(site);
		const via = disc(site, model.rules.viaDiameterMm / 2);
		for (const layer of onward) {
			const result = search(model, layer, via, moverFrom(track, via), reach);
			if (result.escaped) return { escaped: true, undecided: result.undecided, blockers };
		}
	}
	return { escaped: false, undecided: false, blockers };
}

// ── the board as obstacles ────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const fmt = (value: number): string => String(round6(Math.round(value * 1e4) / 1e4));
const at = (p: Pt): string => `(${fmt(p.x)}, ${fmt(p.y)})`;

async function escapeRules(project: ProjectPaths, deps: BoardDeps, thickness: number): Promise<EscapeRules> {
	const fab = deps.fab().kicad;
	const design = (await readProjectFile(project))?.board;
	const rules = isRecord(design) && isRecord(design.design_settings) && isRecord(design.design_settings.rules) ? design.design_settings.rules : {};
	const value = (key: string, fallback: number | undefined, last: number): number => {
		const own = rules[key];
		return Math.max(typeof own === "number" && own > 0 ? own : 0, fallback ?? 0) || last;
	};
	const drill = Math.max(value("min_through_hole_diameter", fab.minViaDrill, 0.3), minDrillForThickness(deps.fab(), thickness) ?? 0);
	const ring = value("min_via_annular_width", fab.minAnnularRing, 0.13);
	return {
		trackMm: value("min_track_width", fab.minTrackWidth, 0.2),
		viaDrillMm: round6(drill),
		viaDiameterMm: round6(Math.max(value("min_via_diameter", fab.minViaDiameter, 0.5), drill + 2 * ring)),
		minClearanceMm: value("min_clearance", fab.minClearance, 0.2),
		edgeClearanceMm: value("min_copper_edge_clearance", fab.copperToEdge, 0.3),
		holeClearanceMm: value("min_hole_clearance", fab.minHoleClearance, 0.25),
		holeToHoleMm: value("min_hole_to_hole", fab.minHoleToHole, 0.25),
		gridMm: GRID,
	};
}

/** Pads touched by tracks, vias or a fill of their own net: they have already escaped. */
function routedPads(board: Board, pads: readonly PadGeometry[], copper: readonly string[]): Set<PadGeometry> {
	const routed = new Set<PadGeometry>();
	const tracks = board.tracks();
	const vias = board.vias();
	const fills = board.items("zone").flatMap((zone) => zoneFills(zone).map((fill) => ({ ...fill, net: netOf(zone) })));
	const spans = (layers: [string, string], layer: string): boolean => {
		const [a, b, index] = [copper.indexOf(layers[0]), copper.indexOf(layers[1]), copper.indexOf(layer)];
		return index >= Math.min(a, b) && index <= Math.max(a, b);
	};
	for (const pad of pads) {
		const shape = pad.copper;
		if (!shape || pad.net === "") continue;
		const box = shapeBox(shape);
		const touchesTrack = tracks.some((track) => {
			if (track.net !== pad.net || !pad.layers.includes(track.layer)) return false;
			const grown = { x1: box.x1 - track.width, y1: box.y1 - track.width, x2: box.x2 + track.width, y2: box.y2 + track.width };
			if (segmentBoxDistance(track.from, track.to, grown) > 0) return false;
			const length = Math.hypot(track.to.x - track.from.x, track.to.y - track.from.y);
			const steps = Math.min(400, Math.max(1, Math.ceil(length / 0.05)));
			for (let k = 0; k <= steps; k++) {
				const point = { x: track.from.x + ((track.to.x - track.from.x) * k) / steps, y: track.from.y + ((track.to.y - track.from.y) * k) / steps };
				if (signedDistance(shape, point) <= track.width / 2) return true;
			}
			return false;
		});
		const touchesVia = vias.some((via) => via.net === pad.net && pad.layers.some((layer) => spans(via.layers, layer)) && signedDistance(shape, via.at) <= via.size / 2);
		const touchesFill = fills.some((fill) => fill.net === pad.net && pad.layers.includes(fill.layer) && (pointInPolygon(pad.at, fill.points) || fill.points.some((point, index) => segmentBoxDistance(point, fill.points[(index + 1) % fill.points.length] as Pt, box) === 0)));
		if (touchesTrack || touchesVia || touchesFill) routed.add(pad);
	}
	return routed;
}

interface Built {
	model: Model;
	pads: PadGeometry[];
	routed: Set<PadGeometry>;
	notes: string[];
}

function buildModel(board: Board, classes: NetClasses, rules: EscapeRules): Built {
	const clearanceOf = (net: string): number => classes.of(net).clearance;
	const copper = board.copperLayers();
	const maxClearance = Math.max(rules.minClearanceMm, ...classes.classes.map((entry) => entry.clearance));
	// The farthest any obstacle can matter: the widest track or a via, plus the largest clearance of any kind.
	const widest = Math.max(rules.viaDiameterMm, rules.trackMm, ...classes.classes.map((entry) => entry.trackWidth)) / 2;
	const reach = Math.max(widest + Math.max(maxClearance, rules.holeClearanceMm, rules.edgeClearanceMm), rules.viaDrillMm / 2 + rules.holeToHoleMm) + GRID;
	const model = new Model(copper, rules, reach);
	const notes: string[] = [];

	const pads = board.footprintNodes().flatMap((node) => readPadGeometry(node, footprintRef(node), copper));
	const routed = routedPads(board, pads, copper);
	const base = { isPad: false, routed: false, noTracks: false, noVias: false };
	for (const pad of pads) {
		const label = `${pad.ref} pad ${pad.number || "(unnumbered)"} (net ${pad.net === "" ? "none" : pad.net})`;
		if (pad.copper) {
			for (const layer of pad.layers) model.add({ ...base, kind: "copper", shape: pad.copper, layer, net: pad.net, clearance: clearanceOf(pad.net), label, ref: pad.ref, isPad: true, routed: routed.has(pad) });
		}
		if (pad.hole) model.add({ ...base, kind: "hole", shape: pad.hole, net: pad.net, clearance: clearanceOf(pad.net), label: pad.copper ? label : `hole of ${pad.ref}${pad.number ? ` pad ${pad.number}` : ""}`, ref: pad.ref });
	}
	for (const track of board.tracks()) {
		if (!copper.includes(track.layer)) continue;
		model.add({ ...base, kind: "copper", shape: { kind: "capsule", a: track.from, b: track.to, r: track.width / 2 }, layer: track.layer, net: track.net, clearance: clearanceOf(track.net), label: `track of net ${track.net || "none"} on ${track.layer} ${at(track.from)}–${at(track.to)}`, routed: true });
	}
	for (const via of board.vias()) {
		const [a, b] = [copper.indexOf(via.layers[0]), copper.indexOf(via.layers[1])];
		const label = `via of net ${via.net || "none"} at ${at(via.at)}`;
		for (const layer of copper.slice(Math.min(a, b), Math.max(a, b) + 1)) model.add({ ...base, kind: "copper", shape: disc(via.at, via.size / 2), layer, net: via.net, clearance: clearanceOf(via.net), label, routed: true });
		model.add({ ...base, kind: "hole", shape: disc(via.at, via.drill / 2), net: via.net, clearance: clearanceOf(via.net), label });
	}
	for (const zone of board.items("zone")) {
		const rule = keepoutRules(zone);
		if (!rule.tracks && !rule.vias) continue;
		const info = board.zones().find((entry) => entry.uuid === stringValue(child(zone, "uuid")));
		if (!info || info.outline.length < 3) continue;
		for (const layer of info.layers.flatMap((name) => (name === "*.Cu" ? copper : name === "F&B.Cu" ? ["F.Cu", "B.Cu"] : [name])).filter((name) => copper.includes(name))) {
			model.add({ ...base, kind: "keepout", shape: polygonShape(info.outline), layer, net: "", clearance: 0, label: `keepout "${info.name ?? info.uuid}"`, noTracks: rule.tracks, noVias: rule.vias });
		}
	}
	const outline = board.outline();
	if (!outline.closed || outline.loops.length === 0) notes.push("The board has no closed outline, so clearance to the board edge was not checked.");
	else {
		for (const loop of outline.loops) {
			loop.forEach((point, index) => {
				const next = loop[(index + 1) % loop.length] as Pt;
				model.add({ ...base, kind: "edge", shape: { kind: "capsule", a: point, b: next, r: 0 }, net: "", clearance: 0, label: "board edge" });
			});
		}
	}
	return { model, pads, routed, notes };
}

/**
 * Footprints not on the board: none of their copper pads has its centre inside the outline (parked parts). A
 * connector that overhangs the edge on purpose still has its pads inside and is checked.
 */
function offBoardRefs(board: Board, pads: readonly PadGeometry[]): string[] {
	const [outer, ...cutouts] = board.outline().loops;
	if (!board.outline().closed || !outer) return [];
	const onBoard = (p: Pt): boolean => pointInPolygon(p, outer) && !cutouts.some((cutout) => pointInPolygon(p, cutout));
	const refs = new Set(pads.filter((pad) => pad.copper).map((pad) => pad.ref));
	for (const pad of pads) if (pad.copper && onBoard(pad.at)) refs.delete(pad.ref);
	return [...refs];
}

/** Distance between neighbouring pads of one footprint: the smallest centre spacing to another copper pad. */
function pitchOf(pad: PadGeometry, own: readonly PadGeometry[]): number | undefined {
	let best: number | undefined;
	for (const other of own) {
		if (other === pad || !other.copper) continue;
		const distance = Math.hypot(other.at.x - pad.at.x, other.at.y - pad.at.y);
		if (distance > 1e-6 && (best === undefined || distance < best)) best = distance;
	}
	return best;
}

function readWaivers(project: ProjectPaths): Waiver[] {
	const file = join(project.root, ESCAPE_WAIVERS_FILE);
	if (!existsSync(file)) return [];
	let data: unknown;
	try {
		data = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		throw new Error(`${ESCAPE_WAIVERS_FILE} is not valid JSON (${error instanceof Error ? error.message : String(error)}); it must be an array of { "key", "reason" }.`);
	}
	if (!Array.isArray(data)) throw new Error(`${ESCAPE_WAIVERS_FILE} must be an array of { "key", "reason" }.`);
	return data.map((entry: unknown, index) => {
		const waiver = entry as Partial<Waiver> | null;
		if (typeof waiver?.key !== "string" || typeof waiver.reason !== "string" || waiver.reason.trim() === "") throw new Error(`${ESCAPE_WAIVERS_FILE} entry ${index} needs a "key" and a non-empty "reason".`);
		return { key: waiver.key, reason: waiver.reason };
	});
}

/** The obstacle to name: the nearest of those hemming the pad in that belongs to another footprint, else the nearest. */
function nameBlocker(model: Model, pad: PadGeometry, blockers: Map<number, number>): { obstacle: Obstacle; gap: number } | undefined {
	const candidates = [...blockers.keys()].map((id) => model.obstacles[id] as Obstacle).map((obstacle) => ({ obstacle, gap: obstacle.kind === "keepout" ? 0 : gapBetween(pad.copper as Shape, obstacle.shape) }));
	const foreign = candidates.filter((entry) => entry.obstacle.ref !== pad.ref);
	return (foreign.length > 0 ? foreign : candidates).sort((a, b) => a.gap - b.gap)[0];
}

interface Sizes {
	trackMm: number;
	clearanceMm: number;
	reachMm: number;
}

function describeFinding(pad: PadGeometry, rules: EscapeRules, sizes: Sizes, blocker: EscapeFinding["blocker"], copper: readonly string[]): string {
	const where = pad.layers.length === 1 ? `on ${pad.layers[0]}` : pad.layers.length === copper.length ? "on any copper layer" : `on ${pad.layers.join(", ")}`;
	const nearest = blocker ? `; nearest obstacle ${blocker.label}, ${fmt(blocker.gapMm)} mm` : "";
	return `${pad.ref} pad ${pad.number} (net ${pad.net}): no escape ${where} and no via site within ${fmt(sizes.reachMm)} mm${nearest}. Checked with a ${fmt(sizes.trackMm)} mm track at ${fmt(sizes.clearanceMm)} mm clearance and a ${fmt(rules.viaDiameterMm)}/${fmt(rules.viaDrillMm)} mm via. Give the pad a way out: move or turn the parts that hem it in, or take the signal to another pin.`;
}

/**
 * Finds the pads that cannot be routed out: every pad with a net that has another pad (or a zone), that is not yet
 * joined to copper of its net, on a footprint inside the board outline.
 */
export async function escapeReport(project: ProjectPaths, deps: BoardDeps, options: EscapeOptions = {}): Promise<EscapeReport> {
	const started = Date.now();
	const board = await Board.load(project.kicadBoard);
	const rules = await escapeRules(project, deps, board.thickness());
	const classes = await loadNetClasses(project);
	const { model, pads, routed, notes } = buildModel(board, classes, rules);
	const copper = board.copperLayers();

	const padCount = new Map<string, number>();
	for (const pad of pads) if (pad.copper && pad.net !== "") padCount.set(pad.net, (padCount.get(pad.net) ?? 0) + 1);
	const zoneNets = new Set(board.zones().filter((zone) => !zone.keepout).map((zone) => zone.net));
	const offBoard = offBoardRefs(board, pads);
	const wanted = options.refs === undefined ? undefined : new Set(options.refs);
	const unknown = options.refs?.filter((ref) => !board.footprintNode(ref)) ?? [];
	if (unknown.length > 0) throw new Error(`Not on the board: ${unknown.join(", ")}`);

	const byRef = new Map<string, PadGeometry[]>();
	for (const pad of pads) byRef.set(pad.ref, [...(byRef.get(pad.ref) ?? []), pad]);
	const findings: EscapeFinding[] = [];
	const undecided: string[] = [];
	let checkedPads = 0;
	for (const pad of pads) {
		if (!pad.copper || pad.net === "" || routed.has(pad)) continue;
		if ((padCount.get(pad.net) ?? 0) < 2 && !zoneNets.has(pad.net)) continue;
		if (offBoard.includes(pad.ref) || (wanted !== undefined && !wanted.has(pad.ref))) continue;
		checkedPads += 1;
		const pitch = pitchOf(pad, byRef.get(pad.ref) ?? []);
		const reach = Math.min(MAX_REACH, Math.max(MIN_REACH, pitch === undefined ? MIN_REACH : 2 * pitch));
		const netClass = classes.of(pad.net);
		const track: NetTrack = { net: pad.net, clearance: netClass.clearance, classWidth: netClass.trackWidth, minWidth: rules.trackMm };
		const verdict = analysePad(model, pad, track, reach);
		if (verdict.undecided) undecided.push(`${pad.ref}.${pad.number}`);
		if (verdict.escaped) continue;
		const nearest = nameBlocker(model, pad, verdict.blockers);
		const blocker = nearest ? { label: nearest.obstacle.label, gapMm: Math.round(nearest.gap * 1000) / 1000 } : undefined;
		const sizes: Sizes = {
			trackMm: 2 * moverFrom(track, pad.copper).half,
			clearanceMm: Math.max(rules.minClearanceMm, netClass.clearance, nearest?.obstacle.kind === "copper" ? nearest.obstacle.clearance : 0),
			reachMm: reach,
		};
		const finding: EscapeFinding = {
			code: ESCAPE_CODE,
			ref: pad.ref,
			pad: pad.number,
			net: pad.net,
			layers: pad.layers,
			at: pad.at,
			uuid: pad.uuid,
			box: shapeBox(pad.copper),
			reachMm: reach,
			key: `${ESCAPE_CODE}:${pad.ref}.${pad.number}`,
			message: describeFinding(pad, rules, sizes, blocker, copper),
		};
		if (blocker) finding.blocker = blocker;
		findings.push(finding);
	}

	let waivers: Waiver[] = [];
	let waiverError: string | undefined;
	try {
		waivers = readWaivers(project);
	} catch (error) {
		waiverError = error instanceof Error ? error.message : String(error);
	}
	const used = new Set<string>();
	for (const finding of findings) {
		const waiver = waivers.find((entry) => entry.key === finding.key);
		if (!waiver) continue;
		[finding.waived, finding.reason] = [true, waiver.reason];
		used.add(waiver.key);
	}
	// A waiver for a pad outside the `refs` filter matched nothing because that pad was not looked at.
	const looked = (key: string): boolean => wanted === undefined || wanted.has(key.slice(ESCAPE_CODE.length + 1).replace(/\.[^.]*$/, ""));
	const report: EscapeReport = {
		findings,
		staleWaivers: waivers.filter((entry) => !used.has(entry.key) && looked(entry.key)).map((entry) => entry.key),
		checkedPads,
		offBoard,
		undecided,
		notes,
		rules,
		durationMs: Date.now() - started,
	};
	if (waiverError !== undefined) report.waiverError = waiverError;
	return report;
}

