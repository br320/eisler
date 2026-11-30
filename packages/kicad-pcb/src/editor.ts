import { readFile } from "node:fs/promises";
import type { ProjectPaths } from "@eisler/contracts";
import { child, children, deterministicUuid, isList, list, numberValue, serialize, stringValue, sym } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import { fabRuleFor, minDrillForThickness } from "@eisler/knowledge";
import { toProjectRelative, writeFileAtomic } from "@eisler/store";
import { Board, EDGE_LAYER, footprintExtent, footprintPose, netOf, OUTLINE_TAGS, propertyNode, readFootprintNode, uuidOf, xy } from "./board.js";
import { cloneNode, setLocked, setPosition, setRotation, setSide } from "./footprint.js";
import { boxContainsPoint, boxCorners, boxesOverlap, dist, normalizeAngle, pointInPolygon, pt, rotate, round6 } from "./geom.js";
import { loadNetClasses } from "./netclass.js";
import type { NetClasses } from "./netclass.js";
import { outlineNodes } from "./outline.js";
import { buildRuleFiles, readProjectFile, ruleCanary, rulesFile } from "./rules.js";
import { naturalCompare, syncBoard } from "./sync.js";
import { applyBoardHeader } from "./template.js";
import type { BoardDeps, BoardEditor, BoardFootprint, BoardOutline, BoardPad, Box, Changed, KeepoutInput, Placement, Pt, RouteInput, RouteOutcome, ViaInput, ViaOutcome, ZoneInput } from "./types.js";

/** A keyed route owns the uuids of its first this-many segments; a longer polyline is refused. */
const MAX_ROUTE_SEGMENTS = 256;
/** Most routes or vias in one batch call. */
export const MAX_BATCH = 100;

function assertBatch(inputs: unknown, name: string): void {
	if (!Array.isArray(inputs) || inputs.length === 0) throw new Error(`${name} needs at least one entry`);
	if (inputs.length > MAX_BATCH) throw new Error(`${name} may hold at most ${MAX_BATCH} entries per call; split the batch`);
}
const ZONE_HATCH = 0.5;
const ZONE_THERMAL = 0.5;
const KEEPOUT_RULES = ["tracks", "vias", "pads", "copperpour", "footprints"] as const;

const fmt = (point: Pt): string => `(${round6(point.x)}, ${round6(point.y)})`;
const isPadRef = (point: Pt | string): point is string => typeof point === "string";

function assertPoint(point: Pt, name: string): Pt {
	if (typeof point !== "object" || point === null || !Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error(`${name} must be a point { x, y } in millimetres`);
	return pt(point.x, point.y);
}

async function readText(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

/** True when the box lies inside the outline's largest loop and touches no cutout. */
export function insideOutline(outline: BoardOutline, box: Box): boolean | undefined {
	const [outer, ...holes] = outline.loops;
	if (!outline.closed || !outer) return undefined;
	const corners = boxCorners(box);
	if (!corners.every((corner) => pointInPolygon(corner, outer))) return false;
	return !holes.some((hole) => hole.some((point) => boxContainsPoint(box, point)) || corners.some((corner) => pointInPolygon(corner, hole)));
}

function padsOf(board: Board, ref: string, number: string): { footprint: BoardFootprint; pads: BoardPad[] } {
	const node = board.footprintNode(ref);
	if (!node) throw new Error(`No footprint ${ref} on the board`);
	const footprint = readFootprintNode(node);
	const pads = footprint.pads.filter((pad) => pad.number === number);
	if (pads.length === 0) throw new Error(`${ref} has no pad "${number}" (pads: ${[...new Set(footprint.pads.map((pad) => pad.number).filter(Boolean))].join(", ")})`);
	return { footprint, pads };
}

const padOnLayer = (pad: BoardPad, layer: string): boolean => pad.layers.includes(layer) || pad.layers.includes("*.Cu");

/** `"U3.7"` → the pad centre, checked against the net and the layer being routed. */
function resolvePad(board: Board, reference: string, net: string, layer: string, near: Pt | undefined): Pt {
	const dot = reference.lastIndexOf(".");
	if (dot <= 0 || dot === reference.length - 1) throw new Error(`"${reference}" is not a pad reference; write <ref>.<pad>, e.g. U3.7`);
	const { pads } = padsOf(board, reference.slice(0, dot), reference.slice(dot + 1));
	const wrongNet = pads.find((pad) => pad.net !== net);
	if (wrongNet) throw new Error(`Pad ${reference} is on net "${wrongNet.net || "(none)"}", not "${net}"; a track of net "${net}" must not end there`);
	const reachable = pads.filter((pad) => padOnLayer(pad, layer));
	if (reachable.length === 0) throw new Error(`Pad ${reference} has no copper on ${layer} (it is on ${(pads[0] as BoardPad).layers.filter((name) => name.endsWith(".Cu")).join(", ")}); route to it on its own layer and change layer with a via`);
	const nearest = near === undefined ? reachable[0] : [...reachable].sort((a, b) => dist(a.at, near) - dist(b.at, near))[0];
	return (nearest as BoardPad).at;
}

function assertCopperLayer(board: Board, layer: string): void {
	const copper = board.copperLayers();
	if (!copper.includes(layer)) throw new Error(`"${layer}" is not a copper layer of this board (${copper.join(", ")})`);
}
function assertNet(board: Board, net: string): void {
	if (typeof net !== "string" || net === "") throw new Error("net must be a net name");
	if (!board.nets().includes(net)) throw new Error(`Net "${net}" is not on the board: no pad, track or zone carries it. Use pcb_describe to list the nets (names are case-sensitive)`);
}

const polygonNode = (points: Pt[]): List => list("polygon", list("pts", ...points.map((point) => list("xy", point.x, point.y))));
const layerNodes = (layers: string[]): List => (layers.length === 1 ? list("layer", layers[0] as string) : list("layers", ...layers));

/** A zone as it would be without its fill, so an unchanged definition can be told from a changed one. */
function unfilledZone(zone: List): string {
	const copy = cloneNode(zone);
	copy.children = copy.children.filter((entry) => !(isList(entry) && entry.tag === "filled_polygon"));
	const fill = child(copy, "fill");
	if (fill) fill.children = fill.children.filter((entry) => isList(entry));
	return serialize(copy, { style: "compact" });
}

function zonePoints(board: Board, outline: Pt[] | "board"): Pt[] {
	if (outline === "board") {
		const bbox = board.outline().bbox;
		if (!bbox) throw new Error('outline "board" needs a closed board outline; set one with pcb_set_outline or give the zone corner points');
		// KiCad clips a fill to the board edge (with the edge clearance), so the bounding box is enough.
		return boxCorners(bbox);
	}
	if (!Array.isArray(outline) || outline.length < 3) throw new Error('outline needs at least 3 points, or "board"');
	return outline.map((point, index) => assertPoint(point, `outline[${index}]`));
}

export function createBoardEditor(project: ProjectPaths, deps: BoardDeps): BoardEditor {
	const boardPath = project.kicadBoard;
	const relative = (path: string): string => toProjectRelative(project, path);
	const boardChanged = (changed: boolean, warnings: string[] = []): Changed => ({ changed, files: changed ? [relative(boardPath)] : [], warnings });
	const keyed = (kind: string, ...parts: string[]): string => deterministicUuid(`eisler.pcb.${kind}`, project.slug, ...parts);

	/** Load, edit, save: the board can change under us (KiCad refills zones), so every call reads it fresh. */
	async function edit<T>(change: (board: Board) => T | Promise<T>): Promise<{ result: T; changed: boolean }> {
		const board = await Board.load(boardPath);
		const result = await change(board);
		return { result, changed: await board.save() };
	}

	async function writeIfChanged(path: string, text: string): Promise<boolean> {
		if ((await readText(path)) === text) return false;
		await writeFileAtomic(path, text);
		return true;
	}

	function upsertZone(board: Board, zone: List): boolean {
		const existing = board.findByUuid(uuidOf(zone));
		if (existing && unfilledZone(existing) === unfilledZone(zone)) return false;
		board.upsert(zone);
		return existing !== undefined && child(existing, "filled_polygon") !== undefined;
	}

	/** Upserts nodes; true when any differs from what the board holds under its uuid. */
	function upsertAll(board: Board, nodes: List[]): boolean {
		let changed = false;
		for (const node of nodes) {
			const existing = board.findByUuid(uuidOf(node));
			if (!existing || serialize(existing, { style: "compact" }) !== serialize(node, { style: "compact" })) changed = true;
			board.upsert(node);
		}
		return changed;
	}

	/** Draws one route into a loaded board. Everything is checked before the board is touched, so a refusal leaves it as it was. */
	function drawRoute(board: Board, classes: NetClasses, input: RouteInput): { uuids: string[]; warnings: string[]; lengthMm: number; changed: boolean } {
		if (typeof input !== "object" || input === null) throw new Error("A route is an object { net, layer, points, widthMm?, key? }");
		assertNet(board, input.net);
		assertCopperLayer(board, input.layer);
		if (!Array.isArray(input.points) || input.points.length < 2) throw new Error("points needs at least two entries (pad references or { x, y })");
		const width = input.widthMm ?? classes.of(input.net).trackWidth;
		const minimum = deps.fab().kicad.minTrackWidth;
		if (!(Number.isFinite(width) && width > 0)) throw new Error(`widthMm must be a positive number, got ${String(input.widthMm)}`);
		if (minimum !== undefined && width < minimum - 1e-9) throw new Error(`Track width ${width} mm is below the fab minimum ${minimum} mm (fab rule ${fabRuleFor(deps.fab(), "minTrackWidth")?.id ?? "minTrackWidth"})`);
		const fixed = input.points.map((point, index) => (isPadRef(point) ? undefined : assertPoint(point, `points[${index}]`)));
		const points = input.points.map((point, index) => (isPadRef(point) ? resolvePad(board, point, input.net, input.layer, fixed[index - 1] ?? fixed[index + 1]) : (fixed[index] as Pt)));
		const pairs = points.slice(1).map((point, index) => [points[index] as Pt, point] as const).filter(([a, b]) => a.x !== b.x || a.y !== b.y);
		if (pairs.length === 0) throw new Error("Every point of the route is the same place; nothing to draw");
		if (pairs.length > MAX_ROUTE_SEGMENTS) throw new Error(`A route may have at most ${MAX_ROUTE_SEGMENTS} segments; split it`);
		const warnings: string[] = [];
		const odd = pairs.filter(([a, b]) => !isOctilinear(a, b));
		if (odd.length > 0) warnings.push(`${odd.length} segment(s) are not at a multiple of 45° (first: ${fmt((odd[0] as readonly [Pt, Pt])[0])} → ${fmt((odd[0] as readonly [Pt, Pt])[1])})`);
		let removed = 0;
		if (input.key !== undefined) {
			const owned = new Set(Array.from({ length: MAX_ROUTE_SEGMENTS }, (_, index) => keyed("route", input.key as string, String(index))));
			const kept = new Set(pairs.map((_, index) => keyed("route", input.key as string, String(index))));
			removed = board.removeWhere((node) => node.tag === "segment" && owned.has(uuidOf(node)) && !kept.has(uuidOf(node)));
		}
		const uuids = pairs.map(([a, b], index) => (input.key === undefined ? keyed("segment", input.net, input.layer, String(width), fmt(a), fmt(b)) : keyed("route", input.key, String(index))));
		const nodes = pairs.map(([a, b], index) => list("segment", list("start", a.x, a.y), list("end", b.x, b.y), list("width", width), list("layer", input.layer), list("net", input.net), list("uuid", uuids[index] as string)));
		const changed = upsertAll(board, nodes) || removed > 0;
		return { uuids, warnings, lengthMm: Math.round(pairs.reduce((sum, [a, b]) => sum + dist(a, b), 0) * 1000) / 1000, changed };
	}

	/** Places one via into a loaded board, refusing sizes below the fab minimums before touching it. */
	function placeVia(board: Board, classes: NetClasses, input: ViaInput): { uuid: string; warnings: string[]; changed: boolean } {
		if (typeof input !== "object" || input === null) throw new Error("A via is an object { net, at, sizeMm?, drillMm?, layers?, key? }");
		const fab = deps.fab();
		assertNet(board, input.net);
		const at = assertPoint(input.at, "at");
		const netClass = classes.of(input.net);
		const [size, drill] = [input.sizeMm ?? netClass.viaDiameter, input.drillMm ?? netClass.viaDrill];
		const layers = input.layers ?? ["F.Cu", "B.Cu"];
		if (!Array.isArray(layers) || layers.length !== 2) throw new Error('layers must name the two copper layers the via joins, e.g. ["F.Cu", "B.Cu"]');
		layers.forEach((layer) => assertCopperLayer(board, layer));
		const copper = board.copperLayers();
		const [top, bottom] = [...layers].sort((a, b) => copper.indexOf(a) - copper.indexOf(b)) as [string, string];
		if (top === bottom) throw new Error("A via needs two different copper layers");
		const problems: string[] = [];
		const below = (what: string, value: number, limit: number | undefined, rule: string): void => {
			if (limit !== undefined && value < limit - 1e-9) problems.push(`${what} ${round6(value)} mm is below the fab minimum ${limit} mm (${rule})`);
		};
		below("via drill", drill, fab.kicad.minViaDrill, `fab rule ${fabRuleFor(fab, "minViaDrill")?.id ?? "minViaDrill"}`);
		below("via drill", drill, minDrillForThickness(fab, board.thickness()), `fab rule hole.aspect-ratio on a ${board.thickness()} mm board`);
		below("via diameter", size, fab.kicad.minViaDiameter, `fab rule ${fabRuleFor(fab, "minViaDiameter")?.id ?? "minViaDiameter"}`);
		below("via annular ring", (size - drill) / 2, fab.kicad.minAnnularRing, `fab rule ${fabRuleFor(fab, "minAnnularRing")?.id ?? "minAnnularRing"}`);
		if (problems.length > 0) throw new Error(`Via refused: ${problems.join("; ")}`);
		const outer = (layer: string): boolean => layer === "F.Cu" || layer === "B.Cu";
		const type = outer(top) && outer(bottom) ? undefined : outer(top) || outer(bottom) ? "blind" : "buried";
		const warnings = type === undefined ? [] : [`This is a ${type} via (${top}–${bottom}); the fab profile's standard service covers through vias only, so confirm it with the fab`];
		const uuid = input.key === undefined ? keyed("via", input.net, fmt(at), top, bottom) : keyed("via-key", input.key);
		const changed = upsertAll(board, [list("via", type === undefined ? undefined : sym(type), list("at", at.x, at.y), list("size", size), list("drill", drill), list("layers", top, bottom), list("net", input.net), list("uuid", uuid))]);
		return { uuid, warnings, changed };
	}

	return {
		async createBoard(input) {
			if (![2, 4, 6].includes(input.copperLayers)) throw new Error(`copperLayers must be 2, 4 or 6, got ${String(input.copperLayers)}`);
			if (!(Number.isFinite(input.thicknessMm) && input.thicknessMm >= 0.2 && input.thicknessMm <= 6)) throw new Error(`thicknessMm must be between 0.2 and 6, got ${String(input.thicknessMm)}`);
			const existingText = await readText(boardPath);
			const existing = existingText === undefined ? undefined : new Board(boardPath, existingText);
			const warnings: string[] = [];
			if (existing) {
				const kept = new Set(["F.Cu", "B.Cu", ...Array.from({ length: input.copperLayers - 2 }, (_, i) => `In${i + 1}.Cu`)]);
				const gone = (layers: readonly string[]): boolean => layers.some((layer) => layer.endsWith(".Cu") && !kept.has(layer));
				const stranded = [
					`${existing.tracks().filter((track) => gone([track.layer])).length} track(s)`,
					`${existing.vias().filter((via) => gone(via.layers)).length} via(s)`,
					`${existing.zones().filter((zone) => gone(zone.layers)).length} zone(s) or keepout(s)`,
				].filter((count) => !count.startsWith("0 "));
				if (stranded.length > 0) throw new Error(`${stranded.join(", ")} use inner layers a ${input.copperLayers}-layer board does not have; remove them first (pcb_remove with layer) or redefine the zones on the remaining layers`);
			}
			const text = serialize(applyBoardHeader(existing?.root, input, deps.fab()));
			const changed = text !== existingText;
			if (changed) await writeFileAtomic(boardPath, text);
			if (deps.fab().stackups.length === 0) warnings.push("The fab profile lists no standard stackups; state this stackup on the fabrication drawing and confirm it with the fab.");
			return boardChanged(changed, warnings);
		},

		async setOutline(input) {
			const nodes = outlineNodes(project.slug, input);
			const { changed } = await edit((board) => {
				const isEdge = (node: List): boolean => (OUTLINE_TAGS as readonly string[]).includes(node.tag) && stringValue(child(node, "layer")) === EDGE_LAYER;
				const first = board.root.children.findIndex((entry) => isList(entry) && isEdge(entry));
				const firstDrawing = board.root.children.findIndex((entry) => isList(entry) && /^(gr_|dimension$|segment$|via$|arc$|zone$|group$|embedded_)/.test(entry.tag));
				// The new outline takes the place of the old one; a first outline goes ahead of every other drawing.
				const position = first >= 0 ? first : firstDrawing >= 0 ? firstDrawing : board.root.children.length;
				board.removeWhere(isEdge);
				board.root.children.splice(position, 0, ...sortLikeKicad(nodes));
			});
			return boardChanged(changed);
		},

		async setRules(input) {
			const fab = deps.fab();
			const boardText = await readText(boardPath);
			const warnings: string[] = [];
			if (boardText === undefined) warnings.push("No board yet: the via drill was checked against a 1.6 mm board thickness. Run pcb_set_rules again after pcb_create_board if the board is thicker.");
			const thickness = boardText === undefined ? 1.6 : new Board(boardPath, boardText).thickness();
			const files = buildRuleFiles(await readProjectFile(project), project.slug, input, fab, thickness);
			const ignored = await ruleCanary(project, deps, files);
			if (ignored.length > 0) throw new Error(`Rules not written: ${ignored.join("; ")}`);
			const written: string[] = [];
			if (await writeIfChanged(project.kicadProject, files.projectText)) written.push(relative(project.kicadProject));
			if (await writeIfChanged(rulesFile(project), files.rulesText)) written.push(relative(rulesFile(project)));
			return { changed: written.length > 0, files: written, warnings };
		},

		async syncFromSchematic(input = {}) {
			const netlist = await deps.kicad.netlist(project.kicadSchematic);
			const parkAt = input.parkAt === undefined ? undefined : assertPoint(input.parkAt, "parkAt");
			const { result, changed } = await edit((board) => syncBoard(board, project, netlist, parkAt));
			return { ...boardChanged(changed, result.warnings), added: result.added, removed: result.removed, netChanges: result.netChanges };
		},

		async place(input) {
			if (!Array.isArray(input) || input.length === 0) throw new Error("place needs at least one { ref, at }");
			const { result, changed } = await edit((board) => {
				const unknown = input.filter((item) => !board.footprintNode(item.ref)).map((item) => item.ref);
				if (unknown.length > 0) throw new Error(`Not on the board: ${unknown.join(", ")}. Footprints on the board: ${board.footprints().map((footprint) => footprint.ref).sort(naturalCompare).join(", ") || "none (run pcb_sync_from_schematic)"}`);
				const warnings: string[] = [];
				for (const item of input) {
					const node = board.footprintNode(item.ref) as List;
					const at = assertPoint(item.at, `${item.ref}: at`);
					if (item.side !== undefined && item.side !== "front" && item.side !== "back") throw new Error(`${item.ref}: side must be "front" or "back"`);
					if (item.rotation !== undefined && !Number.isFinite(item.rotation)) throw new Error(`${item.ref}: rotation must be a number of degrees`);
					const before = readFootprintNode(node);
					const moves = before.at.x !== at.x || before.at.y !== at.y || (item.rotation !== undefined && normalizeAngle(item.rotation) !== normalizeAngle(before.rotation)) || (item.side !== undefined && item.side !== before.side);
					if (before.locked && moves && item.lock === undefined) throw new Error(`${item.ref} is locked at ${fmt(before.at)}. Pass lock: false to release it (or lock: true to move it and keep it locked) in the same call`);
					if (item.side !== undefined) setSide(node, item.side);
					if (item.rotation !== undefined) setRotation(node, item.rotation);
					setPosition(node, at);
					if (item.lock !== undefined) setLocked(node, item.lock);
				}
				const outline = board.outline();
				const all = board.footprints();
				const placements: Placement[] = input.map((item) => {
					const footprint = all.find((candidate) => candidate.ref === item.ref) as BoardFootprint;
					const extent = footprintExtent(footprint);
					const inside = insideOutline(outline, extent);
					const overlaps = all.filter((other) => other.ref !== footprint.ref && other.side === footprint.side && other.courtyard && footprint.courtyard && boxesOverlap(other.courtyard, footprint.courtyard)).map((other) => other.ref);
					if (inside === false) warnings.push(`${item.ref} is not entirely inside the board outline`);
					if (overlaps.length > 0) warnings.push(`${item.ref} courtyard overlaps ${overlaps.sort(naturalCompare).join(", ")}`);
					const placement: Placement = { ref: footprint.ref, at: footprint.at, rotation: footprint.rotation, side: footprint.side };
					if (footprint.courtyard) placement.courtyard = footprint.courtyard;
					if (inside !== undefined) placement.insideOutline = inside;
					return placement;
				});
				return { placements, warnings: [...new Set(warnings)] };
			});
			return { ...boardChanged(changed, result.warnings), placements: result.placements };
		},

		async route(input: RouteInput) {
			const classes = await loadNetClasses(project);
			const { result, changed } = await edit((board) => drawRoute(board, classes, input));
			return { ...boardChanged(changed, result.warnings), segments: result.uuids.length, uuids: result.uuids, lengthMm: result.lengthMm };
		},

		async routeMany(inputs: RouteInput[]) {
			assertBatch(inputs, "routes");
			const classes = await loadNetClasses(project);
			const { result, changed } = await edit((board) =>
				inputs.map((input): RouteOutcome => {
					const identity = { net: String(input?.net), layer: String(input?.layer), ...(input?.key === undefined ? {} : { key: input.key }) };
					try {
						const drawn = drawRoute(board, classes, input);
						return { ...identity, ok: true, segments: drawn.uuids.length, uuids: drawn.uuids, lengthMm: drawn.lengthMm, changed: drawn.changed, warnings: drawn.warnings };
					} catch (error) {
						return { ...identity, ok: false, error: error instanceof Error ? error.message : String(error) };
					}
				}),
			);
			return { ...boardChanged(changed, result.flatMap((outcome) => (outcome.ok ? outcome.warnings : []))), routes: result };
		},

		async via(input: ViaInput) {
			const classes = await loadNetClasses(project);
			const { result, changed } = await edit((board) => placeVia(board, classes, input));
			return { ...boardChanged(changed, result.warnings), uuid: result.uuid };
		},

		async viaMany(inputs: ViaInput[]) {
			assertBatch(inputs, "vias");
			const classes = await loadNetClasses(project);
			const { result, changed } = await edit((board) =>
				inputs.map((input): ViaOutcome => {
					const identity = { net: String(input?.net), at: input?.at, ...(input?.key === undefined ? {} : { key: input.key }) };
					try {
						const placed = placeVia(board, classes, input);
						return { ...identity, ok: true, uuid: placed.uuid, changed: placed.changed, warnings: placed.warnings };
					} catch (error) {
						return { ...identity, ok: false, error: error instanceof Error ? error.message : String(error) };
					}
				}),
			);
			return { ...boardChanged(changed, result.flatMap((outcome) => (outcome.ok ? outcome.warnings : []))), vias: result };
		},

		async zone(input: ZoneInput) {
			const classes = await loadNetClasses(project);
			const { result, changed } = await edit((board) => {
				assertNet(board, input.net);
				if (typeof input.name !== "string" || input.name === "") throw new Error("A zone needs a name; it identifies the zone when the call is repeated");
				if (!Array.isArray(input.layers) || input.layers.length === 0) throw new Error("layers needs at least one copper layer");
				input.layers.forEach((layer) => assertCopperLayer(board, layer));
				const copper = board.copperLayers();
				const layers = [...new Set(input.layers)].sort((a, b) => copper.indexOf(a) - copper.indexOf(b));
				const minThickness = input.minThicknessMm ?? 0.25;
				const minimum = deps.fab().kicad.minTrackWidth;
				if (minimum !== undefined && minThickness < minimum - 1e-9) throw new Error(`minThicknessMm ${minThickness} is below the fab minimum track width ${minimum} mm (fab rule ${fabRuleFor(deps.fab(), "minTrackWidth")?.id ?? "minTrackWidth"})`);
				const clearance = input.clearanceMm ?? classes.of(input.net).clearance;
				const uuid = keyed("zone", input.name);
				const zone = list(
					"zone",
					list("net", input.net),
					layerNodes(layers),
					list("uuid", uuid),
					list("name", input.name),
					list("hatch", sym("edge"), ZONE_HATCH),
					(input.priority ?? 0) > 0 ? list("priority", input.priority as number) : undefined,
					list("connect_pads", input.thermalRelief === false ? sym("yes") : undefined, list("clearance", clearance)),
					list("min_thickness", minThickness),
					list("fill", list("thermal_gap", ZONE_THERMAL), list("thermal_bridge_width", Math.max(ZONE_THERMAL, minThickness)), list("island_removal_mode", 0)),
					polygonNode(zonePoints(board, input.outline)),
				);
				const lostFill = upsertZone(board, zone);
				return { uuid, warnings: lostFill ? ["The zone changed, so its old fill was dropped; run pcb_fill_zones"] : [] };
			});
			return { ...boardChanged(changed, changed && result.warnings.length === 0 ? ["Zones are not filled until pcb_fill_zones runs"] : result.warnings), uuid: result.uuid };
		},

		async keepout(input: KeepoutInput) {
			const { result, changed } = await edit((board) => {
				if (typeof input.name !== "string" || input.name === "") throw new Error("A keepout needs a name; it identifies the area when the call is repeated");
				if (!Array.isArray(input.layers) || input.layers.length === 0) throw new Error("layers needs at least one copper layer");
				input.layers.forEach((layer) => assertCopperLayer(board, layer));
				const unknown = (input.no ?? []).filter((rule) => !(KEEPOUT_RULES as readonly string[]).includes(rule) || rule === ("pads" as string));
				if (!Array.isArray(input.no) || input.no.length === 0 || unknown.length > 0) throw new Error(`no must list what the area forbids: any of tracks, vias, copperpour, footprints${unknown.length > 0 ? ` (unknown: ${unknown.join(", ")})` : ""}`);
				const copper = board.copperLayers();
				const layers = [...new Set(input.layers)].sort((a, b) => copper.indexOf(a) - copper.indexOf(b));
				const forbidden = new Set<string>(input.no);
				const uuid = keyed("keepout", input.name);
				const zone = list(
					"zone",
					layerNodes(layers),
					list("uuid", uuid),
					list("name", input.name),
					list("hatch", sym("edge"), ZONE_HATCH),
					list("connect_pads", list("clearance", 0)),
					list("min_thickness", 0.25),
					list("keepout", ...KEEPOUT_RULES.map((rule) => list(rule, sym(forbidden.has(rule) ? "not_allowed" : "allowed")))),
					list("placement", list("enabled", sym("no")), list("sheetname", "")),
					list("fill", list("thermal_gap", ZONE_THERMAL), list("thermal_bridge_width", ZONE_THERMAL), list("island_removal_mode", 0)),
					polygonNode(zonePoints(board, input.outline)),
				);
				upsertZone(board, zone);
				return { uuid };
			});
			return { ...boardChanged(changed), uuid: result.uuid };
		},

		async fillZones() {
			const before = await readText(boardPath);
			if (before === undefined) throw new Error(`No board at ${boardPath}: create it first (pcb_create_board)`);
			const zones = new Board(boardPath, before).zones().filter((zone) => !zone.keepout);
			if (zones.length === 0) return boardChanged(false, ["The board has no copper zones to fill"]);
			await deps.kicad.refillZones(boardPath);
			const after = await readText(boardPath);
			const unfilled = after === undefined ? [] : new Board(boardPath, after).zones().filter((zone) => !zone.keepout && !zone.filled);
			return boardChanged(after !== before, unfilled.map((zone) => `Zone "${zone.name ?? zone.uuid}" (${zone.net}) has no fill: nothing of its net is inside it, or the outline lies off the board`));
		},

		async remove(input) {
			const kinds = new Set(input.kinds ?? ["track", "via", "zone"]);
			const uuids = input.uuids === undefined ? undefined : new Set(input.uuids);
			if (uuids === undefined && input.net === undefined && input.layer === undefined && input.within === undefined) throw new Error("remove needs at least one of uuids, net, layer or within; it will not clear the whole board");
			const within = input.within;
			const inside = (points: Pt[]): boolean => within === undefined || points.every((point) => boxContainsPoint({ x1: Math.min(within.x1, within.x2), y1: Math.min(within.y1, within.y2), x2: Math.max(within.x1, within.x2), y2: Math.max(within.y1, within.y2) }, point));
			const kindOf: Record<string, "track" | "via" | "zone"> = { segment: "track", arc: "track", via: "via", zone: "zone" };
			const { result } = await edit((board) => {
				const copper = board.copperLayers();
				// A via occupies every copper layer between its two ends, not only the ends.
				const viaSpans = (ends: string[], layer: string): boolean => {
					const [from, to, index] = [copper.indexOf(ends[0] ?? ""), copper.indexOf(ends[1] ?? ""), copper.indexOf(layer)];
					return ends.includes(layer) || (from >= 0 && to >= 0 && index >= Math.min(from, to) && index <= Math.max(from, to));
				};
				return board.removeWhere((node) => {
					const kind = kindOf[node.tag];
					if (kind === undefined || !kinds.has(kind)) return false;
					if (uuids !== undefined && !uuids.has(uuidOf(node))) return false;
					if (input.net !== undefined && netOf(node) !== input.net) return false;
					const layers = child(node, "layers")?.children.map((entry) => (isList(entry) ? "" : String(entry.value))) ?? [stringValue(child(node, "layer")) ?? ""];
					if (input.layer !== undefined && !(kind === "via" ? viaSpans(layers, input.layer) : layers.includes(input.layer))) return false;
					const points = kind === "track" ? [xy(child(node, "start")), xy(child(node, "end"))] : kind === "via" ? [xy(child(node, "at"))] : children(child(child(node, "polygon") ?? node, "pts") ?? node, "xy").map(xy);
					return inside(points);
				});
			});
			return { ...boardChanged(result > 0), removed: result };
		},

		async text(input) {
			const fab = deps.fab();
			const { changed } = await edit((board) => {
				if (typeof input.key !== "string" || input.key === "") throw new Error("A text needs a key; it identifies the text when the call is repeated");
				if (!board.layers().some((layer) => layer.name === input.layer)) throw new Error(`"${input.layer}" is not a layer of this board`);
				const at = assertPoint(input.at, "at");
				const size = input.sizeMm ?? 1;
				const silk = input.layer.endsWith(".SilkS");
				const minHeight = fab.kicad.minSilkTextHeight;
				if (!(Number.isFinite(size) && size > 0)) throw new Error("sizeMm must be a positive number");
				if (silk && minHeight !== undefined && size < minHeight - 1e-9) throw new Error(`Silkscreen text of ${size} mm is below the fab minimum height ${minHeight} mm (fab rule ${fabRuleFor(fab, "minSilkTextHeight")?.id ?? "minSilkTextHeight"})`);
				const thickness = round6(Math.max(size * 0.15, silk ? (fab.kicad.minSilkLineWidth ?? 0) : 0));
				const mirrored = input.layer.startsWith("B.");
				board.upsert(
					list("gr_text", input.text, list("at", at.x, at.y, normalizeAngle(input.rotation ?? 0)), list("layer", input.layer), list("uuid", keyed("text", input.key)), list("effects", list("font", list("size", size, size), list("thickness", thickness)), mirrored ? list("justify", sym("mirror")) : undefined)),
				);
			});
			return boardChanged(changed);
		},

		async dimension(input) {
			const { changed } = await edit((board) => {
				if (typeof input.key !== "string" || input.key === "") throw new Error("A dimension needs a key; it identifies the dimension when the call is repeated");
				const layer = input.layer ?? "Cmts.User";
				if (!board.layers().some((entry) => entry.name === layer)) throw new Error(`"${layer}" is not a layer of this board`);
				const [from, to] = [assertPoint(input.from, "from"), assertPoint(input.to, "to")];
				if (!Number.isFinite(input.offsetMm)) throw new Error("offsetMm must be a number (the distance of the dimension line from the measured points; its sign picks the side)");
				if (from.x === to.x && from.y === to.y) throw new Error("from and to are the same point");
				board.upsert(dimensionNode(keyed("dimension", input.key), from, to, input.offsetMm, layer));
			});
			return boardChanged(changed);
		},

		async moveRefText(input) {
			const { changed } = await edit((board) => {
				const node = board.footprintNode(input.ref);
				if (!node) throw new Error(`No footprint ${input.ref} on the board`);
				const property = propertyNode(node, "Reference");
				if (!property) throw new Error(`${input.ref} has no Reference field`);
				const pose = footprintPose(node);
				const at = assertPoint(input.at, "at");
				const local = rotate(pt(at.x - pose.at.x, at.y - pose.at.y), -pose.rotation);
				const current = numberValue(child(property, "at"), 2) ?? 0;
				const replace = (tag: string, replacement: List | undefined, after: string): void => {
					property.children = property.children.filter((entry) => !(isList(entry) && entry.tag === tag));
					if (!replacement) return;
					const anchor = property.children.findIndex((entry) => isList(entry) && entry.tag === after);
					property.children.splice(anchor + 1, 0, replacement);
				};
				property.children[property.children.findIndex((entry) => isList(entry) && entry.tag === "at")] = list("at", local.x, local.y, input.rotation === undefined ? current : normalizeAngle(input.rotation));
				if (input.hide !== undefined) replace("hide", input.hide ? list("hide", sym("yes")) : undefined, "layer");
			});
			return boardChanged(changed);
		},
	};
}

/** True for a segment at a multiple of 45°. */
function isOctilinear(a: Pt, b: Pt): boolean {
	const off = Math.abs((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI) % 45;
	return Math.min(off, 45 - off) < 0.01;
}

/**
 * KiCad saves board graphics sorted by position (a polygon counts as the origin, a circle as its centre, anything
 * else as its start point), X first. Writing the outline in that order makes KiCad's re-save a no-op.
 */
function sortLikeKicad(nodes: List[]): List[] {
	const key = (node: List): Pt => (node.tag === "gr_poly" ? { x: 0, y: 0 } : xy(child(node, node.tag === "gr_circle" ? "center" : "start")));
	return [...nodes].sort((a, b) => key(a).x - key(b).x || key(a).y - key(b).y || (uuidOf(a) < uuidOf(b) ? -1 : 1));
}

const DIMENSION_TEXT = 1;
const DIMENSION_TEXT_THICKNESS = 0.15;
const DIMENSION_PRECISION = 2;

/** An aligned dimension in millimetres, laid out as KiCad 10 lays it out (text outside the dimension line). */
function dimensionNode(uuid: string, from: Pt, to: Pt, offset: number, layer: string): List {
	const length = dist(from, to);
	const normal = { x: -(to.y - from.y) / length, y: (to.x - from.x) / length };
	const reach = offset + Math.sign(offset || 1) * (DIMENSION_TEXT + DIMENSION_TEXT_THICKNESS);
	const text = pt((from.x + to.x) / 2 + normal.x * reach, (from.y + to.y) / 2 + normal.y * reach);
	// Text runs along the dimension line, kept upright: KiCad's angle is counter-clockwise with Y down.
	let angle = normalizeAngle((-Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI);
	if (angle > 90 && angle <= 270) angle = normalizeAngle(angle + 180);
	return list(
		"dimension",
		list("type", sym("aligned")),
		list("layer", layer),
		list("uuid", uuid),
		list("pts", list("xy", from.x, from.y), list("xy", to.x, to.y)),
		list("height", offset),
		list("format", list("prefix", ""), list("suffix", ""), list("units", 2), list("units_format", 1), list("precision", DIMENSION_PRECISION)),
		list("style", list("thickness", 0.15), list("arrow_length", 1.27), list("text_position_mode", 0), list("arrow_direction", sym("outward")), list("extension_height", 0.58642), list("extension_offset", 0.5), list("keep_text_aligned", sym("yes"))),
		list("gr_text", `${length.toFixed(DIMENSION_PRECISION)} mm`, list("at", text.x, text.y, angle), list("layer", layer), list("uuid", uuid), list("effects", list("font", list("size", DIMENSION_TEXT, DIMENSION_TEXT), list("thickness", DIMENSION_TEXT_THICKNESS)))),
	);
}
