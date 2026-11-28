import { houseStyle } from "./style.js";
import type { PinElectrical, PinShape, SymbolGraphic, SymbolSpec, SymbolSpecPin } from "./types.js";

type Point = [number, number];
type Fill = "none" | "outline" | "background";

export type Primitive =
	| { kind: "rectangle"; x1: number; y1: number; x2: number; y2: number; fill?: Fill }
	| { kind: "polyline"; points: Point[]; fill?: Fill }
	| { kind: "arc"; start: Point; mid: Point; end: Point; fill?: Fill }
	| { kind: "circle"; cx: number; cy: number; r: number; fill?: Fill };

export interface PlacedPin {
	number: string;
	name: string;
	electrical: PinElectrical;
	shape?: PinShape | undefined;
	hidden?: boolean | undefined;
	x: number;
	y: number;
	angle: 0 | 90 | 180 | 270;
	length: number;
}

export interface GraphicLayout {
	primitives: Primitive[];
	pins: PlacedPin[];
	/** Extent of the body graphics. */
	box: { x1: number; y1: number; x2: number; y2: number };
}

const line = (...points: Point[]): Primitive => ({ kind: "polyline", points });
const filled = (...points: Point[]): Primitive => ({ kind: "polyline", points, fill: "outline" });

function extent(primitives: readonly Primitive[]): GraphicLayout["box"] {
	const xs: number[] = [];
	const ys: number[] = [];
	for (const p of primitives) {
		if (p.kind === "rectangle") xs.push(p.x1, p.x2), ys.push(p.y1, p.y2);
		else if (p.kind === "polyline") for (const [x, y] of p.points) xs.push(x), ys.push(y);
		else if (p.kind === "arc") for (const [x, y] of [p.start, p.mid, p.end]) xs.push(x), ys.push(y);
		else xs.push(p.cx - p.r, p.cx + p.r), ys.push(p.cy - p.r, p.cy + p.r);
	}
	return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
}

function placed(pin: SymbolSpecPin, x: number, y: number, angle: PlacedPin["angle"], length: number): PlacedPin {
	return { number: pin.number, name: pin.name, electrical: pin.electrical, shape: pin.shape, hidden: pin.hidden, x, y, angle, length };
}

function pinsOf(spec: SymbolSpec, graphic: string, count: number | number[]): SymbolSpecPin[] {
	const pins = spec.units[0]?.pins ?? [];
	const allowed = Array.isArray(count) ? count : [count];
	if (!allowed.includes(pins.length)) throw new Error(`buildSymbol: graphic "${graphic}" needs ${allowed.join(" or ")} pin(s); "${spec.name}" has ${pins.length}`);
	return pins;
}

/** Body half-extent of the two-terminal and transistor graphics: one pin-grid step. */
const half = (): number => houseStyle().symbol.pinGrid;

interface Pole {
	/** What the terminal is, for the error message. */
	label: string;
	/** Pin names (upper case) that identify it; the first is the one the message recommends. */
	names: readonly string[];
}

const CATHODE: Pole = { label: "cathode", names: ["K", "C", "CATHODE", "KATHODE"] };
const ANODE: Pole = { label: "anode", names: ["A", "ANODE"] };
const POSITIVE: Pole = { label: "positive terminal", names: ["+", "P", "POS", "POSITIVE"] };
const NEGATIVE: Pole = { label: "negative terminal", names: ["-", "N", "NEG", "NEGATIVE"] };

/**
 * The two pins of a polarised two-terminal part as [first pole, second pole], told apart by their names and
 * never by their order in the spec: pin names and numbers are hidden on these symbols, so a part whose datasheet
 * pin 1 is the anode would otherwise come out reversed with nothing on the symbol or in its pin table to show it.
 * Refuses when the names do not say which pin is which.
 */
function polarPins(spec: SymbolSpec, graphic: string, first: Pole, second: Pole): [SymbolSpecPin, SymbolSpecPin] {
	const pins = pinsOf(spec, graphic, 2);
	const named = (pole: Pole): SymbolSpecPin[] => pins.filter((pin) => pole.names.includes(pin.name.trim().toUpperCase()));
	const [firsts, seconds] = [named(first), named(second)];
	if (firsts.length !== 1 || seconds.length !== 1) {
		const found = pins.map((pin) => `${pin.number}: ${JSON.stringify(pin.name)}`).join(", ");
		throw new Error(
			`buildSymbol: graphic "${graphic}" places its pins by name, not by order: "${spec.name}" needs one pin named "${first.names[0]}" (${first.label}) and one named "${second.names[0]}" (${second.label}); got ${found}. Take the pin numbers from the datasheet and name each pin for what it is.`,
		);
	}
	return [firsts[0] as SymbolSpecPin, seconds[0] as SymbolSpecPin];
}

/**
 * Vertical two-terminal part (sym.two-terminal-orientation): the first pin is at the top, the second at the
 * bottom — the spec's order, or for a polarised part (`poles`) the pins named for the positive and the negative
 * terminal. The body spans one grid step either side of the origin.
 */
function vertical(spec: SymbolSpec, graphic: string, pinLength: number, primitives: Primitive[], poles?: [Pole, Pole]): GraphicLayout {
	const [first, second] = poles ? polarPins(spec, graphic, ...poles) : (pinsOf(spec, graphic, 2) as [SymbolSpecPin, SymbolSpecPin]);
	const h = half();
	return { primitives, pins: [placed(first, 0, h + pinLength, 270, pinLength), placed(second, 0, -h - pinLength, 90, pinLength)], box: extent(primitives) };
}

/**
 * Horizontal diode family: the pin named K (cathode) is on the left, the pin named A (anode) on the right,
 * whatever their numbers and order in the spec; the triangle points at the cathode bar.
 */
function diode(spec: SymbolSpec, graphic: string, pinLength: number, bar: Point[], extra: Primitive[] = []): GraphicLayout {
	const [cathode, anode] = polarPins(spec, graphic, CATHODE, ANODE);
	const h = half();
	const primitives: Primitive[] = [
		line([-h, 0], [-1.27, 0]),
		line(...bar),
		line([1.27, 1.27], [1.27, -1.27], [-1.27, 0], [1.27, 1.27]),
		line([1.27, 0], [h, 0]),
		...extra,
	];
	return { primitives, pins: [placed(cathode, -h - pinLength, 0, 0, pinLength), placed(anode, h + pinLength, 0, 180, pinLength)], box: extent(primitives) };
}

/** Finds the spec pin for a transistor terminal by the first letter of its name, else by position. */
function terminal(pins: readonly SymbolSpecPin[], letter: string, index: number): SymbolSpecPin {
	const byName = pins.filter((pin) => pin.name.toUpperCase().startsWith(letter));
	return byName.length === 1 ? (byName[0] as SymbolSpecPin) : (pins[index] as SymbolSpecPin);
}

/**
 * Three-terminal transistor: control pin (G or B) on the left, D or C at the top right, S or E at the bottom
 * right. Pins are matched by the first letter of their name (G/D/S, B/C/E); when names do not identify them the
 * spec order is control, top, bottom.
 */
function transistor(spec: SymbolSpec, graphic: string, pinLength: number, letters: [string, string, string], primitives: Primitive[]): GraphicLayout {
	const pins = pinsOf(spec, graphic, 3);
	const [control, top, bottom] = letters.map((letter, index) => terminal(pins, letter, index)) as [SymbolSpecPin, SymbolSpecPin, SymbolSpecPin];
	if (new Set([control, top, bottom]).size !== 3) throw new Error(`buildSymbol: graphic "${graphic}" could not tell the pins of "${spec.name}" apart; name them ${letters.join(", ")}`);
	const h = half();
	return {
		primitives,
		pins: [placed(control, -h - pinLength, 0, 0, pinLength), placed(top, h, h + pinLength, 270, pinLength), placed(bottom, h, -h - pinLength, 90, pinLength)],
		box: extent(primitives),
	};
}

function mosfet(channel: "n" | "p"): Primitive[] {
	const arrow = channel === "n" ? filled([1.016, 0], [2.032, 0.381], [2.032, -0.381], [1.016, 0]) : filled([2.286, 0], [1.27, 0.381], [1.27, -0.381], [2.286, 0]);
	return [
		line([-2.54, 0], [0.254, 0]),
		line([0.254, 1.905], [0.254, -1.905]),
		line([0.762, 2.286], [0.762, 1.27]),
		line([0.762, 0.508], [0.762, -0.508]),
		line([0.762, -1.27], [0.762, -2.286]),
		line([0.762, 1.778], [2.54, 1.778], [2.54, 2.54]),
		line([0.762, -1.778], [2.54, -1.778], [2.54, -2.54]),
		line([0.762, 0], [2.54, 0], [2.54, -1.778]),
		arrow,
	];
}

function bjt(type: "npn" | "pnp"): Primitive[] {
	const arrow = type === "npn" ? filled([2.54, -2.54], [1.969, -1.635], [1.511, -2.245], [2.54, -2.54]) : filled([0.508, -1.016], [1.537, -1.311], [1.079, -1.921], [0.508, -1.016]);
	return [line([-2.54, 0], [0, 0]), line([0, 1.905], [0, -1.905]), line([0, 0.635], [2.54, 2.54]), line([0, -0.635], [2.54, -2.54]), arrow];
}

const CAPACITOR: Primitive[] = [line([0, 2.54], [0, 0.635]), line([-2.032, 0.635], [2.032, 0.635]), line([-2.032, -0.635], [2.032, -0.635]), line([0, -0.635], [0, -2.54])];
const LED_ARROWS: Primitive[] = [
	line([-0.508, 1.778], [-1.778, 3.048]),
	line([-1.778, 2.286], [-1.778, 3.048], [-1.016, 3.048]),
	line([0.762, 1.778], [-0.508, 3.048]),
	line([-0.508, 2.286], [-0.508, 3.048], [0.254, 3.048]),
];

/**
 * IEC-tradition graphics for discrete parts, drawn around the origin with every pin end on the pin grid.
 * Not drawn: the body diode of power MOSFETs and enclosing circles (iec.transistor asks for neither by check).
 */
export function discreteGraphic(graphic: Exclude<SymbolGraphic, "box">, spec: SymbolSpec, pinLength: number): GraphicLayout {
	const h = half();
	switch (graphic) {
		case "resistor":
			return vertical(spec, graphic, pinLength, [{ kind: "rectangle", x1: -1.27, y1: -h, x2: 1.27, y2: h }]);
		case "fuse":
			return vertical(spec, graphic, pinLength, [{ kind: "rectangle", x1: -1.27, y1: -h, x2: 1.27, y2: h }, line([0, h], [0, -h])]);
		case "ferrite":
			return vertical(spec, graphic, pinLength, [{ kind: "rectangle", x1: -1.27, y1: -h, x2: 1.27, y2: h }, line([-1.905, -1.27], [1.905, 1.27])]);
		case "capacitor":
			return vertical(spec, graphic, pinLength, [...CAPACITOR]);
		case "capacitor-polarized":
			return vertical(spec, graphic, pinLength, [...CAPACITOR, line([-1.778, 1.651], [-0.762, 1.651]), line([-1.27, 2.159], [-1.27, 1.143])], [POSITIVE, NEGATIVE]);
		case "inductor":
			return vertical(spec, graphic, pinLength, [0, 1, 2, 3].map((i) => ({ kind: "arc", start: [0, h - 1.27 * i - 1.27], mid: [0.635, h - 1.27 * i - 0.635], end: [0, h - 1.27 * i] }) satisfies Primitive));
		case "crystal":
			return vertical(spec, graphic, pinLength, [
				line([0, h], [0, 1.27]),
				line([-1.905, 1.27], [1.905, 1.27]),
				line([-2.54, 0.635], [2.54, 0.635], [2.54, -0.635], [-2.54, -0.635], [-2.54, 0.635]),
				line([-1.905, -1.27], [1.905, -1.27]),
				line([0, -1.27], [0, -h]),
			]);
		case "diode":
			return diode(spec, graphic, pinLength, [[-1.27, 1.27], [-1.27, -1.27]]);
		case "led":
			return diode(spec, graphic, pinLength, [[-1.27, 1.27], [-1.27, -1.27]], LED_ARROWS);
		case "zener":
			return diode(spec, graphic, pinLength, [[-0.762, 1.27], [-1.27, 1.27], [-1.27, -1.27], [-1.778, -1.27]]);
		case "schottky":
			return diode(spec, graphic, pinLength, [[-0.762, 1.016], [-0.762, 1.27], [-1.27, 1.27], [-1.27, -1.27], [-1.778, -1.27], [-1.778, -1.016]]);
		case "tvs":
			return diode(spec, graphic, pinLength, [[-0.762, 1.778], [-1.27, 1.27], [-1.27, -1.27], [-1.778, -1.778]]);
		case "nmos":
			return transistor(spec, graphic, pinLength, ["G", "D", "S"], mosfet("n"));
		case "pmos":
			return transistor(spec, graphic, pinLength, ["G", "D", "S"], mosfet("p"));
		case "npn":
			return transistor(spec, graphic, pinLength, ["B", "C", "E"], bjt("npn"));
		case "pnp":
			return transistor(spec, graphic, pinLength, ["B", "C", "E"], bjt("pnp"));
		case "test-point": {
			const [pin] = pinsOf(spec, graphic, 1) as [SymbolSpecPin];
			const primitives: Primitive[] = [{ kind: "circle", cx: 0, cy: 0.762, r: 0.762 }];
			return { primitives, pins: [placed(pin, 0, -pinLength, 90, pinLength)], box: extent(primitives) };
		}
		case "mounting-hole": {
			const pins = pinsOf(spec, graphic, [0, 1]);
			const primitives: Primitive[] = [
				{ kind: "circle", cx: 0, cy: 0, r: h },
				{ kind: "circle", cx: 0, cy: 0, r: 1.27 },
			];
			return { primitives, pins: pins.map((pin) => placed(pin, 0, -h - pinLength, 90, pinLength)), box: extent(primitives) };
		}
	}
}

/** True for names that denote a ground or negative rail, which iec.ground draws pointing down. */
function pointsDown(name: string): boolean {
	return /GND|VSS|VEE|EARTH/i.test(name) || name.startsWith("-");
}

/**
 * Power symbol: ground and negative rails are horizontal bars pointing down, supplies a bar on a stem pointing up
 * (iec.ground). One zero-length pin at the origin, named after the symbol so the net takes that name. The spec's
 * first pin supplies number and electrical type (`power_out` for PWR_FLAG); without pins it is `1`, `power_in`.
 */
export function powerGraphic(spec: SymbolSpec): GraphicLayout {
	const pins = spec.units[0]?.pins ?? [];
	if (spec.units.length !== 1 || pins.length > 1) throw new Error(`buildSymbol: power symbol "${spec.name}" has one unit with at most one pin`);
	const down = pointsDown(spec.name);
	const primitives: Primitive[] = down
		? [line([0, 0], [0, -1.27]), line([-1.27, -1.27], [1.27, -1.27]), line([-0.762, -1.778], [0.762, -1.778]), line([-0.254, -2.286], [0.254, -2.286])]
		: [line([0, 0], [0, 1.905]), line([-1.27, 1.905], [1.27, 1.905])];
	const pin: PlacedPin = {
		number: pins[0]?.number ?? "1",
		name: spec.value ?? spec.name,
		electrical: pins[0]?.electrical ?? "power_in",
		shape: pins[0]?.shape,
		x: 0,
		y: 0,
		angle: down ? 270 : 90,
		length: 0,
	};
	return { primitives, pins: [pin], box: extent(primitives) };
}
