import { KICAD_FORMAT } from "@eisler/contracts";
import { child, children, isList, list, numberValue, parse, stringValue, sym } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import type { FabProfile } from "@eisler/knowledge";
import { round6 } from "./geom.js";
import type { CreateBoardInput, StackupLayer } from "./types.js";

const COPPER_THICKNESS = 0.035;
const MASK_THICKNESS = 0.01;
const PREPREG_THICKNESS = 0.2;
const FR4 = { material: "FR4", epsilonR: 4.5, lossTangent: 0.02 };

/** Copper layer names top to bottom. KiCad 10 numbers them F.Cu 0, B.Cu 2, In1.Cu 4, In2.Cu 6, … */
export function copperNames(count: number): string[] {
	return ["F.Cu", ...Array.from({ length: count - 2 }, (_, i) => `In${i + 1}.Cu`), "B.Cu"];
}
const copperId = (name: string): number => (name === "F.Cu" ? 0 : name === "B.Cu" ? 2 : 2 + 2 * Number(/^In(\d+)\.Cu$/.exec(name)?.[1] ?? 0));

/** Non-copper layers exactly as KiCad 10.0.5 writes them for a new board (`pcbnew.NewBoard` + `SaveBoard`). */
const TECHNICAL_LAYERS: readonly [number, string, string?][] = [
	[9, "F.Adhes", "F.Adhesive"], [11, "B.Adhes", "B.Adhesive"], [13, "F.Paste"], [15, "B.Paste"], [5, "F.SilkS", "F.Silkscreen"], [7, "B.SilkS", "B.Silkscreen"],
	[1, "F.Mask"], [3, "B.Mask"], [17, "Dwgs.User", "User.Drawings"], [19, "Cmts.User", "User.Comments"], [21, "Eco1.User", "User.Eco1"], [23, "Eco2.User", "User.Eco2"],
	[25, "Edge.Cuts"], [27, "Margin"], [31, "F.CrtYd", "F.Courtyard"], [29, "B.CrtYd", "B.Courtyard"], [35, "F.Fab"], [33, "B.Fab"],
	[39, "User.1"], [41, "User.2"], [43, "User.3"], [45, "User.4"],
];

function layersNode(copperCount: number): List {
	const layer = (id: number, name: string, type: string, userName?: string): List => list(String(id), name, sym(type), userName);
	return list("layers", ...copperNames(copperCount).map((name) => layer(copperId(name), name, "signal")), ...TECHNICAL_LAYERS.map(([id, name, userName]) => layer(id, name, "user", userName)));
}

/** A symmetric default: outer prepregs of 0.2 mm on boards with inner layers, the cores share the rest equally. */
export function defaultStackup(copperCount: number, thicknessMm: number): StackupLayer[] {
	const names = copperNames(copperCount);
	const gaps = copperCount - 1;
	const dielectricTotal = thicknessMm - copperCount * COPPER_THICKNESS - 2 * MASK_THICKNESS;
	// Outer layers are foil on prepreg; cores and prepregs alternate inwards, which puts a prepreg at every even gap.
	const isPrepreg = (gap: number): boolean => gaps > 1 && gap % 2 === 0;
	const prepregs = Array.from({ length: gaps }, (_, gap) => isPrepreg(gap)).filter(Boolean).length;
	const coreThickness = (dielectricTotal - prepregs * PREPREG_THICKNESS) / (gaps - prepregs);
	if (!(coreThickness > 0.05)) throw new Error(`A ${thicknessMm} mm board is too thin for the default ${copperCount}-layer stackup; give an explicit stackup`);
	const laminate: StackupLayer[] = [];
	names.forEach((name, index) => {
		laminate.push({ name, type: "copper", thicknessMm: COPPER_THICKNESS });
		if (index < gaps) laminate.push({ name: `dielectric ${index + 1}`, type: isPrepreg(index) ? "prepreg" : "core", thicknessMm: round6(isPrepreg(index) ? PREPREG_THICKNESS : coreThickness), ...FR4 });
	});
	return withOuterLayers(laminate);
}

const OUTER: Record<"silk" | "paste" | "mask", { front: [string, string]; back: [string, string] }> = {
	silk: { front: ["F.SilkS", "Top Silk Screen"], back: ["B.SilkS", "Bottom Silk Screen"] },
	paste: { front: ["F.Paste", "Top Solder Paste"], back: ["B.Paste", "Bottom Solder Paste"] },
	mask: { front: ["F.Mask", "Top Solder Mask"], back: ["B.Mask", "Bottom Solder Mask"] },
};

/** Completes a laminate (copper and dielectrics) with silkscreen, paste and mask on both sides where missing. */
function withOuterLayers(layers: StackupLayer[]): StackupLayer[] {
	const firstCopper = layers.findIndex((layer) => layer.type === "copper");
	const lastCopper = layers.findLastIndex((layer) => layer.type === "copper");
	const front = layers.slice(0, firstCopper);
	const back = layers.slice(lastCopper + 1);
	const outer = (given: StackupLayer[], type: "silk" | "paste" | "mask", side: "front" | "back"): StackupLayer => {
		const found = given.find((layer) => layer.type === type);
		return { ...(type === "mask" ? { thicknessMm: MASK_THICKNESS } : {}), ...found, name: OUTER[type][side][0], type };
	};
	return [outer(front, "silk", "front"), outer(front, "paste", "front"), outer(front, "mask", "front"), ...layers.slice(firstCopper, lastCopper + 1), outer(back, "mask", "back"), outer(back, "paste", "back"), outer(back, "silk", "back")];
}

/** Checks a caller's stackup against the copper count and returns it complete, dielectrics named KiCad's way. */
export function normalizeStackup(stackup: StackupLayer[], copperCount: number): StackupLayer[] {
	const expected = copperNames(copperCount);
	const copper = stackup.filter((layer) => layer.type === "copper");
	if (copper.length !== copperCount || copper.some((layer, index) => layer.name !== expected[index])) {
		throw new Error(`stackup must list the copper layers ${expected.join(", ")} top to bottom; got ${copper.map((layer) => layer.name).join(", ") || "none"}`);
	}
	const complete = withOuterLayers(stackup);
	let dielectric = 0;
	let previous: StackupLayer["type"] | undefined;
	return complete.map((layer) => {
		const isDielectric = layer.type === "core" || layer.type === "prepreg";
		if (layer.type === "copper" && previous === "copper") throw new Error(`stackup has no dielectric between two copper layers (above ${layer.name})`);
		if ((isDielectric || layer.type === "copper") && !(layer.thicknessMm !== undefined && layer.thicknessMm > 0)) throw new Error(`stackup layer "${layer.name}" needs a positive thicknessMm`);
		// KiCad keeps several dielectric sheets between two coppers as sublayers; this writer supports one per gap.
		if (isDielectric && (previous === "core" || previous === "prepreg")) throw new Error(`stackup has two dielectric layers in a row at "${layer.name}"; give one per copper gap (add their thicknesses)`);
		previous = layer.type;
		return isDielectric ? { ...FR4, ...layer, name: `dielectric ${++dielectric}` } : layer;
	});
}

function stackupNode(stackup: StackupLayer[]): List {
	const entries = stackup.map((layer) => {
		const side = layer.name.startsWith("F.") ? "front" : "back";
		if (layer.type === "silk" || layer.type === "paste" || layer.type === "mask") {
			const colour = layer.type === "paste" ? undefined : (layer.material ?? (layer.type === "mask" ? "Green" : "White"));
			return list("layer", layer.name, list("type", OUTER[layer.type][side][1]), colour === undefined ? undefined : list("color", colour), layer.thicknessMm === undefined ? undefined : list("thickness", layer.thicknessMm));
		}
		if (layer.type === "copper") return list("layer", layer.name, list("type", "copper"), list("thickness", layer.thicknessMm ?? COPPER_THICKNESS));
		return list("layer", layer.name, list("type", layer.type), list("thickness", layer.thicknessMm ?? 0), list("material", layer.material ?? FR4.material), list("epsilon_r", layer.epsilonR ?? FR4.epsilonR), list("loss_tangent", layer.lossTangent ?? FR4.lossTangent));
	});
	return list("stackup", ...entries, list("copper_finish", "None"), list("dielectric_constraints", sym("no")));
}

const STACKUP_TYPES: Record<string, StackupLayer["type"]> = { copper: "copper", core: "core", prepreg: "prepreg" };

/** The stackup a board carries in `(setup (stackup …))`; empty when it has none. */
export function readStackup(root: List): StackupLayer[] {
	const stackup = child(child(root, "setup") ?? root, "stackup");
	if (!stackup) return [];
	return children(stackup, "layer").map((node) => {
		const kicadType = stringValue(child(node, "type")) ?? "";
		const type = STACKUP_TYPES[kicadType] ?? (kicadType.includes("Mask") ? "mask" : kicadType.includes("Paste") ? "paste" : "silk");
		const layer: StackupLayer = { name: stringValue(node) ?? "", type };
		const thickness = numberValue(child(node, "thickness"));
		const material = stringValue(child(node, "material")) ?? stringValue(child(node, "color"));
		const epsilonR = numberValue(child(node, "epsilon_r"));
		const lossTangent = numberValue(child(node, "loss_tangent"));
		if (thickness !== undefined) layer.thicknessMm = thickness;
		if (material !== undefined) layer.material = material;
		if (epsilonR !== undefined) layer.epsilonR = epsilonR;
		if (lossTangent !== undefined) layer.lossTangent = lossTangent;
		return layer;
	});
}

/** KiCad 10.0.5's plot defaults for a new board; none of them affects DRC or the exports kicad-runner makes. */
const PLOT_PARAMS = `(pcbplotparams (layerselection 0x00000000_00000000_55555555_5755f5ff) (plot_on_all_layers_selection 0x00000000_00000000_00000000_00000000)
 (disableapertmacros no) (usegerberextensions no) (usegerberattributes yes) (usegerberadvancedattributes yes) (creategerberjobfile yes)
 (dashed_line_dash_ratio 12) (dashed_line_gap_ratio 3) (svgprecision 4) (plotframeref no) (mode 1) (useauxorigin no)
 (pdf_front_fp_property_popups yes) (pdf_back_fp_property_popups yes) (pdf_metadata yes) (pdf_single_document no) (dxfpolygonmode yes)
 (dxfimperialunits yes) (dxfusepcbnewfont yes) (psnegative no) (psa4output no) (plot_black_and_white yes) (sketchpadsonfab no)
 (plotpadnumbers no) (hidednponfab no) (sketchdnponfab yes) (crossoutdnponfab yes) (subtractmaskfromsilk no) (outputformat 1) (mirror no)
 (drillshape 1) (scaleselection 1) (outputdirectory ""))`;

const frontBack = (tag: string, value: boolean): List => list(tag, list("front", sym(value ? "yes" : "no")), list("back", sym(value ? "yes" : "no")));

/** `(setup …)`: the stackup and the fab's mask values; anything KiCad or a person set beyond those is kept. */
function setupNode(existing: List | undefined, stackup: StackupLayer[], fab: FabProfile): List {
	const maskExpansion = fab.kicad.solderMaskExpansion ?? numberValue(existing && child(existing, "pad_to_mask_clearance")) ?? 0;
	const maskWeb = fab.kicad.minSolderMaskWeb ?? numberValue(existing && child(existing, "solder_mask_min_width"));
	const keep = (tag: string, fallback: List): List => (existing && child(existing, tag)) ?? fallback;
	const managed = new Set(["stackup", "pad_to_mask_clearance", "solder_mask_min_width", "allow_soldermask_bridges_in_footprints", "tenting", "covering", "plugging", "capping", "filling", "pcbplotparams"]);
	const others = (existing?.children ?? []).filter((entry) => isList(entry) && !managed.has(entry.tag));
	return list(
		"setup",
		stackupNode(stackup),
		list("pad_to_mask_clearance", maskExpansion),
		maskWeb === undefined || maskWeb === 0 ? undefined : list("solder_mask_min_width", maskWeb),
		keep("allow_soldermask_bridges_in_footprints", list("allow_soldermask_bridges_in_footprints", sym("no"))),
		keep("tenting", frontBack("tenting", true)),
		keep("covering", frontBack("covering", false)),
		keep("plugging", frontBack("plugging", false)),
		keep("capping", list("capping", sym("no"))),
		keep("filling", list("filling", sym("no"))),
		...others,
		keep("pcbplotparams", parse(PLOT_PARAMS)),
	);
}

function generalNode(existing: List | undefined, thicknessMm: number): List {
	const others = (existing?.children ?? []).filter((entry) => isList(entry) && entry.tag !== "thickness");
	return list("general", list("thickness", thicknessMm), ...(others.length > 0 ? others : [list("legacy_teardrops", sym("no"))]));
}

function titleBlock(input: CreateBoardInput): List | undefined {
	if (input.title === undefined && input.revision === undefined) return undefined;
	return list("title_block", input.title === undefined ? undefined : list("title", input.title), input.revision === undefined ? undefined : list("rev", input.revision));
}

/**
 * The header of a board: format, thickness, layer table, setup. Applied to an existing tree it replaces exactly
 * those parts and keeps every footprint, track and drawing, so `createBoard` can be repeated or used to change the
 * layer count.
 */
export function applyBoardHeader(existing: List | undefined, input: CreateBoardInput, fab: FabProfile): List {
	const stackup = input.stackup ? normalizeStackup(input.stackup, input.copperLayers) : defaultStackup(input.copperLayers, input.thicknessMm);
	const general = existing && child(existing, "general");
	const header: Record<string, List | undefined> = {
		version: list("version", KICAD_FORMAT.board),
		generator: list("generator", KICAD_FORMAT.generator),
		generator_version: list("generator_version", KICAD_FORMAT.generatorVersion),
		general: generalNode(general, input.thicknessMm),
		paper: (existing && child(existing, "paper")) ?? list("paper", "A4"),
		title_block: titleBlock(input) ?? (existing && child(existing, "title_block")),
		layers: layersNode(input.copperLayers),
		setup: setupNode(existing && child(existing, "setup"), stackup, fab),
	};
	const body = (existing?.children ?? []).filter((entry) => !(isList(entry) && entry.tag in header));
	const root = list("kicad_pcb", ...Object.values(header), ...body);
	if (!body.some((entry) => isList(entry) && entry.tag === "embedded_fonts")) root.children.push(list("embedded_fonts", sym("no")));
	return root;
}
