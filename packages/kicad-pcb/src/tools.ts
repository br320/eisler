import { defineEislerTool } from "@eisler/contracts";
import type { AnyEislerTool, ArtifactRef, JsonSchema, JsonValue, ProjectPaths, ToolContext, ToolImage, ToolPackage, ToolResult } from "@eisler/contracts";
import { resolveInside } from "@eisler/store";
import { Board, footprintExtent } from "./board.js";
import { netConnectivity } from "./connectivity.js";
import type { Airwire } from "./connectivity.js";
import { describeBoard } from "./describe.js";
import { escapeSideIssues } from "./checks.js";
import { createBoardEditor, MAX_BATCH } from "./editor.js";
import { ESCAPE_WAIVERS_FILE, escapeReport } from "./escape.js";
import { withDrcFeedback } from "./feedback.js";
import type { DrcFeedback } from "./feedback.js";
import { boxContainsPoint, boxOf, dist, pointBoxDistance, pointSegmentDistance, round6, segmentBoxDistance, segmentDistance } from "./geom.js";
import { loadNetClasses } from "./netclass.js";
import { BOARD_RENDER_PX, renderBoard } from "./render.js";
import type { RenderOptions } from "./render.js";
import { naturalCompare } from "./sync.js";
import type { BoardDeps, BoardFootprint, BoardPad, BoardTrack, BoardVia, Box, Changed, CreateBoardInput, DimensionInput, KeepoutInput, MoveRefTextInput, PlaceInput, Pt, RemoveInput, RouteInput, SetOutlineInput, SetRulesInput, TextInput, ViaInput, ZoneInput } from "./types.js";

const UNITS = "Units and axes: millimetres in board file coordinates, origin at the top-left of the page, X to the right, Y DOWN. Rotations are degrees counter-clockwise as seen from the top, as KiCad stores them.";
const FEEDBACK = "check (default true) runs KiCad DRC before and after and reports the new violations with positions, how many were resolved, and what is still unconnected; it never refills zones. render: true adds a PNG of the area that changed.";
const RENDER_MARGIN = 4;
const MAX_LIST = 60;

const point: JsonSchema = { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"], additionalProperties: false };
const box: JsonSchema = { type: "object", properties: { x1: { type: "number" }, y1: { type: "number" }, x2: { type: "number" }, y2: { type: "number" } }, required: ["x1", "y1", "x2", "y2"], additionalProperties: false, description: "Two opposite corners, mm." };
const points: JsonSchema = { type: "array", items: point, minItems: 3 };
const feedbackProperties = { check: { type: "boolean", description: "Run DRC before and after and report the difference (default true)." }, render: { type: "boolean", description: "Return a PNG of the changed area (default false)." } };
const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const png = (path: string): ToolImage => ({ path, mimeType: "image/png" });
const at = (p: Pt): string => `(${round6(p.x)}, ${round6(p.y)})`;
const boxText = (b: Box): string => `${at({ x: b.x1, y: b.y1 })}–${at({ x: b.x2, y: b.y2 })}`;
const grow = (b: Box, margin: number): Box => ({ x1: b.x1 - margin, y1: b.y1 - margin, x2: b.x2 + margin, y2: b.y2 + margin });
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;
const refs = (files: readonly string[]): ArtifactRef[] => files.map((path) => ({ path }));

/** A refused argument or a failed KiCad run is a result the agent reacts to, not a crash of the harness. */
async function guarded(work: () => Promise<ToolResult>): Promise<ToolResult> {
	try {
		return await work();
	} catch (error) {
		return { text: message(error), isError: true };
	}
}

function changedLine(what: string, result: Changed): string {
	const lines = [result.changed ? what : `${what} — already so, nothing written.`];
	for (const warning of result.warnings) lines.push(`Warning: ${warning}`);
	return lines.join("\n");
}

interface Described {
	text: string;
	data: object;
	/** Area the edit touched, for the optional render. */
	region?: Box | undefined;
}

interface EditOptions {
	check?: boolean;
	render?: boolean;
}

const routeProperties: Record<string, JsonSchema> = {
	net: { type: "string" },
	layer: { type: "string", description: "Copper layer, e.g. F.Cu, B.Cu, In1.Cu." },
	widthMm: { type: "number" },
	points: { type: "array", minItems: 2, items: { description: 'A point { "x": 12.5, "y": 30 } or a pad reference "U3.7".' } },
	key: { type: "string", description: "Stable name of this route, e.g. vbus-in-1; reuse it to redraw the route." },
};
const viaProperties: Record<string, JsonSchema> = {
	net: { type: "string" },
	at: point,
	sizeMm: { type: "number", description: "Pad diameter." },
	drillMm: { type: "number" },
	layers: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 2 },
	key: { type: "string" },
};

type RouteArgs = Partial<RouteInput> & EditOptions & { routes?: RouteInput[] };
type ViaArgs = Partial<ViaInput> & EditOptions & { vias?: ViaInput[] };

/** The single-item form of a batchable tool: its required fields must be there. */
function single<T extends object>(args: T, required: readonly string[], batchName: string): T {
	const missing = required.filter((field) => (args as Record<string, unknown>)[field] === undefined);
	if (missing.length > 0) throw new Error(`Give ${required.join(", ")} for one item, or ${batchName}: [...] for several (missing: ${missing.join(", ")})`);
	return args;
}

function refuseMixed(args: object, fields: readonly string[], batchName: string): void {
	const given = fields.filter((field) => (args as Record<string, unknown>)[field] !== undefined);
	if (given.length > 0) throw new Error(`Give either ${batchName}: [...] or one item's fields, not both (also got ${given.join(", ")}); nothing was written`);
}

const options = (args: EditOptions): EditOptions => ({ ...(args.check === undefined ? {} : { check: args.check }), ...(args.render === undefined ? {} : { render: args.render }) });

function batchHeadline(noun: string, verb: string, outcomes: readonly { ok: boolean }[], changed: boolean): string {
	const refused = outcomes.filter((outcome) => !outcome.ok).length;
	return `${noun}: ${outcomes.length - refused} of ${outcomes.length} ${verb}${refused > 0 ? `, ${refused} refused (nothing written for those)` : ""}${changed ? "" : "; the board did not change"}.`;
}

/** A batch in which every item was refused is an error result; one with any success is not (its lines say which failed). */
const allRefused = (result: ToolResult, outcomes: readonly { ok: boolean }[] | undefined): ToolResult => (outcomes !== undefined && outcomes.length > 0 && outcomes.every((outcome) => !outcome.ok) ? { ...result, isError: true } : result);

/**
 * Runs a board edit with the feedback the agent routes by: the DRC delta (unless `check: false`) and, on request,
 * a picture of the changed area. `region` is computed after the edit, from its result.
 */
async function feedbackEdit<T extends Changed>(context: ToolContext, deps: BoardDeps, options: EditOptions & { net?: string; nets?: string[] }, edit: () => Promise<T>, describe: (result: T) => Described | Promise<Described>): Promise<ToolResult> {
	let drc: DrcFeedback | undefined;
	let drcFailure: string | undefined;
	let result: T;
	if (options.check === false) result = await edit();
	else {
		let saved: { result: T } | undefined;
		try {
			const named = { ...(options.net === undefined ? {} : { net: options.net }), ...(options.nets === undefined ? {} : { nets: options.nets }) };
			const checked = await withDrcFeedback(context.project, deps, { ...named, signal: context.signal }, async () => {
				saved = { result: await edit() };
				return saved.result;
			});
			[result, drc] = [checked.result, checked.drc];
		} catch (error) {
			// The edit is already on disk when the DRC run after it fails; say so instead of reporting a failed edit.
			const done = saved as { result: T } | undefined;
			if (done === undefined) throw error;
			[result, drcFailure] = [done.result, `DRC could not run after this edit (the edit itself is saved): ${message(error)}`];
		}
	}
	const described = await describe(result);
	const lines = [described.text];
	if (drc) lines.push(drc.text);
	if (drcFailure !== undefined) lines.push(drcFailure);
	const images: ToolImage[] = [];
	if (options.render === true && described.region) {
		try {
			const render = await renderBoard(context.project, deps, { region: grow(described.region, RENDER_MARGIN), padLabels: "auto" });
			images.push(png(render.file));
			lines.push(`Render ${boxText(render.region)}, grid ${render.gridMm} mm: ${render.file}`);
		} catch (error) {
			lines.push(`Render failed (the edit itself is saved): ${message(error)}`);
		}
	}
	return {
		text: lines.join("\n"),
		data: json({ ...described.data, changed: result.changed, warnings: result.warnings, ...(drc ? { drc: { status: drc.status, added: drc.added, resolved: drc.resolved, total: drc.total, unconnectedBefore: drc.unconnectedBefore, unconnectedAfter: drc.unconnectedAfter, ...(drc.unconnected === undefined ? {} : { unconnected: drc.unconnected }), ...(drc.unconnectedByNet === undefined ? {} : { unconnectedByNet: drc.unconnectedByNet }) } } : {}) }),
		changed: refs(result.files),
		...(images.length > 0 ? { images } : {}),
	};
}

function renderOut(project: ProjectPaths, out: string | undefined): string | undefined {
	if (out === undefined) return undefined;
	const allowed = ["report/assets/", ".eisler/renders/"];
	if (typeof out !== "string" || out.startsWith("/") || out.split("/").includes("..") || !out.toLowerCase().endsWith(".png") || !allowed.some((prefix) => out.startsWith(prefix))) {
		throw new Error(`out must be a project-relative .png path under ${allowed.join(" or ")}, got "${String(out)}"`);
	}
	return resolveInside(project.root, out);
}

const padLine = (ref: string, pad: BoardPad): string => `${ref}.${pad.number} net "${pad.net}" at ${at(pad.at)} size ${pad.size.x}×${pad.size.y} on ${pad.layers.filter((layer) => layer.endsWith(".Cu")).join("/")}${pad.drill === undefined ? "" : ` drill ${pad.drill}`}`;
const trackLine = (track: BoardTrack): string => `track ${track.layer} w${track.width} ${at(track.from)}→${at(track.to)} net "${track.net}" uuid ${track.uuid}`;
const viaLine = (via: BoardVia): string => `via ${at(via.at)} ${via.size}/${via.drill} ${via.layers.join("–")} net "${via.net}" uuid ${via.uuid}`;
const airwireLine = (wire: Airwire): string => `${wire.from} ${at(wire.fromAt)} → ${wire.to} ${at(wire.toAt)}  ${wire.lengthMm} mm`;
const capped = (lines: string[], limit = MAX_LIST): string[] => (lines.length <= limit ? lines : [...lines.slice(0, limit), `… ${lines.length - limit} more (narrow the question: one net, or a region)`]);

/** One thing `pcb_measure` can measure between: a point, a pad, or a track / via by uuid. */
interface Measured {
	label: string;
	net?: string;
	centre: Pt;
	layers: string[];
	/** Distance from this item's copper to a point, and to a segment's centre line. */
	toPoint(p: Pt): number;
	toSegment(a: Pt, b: Pt): number;
	segment?: { a: Pt; b: Pt; half: number };
}

function measured(board: Board, item: unknown): Measured {
	if (typeof item === "object" && item !== null && "x" in item && "y" in item) {
		const p = item as Pt;
		return { label: `point ${at(p)}`, centre: p, layers: [], toPoint: (q) => dist(p, q), toSegment: (a, b) => pointSegmentDistance(p, a, b) };
	}
	if (typeof item !== "string" || item === "") throw new Error('Each item is a point { x, y }, a pad reference "U3.7", or the uuid of a track or via');
	const track = board.tracks().find((candidate) => candidate.uuid === item);
	if (track) {
		const half = track.width / 2;
		return { label: `track ${track.layer} ${at(track.from)}→${at(track.to)}`, net: track.net, centre: { x: (track.from.x + track.to.x) / 2, y: (track.from.y + track.to.y) / 2 }, layers: [track.layer], toPoint: (q) => Math.max(0, pointSegmentDistance(q, track.from, track.to) - half), toSegment: (a, b) => Math.max(0, segmentDistance(a, b, track.from, track.to) - half), segment: { a: track.from, b: track.to, half } };
	}
	const via = board.vias().find((candidate) => candidate.uuid === item);
	if (via) return { label: `via ${at(via.at)}`, net: via.net, centre: via.at, layers: via.layers, toPoint: (q) => Math.max(0, dist(q, via.at) - via.size / 2), toSegment: (a, b) => Math.max(0, pointSegmentDistance(via.at, a, b) - via.size / 2) };
	const dot = item.lastIndexOf(".");
	const footprint = dot > 0 ? board.footprints().find((candidate) => candidate.ref === item.slice(0, dot)) : undefined;
	const pad = footprint?.pads.find((candidate) => candidate.number === item.slice(dot + 1));
	if (!footprint || !pad) throw new Error(`"${item}" is neither a pad on the board (REF.PAD) nor the uuid of a track or via`);
	const padBox: Box = { x1: pad.at.x - pad.size.x / 2, y1: pad.at.y - pad.size.y / 2, x2: pad.at.x + pad.size.x / 2, y2: pad.at.y + pad.size.y / 2 };
	return { label: `pad ${item}`, net: pad.net, centre: pad.at, layers: pad.layers.filter((layer) => layer.endsWith(".Cu")), toPoint: (q) => pointBoxDistance(q, padBox), toSegment: (a, b) => segmentBoxDistance(a, b, padBox) };
}

/** Copper-to-copper gap between two items. Pads count as their bounding boxes, so a rounded pad reads slightly close. */
function gap(a: Measured, b: Measured): number {
	if (a.segment) return Math.max(0, b.toSegment(a.segment.a, a.segment.b) - a.segment.half);
	if (b.segment) return Math.max(0, a.toSegment(b.segment.a, b.segment.b) - b.segment.half);
	// Neither is a track: measure from each item's copper to the other's centre and take what both allow.
	return Math.max(0, a.toPoint(b.centre) + b.toPoint(a.centre) - dist(a.centre, b.centre));
}

export function createToolPackage(deps: BoardDeps): ToolPackage {
	const editor = (context: ToolContext) => createBoardEditor(context.project, deps);
	const load = (context: ToolContext): Promise<Board> => Board.load(context.project.kicadBoard);

	async function routeOne(context: ToolContext, args: RouteArgs): Promise<ToolResult> {
		const input = single(args, ["net", "layer", "points"], "routes") as unknown as RouteInput;
		return feedbackEdit(context, deps, args, () => editor(context).route(input), async (result) => {
			const drawn = (await load(context)).tracks().filter((track) => result.uuids.includes(track.uuid));
			return {
				text: [changedLine(`Routed "${input.net}" on ${input.layer}: ${result.segments} segment(s), ${result.lengthMm} mm${input.key === undefined ? "" : ` (key ${input.key})`}.`, result), ...capped(drawn.map((track) => `  ${trackLine(track)}`), 12)].join("\n"),
				data: { segments: result.segments, uuids: result.uuids, lengthMm: result.lengthMm },
				region: boxOf(drawn.flatMap((track) => [track.from, track.to])),
			};
		});
	}

	async function routeBatch(context: ToolContext, args: RouteArgs, routes: RouteInput[]): Promise<ToolResult> {
		refuseMixed(args, ["net", "layer", "widthMm", "points", "key"], "routes");
		const nets = [...new Set(routes.map((route) => route?.net).filter((net): net is string => typeof net === "string"))];
		const out = await feedbackEdit(context, deps, { ...options(args), nets }, () => editor(context).routeMany(routes), async (result) => {
			const uuids = new Set(result.routes.flatMap((outcome) => (outcome.ok ? outcome.uuids : [])));
			const drawn = (await load(context)).tracks().filter((track) => uuids.has(track.uuid));
			const lines = [batchHeadline("Routes", "drawn", result.routes, result.changed)];
			result.routes.forEach((outcome, index) => {
				const name = `${index + 1}. ${outcome.key === undefined ? "" : `${outcome.key} `}"${outcome.net}" on ${outcome.layer}`;
				lines.push(outcome.ok ? `  ${name}: ${outcome.segments} segment(s), ${outcome.lengthMm} mm${outcome.changed ? "" : ", already so"}${outcome.warnings.map((warning) => `; warning: ${warning}`).join("")}` : `  ${name}: REFUSED — ${outcome.error}`);
			});
			return { text: lines.join("\n"), data: { routes: result.routes }, region: boxOf(drawn.flatMap((track) => [track.from, track.to])) };
		});
		return allRefused(out, (out.data as { routes?: { ok: boolean }[] } | undefined)?.routes);
	}

	async function viaOne(context: ToolContext, args: ViaArgs): Promise<ToolResult> {
		const input = single(args, ["net", "at"], "vias") as unknown as ViaInput;
		return feedbackEdit(context, deps, args, () => editor(context).via(input), async (result) => {
			const via = (await load(context)).vias().find((candidate) => candidate.uuid === result.uuid);
			return { text: changedLine(`Via: ${via ? viaLine(via) : result.uuid}.`, result), data: { uuid: result.uuid }, region: via ? { x1: via.at.x, y1: via.at.y, x2: via.at.x, y2: via.at.y } : undefined };
		});
	}

	async function viaBatch(context: ToolContext, args: ViaArgs, vias: ViaInput[]): Promise<ToolResult> {
		refuseMixed(args, ["net", "at", "sizeMm", "drillMm", "layers", "key"], "vias");
		const nets = [...new Set(vias.map((via) => via?.net).filter((net): net is string => typeof net === "string"))];
		const out = await feedbackEdit(context, deps, { ...options(args), nets }, () => editor(context).viaMany(vias), async (result) => {
			const placed = new Set(result.vias.flatMap((outcome) => (outcome.ok ? [outcome.uuid] : [])));
			const placedVias = (await load(context)).vias().filter((via) => placed.has(via.uuid));
			const lines = [batchHeadline("Vias", "placed", result.vias, result.changed)];
			result.vias.forEach((outcome, index) => {
				const name = `${index + 1}. ${outcome.key === undefined ? "" : `${outcome.key} `}"${outcome.net}" at ${typeof outcome.at === "object" && outcome.at !== null ? at(outcome.at) : String(outcome.at)}`;
				lines.push(outcome.ok ? `  ${name}: ${outcome.changed ? "placed" : "already so"}${outcome.warnings.map((warning) => `; warning: ${warning}`).join("")}` : `  ${name}: REFUSED — ${outcome.error}`);
			});
			return { text: lines.join("\n"), data: { vias: result.vias }, region: boxOf(placedVias.map((via) => via.at)) };
		});
		return allRefused(out, (out.data as { vias?: { ok: boolean }[] } | undefined)?.vias);
	}

	const tools: AnyEislerTool[] = [
		defineEislerTool<CreateBoardInput>({
			name: "pcb_create_board",
			description: `Create the project board (or change its layer count, thickness, stackup or title): KiCad 10 layer table, stackup, and the fab's solder-mask values. Without a stackup a symmetric default is written (0.035 mm copper, 0.2 mm outer prepregs on 4 and 6 layers). Everything already on the board is kept. Do this first, then pcb_set_outline and pcb_set_rules. Safe to repeat.`,
			effect: "write",
			parameters: object(
				{
					copperLayers: { type: "integer", enum: [2, 4, 6] },
					thicknessMm: { type: "number", description: "Finished board thickness, e.g. 1.6." },
					stackup: {
						type: "array",
						description: "Top to bottom. Must list every copper layer (F.Cu, In1.Cu, …, B.Cu) with one core or prepreg between each pair, thicknesses in mm; mask, silk and paste entries are optional.",
						items: object({ name: { type: "string" }, type: { type: "string", enum: ["copper", "core", "prepreg", "mask", "silk", "paste"] }, thicknessMm: { type: "number" }, material: { type: "string" }, epsilonR: { type: "number" }, lossTangent: { type: "number" } }, ["name", "type"]),
					},
					title: { type: "string" },
					revision: { type: "string" },
				},
				["copperLayers", "thicknessMm"],
			),
			execute: (args, context) =>
				guarded(async () => {
					const result = await editor(context).createBoard(args);
					const board = await load(context);
					return { text: changedLine(`Board ${context.project.slug}: ${args.copperLayers} copper layers (${board.copperLayers().join(", ")}), ${args.thicknessMm} mm.`, result), data: json({ ...result, copperLayers: board.copperLayers() }), changed: refs(result.files) };
				}),
		}),
		defineEislerTool<SetOutlineInput>({
			name: "pcb_set_outline",
			description: `Set the board outline on Edge.Cuts, replacing any previous outline: a rectangle (optionally with rounded corners), a polygon or a circle, plus cutouts (round holes, polygon slots) that must lie inside it. Mounting holes that take a screw are footprints placed with pcb_place, not cutouts. ${UNITS} Safe to repeat.`,
			effect: "write",
			parameters: object(
				{
					shape: {
						description: 'One of { kind: "rect", x, y, w, h, cornerRadius? } (x, y = top-left corner), { kind: "polygon", points: [{x, y}, …] }, { kind: "circle", center: {x, y}, radius }.',
						type: "object",
						properties: { kind: { type: "string", enum: ["rect", "polygon", "circle"] }, x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" }, cornerRadius: { type: "number" }, points, center: point, radius: { type: "number" } },
						required: ["kind"],
					},
					cutouts: { type: "array", items: { type: "object", properties: { kind: { type: "string", enum: ["circle", "polygon"] }, center: point, radius: { type: "number" }, points }, required: ["kind"] } },
				},
				["shape"],
			),
			execute: (args, context) =>
				guarded(async () => {
					const result = await editor(context).setOutline(args);
					const outline = (await load(context)).outline();
					const size = outline.bbox ? `${round6(outline.bbox.x2 - outline.bbox.x1)} × ${round6(outline.bbox.y2 - outline.bbox.y1)} mm at ${boxText(outline.bbox)}` : "no closed shape";
					return { text: changedLine(`Outline: ${size}, ${outline.loops.length - 1} cutout(s), ${outline.closed ? "closed" : "NOT closed"}.`, result), data: json({ ...result, bbox: outline.bbox ?? null, closed: outline.closed }), changed: refs(result.files) };
				}),
		}),
		defineEislerTool<SetRulesInput>({
			name: "pcb_set_rules",
			description:
				"Write the design rules: the fab profile's minimums into the project file (floors that net classes can only tighten), the fab's conditional custom rules into the .kicad_dru, your net classes (written complete), and net-to-class assignments. A net-class value below a fab minimum is refused, naming the fab rule. extraRules is KiCad custom-rule text appended after the fab rules: every rule that sets clearance, track_width, via_diameter, hole_size, annular_width, edge_clearance, hole_clearance or hole_to_hole MUST have a (condition …), because a matching custom rule replaces net-class and board-setup values. KiCad ignores a broken rule or project file silently, so the result is verified with a probe before anything is written. All values in mm. Safe to repeat.",
			effect: "write",
			parameters: object(
				{
					netClasses: {
						type: "array",
						description: 'The classes besides "Default" (which is always written; list it to change it). Wider classes are routed first.',
						items: object({ name: { type: "string" }, trackWidthMm: { type: "number" }, clearanceMm: { type: "number" }, viaDiameterMm: { type: "number" }, viaDrillMm: { type: "number" }, diffPairWidthMm: { type: "number" }, diffPairGapMm: { type: "number" } }, ["name", "trackWidthMm", "clearanceMm", "viaDiameterMm", "viaDrillMm"]),
					},
					assignments: { type: "array", description: "Net name patterns (* and ? wildcards) → net class; the first match wins.", items: object({ pattern: { type: "string" }, netClass: { type: "string" } }, ["pattern", "netClass"]) },
					extraRules: { type: "string", description: 'KiCad custom rules, e.g. (rule "hv" (condition "A.NetClass == \'HV\'") (constraint clearance (min 1mm))). No (version …) line.' },
				},
				["netClasses"],
			),
			execute: (args, context) =>
				guarded(async () => {
					const result = await editor(context).setRules(args);
					const classes = await loadNetClasses(context.project);
					const lines = classes.classes.map((entry) => `  ${entry.name}: track ${entry.trackWidth}, clearance ${entry.clearance}, via ${entry.viaDiameter}/${entry.viaDrill}`);
					return { text: [changedLine(`Rules of fab profile ${deps.fab().id} are in force (verified by a DRC probe). Net classes:`, result), ...lines].join("\n"), data: json({ ...result, netClasses: classes.classes }), changed: refs(result.files) };
				}),
		}),
		defineEislerTool<{ parkAt?: Pt }>({
			name: "pcb_sync_from_schematic",
			description: `Update the board from the schematic: add a footprint for every symbol that has none (parked in rows below the board, or at parkAt), set every pad's net, update references, values and fields, replace a footprint whose library item has changed since it was put on the board (same position, rotation, side, lock and reference text; reported as a warning — check the routing at its pads), and remove footprints whose symbol is gone. Footprints already on the board are never moved; tracks are kept. Run it after every schematic change. Net names on the board are KiCad's: a "/" inside a label is written {slash}. ${UNITS} Safe to repeat.`,
			effect: "write",
			parameters: object({ parkAt: { ...point, description: "Top-left corner of the parking rows for new footprints." } }),
			execute: (args, context) =>
				guarded(async () => {
					const result = await editor(context).syncFromSchematic(args);
					const board = await load(context);
					const lines = [changedLine(`Board synced with the schematic: ${result.added.length} footprint(s) added, ${result.removed.length} removed, ${result.netChanges} pad net change(s) on existing footprints. The board now has ${board.footprintNodes().length} footprints and ${board.nets().length} nets.`, result)];
					if (result.added.length > 0) lines.push(`Added (parked, place them with pcb_place): ${result.added.join(", ")}`);
					if (result.removed.length > 0) lines.push(`Removed: ${result.removed.join(", ")}`);
					return { text: lines.join("\n"), data: json(result), changed: refs(result.files) };
				}),
		}),
		defineEislerTool<{ placements: PlaceInput[] } & EditOptions>({
			name: "pcb_place",
			description: `Place one or many footprints: position of the footprint's anchor (SMD: body centre; through-hole: pad 1), rotation, side, and optionally lock. Moving a part to the back mirrors it as KiCad's flip does. A locked footprint only moves when the call also passes lock. Returns each courtyard box, whether it is inside the outline, and courtyard overlaps. Place many parts in one call: the DRC check runs once. ${UNITS} ${FEEDBACK} Safe to repeat.`,
			effect: "write",
			parameters: object(
				{
					placements: { type: "array", minItems: 1, items: object({ ref: { type: "string" }, at: point, rotation: { type: "number", description: "Degrees counter-clockwise; omitted keeps the current rotation." }, side: { type: "string", enum: ["front", "back"] }, lock: { type: "boolean" } }, ["ref", "at"]) },
					...feedbackProperties,
				},
				["placements"],
			),
			execute: (args, context) =>
				guarded(() =>
					feedbackEdit(context, deps, args, () => editor(context).place(args.placements), (result) => ({
						text: [changedLine(`Placed ${result.placements.length} footprint(s).`, result), ...result.placements.map((placement) => `  ${placement.ref} at ${at(placement.at)} rot ${placement.rotation}° ${placement.side}${placement.courtyard ? `, courtyard ${boxText(placement.courtyard)}` : ""}${placement.insideOutline === undefined ? "" : placement.insideOutline ? ", inside the outline" : ", NOT inside the outline"}`)].join("\n"),
						data: { placements: result.placements },
						region: boxOf(result.placements.flatMap((placement) => (placement.courtyard ? [{ x: placement.courtyard.x1, y: placement.courtyard.y1 }, { x: placement.courtyard.x2, y: placement.courtyard.y2 }] : [placement.at]))),
					})),
				),
		}),
		defineEislerTool<RouteArgs>({
			name: "pcb_route",
			description: `Draw straight track segments of one net on one copper layer through the points you give, in order. There is no autorouter: you choose every corner. A point is { x, y } or a pad reference "U3.7", which snaps to the pad centre and must belong to the net (otherwise the call is refused). Width defaults to the net class width. Use 45° and 90° corners; other angles are drawn with a warning. To change layer, end the route, add pcb_via at that point, and continue on the other layer. key names the route: routing again with the same key replaces its segments. Several routes in one call: pass routes: [{ net, layer, points, widthMm?, key? }, …] instead of the single route's fields; they are drawn in order, a refused one is reported and the others are still drawn, DRC runs once for the whole batch, and the result has one line per route plus one DRC delta. Batch the routes you have planned rather than calling once per route. ${UNITS} ${FEEDBACK} Safe to repeat.`,
			effect: "write",
			parameters: object({
				...routeProperties,
				routes: { type: "array", minItems: 1, maxItems: MAX_BATCH, description: "Several routes, each with the single-route fields; used instead of them.", items: object(routeProperties, ["net", "layer", "points"]) },
				...feedbackProperties,
			}),
			execute: (args, context) => guarded(() => (args.routes === undefined ? routeOne(context, args) : routeBatch(context, args, args.routes))),
		}),
		defineEislerTool<ViaArgs>({
			name: "pcb_via",
			description: `Add a via of a net at a point (through F.Cu–B.Cu unless layers says otherwise). Size and drill default to the net class; values below the fab minimums, including the drill the board thickness needs, are refused. key names the via so the call can be repeated to move it. Several vias in one call: pass vias: [{ net, at, sizeMm?, drillMm?, layers?, key? }, …] instead of the single via's fields; placed in order, a refused one is reported and the others still placed, DRC runs once. ${UNITS} ${FEEDBACK} Safe to repeat.`,
			effect: "write",
			parameters: object({
				...viaProperties,
				vias: { type: "array", minItems: 1, maxItems: MAX_BATCH, description: "Several vias, each with the single-via fields; used instead of them.", items: object(viaProperties, ["net", "at"]) },
				...feedbackProperties,
			}),
			execute: (args, context) => guarded(() => (args.vias === undefined ? viaOne(context, args) : viaBatch(context, args, args.vias))),
		}),
		defineEislerTool<ZoneInput & EditOptions>({
			name: "pcb_zone",
			description: `Define a copper zone (pour) of a net on one or more copper layers. outline is its corner points, or "board" for the whole board (KiCad clips the copper to the board edge). name identifies the zone: the same name redefines it. A higher priority is filled first where zones overlap. thermalRelief (default true) connects pads through spokes; false connects them solid. The zone has no copper until pcb_fill_zones runs. ${UNITS} ${FEEDBACK} Safe to repeat.`,
			effect: "write",
			parameters: object(
				{ net: { type: "string" }, layers: { type: "array", items: { type: "string" }, minItems: 1 }, outline: { description: 'Corner points [{x, y}, …] (at least 3) or the string "board".' }, name: { type: "string" }, priority: { type: "integer", minimum: 0 }, clearanceMm: { type: "number" }, minThicknessMm: { type: "number" }, thermalRelief: { type: "boolean" }, ...feedbackProperties },
				["net", "layers", "outline", "name"],
			),
			execute: (args, context) =>
				guarded(() =>
					feedbackEdit(context, deps, args, () => editor(context).zone(args), async (result) => {
						const zone = (await load(context)).zones().find((candidate) => candidate.uuid === result.uuid);
						return { text: changedLine(`Zone "${args.name}" of "${args.net}" on ${zone?.layers.join(", ") ?? args.layers.join(", ")}, ${zone?.outline.length ?? 0} corners${zone?.filled ? ", filled" : ", not filled yet"}.`, result), data: { uuid: result.uuid }, region: zone ? boxOf(zone.outline) : undefined };
					}),
				),
		}),
		defineEislerTool<KeepoutInput & EditOptions>({
			name: "pcb_keepout",
			description: `Define a keepout area (KiCad rule area) on copper layers that forbids any of: tracks, vias, copperpour, footprints. name identifies it: the same name redefines it. ${UNITS} Safe to repeat.`,
			effect: "write",
			parameters: object({ name: { type: "string" }, layers: { type: "array", items: { type: "string" }, minItems: 1 }, outline: points, no: { type: "array", minItems: 1, items: { type: "string", enum: ["tracks", "vias", "copperpour", "footprints"] } }, ...feedbackProperties }, ["name", "layers", "outline", "no"]),
			execute: (args, context) =>
				guarded(() => feedbackEdit(context, deps, { check: args.check === true, ...(args.render === undefined ? {} : { render: args.render }) }, () => editor(context).keepout(args), (result) => ({ text: changedLine(`Keepout "${args.name}" on ${args.layers.join(", ")}: no ${args.no.join(", ")}.`, result), data: { uuid: result.uuid }, region: boxOf(args.outline) }))),
		}),
		defineEislerTool<EditOptions>({
			name: "pcb_fill_zones",
			description: `Let KiCad fill every copper zone and save the board (fills are computed only by KiCad). Run it after zones, tracks or placement changed and before judging connectivity through a pour. ${FEEDBACK} Safe to repeat.`,
			effect: "write",
			parameters: object({ ...feedbackProperties }),
			execute: (args, context) =>
				guarded(() =>
					feedbackEdit(context, deps, args, () => editor(context).fillZones(), async (result) => {
						const zones = (await load(context)).zones().filter((zone) => !zone.keepout);
						return { text: changedLine(`Zones filled by KiCad: ${zones.filter((zone) => zone.filled).length} of ${zones.length} have copper.`, result), data: { zones: zones.map((zone) => ({ name: zone.name ?? "", net: zone.net, layers: zone.layers, filled: zone.filled })) }, region: boxOf(zones.flatMap((zone) => zone.outline)) };
					}),
				),
		}),
		defineEislerTool<RemoveInput & EditOptions>({
			name: "pcb_remove",
			description: `Remove tracks, vias and zones. Filters combine (all must match): uuids, net, layer, within (items entirely inside the box), kinds (track, via, zone; default all three). layer matches tracks and zones on that layer and every via that passes through it — a via joins layers, so clearing one layer of a net takes its vias with it and can leave the track on the other layer dangling; pass kinds: ["track"] to keep vias and zones. At least one of uuids, net, layer, within is required. Footprints are never removed here (they follow the schematic). ${UNITS} ${FEEDBACK}`,
			effect: "write",
			parameters: object({ uuids: { type: "array", items: { type: "string" } }, net: { type: "string" }, layer: { type: "string" }, within: box, kinds: { type: "array", items: { type: "string", enum: ["track", "via", "zone"] } }, ...feedbackProperties }),
			execute: (args, context) => guarded(() => feedbackEdit(context, deps, args, () => editor(context).remove(args), (result) => ({ text: changedLine(`Removed ${result.removed} item(s).`, result), data: { removed: result.removed }, region: args.within }))),
		}),
		defineEislerTool<TextInput>({
			name: "pcb_text",
			description: `Put a text on a board layer (silkscreen, fab, comments, copper). key identifies the text: the same key replaces it. Text on a back layer is mirrored. Silkscreen text below the fab's minimum height is refused. ${UNITS} Safe to repeat.`,
			effect: "write",
			parameters: object({ key: { type: "string" }, text: { type: "string" }, at: point, layer: { type: "string" }, sizeMm: { type: "number", description: "Text height, default 1.0." }, rotation: { type: "number" } }, ["key", "text", "at", "layer"]),
			execute: (args, context) =>
				guarded(async () => {
					const result = await editor(context).text(args);
					return { text: changedLine(`Text "${args.text}" on ${args.layer} at ${at(args.at)}.`, result), data: json(result), changed: refs(result.files) };
				}),
		}),
		defineEislerTool<DimensionInput>({
			name: "pcb_dimension",
			description: `Add an aligned dimension (in mm) between two points, for the fabrication drawing. offsetMm is how far the dimension line sits from the measured points; its sign picks the side. Default layer Cmts.User. key identifies the dimension: the same key replaces it. ${UNITS} Safe to repeat.`,
			effect: "write",
			parameters: object({ key: { type: "string" }, from: point, to: point, offsetMm: { type: "number" }, layer: { type: "string" } }, ["key", "from", "to", "offsetMm"]),
			execute: (args, context) =>
				guarded(async () => {
					const result = await editor(context).dimension(args);
					return { text: changedLine(`Dimension ${at(args.from)}–${at(args.to)}: ${dist(args.from, args.to).toFixed(2)} mm.`, result), data: json(result), changed: refs(result.files) };
				}),
		}),
		defineEislerTool<MoveRefTextInput>({
			name: "pcb_move_ref_text",
			description: `Move, turn or hide the reference designator text of a footprint (silkscreen clean-up). at is the absolute board position of the text. ${UNITS} Safe to repeat.`,
			effect: "write",
			parameters: object({ ref: { type: "string" }, at: point, rotation: { type: "number" }, hide: { type: "boolean" } }, ["ref", "at"]),
			execute: (args, context) =>
				guarded(async () => {
					const result = await editor(context).moveRefText(args);
					return { text: changedLine(`Reference text of ${args.ref} at ${at(args.at)}${args.hide === true ? ", hidden" : ""}.`, result), data: json(result), changed: refs(result.files) };
				}),
		}),

		defineEislerTool<{ net?: string; region?: Box }>({
			name: "pcb_describe",
			description: `Describe the board. Without arguments: size, layers, stackup, every footprint with position and whether it is inside the outline, and every net with its class and open connections (power classes first). With net: that net's pads, tracks, vias and open connections in full. With region: everything inside that box. Connectivity here is this tool's own estimate; kicad_drc is the authority. ${UNITS}`,
			effect: "read",
			parameters: object({ net: { type: "string" }, region: box }),
			execute: (args, context) =>
				guarded(async () => {
					const board = await load(context);
					if (args.net !== undefined) return describeNet(board, args.net);
					if (args.region !== undefined) return describeRegion(board, args.region);
					const summary = await describeBoard(context.project, deps);
					const open = summary.nets.filter((net) => net.airwires.length > 0);
					const lines = [
						`Board ${summary.outline.widthMm} × ${summary.outline.heightMm} mm, ${summary.outline.areaMm2} mm², outline ${summary.outline.closed ? "closed" : "NOT closed"}; copper layers ${summary.layers.join(", ")}.`,
						`Stackup: ${summary.stackup.filter((layer) => layer.type === "copper" || layer.type === "core" || layer.type === "prepreg").map((layer) => `${layer.name} ${layer.thicknessMm ?? "?"}`).join(" | ") || "none"}.`,
						`${summary.footprints.length} footprints, ${summary.unplaced.length} not inside the outline${summary.unplaced.length > 0 ? `: ${summary.unplaced.join(", ")}` : ""}.`,
						...capped(summary.footprints.map((footprint) => `  ${footprint.ref} at ${at(footprint.at)} rot ${footprint.rotation}° ${footprint.side}${footprint.placed ? "" : " (off board)"}`), 150),
						`${summary.nets.length} nets, ${summary.unroutedConnections} connection(s) still open in ${open.length} net(s):`,
						...capped(open.map((net) => `  ${net.name} [${net.netClass}] ${net.pads.length} pads, ${net.airwires.length} open, routed ${net.routedLengthMm} mm, ${net.viaCount} via(s)`), 150),
					];
					return { text: lines.join("\n"), data: json(summary) };
				}),
		}),
		defineEislerTool<{ ref: string }>({
			name: "pcb_list_pads",
			description: `List a footprint's pads with absolute positions, sizes (along board X and Y), layers and nets, plus the footprint's position, rotation, side and courtyard. ${UNITS}`,
			effect: "read",
			parameters: object({ ref: { type: "string" } }, ["ref"]),
			execute: (args, context) =>
				guarded(async () => {
					const footprint = (await load(context)).footprints().find((candidate) => candidate.ref === args.ref);
					if (!footprint) throw new Error(`No footprint ${args.ref} on the board`);
					const lines = [`${footprint.ref} (${footprint.value}, ${footprint.libId}) at ${at(footprint.at)} rot ${footprint.rotation}° ${footprint.side}${footprint.locked ? ", locked" : ""}${footprint.courtyard ? `, courtyard ${boxText(footprint.courtyard)}` : ""}`, ...footprint.pads.filter((pad) => pad.number !== "").map((pad) => `  ${padLine(footprint.ref, pad)}`)];
					return { text: lines.join("\n"), data: json(footprint) };
				}),
		}),
		defineEislerTool<{ net?: string; limit?: number }>({
			name: "pcb_airwires",
			description: `What is left to route: the open connections (airwires) per net, nets of the widest net class first, each as the shortest link between two copper islands with both end positions. An estimate to plan with; kicad_drc's unconnected items are the authority. ${UNITS}`,
			effect: "read",
			parameters: object({ net: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 500, description: "Most airwires to list (default 80)." } }),
			execute: (args, context) =>
				guarded(async () => {
					const board = await load(context);
					const classes = await loadNetClasses(context.project);
					const nets = netConnectivity(board).filter((net) => net.airwires.length > 0 && (args.net === undefined || net.name === args.net));
					nets.sort((a, b) => classes.of(b.name).trackWidth - classes.of(a.name).trackWidth || naturalCompare(a.name, b.name));
					const total = nets.reduce((sum, net) => sum + net.airwires.length, 0);
					if (args.net !== undefined && !board.nets().includes(args.net)) throw new Error(`Net "${args.net}" is not on the board`);
					const lines = nets.flatMap((net) => [`${net.name} [${classes.of(net.name).name}, track ${classes.of(net.name).trackWidth}] ${net.airwires.length} open:`, ...net.airwires.map((wire) => `  ${airwireLine(wire)}`)]);
					return { text: [`${total} open connection(s) in ${nets.length} net(s).`, ...capped(lines, args.limit ?? 80)].join("\n"), data: json({ total, nets: nets.map((net) => ({ name: net.name, netClass: classes.of(net.name).name, airwires: net.airwires })) }) };
				}),
		}),
		defineEislerTool<{ a: unknown; b: unknown }>({
			name: "pcb_measure",
			description: `Measure between two things on the board: each is a point { x, y }, a pad "U3.7", or the uuid of a track or via. Returns the centre distance, dx, dy and the copper-to-copper gap (pads measured as their bounding boxes), with each item's net and layers. ${UNITS}`,
			effect: "read",
			parameters: object({ a: { description: 'Point { x, y }, pad "U3.7", or a track / via uuid.' }, b: { description: "Same forms as a." } }, ["a", "b"]),
			execute: (args, context) =>
				guarded(async () => {
					const board = await load(context);
					const [a, b] = [measured(board, args.a), measured(board, args.b)];
					const result = { a: a.label, b: b.label, centreDistanceMm: Math.round(dist(a.centre, b.centre) * 1000) / 1000, dxMm: round6(b.centre.x - a.centre.x), dyMm: round6(b.centre.y - a.centre.y), gapMm: Math.round(gap(a, b) * 1000) / 1000, sameNet: a.net !== undefined && a.net === b.net, sharedLayers: a.layers.filter((layer) => b.layers.includes(layer) || b.layers.includes("*.Cu")) };
					const nets = a.net !== undefined && b.net !== undefined ? ` Nets: "${a.net}" and "${b.net}"${result.sameNet ? " (same net)" : ""}.` : "";
					return { text: `${a.label} ↔ ${b.label}: centres ${result.centreDistanceMm} mm apart (dx ${result.dxMm}, dy ${result.dyMm}); copper gap ${result.gapMm} mm.${nets}`, data: json(result) };
				}),
		}),
		defineEislerTool<{ layers?: string[]; region?: Box; around?: string; marginMm?: number; sizePx?: number; grid?: boolean; airwires?: boolean; padNumbers?: boolean; out?: string }>({
			name: "pcb_render",
			description: `Render board layers to a PNG to look at the layout: top view in board coordinates with a labelled millimetre grid. Default layers: all copper (back first), F.Fab, Edge.Cuts. Without region or around it shows the whole board, ${BOARD_RENDER_PX} px on its long side. For detail give region (a box) or around (a reference "U3", a pad "U3.7" or a net name) with marginMm: a region is drawn at 50 px per mm (600–${BOARD_RENDER_PX} px), where pad numbers and reference designators are easy to read and clearances show. sizePx sets another long side (300–4000 px); a region is usually the better way to see more. airwires: true draws the open connections in green. Writes only an image (to .eisler/renders/, or to out under report/assets/ or .eisler/renders/); it changes no design file. For a 3D view use render_board_3d. ${UNITS}`,
			effect: "read",
			parameters: object({
				layers: { type: "array", items: { type: "string" }, description: "Drawn in this order, later ones on top." },
				region: box,
				around: { type: "string", description: 'A footprint "U3", a pad "U3.7" or a net name: the view is fitted to it.' },
				marginMm: { type: "number", description: "Margin around `around` (default 5)." },
				sizePx: { type: "integer", minimum: 300, maximum: 4000, description: `Long side of the image in pixels. Default ${BOARD_RENDER_PX} for the whole board, 50 px per mm for a region.` },
				grid: { type: "boolean" },
				airwires: { type: "boolean" },
				padNumbers: { type: "boolean", description: "Write each pad's number on it when the view is at most 80 mm wide (default true)." },
				out: { type: "string", description: "Project-relative .png path under report/assets/ or .eisler/renders/." },
			}),
			execute: (args, context) =>
				guarded(async () => {
					const board = await load(context);
					const options: RenderOptions = {};
					const out = renderOut(context.project, args.out);
					if (out !== undefined) options.out = out;
					if (args.layers !== undefined) options.layers = args.layers;
					if (args.sizePx !== undefined) options.sizePx = args.sizePx;
					if (args.grid !== undefined) options.grid = args.grid;
					if (args.region !== undefined) options.region = args.region;
					else if (args.around !== undefined) options.region = grow(regionAround(board, args.around), args.marginMm ?? 5);
					if (args.padNumbers !== false) options.padLabels = "auto";
					if (args.airwires === true) options.overlayLines = netConnectivity(board).flatMap((net) => net.airwires.map((wire) => ({ from: wire.fromAt, to: wire.toAt })));
					const render = await renderBoard(context.project, deps, options);
					const inAssets = args.out?.startsWith("report/assets/") === true;
					return {
						text: `Rendered ${render.layers.join(", ")} for ${boxText(render.region)} at ${render.mmPerPixel} mm/pixel (${render.widthPx} × ${render.heightPx} px)${render.gridMm === undefined ? "" : `, grid every ${render.gridMm} mm`}: ${render.file}`,
						data: json(render),
						images: [png(render.file)],
						...(inAssets ? { changed: refs([args.out as string]) } : {}),
					};
				}),
		}),
		defineEislerTool<{ refs?: string[]; render?: boolean }>({
			name: "pcb_escape_check",
			description: `Check that every pad still to be connected can be routed out, as the pcb.escape gate check does: a track of the net's class width (necked to the pad's narrow side, never below the board minimum) at the net-class clearance must get max(1 mm, 2 × the footprint's pad pitch, at most 2 mm) away from the pad on its layer without crossing another net's pads, tracks, vias or holes, the board edge clearance or a keepout; or a minimum via must fit within that reach, clear on every copper layer, with a way out on another layer. Through-hole pads of other nets block every layer; zones never block. Lists each hemmed-in pad with its nearest obstacle and the gap, numbered; render: true returns the board with each one boxed in red and numbered as in the list. refs checks only those footprints (quick while placing). It looks at one pad at a time: room for one track per pad does not prove there is room for all of them. A pad hemmed in on purpose is waived in ${ESCAPE_WAIVERS_FILE} as [{ "key", "reason" }] with the key printed here. ${UNITS}`,
			effect: "read",
			parameters: object({ refs: { type: "array", minItems: 1, items: { type: "string" }, description: 'Only these footprints, e.g. ["U3"].' }, render: { type: "boolean", description: "Return the board with the hemmed-in pads boxed and numbered." } }),
			execute: (args, context) =>
				guarded(async () => {
					const report = await escapeReport(context.project, deps, args.refs === undefined ? {} : { refs: args.refs });
					const open = report.findings.filter((finding) => !finding.waived);
					const waived = report.findings.filter((finding) => finding.waived);
					const lines = [`${open.length} pad(s) cannot be routed out${waived.length > 0 ? `, ${waived.length} waived` : ""}; ${report.checkedPads} pad(s) still to be connected were checked${args.refs === undefined ? "" : ` on ${args.refs.join(", ")}`} in ${(report.durationMs / 1000).toFixed(1)} s.`];
					open.forEach((finding, index) => lines.push(`  ${index + 1}. ${finding.message} Pad at ${at(finding.at)}. (waiver key: ${finding.key})`));
					for (const finding of waived) lines.push(`  - waived: ${finding.ref} pad ${finding.pad} (${finding.net}): ${finding.reason ?? ""}`);
					for (const issue of escapeSideIssues(report)) lines.push(`${issue.severity === "info" ? "Note" : issue.severity === "warning" ? "Warning" : "Error"}: ${issue.message}`);
					if (report.offBoard.length > 0) lines.push(`Not checked, not on the board: ${report.offBoard.join(", ")}.`);
					const images: ToolImage[] = [];
					if (args.render === true && open.length > 0) {
						try {
							const render = await renderBoard(context.project, deps, { region: findingsRegion(open.map((finding) => finding.box)), padLabels: "auto", overlayBoxes: open.map((finding, index) => ({ box: finding.box, label: String(index + 1) })) });
							images.push(png(render.file));
							lines.push(`Render ${boxText(render.region)}, findings boxed in red and numbered as above: ${render.file}`);
						} catch (error) {
							lines.push(`Render failed: ${message(error)}`);
						}
					}
					return { text: lines.join("\n"), data: json(report), ...(images.length > 0 ? { images } : {}) };
				}),
		}),
	];
	return { name: "kicad-pcb", tools };
}

/** The area around a set of findings: their boxes plus 3 mm, at least 12 mm across. */
function findingsRegion(boxes: readonly Box[]): Box {
	const all = boxOf(boxes.flatMap((entry) => [{ x: entry.x1, y: entry.y1 }, { x: entry.x2, y: entry.y2 }])) as Box;
	const centre = { x: (all.x1 + all.x2) / 2, y: (all.y1 + all.y2) / 2 };
	const [halfW, halfH] = [Math.max((all.x2 - all.x1) / 2 + 3, 6), Math.max((all.y2 - all.y1) / 2 + 3, 6)];
	return { x1: centre.x - halfW, y1: centre.y - halfH, x2: centre.x + halfW, y2: centre.y + halfH };
}

function regionAround(board: Board, target: string): Box {
	const footprints = board.footprints();
	const footprint = footprints.find((candidate) => candidate.ref === target);
	if (footprint) return footprintExtent(footprint);
	const dot = target.lastIndexOf(".");
	const owner: BoardFootprint | undefined = dot > 0 ? footprints.find((candidate) => candidate.ref === target.slice(0, dot)) : undefined;
	const pad = owner?.pads.find((candidate) => candidate.number === target.slice(dot + 1));
	if (pad) return { x1: pad.at.x - pad.size.x / 2, y1: pad.at.y - pad.size.y / 2, x2: pad.at.x + pad.size.x / 2, y2: pad.at.y + pad.size.y / 2 };
	const points = [...footprints.flatMap((candidate) => candidate.pads.filter((entry) => entry.net === target).map((entry) => entry.at)), ...board.tracks().filter((track) => track.net === target).flatMap((track) => [track.from, track.to]), ...board.vias().filter((via) => via.net === target).map((via) => via.at)];
	const region = boxOf(points);
	if (!region) throw new Error(`"${target}" is not a footprint, a pad (REF.PAD) or a net on the board`);
	return region;
}

function describeNet(board: Board, name: string): ToolResult {
	if (!board.nets().includes(name)) throw new Error(`Net "${name}" is not on the board. Nets: ${capped(board.nets(), 80).join(", ")}`);
	const net = netConnectivity(board).find((candidate) => candidate.name === name);
	const pads = board.footprints().flatMap((footprint) => footprint.pads.filter((pad) => pad.net === name && pad.number !== "").map((pad) => padLine(footprint.ref, pad)));
	const tracks = board.tracks().filter((track) => track.net === name);
	const vias = board.vias().filter((via) => via.net === name);
	const zones = board.zones().filter((zone) => zone.net === name);
	const lines = [
		`Net "${name}": ${pads.length} pad(s), ${tracks.length} track segment(s) (${net?.routedLengthMm ?? 0} mm), ${vias.length} via(s), ${zones.length} zone(s), ${net?.airwires.length ?? 0} open connection(s).`,
		...pads.map((line) => `  ${line}`),
		...(net && net.groups.length > 1 ? [`  Copper islands: ${net.groups.map((group) => `{${group.join(", ")}}`).join(" ")}`] : []),
		...(net?.airwires ?? []).map((wire) => `  open: ${airwireLine(wire)}`),
		...capped(tracks.map((track) => `  ${trackLine(track)}`)),
		...vias.map((via) => `  ${viaLine(via)}`),
		...zones.map((zone) => `  zone "${zone.name ?? ""}" on ${zone.layers.join(", ")}${zone.filled ? ", filled" : ", not filled"} uuid ${zone.uuid}`),
	];
	return { text: lines.join("\n"), data: json({ net: name, pads, tracks, vias, zones, airwires: net?.airwires ?? [], groups: net?.groups ?? [] }) };
}

function describeRegion(board: Board, region: Box): ToolResult {
	const area: Box = { x1: Math.min(region.x1, region.x2), y1: Math.min(region.y1, region.y2), x2: Math.max(region.x1, region.x2), y2: Math.max(region.y1, region.y2) };
	const footprints = board.footprints();
	const pads = footprints.flatMap((footprint) => footprint.pads.filter((pad) => pad.number !== "" && boxContainsPoint(area, pad.at)).map((pad) => padLine(footprint.ref, pad)));
	const inside = footprints.filter((footprint) => boxContainsPoint(area, footprint.at));
	const tracks = board.tracks().filter((track) => segmentBoxDistance(track.from, track.to, area) === 0);
	const vias = board.vias().filter((via) => boxContainsPoint(area, via.at));
	const lines = [
		`Region ${boxText(area)}: ${inside.length} footprint anchor(s), ${pads.length} pad(s), ${tracks.length} track segment(s) crossing, ${vias.length} via(s).`,
		...inside.map((footprint) => `  ${footprint.ref} at ${at(footprint.at)} rot ${footprint.rotation}° ${footprint.side}`),
		...capped(pads.map((line) => `  ${line}`)),
		...capped(tracks.map((track) => `  ${trackLine(track)}`)),
		...vias.map((via) => `  ${viaLine(via)}`),
	];
	return { text: lines.join("\n"), data: json({ region: area, footprints: inside.map((footprint) => footprint.ref), pads, tracks, vias }) };
}
