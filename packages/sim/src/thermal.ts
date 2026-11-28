import type { SourceRef } from "@eisler/contracts";

/** Entry file of a `builtin-thermal` analysis (`thermal.json`). */
export interface ThermalModel {
	ambientC: number;
	/** Required margin below each part's Tj max; default 15. */
	limitMarginC?: number;
	parts: {
		ref: string;
		powerW: number;
		thetaJaCPerW?: number;
		thetaJcCPerW?: number;
		thetaCaCPerW?: number;
		tjMaxC: number;
		copperAreaMm2?: number;
		source?: SourceRef | string;
	}[];
	board?: { areaMm2: number; copperLayers: number; note?: string };
}

export type ThermalMethod = "theta-ja" | "theta-jc+theta-ca" | "copper-area";

export interface ThermalPartResult {
	ref: string;
	riseC: number;
	tjC: number;
	marginC: number;
	pass: boolean;
	/** Junction-to-ambient resistance that was used, °C/W. */
	thetaCPerW: number;
	method: ThermalMethod;
	/** True when θ came from the copper-area correlation instead of a datasheet figure. */
	estimate: boolean;
}

export interface ThermalResult {
	parts: ThermalPartResult[];
	totalPowerW: number;
	boardRiseC?: number;
	limitMarginC: number;
	notes: string[];
}

export const DEFAULT_LIMIT_MARGIN_C = 15;
/**
 * Combined natural-convection + radiation coefficient of a board in still air, W/(m²·K). 10 is the usual
 * first-order figure; it reproduces the rule of thumb "θ ≈ 500 °C·cm²/W ÷ board area" (an empirical correlation; no source document is on file).
 */
export const STILL_AIR_H_W_PER_M2K = 10;
/** Copper-area correlation validity range, mm² of copper connected to the part's thermal pad or leads. */
export const COPPER_AREA_RANGE_MM2 = [100, 10_000] as const;

/** θ from a surface exchanging heat on both faces of the board: `1 / (h · 2A)`. */
function surfaceResistance(areaMm2: number): number {
	return 1 / (STILL_AIR_H_W_PER_M2K * 2 * areaMm2 * 1e-6);
}

function requireNumber(value: unknown, what: string, minimum?: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`thermal model: ${what} must be a finite number, got ${JSON.stringify(value)}`);
	if (minimum !== undefined && value < minimum) throw new Error(`thermal model: ${what} must be >= ${minimum}, got ${value}`);
	return value;
}

function resistanceOf(part: ThermalModel["parts"][number], notes: string[]): { theta: number; method: ThermalMethod } {
	if (part.thetaJaCPerW !== undefined) return { theta: requireNumber(part.thetaJaCPerW, `${part.ref}.thetaJaCPerW`, 0), method: "theta-ja" };
	if (part.thetaJcCPerW !== undefined && part.thetaCaCPerW !== undefined) {
		return {
			theta: requireNumber(part.thetaJcCPerW, `${part.ref}.thetaJcCPerW`, 0) + requireNumber(part.thetaCaCPerW, `${part.ref}.thetaCaCPerW`, 0),
			method: "theta-jc+theta-ca",
		};
	}
	if (part.copperAreaMm2 !== undefined) {
		const area = requireNumber(part.copperAreaMm2, `${part.ref}.copperAreaMm2`);
		if (area <= 0) throw new Error(`thermal model: ${part.ref}.copperAreaMm2 must be > 0, got ${area}`);
		const junctionToCase = part.thetaJcCPerW === undefined ? 0 : requireNumber(part.thetaJcCPerW, `${part.ref}.thetaJcCPerW`, 0);
		if (area < COPPER_AREA_RANGE_MM2[0] || area > COPPER_AREA_RANGE_MM2[1]) {
			notes.push(
				`${part.ref}: copper area ${area} mm² is outside the correlation's range (${COPPER_AREA_RANGE_MM2[0]}–${COPPER_AREA_RANGE_MM2[1]} mm²); below it spreading resistance dominates, above it the copper is not isothermal. Treat the figure as indicative only.`,
			);
		}
		if (part.thetaJcCPerW === undefined) notes.push(`${part.ref}: no θJC given, so junction-to-case resistance is taken as 0 — the estimate is optimistic by P × θJC.`);
		return { theta: junctionToCase + surfaceResistance(area), method: "copper-area" };
	}
	throw new Error(`thermal model: part ${part.ref} needs thetaJaCPerW, or thetaJcCPerW with thetaCaCPerW, or copperAreaMm2`);
}

/**
 * Lumped, steady-state junction temperature estimate. First-order only: no mutual heating between parts, no
 * airflow, no enclosure, no transient. Every formula used is stated in the returned `notes`.
 */
export function evaluateThermal(model: ThermalModel): ThermalResult {
	const ambient = requireNumber(model.ambientC, "ambientC");
	const limitMargin = model.limitMarginC === undefined ? DEFAULT_LIMIT_MARGIN_C : requireNumber(model.limitMarginC, "limitMarginC");
	if (!Array.isArray(model.parts) || model.parts.length === 0) throw new Error("thermal model: parts must list at least one part");
	const partNotes: string[] = [];
	const methods = new Set<ThermalMethod>();
	const seen = new Set<string>();
	const parts = model.parts.map((part): ThermalPartResult => {
		if (typeof part.ref !== "string" || part.ref === "") throw new Error("thermal model: every part needs a ref");
		if (seen.has(part.ref)) throw new Error(`thermal model: part ${part.ref} is listed twice`);
		seen.add(part.ref);
		const power = requireNumber(part.powerW, `${part.ref}.powerW`, 0);
		const tjMax = requireNumber(part.tjMaxC, `${part.ref}.tjMaxC`);
		const { theta, method } = resistanceOf(part, partNotes);
		methods.add(method);
		const riseC = power * theta;
		const tjC = ambient + riseC;
		const marginC = tjMax - tjC;
		return { ref: part.ref, riseC, tjC, marginC, pass: marginC >= limitMargin, thetaCPerW: theta, method, estimate: method === "copper-area" };
	});
	const totalPowerW = model.parts.reduce((sum, part) => sum + part.powerW, 0);

	const notes = [
		"First-order lumped steady-state estimate, not a field solution: no mutual heating between parts, no forced airflow, no enclosure, no transient. Confirm marginal results by measurement or a thermal solver.",
		`Pass criterion per part: Tj max − Tj >= ${limitMargin} °C, with Tj = Ta + P × θ and Ta = ${ambient} °C.`,
	];
	if (methods.has("theta-ja")) {
		notes.push(
			"θJA parts: Tj = Ta + P × θJA. θJA is the datasheet figure, valid for the board it was measured on (JEDEC JESD51-2A still air, JESD51-3 1s or JESD51-7 2s2p board, a single heat source). A real board with less copper or neighbouring heat sources runs hotter.",
		);
	}
	if (methods.has("theta-jc+theta-ca")) {
		notes.push("θJC + θCA parts: Tj = Ta + P × (θJC + θCA), with θCA supplied by the model (heatsink or board figure). Valid when nearly all heat leaves through the case surface θJC refers to.");
	}
	if (methods.has("copper-area")) {
		notes.push(
			`Copper-area parts (ESTIMATE): θ = θJC + 1 / (h × 2 × A), h = ${STILL_AIR_H_W_PER_M2K} W/(m²·K) combined natural convection and radiation, A = copper area, both board faces exchanging heat; i.e. θCA ≈ 50 000 / A[mm²] °C/W (the "500 °C·cm²/W ÷ area" rule of thumb: empirical correlation; source not on file). Valid for ${COPPER_AREA_RANGE_MM2[0]}–${COPPER_AREA_RANGE_MM2[1]} mm² of continuous copper under and around the part on a board with at least two copper layers, still air, board free to convect on both faces. Expect ±30 % or worse.`,
		);
	}
	notes.push(...partNotes);

	let boardRiseC: number | undefined;
	if (model.board) {
		const area = requireNumber(model.board.areaMm2, "board.areaMm2");
		if (area <= 0) throw new Error(`thermal model: board.areaMm2 must be > 0, got ${area}`);
		boardRiseC = totalPowerW * surfaceResistance(area);
		notes.push(
			`Whole-board mean rise: ΔT = P_total / (h × 2 × A_board) = ${totalPowerW.toPrecision(4)} W / (${STILL_AIR_H_W_PER_M2K} W/(m²·K) × 2 × ${area} mm²). Assumes an isothermal board in still, open air; it is an indicator of how much hotter than Ta the local ambient of each part may be and is NOT added to the per-part Tj.`,
		);
		if (requireNumber(model.board.copperLayers, "board.copperLayers", 0) < 2) {
			notes.push("The board has fewer than two copper layers, so it spreads heat poorly: the isothermal-board assumption is optimistic and hot spots will exceed the mean rise.");
		}
		if (model.board.note) notes.push(`Board note: ${model.board.note}`);
	}
	return { parts, totalPowerW, ...(boardRiseC === undefined ? {} : { boardRiseC }), limitMarginC: limitMargin, notes };
}
