import type { FootprintOptions, FootprintSpec, SymbolSpec, SymbolSpecPin } from "@eisler/kicad-lib";
import { PRODUCTS } from "./fixtures.js";

/**
 * The demo design, "status LED board": a 2-pin header (5 V, GND), one 0603 resistor, one 0603 LED and two M2
 * mounting holes on a 20 x 15 mm two-layer board. Deliberately trivial and nothing like the owner's first project.
 */
export const DEMO_PROJECT = { name: "Status LED board", slug: "status-led-board", feature: "led-indicator", revision: "A", quantityBuilt: 10 } as const;

export const DEMO_BRIEF = `A tiny status LED board for the bench. It gets 5 V and ground on a two-pin 2.54 mm header and lights one
red LED at roughly 10 mA. Two M2 mounting holes, 20 x 15 mm, two layers. Ten boards, as cheap as is reasonable,
built and assembled at JLCPCB. (This is the Eisler end-to-end demo: every datasheet and price in it is fictitious.)
`;

const pin = (number: string, name: string, side: SymbolSpecPin["side"], electrical: SymbolSpecPin["electrical"] = "passive"): SymbolSpecPin => ({ number, name, electrical, side });

/** Where a stored datasheet lives in the library: `datasheets/<manufacturer>/<mpn>.pdf`. */
const fileSafe = (name: string): string => name.trim().replace(/[^A-Za-z0-9._+-]/g, "_");
export const datasheetDocument = (product: { manufacturer: string; mpn: string }): string => `datasheets/${fileSafe(product.manufacturer)}/${fileSafe(product.mpn)}.pdf`;

const chip = (name: string, heightMm: number, polarized: boolean): FootprintSpec => ({
	kind: "chip",
	name,
	bodyMm: { l: 1.6, w: 0.8, h: heightMm },
	terminalMm: { length: 0.3 },
	pad: { x: 0.9, y: 0.95, pitch: 1.65 },
	...(polarized ? { polarized: true } : {}),
});

export interface LibraryItemSet {
	readonly symbol: SymbolSpec;
	readonly footprint?: { spec: FootprintSpec; options: FootprintOptions };
	/** True when the footprint has a 3D model (built from the same footprint spec). */
	readonly model: boolean;
}

export const NAMES = {
	resistorIpn: "RES-0603-330R-F",
	ledIpn: "DIO-00001",
	headerIpn: "CON-00001",
	holeSymbol: "MountingHole",
	holeFootprint: "MountingHole_2.2mm_M2",
	powerSymbols: ["GND", "+5V", "PWR_FLAG"],
} as const;

/** The seeded part: already in the library, verified, when the run starts (the reuse path). */
export const RESISTOR: LibraryItemSet = {
	symbol: { name: "R", reference: "R", description: "Resistor", graphic: "resistor", units: [{ pins: [pin("1", "", "top"), pin("2", "", "bottom")] }] },
	footprint: { spec: chip("R_0603_1608Metric", 0.45, false), options: { description: "Chip resistor, 0603 (1608 metric)", tags: "resistor 0603" } },
	model: true,
};

/** Everything the concept stage creates from scratch (the creation path). */
export const LED: LibraryItemSet = {
	symbol: {
		name: "LED",
		reference: "D",
		description: "Light emitting diode",
		graphic: "led",
		datasheet: datasheetDocument(PRODUCTS.led),
		units: [{ pins: [pin("1", "K", "left"), pin("2", "A", "right")] }],
	},
	footprint: { spec: chip("LED_0603_1608Metric", 0.6, true), options: { description: "LED, 0603 (1608 metric), cathode at pad 1", tags: "LED 0603", datasheet: datasheetDocument(PRODUCTS.led) } },
	model: true,
};

export const HEADER: LibraryItemSet = {
	symbol: {
		name: "Conn_01x02",
		reference: "J",
		description: "Connector, single row, 2 pins",
		datasheet: datasheetDocument(PRODUCTS.header),
		units: [{ pins: [pin("1", "Pin_1", "right"), pin("2", "Pin_2", "right")] }],
	},
	footprint: {
		spec: { kind: "header-tht", name: "PinHeader_1x02_P2.54mm_Vertical", rows: 2, cols: 1, pitch: 2.54, drill: 1.0, pad: 1.7, body: { l: 5.08, w: 2.54, h: 8.5 } },
		options: { description: "Pin header, 1x02, 2.54 mm pitch, vertical, through hole", tags: "pin header 1x02 2.54mm", datasheet: datasheetDocument(PRODUCTS.header) },
	},
	model: true,
};

/** A board feature, not a part: `in_bom no`, no part number; its drawing is named in the `Datasheet` property. */
export const HOLE: LibraryItemSet = {
	symbol: {
		name: NAMES.holeSymbol,
		reference: "H",
		description: "Mounting hole, M2, unplated",
		graphic: "mounting-hole",
		inBom: false,
		footprint: NAMES.holeFootprint,
		datasheet: datasheetDocument(PRODUCTS.hole),
		units: [{ pins: [] }],
	},
	footprint: {
		spec: { kind: "mounting-hole", name: NAMES.holeFootprint, drill: 2.2, plated: false, keepout: 4.4 },
		options: { description: "Mounting hole 2.2 mm for M2, unplated", tags: "mounting hole M2", datasheet: datasheetDocument(PRODUCTS.hole) },
	},
	model: false,
};

export const POWER_SYMBOLS: SymbolSpec[] = [
	{ name: "GND", reference: "#PWR", description: "Power symbol creating the net GND", power: true, units: [{ pins: [] }] },
	{ name: "+5V", reference: "#PWR", description: "Power symbol creating the net +5V", power: true, units: [{ pins: [] }] },
	{ name: "PWR_FLAG", reference: "#FLG", description: "Power flag: tells ERC that the net is driven from outside the sheet", power: true, units: [{ pins: [pin("1", "pwr", "bottom", "power_out")] }] },
];

/** Board geometry in board file millimetres. */
export const BOARD = {
	origin: { x: 100, y: 100 },
	width: 20,
	height: 15,
	holes: { H1: { x: 103, y: 103 }, H2: { x: 117, y: 112 } },
	header: { x: 103.5, y: 108.5 },
	resistor: { x: 109.5, y: 105 },
	led: { x: 114, y: 105 },
	/** The +5 V track width `pcb/plan.md` states, and the too-narrow one the first routing attempt draws. */
	plannedTrackMm: 0.5,
	firstTrackMm: 0.25,
} as const;

/** LED resistor calculation: (5 V - 2.0 V) / 330 ohm = 9.09 mA. */
export const LED_CALC = { supplyV: 5, forwardV: 2.0, resistanceOhm: 330, minMa: 5, maxMa: 15 } as const;

export const unitCost = (): number => Number((PRODUCTS.resistor.unitPrice + PRODUCTS.led.unitPrice + PRODUCTS.header.unitPrice).toFixed(4));
