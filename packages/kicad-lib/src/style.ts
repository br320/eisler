import { styleRules } from "@eisler/knowledge";
import type { StyleRule } from "@eisler/knowledge";

let rulesById: Map<string, StyleRule> | undefined;

function rule(id: string): StyleRule {
	rulesById ??= new Map(styleRules().map((entry) => [entry.id, entry]));
	const found = rulesById.get(id);
	if (!found) throw new Error(`House style rule "${id}" is not defined in @eisler/knowledge; the library builders need it`);
	return found;
}

/** The numeric value a style rule's check defines (first entry of a `one-of` list). */
function ruleNumber(id: string): number {
	const value = rule(id).check?.value;
	const first = Array.isArray(value) ? value[0] : value;
	if (typeof first !== "number") throw new Error(`House style rule "${id}" has no numeric check value; the library builders need one`);
	return first;
}

function ruleNumbers(id: string): number[] {
	const value = rule(id).check?.value;
	if (!Array.isArray(value) || value.some((entry) => typeof entry !== "number")) throw new Error(`House style rule "${id}" has no numeric list; the library builders need one`);
	return value as number[];
}

/**
 * Every dimension the builders choose, read from the house style in `@eisler/knowledge`. Values a rule states only
 * in its prose (no machine-readable check) are the constants at the bottom, each naming its rule.
 */
export interface HouseStyle {
	symbol: { pinGrid: number; pinLengths: number[]; textSize: number; stroke: number; bodyGrid: number };
	footprint: {
		silkLine: number;
		silkPadClearance: number;
		silkTextHeight: number;
		silkTextThickness: number;
		fabLine: number;
		fabTextMax: number;
		fabTextMin: number;
		fabTextThicknessRatio: number;
		courtyardLine: number;
		courtyardGrid: number;
		courtyardClearance: number;
		padGrid: number;
		/** fp.silk-outline: silkscreen line centre this far outside the F.Fab outline. */
		silkOutlineOffset: number;
		/** fp.pin1-silk: diameter of the filled pin-1 dot. */
		pin1DotDiameter: number;
		/** fp.pin1-fab: chamfer of the pin-1 corner, and its limit as a fraction of the shorter body side. */
		pin1Chamfer: number;
		pin1ChamferMaxRatio: number;
	};
}

let cached: HouseStyle | undefined;

export function houseStyle(): HouseStyle {
	cached ??= {
		symbol: {
			pinGrid: ruleNumber("sym.pin-grid"),
			pinLengths: ruleNumbers("sym.pin-length"),
			textSize: ruleNumber("sym.text-size"),
			stroke: ruleNumber("sym.body-stroke"),
			bodyGrid: ruleNumber("sym.body-grid"),
		},
		footprint: {
			silkLine: ruleNumber("fp.silk-line-width"),
			silkPadClearance: ruleNumber("fp.silk-pad-clearance"),
			silkTextHeight: ruleNumber("fp.silk-text-height"),
			silkTextThickness: ruleNumber("fp.silk-text-thickness"),
			fabLine: ruleNumber("fp.fab-line-width"),
			fabTextMax: ruleNumber("fp.fab-text-max"),
			fabTextMin: ruleNumber("fp.fab-text-min"),
			fabTextThicknessRatio: ruleNumber("fp.fab-text-thickness"),
			courtyardLine: ruleNumber("fp.courtyard-line-width"),
			courtyardGrid: ruleNumber("fp.courtyard-grid"),
			courtyardClearance: ruleNumber("fp.courtyard-clearance"),
			padGrid: ruleNumber("fp.pad-grid"),
			silkOutlineOffset: 0.11,
			pin1DotDiameter: 0.5,
			pin1Chamfer: 1.0,
			pin1ChamferMaxRatio: 0.25,
		},
	};
	// The prose-only values above belong to these rules; fail loudly if the style drops them.
	rule("fp.silk-outline");
	rule("fp.pin1-silk");
	rule("fp.pin1-fab");
	return cached;
}

/** sym.pin-length: 2.54 mm for pin numbers of up to two characters, 5.08 mm up to four, 7.62 mm beyond. */
export function pinLengthFor(pinNumbers: readonly string[]): number {
	const lengths = houseStyle().symbol.pinLengths;
	const longest = Math.max(0, ...pinNumbers.map((number) => number.length));
	const index = longest <= 2 ? 0 : longest <= 4 ? 1 : 2;
	return lengths[Math.min(index, lengths.length - 1)] as number;
}
