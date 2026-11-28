import { createHash } from "node:crypto";
import { itemNodeHash, libraryItemHash } from "@eisler/kicad-core";
import { footprintTexts, padBox } from "./footprint-read.js";
import { stepBoundingBox } from "./step.js";
import { pinSide } from "./symbol-read.js";
import type { FootprintModel, ItemFacts, Pad, SymbolModel } from "./types.js";

const round = (value: number): number => Math.round(value * 1e4) / 1e4;

/**
 * THE content hash of a library item (PLAN §5.4). Symbols (a single-symbol `.kicad_sym` text) and footprints
 * (a `.kicad_mod` text) use kicad-core's `libraryItemHash`; a model is the SHA-256 of its bytes.
 */
export function contentHash(kind: "symbol" | "footprint" | "model3d", file: string | Uint8Array): string {
	if (kind === "model3d") return createHash("sha256").update(file).digest("hex");
	return libraryItemHash(kind, typeof file === "string" ? file : Buffer.from(file).toString("utf8"));
}

/** One row per pin: number, name, electrical type, shape, unit, side, hidden. */
export function symbolFacts(symbol: SymbolModel): ItemFacts {
	const table = symbol.pins.map((pin) => ({
		number: pin.number,
		name: pin.name,
		electrical: pin.electrical,
		shape: pin.shape,
		unit: pin.unit,
		side: pinSide(pin),
		hidden: pin.hidden ? "yes" : "no",
	}));
	const summary: Record<string, string | number> = {
		pinCount: symbol.pins.length,
		unitCount: symbol.unitCount,
		reference: symbol.properties.Reference ?? "",
		value: symbol.properties.Value ?? "",
		footprint: symbol.properties.Footprint ?? "",
		datasheet: symbol.properties.Datasheet ?? "",
		description: symbol.properties.Description ?? "",
		power: symbol.flags.power ? "yes" : "no",
		inBom: symbol.flags.inBom ? "yes" : "no",
	};
	if (symbol.extends !== undefined) summary.extends = symbol.extends;
	return { kind: "symbol", name: symbol.name, contentHash: itemNodeHash(symbol.node), table, summary };
}

const hasCopper = (pad: Pad): boolean => pad.layers.some((layer) => layer.endsWith(".Cu"));

/** Smallest centre-to-centre distance between two copper pads with different numbers; 0 when there is no pair. */
function smallestPitch(pads: readonly Pad[]): number {
	let best = Infinity;
	for (let i = 0; i < pads.length; i++) {
		for (let j = i + 1; j < pads.length; j++) {
			const [a, b] = [pads[i] as Pad, pads[j] as Pad];
			if (a.number === b.number) continue;
			best = Math.min(best, Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y));
		}
	}
	return Number.isFinite(best) ? round(best) : 0;
}

/**
 * One row per pad (paste-only windows included, marked by their layers) and a summary: pad count, smallest pitch,
 * row spans (distance between the outermost pad centres on each axis), pad-to-pad extents, body and courtyard size,
 * attribute and model reference. Millimetres, footprint coordinates (Y down).
 */
export function footprintFacts(fp: FootprintModel): ItemFacts {
	const table = fp.pads.map((pad) => {
		const row: Record<string, string | number> = {
			number: pad.number,
			type: pad.type,
			shape: pad.shape,
			x: round(pad.at.x),
			y: round(pad.at.y),
			width: round(padBox(pad).x2 - padBox(pad).x1),
			height: round(padBox(pad).y2 - padBox(pad).y1),
			layers: pad.layers.join(" "),
		};
		if (pad.drill) row.drill = pad.drill.y !== undefined && pad.drill.y !== pad.drill.x ? `${pad.drill.x}x${pad.drill.y}` : pad.drill.x;
		return row;
	});
	const copper = fp.pads.filter(hasCopper);
	const xs = copper.map((pad) => pad.at.x);
	const ys = copper.map((pad) => pad.at.y);
	const span = (values: number[]): number => (values.length === 0 ? 0 : round(Math.max(...values) - Math.min(...values)));
	const summary: Record<string, string | number> = {
		padCount: copper.length,
		distinctPadNumbers: new Set(copper.map((pad) => pad.number).filter((number) => number !== "")).size,
		pasteOnlyPads: fp.pads.length - copper.length - fp.pads.filter((pad) => pad.type === "np_thru_hole" && !hasCopper(pad)).length,
		attribute: fp.attributes.join(" ") || "unspecified",
		pitch: smallestPitch(copper),
		rowSpanX: span(xs),
		rowSpanY: span(ys),
		padExtentX: round(fp.padBox.x2 - fp.padBox.x1),
		padExtentY: round(fp.padBox.y2 - fp.padBox.y1),
		description: fp.description,
		datasheet: fp.properties.Datasheet ?? "",
		model: fp.models[0]?.path ?? "",
	};
	if (fp.bodyBox) {
		summary.bodyX = round(fp.bodyBox.x2 - fp.bodyBox.x1);
		summary.bodyY = round(fp.bodyBox.y2 - fp.bodyBox.y1);
		summary.bodyCentreX = round((fp.bodyBox.x1 + fp.bodyBox.x2) / 2);
		summary.bodyCentreY = round((fp.bodyBox.y1 + fp.bodyBox.y2) / 2);
	}
	if (fp.courtyard) {
		summary.courtyardX = round(fp.courtyard.x2 - fp.courtyard.x1);
		summary.courtyardY = round(fp.courtyard.y2 - fp.courtyard.y1);
	}
	const first = copper.find((pad) => pad.number === "1" || pad.number === "A1");
	if (first) summary.pad1 = `${round(first.at.x)}, ${round(first.at.y)}`;
	summary.fabReferenceTexts = footprintTexts(fp).filter((text) => text.field === undefined && text.text === "${REFERENCE}").length;
	return { kind: "footprint", name: fp.name, contentHash: itemNodeHash(fp.node), table, summary };
}

/**
 * Bounding box and size of a STEP model, plus one row per named solid (for `writeStep` output: body, pins).
 * Millimetres in the model frame: Z = 0 is the board surface.
 */
export function modelFacts(stepText: string, name: string): ItemFacts {
	const box = stepBoundingBox(stepText);
	const table = [...stepText.matchAll(/MANIFOLD_SOLID_BREP\s*\(\s*'((?:[^']|'')*)'/g)].map((match, index) => ({ index: index + 1, solid: (match[1] as string).replace(/''/g, "'") }));
	const summary = {
		solids: table.length,
		sizeX: round(box.max.x - box.min.x),
		sizeY: round(box.max.y - box.min.y),
		sizeZ: round(box.max.z - box.min.z),
		minX: round(box.min.x),
		minY: round(box.min.y),
		minZ: round(box.min.z),
		maxX: round(box.max.x),
		maxY: round(box.max.y),
		maxZ: round(box.max.z),
	};
	return { kind: "model3d", name, contentHash: contentHash("model3d", stepText), table, summary };
}

/**
 * Symbol pin numbers against footprint pad numbers, without a model. `missingPads`: pins with no pad of that
 * number. `unusedPads`: numbered copper pads no pin uses.
 */
export function pinPadAgreement(symbol: SymbolModel, footprint: FootprintModel): { missingPads: string[]; unusedPads: string[] } {
	const pins = new Set(symbol.pins.map((pin) => pin.number));
	const pads = new Set(footprint.pads.filter(hasCopper).map((pad) => pad.number).filter((number) => number !== ""));
	return { missingPads: [...pins].filter((number) => !pads.has(number)), unusedPads: [...pads].filter((number) => !pins.has(number)) };
}
