import { PART_CLASSES } from "@eisler/contracts";
import type { PartClass } from "@eisler/contracts";

/** Specification of a generic part; the internal part number is computed from it (PLAN §5.2). */
export type GenericSpec =
	| { class: "RES"; package: string; resistanceOhm: number; /** Required except for a 0 Ω jumper, where it is ignored. */ tolerancePct?: number; powerW?: number; tcrPpm?: number }
	| { class: "CAP"; package: string; capacitanceF: number; tolerancePct: number; voltageV: number; dielectric: string };

/** IEC 60062 tolerance letters. */
const TOLERANCE_LETTERS: readonly (readonly [string, number])[] = [
	["B", 0.1],
	["C", 0.25],
	["D", 0.5],
	["F", 1],
	["G", 2],
	["J", 5],
	["K", 10],
	["M", 20],
];

/** RKM multiplier letters, smallest first. In a capacitor code `M` is milli; in a resistor code it is mega. */
const RESISTOR_MULTIPLIERS: readonly (readonly [string, number])[] = [
	["L", 1e-3],
	["R", 1],
	["K", 1e3],
	["M", 1e6],
	["G", 1e9],
];
const CAPACITOR_MULTIPLIERS: readonly (readonly [string, number])[] = [
	["P", 1e-12],
	["N", 1e-9],
	["U", 1e-6],
	["M", 1e-3],
];

/** Rated power of a thick-film chip resistor by imperial package code; omitted from the IPN when it applies. */
export const STANDARD_RESISTOR_POWER_W: Readonly<Record<string, number>> = {
	"01005": 0.031,
	"0201": 0.05,
	"0402": 0.0625,
	"0603": 0.1,
	"0805": 0.125,
	"1206": 0.25,
	"1210": 0.5,
	"2010": 0.75,
	"2512": 1,
};
export const DEFAULT_TCR_PPM = 100;

const PACKAGE_PATTERN = /^\d{4,5}$/;
const DIELECTRIC_PATTERN = /^[A-Z0-9]{2,4}$/;
const SPECIFIC_IPN = /^([A-Z]{3})-(\d{5})$/;

/** Value code of a 0 Ω jumper; such a number has no tolerance segment. */
const JUMPER_CODE = "0R00";
const PICOFARAD = 1e-12;
const MIN_CAPACITANCE_F = 0.1 * PICOFARAD;

const nearlyEqual = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));

/** Plain decimal text of a positive number with float noise removed (`0.1 + 0.2` → `0.3`). */
function decimalText(value: number): string {
	return String(Number(value.toPrecision(12)));
}

/**
 * IEC 60062 RKM code with exactly three significant digits and the multiplier letter in place of the decimal
 * point: 10 000 → `10K0`, 4.7e-6 → `4U70`. Values that need a fourth digit are rejected. Two forms start with a
 * zero: a 0 Ω jumper is `0R00`, and a capacitance from 0.1 pF to below 1 pF is `0P50` (hundredths of a picofarad).
 */
export function valueCode(value: number, kind: "RES" | "CAP"): string {
	const what = kind === "RES" ? "resistance (ohm)" : "capacitance (F)";
	if (kind === "RES" && value === 0) return JUMPER_CODE;
	if (!Number.isFinite(value) || value <= 0) throw new Error(`${what} must be a positive number${kind === "RES" ? " or 0 for a jumper" : ""}, got ${value}`);
	if (kind === "CAP" && value < PICOFARAD * (1 - 1e-9)) return subPicofaradCode(value);
	const multipliers = kind === "RES" ? RESISTOR_MULTIPLIERS : CAPACITOR_MULTIPLIERS;
	const rounded = Number(value.toPrecision(3));
	if (!nearlyEqual(rounded, value)) {
		throw new Error(`${what} ${value} needs more than three significant digits; the part number scheme encodes three (nearest: ${rounded})`);
	}
	const pick = [...multipliers].reverse().find(([, factor]) => rounded / factor >= 1 - 1e-9) ?? multipliers[0];
	if (!pick) throw new Error("no multiplier table");
	const [letter, factor] = pick;
	const mantissa = Number((rounded / factor).toPrecision(3));
	if (mantissa >= 1000 || mantissa < 1) throw new Error(`${what} ${value} is outside the range the part number scheme encodes`);
	const [whole = "", fraction = ""] = mantissa.toFixed(2).split(".");
	return `${whole}${letter}${fraction.slice(0, 3 - whole.length)}`;
}

/** `0P50` for 0.5 pF: a leading zero, `P` as the decimal point, hundredths of a picofarad. */
function subPicofaradCode(value: number): string {
	if (value < MIN_CAPACITANCE_F * (1 - 1e-9)) throw new Error(`capacitance (F) ${value} is below 0.1 pF, the smallest value the part number scheme encodes`);
	const hundredths = Math.round(value / (PICOFARAD / 100));
	if (!nearlyEqual(hundredths * (PICOFARAD / 100), value)) {
		throw new Error(`capacitance (F) ${value} is not a multiple of 0.01 pF; below 1 pF the part number scheme encodes two decimals (nearest: ${hundredths / 100} pF)`);
	}
	return `0P${String(hundredths).padStart(2, "0")}`;
}

/** Inverse of {@link valueCode}. */
export function parseValueCode(code: string, kind: "RES" | "CAP"): number {
	if (kind === "RES" && code === JUMPER_CODE) return 0;
	const subPicofarad = kind === "CAP" ? /^0P([1-9]\d)$/.exec(code) : null;
	if (subPicofarad) return Number((Number(subPicofarad[1]) * (PICOFARAD / 100)).toPrecision(3));
	const multipliers = kind === "RES" ? RESISTOR_MULTIPLIERS : CAPACITOR_MULTIPLIERS;
	const match = /^(\d{1,3})([A-Z])(\d{0,2})$/.exec(code);
	const factor = multipliers.find(([letter]) => letter === match?.[2])?.[1];
	if (!match || factor === undefined || (match[1] ?? "").length + (match[3] ?? "").length !== 3 || (match[1] ?? "").startsWith("0")) {
		throw new Error(`"${code}" is not a three-digit RKM value code for a ${kind === "RES" ? "resistor" : "capacitor"}`);
	}
	return Number((Number(`${match[1]}.${match[3] || "0"}`) * factor).toPrecision(3));
}

function requiredTolerance(percent: number | undefined): number {
	if (percent === undefined) throw new Error("tolerancePct is required (only a 0 Ω jumper has none)");
	return percent;
}

function toleranceLetter(tolerancePct: number | undefined): string {
	const percent = requiredTolerance(tolerancePct);
	const letter = TOLERANCE_LETTERS.find(([, value]) => nearlyEqual(value, percent))?.[0];
	if (!letter) throw new Error(`tolerance ${percent} % has no IEC 60062 letter; allowed: ${TOLERANCE_LETTERS.map(([l, v]) => `${v} % (${l})`).join(", ")}`);
	return letter;
}

function toleranceOf(letter: string): number {
	const value = TOLERANCE_LETTERS.find(([l]) => l === letter)?.[1];
	if (value === undefined) throw new Error(`"${letter}" is not an IEC 60062 tolerance letter`);
	return value;
}

/** `6.3` + `V` → `6V3`, `50` → `50V`, `0.25` + `W` → `0W25`. */
function unitCode(value: number, unit: string, what: string): string {
	if (!Number.isFinite(value) || value <= 0) throw new Error(`${what} must be a positive number, got ${value}`);
	const text = decimalText(value);
	if (!/^\d+(\.\d+)?$/.test(text)) throw new Error(`${what} ${value} cannot be written in a part number`);
	const [whole = "", fraction = ""] = text.split(".");
	return `${whole}${unit}${fraction}`;
}

function parseUnitCode(code: string, unit: string, what: string): number {
	const match = new RegExp(`^(\\d+)${unit}(\\d*)$`).exec(code);
	if (!match) throw new Error(`"${code}" is not a ${what} code such as 6${unit}3`);
	return Number(`${match[1]}.${match[2] || "0"}`);
}

function checkPackage(code: string): string {
	if (!PACKAGE_PATTERN.test(code)) throw new Error(`package "${code}" is not an imperial chip code such as 0402 or 0603`);
	return code;
}

/** Internal part number of a generic resistor or capacitor. Pure: the same specification always gives the same number. */
export function genericIpn(spec: GenericSpec): string {
	const pkg = checkPackage(spec.package);
	if (spec.class === "RES") {
		// A jumper has a maximum resistance, not a tolerance: its number has no tolerance segment.
		const parts = ["RES", pkg, valueCode(spec.resistanceOhm, "RES"), ...(spec.resistanceOhm === 0 ? [] : [toleranceLetter(spec.tolerancePct)])];
		const standardPower = STANDARD_RESISTOR_POWER_W[pkg];
		if (spec.powerW !== undefined && (standardPower === undefined || !nearlyEqual(spec.powerW, standardPower))) parts.push(unitCode(spec.powerW, "W", "power (W)"));
		if (spec.tcrPpm !== undefined && spec.tcrPpm !== DEFAULT_TCR_PPM) {
			if (!Number.isInteger(spec.tcrPpm) || spec.tcrPpm <= 0) throw new Error(`TCR must be a positive whole number of ppm/K, got ${spec.tcrPpm}`);
			parts.push(`${spec.tcrPpm}PPM`);
		}
		return parts.join("-");
	}
	if (spec.class === "CAP") {
		const dielectric = spec.dielectric.toUpperCase();
		if (!DIELECTRIC_PATTERN.test(dielectric)) throw new Error(`dielectric "${spec.dielectric}" is not a code such as C0G, X7R or X5R`);
		return ["CAP", pkg, valueCode(spec.capacitanceF, "CAP"), toleranceLetter(spec.tolerancePct), unitCode(spec.voltageV, "V", "voltage (V)"), dielectric].join("-");
	}
	throw new Error(`generic part numbers exist for RES and CAP only, got class "${(spec as { class: string }).class}"`);
}

/**
 * Inverse of {@link genericIpn}. Class defaults that the number omits (standard power, 100 ppm) stay absent from
 * the result, so `genericIpn(parseGenericIpn(ipn)) === ipn`.
 */
export function parseGenericIpn(ipn: string): GenericSpec {
	const [cls, pkg = "", value = "", ...afterValue] = ipn.split("-");
	if (cls === "RES") {
		const resistanceOhm = parseValueCode(value, "RES");
		const [tolerance = "", ...suffixes] = resistanceOhm === 0 ? ["", ...afterValue] : afterValue;
		const spec: GenericSpec = { class: "RES", package: checkPackage(pkg), resistanceOhm, ...(resistanceOhm === 0 ? {} : { tolerancePct: toleranceOf(tolerance) }) };
		for (const suffix of suffixes) {
			if (/^\d+PPM$/.test(suffix) && spec.tcrPpm === undefined) spec.tcrPpm = Number(suffix.slice(0, -3));
			else if (/^\d+W\d*$/.test(suffix) && spec.powerW === undefined && spec.tcrPpm === undefined) spec.powerW = parseUnitCode(suffix, "W", "power");
			else throw new Error(`"${ipn}": unexpected suffix "${suffix}" (allowed: power such as 0W25, then TCR such as 25PPM)`);
		}
		if (genericIpn(spec) !== ipn) throw new Error(`"${ipn}" is not in canonical form; expected ${genericIpn(spec)}`);
		return spec;
	}
	if (cls === "CAP") {
		const [tolerance = "", voltage = "", dielectric = "", ...extra] = afterValue;
		if (extra.length > 0) throw new Error(`"${ipn}": unexpected suffix "${extra.join("-")}"`);
		const spec: GenericSpec = {
			class: "CAP",
			package: checkPackage(pkg),
			capacitanceF: parseValueCode(value, "CAP"),
			tolerancePct: toleranceOf(tolerance),
			voltageV: parseUnitCode(voltage, "V", "voltage"),
			dielectric,
		};
		if (genericIpn(spec) !== ipn) throw new Error(`"${ipn}" is not in canonical form; expected ${genericIpn(spec)}`);
		return spec;
	}
	throw new Error(`"${ipn}" is not a generic part number (RES-… or CAP-…)`);
}

export function isPartClass(value: string): value is PartClass {
	return Object.hasOwn(PART_CLASSES, value);
}

/** Class and sequence of a specific part number (`ICS-00012`), or undefined when the text is not one. */
export function parseSpecificIpn(ipn: string): { class: PartClass; sequence: number } | undefined {
	const match = SPECIFIC_IPN.exec(ipn);
	if (!match?.[1] || !isPartClass(match[1])) return undefined;
	return { class: match[1], sequence: Number(match[2]) };
}

export function specificIpn(cls: PartClass, sequence: number): string {
	return `${cls}-${String(sequence).padStart(5, "0")}`;
}

/** Class named by the first segment of any internal part number; throws when it is not a known class. */
export function classOfIpn(ipn: string): PartClass {
	const cls = ipn.split("-")[0] ?? "";
	if (!isPartClass(cls)) throw new Error(`"${ipn}" does not start with a part class (${Object.keys(PART_CLASSES).join(", ")})`);
	return cls;
}

const SI_PREFIXES: readonly (readonly [number, string])[] = [
	[1e9, "G"],
	[1e6, "M"],
	[1e3, "k"],
	[1, ""],
	[1e-3, "m"],
	[1e-6, "u"],
	[1e-9, "n"],
	[1e-12, "p"],
];

/** Schematic value text: `10k`, `4.7k`, `100n`, `4.7u`, `10R`. */
export function schematicValue(value: number, kind: "RES" | "CAP"): string {
	if (value === 0 && kind === "RES") return "0R";
	const [factor, prefix] = SI_PREFIXES.find(([f]) => value / f >= 1 - 1e-9) ?? [1e-12, "p"];
	const mantissa = decimalText(Number((value / factor).toPrecision(3)));
	return `${mantissa}${prefix === "" && kind === "RES" ? "R" : prefix}`;
}

/** Record fields that follow from a generic specification: value text, SI parameters, description. */
export function genericRecordFields(spec: GenericSpec): { value: string; description: string; parameters: Record<string, number | string> } {
	if (spec.class === "RES") {
		const power = spec.powerW ?? STANDARD_RESISTOR_POWER_W[spec.package];
		const tcr = spec.tcrPpm ?? DEFAULT_TCR_PPM;
		const value = schematicValue(spec.resistanceOhm, "RES");
		const powerText = power === undefined ? "" : ` ${decimalText(power)} W`;
		const powerParameter: Record<string, number> = power === undefined ? {} : { powerRating: power };
		if (spec.resistanceOhm === 0) {
			return { value, description: `Resistor ${value} jumper ${spec.package}${powerText}`, parameters: { package: spec.package, resistance: 0, ...powerParameter } };
		}
		const tolerancePct = requiredTolerance(spec.tolerancePct);
		return {
			value,
			description: `Resistor ${value} ${tolerancePct} % ${spec.package}${powerText} ${tcr} ppm/K`,
			parameters: { package: spec.package, resistance: spec.resistanceOhm, tolerance: tolerancePct / 100, ...powerParameter, tcr: tcr * 1e-6 },
		};
	}
	const value = schematicValue(spec.capacitanceF, "CAP");
	const dielectric = spec.dielectric.toUpperCase();
	return {
		value,
		description: `Capacitor ${value} ${spec.tolerancePct} % ${decimalText(spec.voltageV)} V ${dielectric} ${spec.package}`,
		parameters: { package: spec.package, capacitance: spec.capacitanceF, tolerance: spec.tolerancePct / 100, voltageRating: spec.voltageV, dielectric },
	};
}
