import type { List } from "@eisler/kicad-core";

// ── symbols ──────────────────────────────────────────────────────────

export const PIN_ELECTRICAL_TYPES = [
	"input",
	"output",
	"bidirectional",
	"tri_state",
	"passive",
	"free",
	"unspecified",
	"power_in",
	"power_out",
	"open_collector",
	"open_emitter",
	"no_connect",
] as const;
export type PinElectrical = (typeof PIN_ELECTRICAL_TYPES)[number];

export const PIN_SHAPES = ["line", "inverted", "clock", "inverted_clock", "input_low", "clock_low", "output_low", "edge_clock_high", "non_logic"] as const;
export type PinShape = (typeof PIN_SHAPES)[number];

export interface SymbolPin {
	number: string;
	name: string;
	electrical: PinElectrical;
	shape: PinShape;
	/** 0 = common to all units. */
	unit: number;
	/** The connection end (where a wire attaches), symbol coordinates, Y up. */
	at: { x: number; y: number };
	/** Direction the pin runs from `at` towards the body. */
	angle: 0 | 90 | 180 | 270;
	length: number;
	hidden: boolean;
}

export interface SymbolModel {
	name: string;
	extends?: string;
	unitCount: number;
	/** Reference, Value, Footprint, Datasheet, Description, ki_keywords, ki_fp_filters, … */
	properties: Record<string, string>;
	/** Resolved through `extends`. */
	pins: SymbolPin[];
	flags: { inBom: boolean; onBoard: boolean; excludeFromSim: boolean; power: boolean };
	/** Bounding box of the body graphics (pins excluded), resolved through `extends`. All zero when there are none. */
	bodyBox: { x1: number; y1: number; x2: number; y2: number };
	/** The `(symbol "NAME" …)` list. */
	node: List;
	/** The parent's `(symbol …)` list when the symbol `extends` one found in the same library. */
	parentNode?: List;
}

/** The body graphics `buildSymbol` can draw; `box` is the default. */
export const SYMBOL_GRAPHICS = [
	"box",
	"resistor",
	"capacitor",
	"capacitor-polarized",
	"inductor",
	"diode",
	"led",
	"zener",
	"schottky",
	"tvs",
	"nmos",
	"pmos",
	"npn",
	"pnp",
	"crystal",
	"fuse",
	"ferrite",
	"test-point",
	"mounting-hole",
] as const;
export type SymbolGraphic = (typeof SYMBOL_GRAPHICS)[number];

export interface SymbolSpecPin {
	number: string;
	name: string;
	electrical: PinElectrical;
	shape?: PinShape;
	side: "left" | "right" | "top" | "bottom";
	group?: string;
	hidden?: boolean;
}

export interface SymbolSpec {
	name: string;
	/** "U", "R", "J" … */
	reference: string;
	value?: string;
	description: string;
	keywords?: string;
	datasheet?: string;
	footprint?: string;
	footprintFilters?: string[];
	units: { name?: string; pins: SymbolSpecPin[] }[];
	/** Defaults come from the knowledge style rules. */
	style?: { pinLengthMm?: number; pinPitchMm?: number; bodyWidthMm?: number };
	graphic?: SymbolGraphic;
	/** Power symbol (#PWR): GND, +5V … */
	power?: boolean;
	/** False for a symbol that stands for no purchasable part (mounting hole, fiducial): written as `(in_bom no)`. Default true. */
	inBom?: boolean;
}

// ── footprints ───────────────────────────────────────────────────────

/** Millimetres. */
export interface Box {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
}
export interface Vec3 {
	x: number;
	y: number;
	z: number;
}
export interface Box3 {
	min: Vec3;
	max: Vec3;
}

export interface Pad {
	number: string;
	type: "smd" | "thru_hole" | "np_thru_hole" | "connect";
	shape: "rect" | "roundrect" | "oval" | "circle" | "custom";
	at: { x: number; y: number };
	angle: number;
	size: { x: number; y: number };
	drill?: { x: number; y?: number; oval?: boolean };
	layers: string[];
	roundrectRatio?: number;
	pasteMarginRatio?: number;
	maskMargin?: number;
}

export interface FootprintModel {
	name: string;
	attr: "smd" | "through_hole" | "unspecified";
	/** Every token of `(attr …)`: the type plus flags such as `exclude_from_bom`, `board_only`. */
	attributes: string[];
	description: string;
	tags: string;
	properties: Record<string, string>;
	pads: Pad[];
	courtyard?: Box;
	/** F.Fab graphics. */
	bodyBox?: Box;
	silkBox?: Box;
	padBox: Box;
	models: { path: string; offset: Vec3; scale: Vec3; rotate: Vec3 }[];
	node: List;
}

export interface ThermalPadSpec {
	x: number;
	y: number;
	pasteGrid?: [number, number];
}

export type FootprintSpec =
	| { kind: "chip"; name: string; bodyMm: { l: number; w: number; h: number }; terminalMm: { length: number }; pad: { x: number; y: number; pitch: number }; polarized?: boolean }
	| { kind: "gullwing-dual" | "noleads-dual"; name: string; pins: number; pitch: number; body: { l: number; w: number; h: number }; span: number; pad: { x: number; y: number }; thermalPad?: ThermalPadSpec }
	| { kind: "quad"; name: string; pinsPerSide: [number, number]; pitch: number; body: { l: number; w: number; h: number }; span: [number, number]; pad: { x: number; y: number }; leadless: boolean; thermalPad?: ThermalPadSpec }
	| { kind: "sot"; name: string; pads: { number: string; x: number; y: number; w: number; h: number }[]; body: { l: number; w: number; h: number } }
	| { kind: "header-tht"; name: string; rows: number; cols: number; pitch: number; drill: number; pad: number; body: { l: number; w: number; h: number } }
	| { kind: "mounting-hole"; name: string; drill: number; pad?: number; plated: boolean; keepout?: number }
	| { kind: "custom"; name: string; attr: FootprintModel["attr"]; pads: Pad[]; body: Box & { h: number }; pin1?: { x: number; y: number } };

export interface FootprintOptions {
	description: string;
	tags?: string;
	datasheet?: string;
	/** Model reference; default `${KIPRJMOD}/lib/3d/<Name>.step`. An empty string writes no model. */
	model3d?: string;
	courtyardMarginMm?: number;
}

// ── 3D models ────────────────────────────────────────────────────────

/** A polygon in the XY plane extruded along Z; millimetres, KiCad model frame (X right, Y up, Z away from the board). */
export interface Solid {
	name: string;
	/** RGB, each 0…1. */
	color: [number, number, number];
	profile: { x: number; y: number }[];
	zMin: number;
	zMax: number;
}

// ── facts and lint ───────────────────────────────────────────────────

export interface ItemFacts {
	kind: "symbol" | "footprint" | "model3d";
	name: string;
	contentHash: string;
	table: Record<string, string | number>[];
	summary: Record<string, string | number>;
}

export interface LintIssue {
	ruleId: string;
	severity: "error" | "warning" | "not-checked";
	message: string;
}
