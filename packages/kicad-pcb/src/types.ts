import type { KicadRunner } from "@eisler/kicad-runner";
import type { FabProfile } from "@eisler/knowledge";

/** Millimetres in board file coordinates: origin top-left of the page, X right, Y down. */
export interface Pt {
	x: number;
	y: number;
}
export interface Box {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
}
export type Side = "front" | "back";

export interface BoardPad {
	number: string;
	/** Empty when the pad has no net. */
	net: string;
	/** Absolute pad centre. */
	at: Pt;
	/** Extent along board X and Y (already turned for 90° / 270° pads; the pad's own size otherwise). */
	size: Pt;
	layers: string[];
	/** Smallest drill dimension for a drilled pad. */
	drill?: number;
	uuid: string;
}

export interface BoardFootprint {
	ref: string;
	value: string;
	libId: string;
	at: Pt;
	/** Degrees counter-clockwise, as KiCad stores it in `(at x y rotation)`. */
	rotation: number;
	side: Side;
	uuid: string;
	/** `(path "…")`: the schematic symbol this footprint belongs to; empty for a board-only footprint. */
	schematicPath: string;
	pads: BoardPad[];
	/** Bounding box of the courtyard graphics, absolute. */
	courtyard?: Box;
	locked: boolean;
}

export interface BoardTrack {
	net: string;
	layer: string;
	width: number;
	from: Pt;
	to: Pt;
	uuid: string;
}
export interface BoardVia {
	net: string;
	at: Pt;
	size: number;
	drill: number;
	layers: [string, string];
	uuid: string;
}
export interface BoardZone {
	net: string;
	layers: string[];
	name?: string;
	priority: number;
	outline: Pt[];
	filled: boolean;
	/** True for a rule area (keepout): it carries no copper. */
	keepout: boolean;
	uuid: string;
}
export interface BoardOutline {
	/** True when every `Edge.Cuts` item belongs to a closed loop and at least one loop exists. */
	closed: boolean;
	/** Bounding box of the largest loop. */
	bbox?: Box;
	/** Closed loops as point lists (arcs and circles approximated), largest first. Open chains are not listed. */
	loops: Pt[][];
}

export interface BoardDoc {
	readonly path: string;
	layers(): { id: number; name: string; type: string }[];
	copperLayers(): string[];
	outline(): BoardOutline;
	footprints(): BoardFootprint[];
	tracks(): BoardTrack[];
	vias(): BoardVia[];
	zones(): BoardZone[];
	nets(): string[];
}

export interface BoardDeps {
	kicad: KicadRunner;
	fab: () => FabProfile;
}

export type PadRef = string;

export interface StackupLayer {
	name: string;
	type: "copper" | "core" | "prepreg" | "mask" | "silk" | "paste";
	thicknessMm?: number;
	material?: string;
	epsilonR?: number;
	lossTangent?: number;
}

export interface NetClass {
	name: string;
	trackWidthMm: number;
	clearanceMm: number;
	viaDiameterMm: number;
	viaDrillMm: number;
	diffPairWidthMm?: number;
	diffPairGapMm?: number;
}

export interface Changed {
	changed: boolean;
	/** Project-relative paths of the files this call wrote. */
	files: string[];
	warnings: string[];
}

export type OutlineShape =
	| { kind: "rect"; x: number; y: number; w: number; h: number; cornerRadius?: number }
	| { kind: "polygon"; points: Pt[] }
	| { kind: "circle"; center: Pt; radius: number };
export type OutlineCutout = { kind: "circle"; center: Pt; radius: number } | { kind: "polygon"; points: Pt[] };

export interface CreateBoardInput {
	copperLayers: 2 | 4 | 6;
	thicknessMm: number;
	stackup?: StackupLayer[];
	title?: string;
	revision?: string;
}
export interface SetOutlineInput {
	shape: OutlineShape;
	cutouts?: OutlineCutout[];
}
export interface SetRulesInput {
	netClasses: NetClass[];
	assignments?: { pattern: string; netClass: string }[];
	/** `.kicad_dru` rules appended after the fab rules. Every overriding rule must carry a `(condition …)`. */
	extraRules?: string;
}
export interface PlaceInput {
	ref: string;
	at: Pt;
	rotation?: number;
	side?: Side;
	lock?: boolean;
}
export interface RouteInput {
	net: string;
	layer: string;
	widthMm?: number;
	points: (Pt | PadRef)[];
	key?: string;
}
export interface ViaInput {
	net: string;
	at: Pt;
	sizeMm?: number;
	drillMm?: number;
	layers?: [string, string];
	key?: string;
}
export interface ZoneInput {
	net: string;
	layers: string[];
	outline: Pt[] | "board";
	name: string;
	priority?: number;
	clearanceMm?: number;
	minThicknessMm?: number;
	thermalRelief?: boolean;
}
export type KeepoutRule = "tracks" | "vias" | "copperpour" | "footprints";
export interface KeepoutInput {
	name: string;
	layers: string[];
	outline: Pt[];
	no: KeepoutRule[];
}
export interface RemoveInput {
	uuids?: string[];
	net?: string;
	layer?: string;
	within?: Box;
	kinds?: ("track" | "via" | "zone")[];
}
export interface TextInput {
	key: string;
	text: string;
	at: Pt;
	layer: string;
	sizeMm?: number;
	rotation?: number;
}
export interface DimensionInput {
	key: string;
	from: Pt;
	to: Pt;
	offsetMm: number;
	layer?: string;
}
export interface MoveRefTextInput {
	ref: string;
	at: Pt;
	rotation?: number;
	hide?: boolean;
}

/** One route of a batch (`routeMany`): drawn, with what it drew, or refused with the reason (nothing of it written). */
export type RouteOutcome = { net: string; layer: string; key?: string } & (
	| { ok: true; segments: number; uuids: string[]; lengthMm: number; changed: boolean; warnings: string[] }
	| { ok: false; error: string }
);

/** One via of a batch (`viaMany`). */
export type ViaOutcome = { net: string; at: Pt; key?: string } & ({ ok: true; uuid: string; changed: boolean; warnings: string[] } | { ok: false; error: string });

/** Where a placed footprint ended up, reported by `place`. */
export interface Placement {
	ref: string;
	at: Pt;
	rotation: number;
	side: Side;
	courtyard?: Box;
	/** Courtyard (or the pads, without one) entirely inside the board outline. Undefined when there is no closed outline. */
	insideOutline?: boolean;
}

export interface BoardEditor {
	createBoard(input: CreateBoardInput): Promise<Changed>;
	setOutline(input: SetOutlineInput): Promise<Changed>;
	setRules(input: SetRulesInput): Promise<Changed>;
	syncFromSchematic(input?: { parkAt?: Pt }): Promise<Changed & { added: string[]; removed: string[]; netChanges: number }>;
	place(input: PlaceInput[]): Promise<Changed & { placements: Placement[] }>;
	route(input: RouteInput): Promise<Changed & { segments: number; uuids: string[]; lengthMm: number }>;
	/** Several routes in order, one load and one save; a refused route is reported and the others still drawn. */
	routeMany(input: RouteInput[]): Promise<Changed & { routes: RouteOutcome[] }>;
	via(input: ViaInput): Promise<Changed & { uuid: string }>;
	/** Several vias in order, one load and one save; a refused via is reported and the others still placed. */
	viaMany(input: ViaInput[]): Promise<Changed & { vias: ViaOutcome[] }>;
	zone(input: ZoneInput): Promise<Changed & { uuid: string }>;
	keepout(input: KeepoutInput): Promise<Changed & { uuid: string }>;
	fillZones(): Promise<Changed>;
	remove(input: RemoveInput): Promise<Changed & { removed: number }>;
	text(input: TextInput): Promise<Changed>;
	dimension(input: DimensionInput): Promise<Changed>;
	moveRefText(input: MoveRefTextInput): Promise<Changed>;
}

export interface BoardSummary {
	outline: { widthMm: number; heightMm: number; areaMm2: number; closed: boolean };
	layers: string[];
	stackup: StackupLayer[];
	footprints: { ref: string; at: Pt; rotation: number; side: Side; placed: boolean; bbox: Box }[];
	nets: { name: string; netClass: string; pads: string[]; routedLengthMm: number; viaCount: number; airwires: { from: string; to: string; lengthMm: number }[] }[];
	unplaced: string[];
	unroutedConnections: number;
}
