import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { defineEislerTool } from "@eisler/contracts";
import type { AnyEislerTool, ArtifactRef, JsonSchema, JsonValue, LibraryChange, ToolContext, ToolImage, ToolPackage, ToolResult } from "@eisler/contracts";
import { parse } from "@eisler/kicad-core";
import type { KicadRunner } from "@eisler/kicad-runner";
import { SNAPSHOT } from "./checks.js";
import { contentHash, footprintFacts, modelFacts, symbolFacts } from "./facts.js";
import { footprintPath, modelReference, writeFootprint } from "./footprint-build.js";
import { readFootprint } from "./footprint-read.js";
import { lintFootprint, lintSymbol } from "./lint.js";
import { buildPackageModel, modelPath, writeModel } from "./model.js";
import { writePreviewScene } from "./render.js";
import { stepBoundingBox } from "./step.js";
import { symbolPath, writeSymbol } from "./symbol-build.js";
import { readSymbolLibrary } from "./symbol-read.js";
import { PIN_ELECTRICAL_TYPES, PIN_SHAPES, SYMBOL_GRAPHICS } from "./types.js";
import type { FootprintOptions, FootprintSpec, ItemFacts, LintIssue, Solid, SymbolModel, SymbolSpec } from "./types.js";
import { assertItemName } from "./write.js";
import type { WriteResult } from "./write.js";

export interface LibToolDeps {
	kicad: KicadRunner;
	/**
	 * Writes the changelog line and commits the given library paths (the app wires this to `parts.recordChange`).
	 * The paths are absolute, as returned by `writeSymbol` / `writeFootprint` / `writeModel`.
	 * It is called on every successful write-tool call and **must do nothing and return null when the paths have
	 * no uncommitted change** (`parts.recordChange` does): that is how a repeated call records nothing while a call
	 * retried after a failed or interrupted commit still gets its file committed.
	 */
	recordChange: (change: Omit<LibraryChange, "at" | "commit">, paths: readonly string[]) => Promise<string | null>;
}

type Source = "library" | "project";
const MAX_UNIT_RENDERS = 4;
const RENDER_DPI = 300;
const MAX_TABLE_ROWS = 200;

const png = (path: string): ToolImage => ({ path, mimeType: "image/png" });
const text = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A bad argument or a failed KiCad call is something the agent should react to, not a crash of the harness. */
async function reportFailure(work: () => Promise<ToolResult>): Promise<ToolResult> {
	try {
		return await work();
	} catch (error) {
		return { text: text(error), isError: true };
	}
}

const rendersDir = (context: ToolContext): string => join(context.library.root, ".cache", "renders");
const libraryRef = (context: ToolContext, file: string): ArtifactRef => ({ path: `library:${relative(context.library.root, file).split("\\").join("/")}` });
const projectRef = (context: ToolContext, file: string): ArtifactRef => ({ path: relative(context.project.root, file).split("\\").join("/") });
const refOf = (context: ToolContext, source: Source, file: string): string => (source === "project" ? projectRef(context, file) : libraryRef(context, file)).path;

function describeLint(issues: readonly LintIssue[]): string {
	if (issues.length === 0) return "Lint: clean (house style and structural rules).";
	const errors = issues.filter((issue) => issue.severity === "error").length;
	return [`Lint: ${errors} error(s), ${issues.length - errors} other issue(s):`, ...issues.map((issue) => `- [${issue.severity}] ${issue.ruleId}: ${issue.message}`)].join("\n");
}

function describeTable(facts: ItemFacts): string {
	const rows = facts.table.slice(0, MAX_TABLE_ROWS);
	const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
	const lines = [columns.join(" | "), ...rows.map((row) => columns.map((column) => String(row[column] ?? "")).join(" | "))];
	if (facts.table.length > rows.length) lines.push(`… ${facts.table.length - rows.length} more rows in data.facts.table`);
	const summary = Object.entries(facts.summary).map(([key, value]) => `${key}: ${value}`);
	return [`${facts.kind} ${facts.name} — content hash ${facts.contentHash}`, summary.join("; "), ...(rows.length > 0 ? lines : [])].join("\n");
}

/** Runs a render and reports a failure in the tool text instead of failing the tool: the item itself is written. */
async function tryRender(render: () => Promise<string[]>): Promise<{ images: ToolImage[]; note: string }> {
	try {
		const files = await render();
		return { images: files.map(png), note: files.length > 0 ? `Render: ${files.join(", ")}` : "" };
	} catch (error) {
		return { images: [], note: `Render failed (the item itself is unaffected): ${text(error)}` };
	}
}

interface Recorded {
	/** Outcome words for the tool text. */
	outcome: string;
	/** True when the library changed in this call: the file was written, or a file left uncommitted was committed. */
	changed: boolean;
}

/**
 * Hands the written path to `deps.recordChange` on **every** successful write-tool call, also when the file
 * already had the content. A call whose commit failed, or that was interrupted between the write and the commit
 * (durable replay), leaves the file on disk uncommitted; the retry finds the content unchanged and must still get
 * it committed. `recordChange` commits only dirty paths and returns null for clean ones, so a true repeat records
 * nothing. For an unchanged file the action is `update` (the file existed before this call); whether the
 * interrupted call was the item's creation cannot be known here.
 */
async function recordWrite(deps: LibToolDeps, context: ToolContext, kind: "symbol" | "footprint" | "model3d", name: string, written: WriteResult, hash: string): Promise<Recorded> {
	const action = written.existed ? "update" : "create";
	const summary = written.changed ? `${action === "create" ? "Create" : "Update"} ${kind} ${name} (content ${hash.slice(0, 12)})` : `Commit ${kind} ${name} left uncommitted by an earlier call (content ${hash.slice(0, 12)})`;
	const commit = await deps.recordChange({ action, subject: `${kind}:${name}`, summary, by: context.caller, project: context.project.slug }, [written.path]);
	const committed = commit ? `committed as ${commit.slice(0, 10)}` : "committed";
	if (written.changed) return { outcome: `${action === "create" ? "created" : "updated"}, ${committed}`, changed: true };
	if (commit === null) return { outcome: "unchanged (the file already had this content and was committed; nothing recorded)", changed: false };
	return { outcome: `unchanged on disk, but an earlier call had left it uncommitted; now ${committed}`, changed: true };
}

// ── symbols ──────────────────────────────────────────────────────────

async function loadSymbol(context: ToolContext, name: string, source: Source): Promise<{ symbol: SymbolModel; file: string }> {
	assertItemName("symbol", name);
	const file = source === "project" ? join(context.project.kicadLib, SNAPSHOT.symbols) : symbolPath(context.library, name);
	let content: string;
	try {
		content = await readFile(file, "utf8");
	} catch {
		throw new Error(`Symbol "${name}" not found: ${refOf(context, source, file)} does not exist. Use lib_list to see what exists.`);
	}
	const symbol = readSymbolLibrary(content).symbols.find((entry) => entry.name === name);
	if (!symbol) throw new Error(`Symbol "${name}" is not in ${refOf(context, source, file)}. Use lib_list to see what exists.`);
	return { symbol, file };
}

async function renderSymbol(deps: LibToolDeps, context: ToolContext, file: string, name: string, units: number): Promise<string[]> {
	const outDir = join(rendersDir(context), "symbols");
	const svgs = await deps.kicad.symbolSvg(file, outDir, { symbol: name });
	const shown = svgs.slice(0, Math.min(units, MAX_UNIT_RENDERS));
	return Promise.all(shown.map((svg) => deps.kicad.rasterize(svg, svg.replace(/\.svg$/, ".png"), { dpi: RENDER_DPI })));
}

async function symbolReport(deps: LibToolDeps, context: ToolContext, name: string, source: Source, headline: string, changed?: ArtifactRef[]): Promise<ToolResult> {
	const { symbol, file } = await loadSymbol(context, name, source);
	const facts = symbolFacts(symbol);
	const lint = lintSymbol(symbol);
	const render = await tryRender(() => renderSymbol(deps, context, file, name, symbol.unitCount));
	const result: ToolResult = {
		text: [headline, describeTable(facts), describeLint(lint), render.note].filter(Boolean).join("\n\n"),
		data: { path: refOf(context, source, file), facts, lint } as unknown as JsonValue,
		images: render.images,
	};
	return changed ? { ...result, changed } : result;
}

// ── footprints and models ────────────────────────────────────────────

function footprintFile(context: ToolContext, name: string, source: Source): string {
	assertItemName("footprint", name);
	return source === "project" ? join(context.project.kicadLib, SNAPSHOT.footprints, `${name}.kicad_mod`) : footprintPath(context.library, name);
}

function modelFile(context: ToolContext, name: string, source: Source): string {
	assertItemName("model3d", name);
	return source === "project" ? join(context.project.kicadLib, SNAPSHOT.models, `${name}.step`) : modelPath(context.library, name);
}

async function readItem(context: ToolContext, kind: string, name: string, source: Source, file: string): Promise<string> {
	try {
		return await readFile(file, "utf8");
	} catch {
		throw new Error(`${kind} "${name}" not found: ${refOf(context, source, file)} does not exist. Use lib_list to see what exists.`);
	}
}

async function renderFootprintImage(deps: LibToolDeps, context: ToolContext, file: string, name: string, layers: string[] | undefined): Promise<string[]> {
	const suffix = layers ? `-${layers.join("_").replace(/[^A-Za-z0-9_.]/g, "")}` : "";
	const outDir = join(rendersDir(context), `footprints${suffix}`);
	const options = layers ? { footprint: name, layers } : { footprint: name };
	const svgs = await deps.kicad.footprintSvg(dirname(file), outDir, options);
	return Promise.all(svgs.map((svg) => deps.kicad.rasterize(svg, svg.replace(/\.svg$/, ".png"), { dpi: RENDER_DPI * 2 })));
}

async function footprintReport(deps: LibToolDeps, context: ToolContext, name: string, source: Source, layers: string[] | undefined, headline: string, changed?: ArtifactRef[]): Promise<ToolResult> {
	const file = footprintFile(context, name, source);
	const footprint = readFootprint(await readItem(context, "Footprint", name, source, file));
	const facts = footprintFacts(footprint);
	const lint = lintFootprint(footprint);
	const render = await tryRender(() => renderFootprintImage(deps, context, file, name, layers));
	const result: ToolResult = {
		text: [headline, describeTable(facts), describeLint(lint), render.note].filter(Boolean).join("\n\n"),
		data: { path: refOf(context, source, file), facts, lint } as unknown as JsonValue,
		images: render.images,
	};
	return changed ? { ...result, changed } : result;
}

/** 3D render of a footprint with its model on a scratch board under `<library>/.cache/renders/model-<name>/`. */
async function renderModelOnFootprint(deps: LibToolDeps, context: ToolContext, modelName: string, stepFile: string, footprintName: string, source: Source): Promise<string[]> {
	const file = footprintFile(context, footprintName, source);
	const footprint = parse(await readItem(context, "Footprint", footprintName, source, file), { file });
	const dir = join(rendersDir(context), `model-${modelName}`);
	const board = await writePreviewScene(dir, footprint, modelName, stepFile);
	const views: [string, { side: "top"; rotate?: string }][] = [
		["top", { side: "top" }],
		["iso", { side: "top", rotate: "-45,0,30" }],
	];
	const files: string[] = [];
	for (const [label, options] of views) files.push(await deps.kicad.boardRender(board, join(dir, `${modelName}-${label}.png`), { ...options, width: 1000, height: 800 }));
	return files;
}

async function listNames(dir: string, extension: string): Promise<string[]> {
	try {
		return (await readdir(dir)).filter((entry) => entry.endsWith(extension)).map((entry) => basename(entry, extension)).sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

// ── schemas ──────────────────────────────────────────────────────────

const SOURCE_SCHEMA = { type: "string", enum: ["library", "project"], description: 'Where to read from: "library" (default) or "project" (the kicad/lib/ snapshot of this project).' } as const;
const NUMBER = { type: "number" } as const;
const dims = (description: string): JsonSchema => ({ type: "object", description, properties: { l: NUMBER, w: NUMBER, h: NUMBER }, required: ["l", "w", "h"], additionalProperties: false });
const PAD_XY = { type: "object", properties: { x: NUMBER, y: NUMBER }, required: ["x", "y"], additionalProperties: false } as const;
const THERMAL = {
	type: "object",
	description: "Exposed pad at the centre: size x by y; pasteGrid [columns, rows] splits the paste into windows (use it above about 2 x 2 mm).",
	properties: { x: NUMBER, y: NUMBER, pasteGrid: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 2, maxItems: 2 } },
	required: ["x", "y"],
	additionalProperties: false,
} as const;
const PAD_SCHEMA = {
	type: "object",
	properties: {
		number: { type: "string" },
		type: { type: "string", enum: ["smd", "thru_hole", "np_thru_hole", "connect"] },
		shape: { type: "string", enum: ["rect", "roundrect", "oval", "circle"] },
		at: PAD_XY,
		angle: NUMBER,
		size: PAD_XY,
		drill: { type: "object", properties: { x: NUMBER, y: NUMBER, oval: { type: "boolean" } }, required: ["x"], additionalProperties: false },
		layers: { type: "array", items: { type: "string" }, description: 'E.g. ["F.Cu","F.Mask","F.Paste"] for SMD, ["*.Cu","*.Mask"] for through-hole.' },
		roundrectRatio: NUMBER,
		pasteMarginRatio: NUMBER,
		maskMargin: NUMBER,
	},
	required: ["number", "type", "shape", "at", "angle", "size", "layers"],
	additionalProperties: false,
} as const;

const FOOTPRINT_SPEC_SCHEMA: JsonSchema = {
	type: "object",
	description:
		"Footprint from datasheet dimensions (mm; footprint Y points down, pad 1 is top-left). The fields depend on `kind`: " +
		"chip {bodyMm{l along X,w,h}, terminalMm{length}, pad{x,y,pitch = centre-to-centre}, polarized?}; " +
		"gullwing-dual | noleads-dual {pins, pitch, body{l along the pin rows (Y), w across (X), h}, span = pad centre to pad centre across the body, pad{x across, y along the row}, thermalPad?}; " +
		"quad {pinsPerSide [left/right, top/bottom], pitch, body, span [x, y], pad{x,y} of a left/right pad, leadless, thermalPad?}; " +
		"sot {pads[{number,x,y,w,h}], body}; header-tht {rows, cols, pitch, drill, pad = pad diameter, body with h = overall height}; " +
		"mounting-hole {drill, pad?, plated, keepout? = courtyard diameter}; custom {attr, pads[], body{x1,y1,x2,y2,h}, pin1?{x,y}}. " +
		"Give the manufacturer's recommended land pattern; nothing is looked up. Positions and sizes are rounded to the house pad grid.",
	properties: {
		kind: { type: "string", enum: ["chip", "gullwing-dual", "noleads-dual", "quad", "sot", "header-tht", "mounting-hole", "custom"] },
		name: { type: "string", description: "KiCad-style descriptive name, e.g. SOIC-8_3.9x4.9mm_P1.27mm. Also the model name." },
		bodyMm: dims("chip: body length (X), width (Y), height"),
		terminalMm: { type: "object", properties: { length: NUMBER }, required: ["length"], additionalProperties: false },
		pad: { description: "Pad size {x, y} (chip: plus pitch = centre-to-centre). header-tht and mounting-hole: a number, the pad diameter." },
		polarized: { type: "boolean" },
		pins: { type: "integer", minimum: 2 },
		pitch: NUMBER,
		body: { type: "object", description: "{l, w, h}; custom: {x1, y1, x2, y2, h}.", properties: { l: NUMBER, w: NUMBER, h: NUMBER, x1: NUMBER, y1: NUMBER, x2: NUMBER, y2: NUMBER } },
		span: { description: "dual: number; quad: [x, y]." },
		thermalPad: THERMAL,
		pinsPerSide: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 2, maxItems: 2 },
		leadless: { type: "boolean" },
		pads: { type: "array", items: { type: "object" }, description: "sot: {number,x,y,w,h}; custom: full pad objects {number,type,shape,at{x,y},angle,size{x,y},drill?,layers[]}." },
		rows: { type: "integer", minimum: 1 },
		cols: { type: "integer", minimum: 1 },
		drill: NUMBER,
		plated: { type: "boolean" },
		keepout: NUMBER,
		attr: { type: "string", enum: ["smd", "through_hole", "unspecified"] },
		pin1: PAD_XY,
	},
	required: ["kind", "name"],
};
const SOLID_SCHEMA = {
	type: "object",
	description: "A polygon in the XY plane extruded along Z. mm; model frame: origin = footprint origin, X right, Y up (footprint Y negated), Z = 0 at the board surface.",
	properties: {
		name: { type: "string" },
		color: { type: "array", items: { type: "number", minimum: 0, maximum: 1 }, minItems: 3, maxItems: 3, description: "RGB 0…1" },
		profile: { type: "array", items: PAD_XY, minItems: 3 },
		zMin: NUMBER,
		zMax: NUMBER,
	},
	required: ["name", "color", "profile", "zMin", "zMax"],
	additionalProperties: false,
} as const;

const SYMBOL_SPEC_PROPERTIES = {
	name: { type: "string", description: "Symbol name: the MPN for a specific part, a class name for a generic one (R, C_Polarized), the net name for a power symbol (GND, +5V)." },
	reference: { type: "string", description: "Reference prefix: R, C, L, D, Q, U, J, … (#PWR is set automatically for power symbols)." },
	value: { type: "string", description: "Default: the name." },
	description: { type: "string", description: "Function, key rating and package in one line." },
	keywords: { type: "string" },
	datasheet: { type: "string" },
	footprint: { type: "string", description: "Default footprint as eisler:<Name>, when the symbol belongs to one package." },
	footprintFilters: { type: "array", items: { type: "string" } },
	inBom: { type: "boolean", description: "false for a symbol that stands for no purchasable part (mounting hole, fiducial, board feature): it is left out of the BOM and needs no part number. Default true." },
	units: {
		type: "array",
		minItems: 1,
		description: "One entry per unit. For a box, pins are placed by side in the order given, with an empty grid position where `group` changes.",
		items: {
			type: "object",
			properties: {
				name: { type: "string" },
				pins: {
					type: "array",
					items: {
						type: "object",
						properties: {
							number: { type: "string" },
							name: { type: "string", description: "Datasheet name; active-low as ~{NAME}." },
							electrical: { type: "string", enum: [...PIN_ELECTRICAL_TYPES] },
							shape: { type: "string", enum: [...PIN_SHAPES] },
							side: { type: "string", enum: ["left", "right", "top", "bottom"] },
							group: { type: "string" },
							hidden: { type: "boolean" },
						},
						required: ["number", "name", "electrical", "side"],
						additionalProperties: false,
					},
				},
			},
			required: ["pins"],
			additionalProperties: false,
		},
	},
	style: { type: "object", properties: { pinLengthMm: NUMBER, pinPitchMm: NUMBER, bodyWidthMm: NUMBER }, additionalProperties: false },
	graphic: {
		type: "string",
		enum: [...SYMBOL_GRAPHICS],
		description:
			"Default box. Discrete graphics fix the pin positions and hide pin names and numbers. Unpolarised two-terminal parts (resistor, capacitor, inductor, crystal, fuse, ferrite) take the first pin at the top. Polarised parts are placed by pin NAME, never by order: the diode family (diode, led, zener, schottky, tvs) needs one pin named K (cathode, drawn left) and one named A (anode); capacitor-polarized needs one named + (top) and one named -; anything else is refused. Transistors match pins named G/D/S or B/C/E. Each graphic takes exactly its nominal pin count (2; transistors 3; test-point 1; mounting-hole 0 or 1): for a package with more terminals of the same function (SO-8 FET with S,S,S,G,D,D,D,D; crystal with two GND pads) give one symbol pin per function and repeat its number on the footprint pads (custom footprint), or draw the part as a box.",
	},
	power: { type: "boolean", description: "Power symbol: one zero-length power pin named after the symbol, reference #PWR. `units` may be [{ pins: [] }]." },
} as const;

// ── the package ──────────────────────────────────────────────────────

/** The library authoring and inspection tools. Write tools commit what they wrote through `deps.recordChange`. */
export function createToolPackage(deps: LibToolDeps): ToolPackage {
	const symCreate = defineEislerTool<SymbolSpec>({
		name: "sym_create",
		description:
			"Create or replace a library symbol from datasheet data (pin table) in the house style. Writes library/symbols/<name>.kicad_sym, commits it, and returns the pin table, lint issues and a render. An existing symbol with different content is overwritten (its release status returns to draft). Running it again with the same arguments changes nothing. Pin rules for `graphic` (a call that breaks them is refused): diode, led, zener, schottky and tvs need exactly two pins, one named K (cathode) and one named A (anode); capacitor-polarized needs exactly two pins, one named + and one named -; the pin numbers are the datasheet's, the names decide the placement. Other two-terminal graphics take exactly 2 pins, transistors (nmos, pmos, npn, pnp) exactly 3, matched by names starting G/D/S or B/C/E, test-point 1, mounting-hole 0 or 1; a box takes any number.",
		parameters: { type: "object", properties: SYMBOL_SPEC_PROPERTIES, required: ["name", "reference", "description", "units"], additionalProperties: false },
		effect: "write",
		execute: (args, context) =>
			reportFailure(async () => {
				const written = await writeSymbol(context.library, args);
				const hash = contentHash("symbol", await readFile(written.path, "utf8"));
				const recorded = await recordWrite(deps, context, "symbol", args.name, written, hash);
				return symbolReport(deps, context, args.name, "library", `Symbol ${args.name}: ${recorded.outcome}. File ${libraryRef(context, written.path).path}.`, recorded.changed ? [libraryRef(context, written.path)] : undefined);
			}),
	});

	const symInspect = defineEislerTool<{ name: string; source?: Source }>({
		name: "sym_inspect",
		description: "Inspect a symbol: pin table (number, name, electrical type, unit, side), properties, content hash, lint issues and a render per unit. Reads the library or this project's snapshot; writes only render images.",
		parameters: { type: "object", properties: { name: { type: "string" }, source: SOURCE_SCHEMA }, required: ["name"], additionalProperties: false },
		effect: "read",
		execute: (args, context) => reportFailure(() => symbolReport(deps, context, args.name, args.source ?? "library", "")),
	});

	const fpCreate = defineEislerTool<{ spec: FootprintSpec; options: FootprintOptions }>({
		name: "fp_create",
		description:
			"Create or replace a library footprint from the datasheet's recommended land pattern and body dimensions, in the house style (pads, F.Fab body with pin-1 chamfer, courtyard, silkscreen with pin-1 dot, fields, model reference). Writes library/footprints/eisler.pretty/<name>.kicad_mod, commits it, and returns the pad table, lint issues and a render. Create the 3D model of the same name with model_create. Running it again with the same arguments changes nothing.",
		parameters: {
			type: "object",
			properties: {
				spec: FOOTPRINT_SPEC_SCHEMA,
				options: {
					type: "object",
					properties: {
						description: { type: "string", description: "Package, pin count, pitch, body size, and the datasheet the dimensions come from." },
						tags: { type: "string" },
						datasheet: { type: "string" },
						model3d: { type: "string", description: "Model reference. Default ${KIPRJMOD}/lib/3d/<name>.step (leave it out)." },
						courtyardMarginMm: { type: "number", description: "Courtyard excess over body and pads; default and minimum 0.25." },
					},
					required: ["description"],
					additionalProperties: false,
				},
			},
			required: ["spec", "options"],
			additionalProperties: false,
		},
		effect: "write",
		execute: (args, context) =>
			reportFailure(async () => {
				if (typeof args.spec !== "object" || args.spec === null) throw new Error("fp_create needs `spec` (the footprint spec) and `options` ({ description, … }).");
				const written = await writeFootprint(context.library, args.spec, args.options);
				const hash = contentHash("footprint", await readFile(written.path, "utf8"));
				const recorded = await recordWrite(deps, context, "footprint", args.spec.name, written, hash);
				return footprintReport(deps, context, args.spec.name, "library", undefined, `Footprint ${args.spec.name}: ${recorded.outcome}. File ${libraryRef(context, written.path).path}.`, recorded.changed ? [libraryRef(context, written.path)] : undefined);
			}),
	});

	const fpInspect = defineEislerTool<{ name: string; source?: Source; layers?: string[] }>({
		name: "fp_inspect",
		description: "Inspect a footprint: pad table (number, type, shape, position, size, drill, layers), summary (pitch, row spans, body, courtyard, model), content hash, lint issues and a render, optionally of selected layers. Reads the library or this project's snapshot; writes only render images.",
		parameters: {
			type: "object",
			properties: { name: { type: "string" }, source: SOURCE_SCHEMA, layers: { type: "array", items: { type: "string" }, description: 'Layers to render, e.g. ["F.Cu","F.Paste"]. Default: all.' } },
			required: ["name"],
			additionalProperties: false,
		},
		effect: "read",
		execute: (args, context) => reportFailure(() => footprintReport(deps, context, args.name, args.source ?? "library", args.layers, "")),
	});

	const modelCreate = defineEislerTool<{ name?: string; footprint?: FootprintSpec; solids?: Solid[] }>({
		name: "model_create",
		description:
			"Create or replace a 3D model (STEP, planar faces) in library/models/<name>.step and commit it. Either give `footprint` (the same spec as fp_create: body, leads or terminals are generated from it, name = the footprint name) or explicit `solids` with a `name`. Model origin = footprint origin, Z = 0 at the board surface. Returns the bounding box. Running it again with the same arguments changes nothing.",
		parameters: {
			type: "object",
			properties: { name: { type: "string", description: "Model name = footprint name. Required with `solids`." }, footprint: FOOTPRINT_SPEC_SCHEMA, solids: { type: "array", items: SOLID_SCHEMA, minItems: 1 } },
			additionalProperties: false,
		},
		effect: "write",
		execute: (args, context) =>
			reportFailure(async () => {
				if ((args.footprint === undefined) === (args.solids === undefined)) throw new Error("model_create needs exactly one of `footprint` (a footprint spec) or `solids`.");
				const name = args.name ?? args.footprint?.name;
				if (!name) throw new Error("model_create with `solids` needs `name` (the footprint name).");
				const solids = args.solids ?? buildPackageModel(args.footprint as FootprintSpec);
				if (solids.length === 0) throw new Error(`"${name}" has no 3D model: a ${args.footprint?.kind ?? "part"} of this kind is not modelled.`);
				const written = await writeModel(context.library, name, solids);
				const content = await readFile(written.path, "utf8");
				const facts = modelFacts(content, name);
				const recorded = await recordWrite(deps, context, "model3d", name, written, facts.contentHash);
				const result: ToolResult = {
					text: [`Model ${name}: ${recorded.outcome}. File ${libraryRef(context, written.path).path}.`, describeTable(facts), `Reference it from the footprint as ${modelReference(name)} (fp_create does this by default).`].join("\n\n"),
					data: { path: libraryRef(context, written.path).path, facts, boundingBox: stepBoundingBox(content) } as unknown as JsonValue,
				};
				return recorded.changed ? { ...result, changed: [libraryRef(context, written.path)] } : result;
			}),
	});

	const modelInspect = defineEislerTool<{ name: string; source?: Source; footprint?: string }>({
		name: "model_inspect",
		description: "Inspect a 3D model: bounding box and size in mm (Z = 0 is the board surface), its solids and content hash. With `footprint` (normally the same name) also renders the footprint with the model on a blank board, from the top and at an angle, to check alignment. Writes only render images.",
		parameters: { type: "object", properties: { name: { type: "string" }, source: SOURCE_SCHEMA, footprint: { type: "string", description: "Footprint to render the model on." } }, required: ["name"], additionalProperties: false },
		effect: "read",
		execute: (args, context) =>
			reportFailure(async () => {
				const source = args.source ?? "library";
				const file = modelFile(context, args.name, source);
				const content = await readItem(context, "Model", args.name, source, file);
				const facts = modelFacts(content, args.name);
				const footprintName = args.footprint;
				const render = footprintName === undefined ? { images: [], note: "" } : await tryRender(() => renderModelOnFootprint(deps, context, args.name, file, footprintName, source));
				return {
					text: [describeTable(facts), render.note].filter(Boolean).join("\n\n"),
					data: { path: refOf(context, source, file), facts, boundingBox: stepBoundingBox(content) } as unknown as JsonValue,
					images: render.images,
				};
			}),
	});

	const libList = defineEislerTool<{ source?: Source }>({
		name: "lib_list",
		description: "List the names of the symbols, footprints and 3D models in the library (default) or in this project's kicad/lib/ snapshot.",
		parameters: { type: "object", properties: { source: SOURCE_SCHEMA }, additionalProperties: false },
		effect: "read",
		execute: (args, context) =>
			reportFailure(async () => {
				const source = args.source ?? "library";
				let symbols: string[];
				if (source === "library") symbols = await listNames(context.library.symbols, ".kicad_sym");
				else {
					const snapshot = await readFile(join(context.project.kicadLib, SNAPSHOT.symbols), "utf8").catch(() => undefined);
					symbols = snapshot === undefined ? [] : readSymbolLibrary(snapshot).symbols.map((symbol) => symbol.name).sort();
				}
				const footprints = await listNames(source === "library" ? context.library.footprints : join(context.project.kicadLib, SNAPSHOT.footprints), ".kicad_mod");
				const models = await listNames(source === "library" ? context.library.models : join(context.project.kicadLib, SNAPSHOT.models), ".step");
				const line = (label: string, names: string[]): string => `${label} (${names.length}): ${names.join(", ") || "none"}`;
				return { text: [`Source: ${source}`, line("Symbols", symbols), line("Footprints", footprints), line("Models", models)].join("\n"), data: { source, symbols, footprints, models } };
			}),
	});

	const tools: AnyEislerTool[] = [symCreate, symInspect, fpCreate, fpInspect, modelCreate, modelInspect, libList];
	return { name: "kicad-lib", tools };
}
