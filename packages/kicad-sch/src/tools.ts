import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { defineEislerTool } from "@eisler/contracts";
import type { AnyEislerTool, ArtifactRef, JsonSchema, JsonValue, ProjectPaths, ToolContext, ToolImage, ToolPackage, ToolResult } from "@eisler/contracts";
import { loadProject } from "./context.js";
import { describeSchematic, findSpace, listPins, paperSize } from "./describe.js";
import { createSchematicEditor } from "./editor.js";
import type { Changed, SchematicDeps, SchematicEditor } from "./editor.js";
import { showPoint } from "./geometry.js";
import type { Point } from "./geometry.js";
import { ObstructionError } from "./wiring.js";

const run = promisify(execFile);

// ── schema fragments ─────────────────────────────────────────────────

const GRID_NOTE = "Coordinates are millimetres on the sheet, origin top-left, Y down. Everything snaps to the 1.27 mm (50 mil) grid; place symbols on the 2.54 mm grid.";
const PIN_NOTE = 'A pin is written "ref.pin": the pin number ("U3.7") or the pin name when it is unique on the part ("U3.VIN", "D1.K"). "<sheet name>.<pin>" names a pin of a hierarchical sheet symbol.';
const SHEET_NOTE = 'Sheets are named "/" (root) or by their sheet name ("power", also accepted as "/power/").';

const point: JsonSchema = { type: "object", properties: { x: { type: "number", description: "mm" }, y: { type: "number", description: "mm" } }, required: ["x", "y"], additionalProperties: false };
const pinOrPoint: JsonSchema = { anyOf: [{ type: "string", description: 'Pin reference "ref.pin"' }, point] };
const rotation: JsonSchema = { type: "integer", enum: [0, 90, 180, 270], description: "Degrees counter-clockwise" };
const sheet: JsonSchema = { type: "string", description: `Sheet to work on (default "/"). ${SHEET_NOTE}` };
const render: JsonSchema = { type: "boolean", description: "Also return a PNG of the area that changed" };
const stringMap: JsonSchema = { type: "object", additionalProperties: { type: "string" } };

const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });

// ── rendering ────────────────────────────────────────────────────────

interface Region {
	x: number;
	y: number;
	width: number;
	height: number;
}

const FOCUS_REGION_MM = { width: 120, height: 90 };

/** Plots the schematic and rasterises one sheet, or a region of it, to `.eisler/renders/`. */
async function renderSheet(deps: SchematicDeps, project: ProjectPaths, input: { sheet?: string; region?: Region; dpi?: number }): Promise<string> {
	const context = await loadProject(project);
	const target = context.sheet(input.sheet);
	const page = [...context.sheets].sort((a, b) => Number(a.page) - Number(b.page)).indexOf(target) + 1;
	const dpi = input.dpi ?? (input.region ? 200 : 110);
	const hash = createHash("sha256").update(JSON.stringify([target.path, input.region ?? null, dpi])).digest("hex").slice(0, 10);
	await mkdir(project.renders, { recursive: true });
	const pdf = await deps.kicad.schematicPdf(project.kicadSchematic, join(project.renders, "sch_render.pdf"));
	const out = join(project.renders, `sch_render-${hash}.png`);
	if (!input.region) return deps.kicad.rasterize(pdf, out, { dpi, page });
	const paper = paperSize(context, target);
	const x1 = Math.max(0, Math.min(input.region.x, paper.w));
	const y1 = Math.max(0, Math.min(input.region.y, paper.h));
	const x2 = Math.max(x1, Math.min(input.region.x + input.region.width, paper.w));
	const y2 = Math.max(y1, Math.min(input.region.y + input.region.height, paper.h));
	const px = (mm: number): string => String(Math.max(1, Math.round((mm / 25.4) * dpi)));
	if (x2 - x1 < 1 || y2 - y1 < 1) throw new Error(`The region lies outside the ${paper.w} × ${paper.h} mm sheet.`);
	await run("pdftoppm", ["-png", "-r", String(dpi), "-f", String(page), "-l", String(page), "-x", px(x1), "-y", px(y1), "-W", px(x2 - x1), "-H", px(y2 - y1), "-singlefile", pdf, out.slice(0, -".png".length)]);
	if (!existsSync(out)) throw new Error(`pdftoppm wrote no image for the region (is poppler-utils installed?).`);
	return out;
}

// ── tool plumbing ────────────────────────────────────────────────────

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function summarise(result: Changed, done: string): string {
	const lines = [result.changed ? `${done} Wrote ${result.files.join(", ")}.` : `No change: the schematic was already in this state.`];
	for (const warning of result.warnings) lines.push(`Warning: ${warning}`);
	return lines.join("\n");
}

/** A write tool: runs the editor call, reports the outcome and the changed files, and renders the spot when asked. */
function writeTool<Args extends { render?: boolean }>(
	deps: SchematicDeps,
	definition: { name: string; description: string; parameters: JsonSchema },
	work: (editor: SchematicEditor, args: Args) => Promise<{ result: Changed; done: string; extra?: string; data?: JsonValue }>,
): AnyEislerTool {
	return defineEislerTool<Args>({
		...definition,
		effect: "write",
		async execute(args, context: ToolContext): Promise<ToolResult> {
			try {
				const { result, done, extra, data } = await work(createSchematicEditor(context.project, deps), args);
				// The editor reports where it wrote (sheet path as KiCad names it, position as written); only that sheet's file is anchored.
				const { focus } = result;
				const changed: ArtifactRef[] = result.files.map((path) => (focus?.at && path === focus.file ? { path, anchor: { kind: "point", x: focus.at.x, y: focus.at.y, sheet: focus.sheet } } : { path }));
				const lines = [summarise(result, done)];
				if (extra) lines.push(extra);
				const images: ToolImage[] = [];
				if (args.render) {
					try {
						const region = focus?.at ? { x: focus.at.x - FOCUS_REGION_MM.width / 2, y: focus.at.y - FOCUS_REGION_MM.height / 2, ...FOCUS_REGION_MM } : undefined;
						const renderInput: { sheet?: string; region?: Region } = {};
						if (focus) renderInput.sheet = focus.sheet;
						if (region) renderInput.region = region;
						images.push({ path: await renderSheet(deps, context.project, renderInput), mimeType: "image/png" });
					} catch (error) {
						lines.push(`Render failed (the edit itself is saved): ${message(error)}`);
					}
				}
				return { text: lines.join("\n"), data: { changed: result.changed, files: result.files, warnings: result.warnings, ...(data && typeof data === "object" && !Array.isArray(data) ? data : {}) }, changed, images };
			} catch (error) {
				if (error instanceof ObstructionError) return { text: error.message, isError: true, data: { obstruction: error.obstruction as unknown as JsonValue } };
				return { text: message(error), isError: true };
			}
		},
	}) as AnyEislerTool;
}

function readTool<Args>(definition: { name: string; description: string; parameters: JsonSchema }, work: (args: Args, context: ToolContext) => Promise<ToolResult>): AnyEislerTool {
	return defineEislerTool<Args>({
		...definition,
		effect: "read",
		async execute(args, context) {
			try {
				return await work(args, context);
			} catch (error) {
				return { text: message(error), isError: true };
			}
		},
	}) as AnyEislerTool;
}

const pinList = (pins: readonly { number: string; name: string; at: Point }[]): string => pins.map((pin) => `${pin.number}${pin.name && pin.name !== "~" ? ` ${pin.name}` : ""} ${showPoint(pin.at)}`).join("; ");
/** The written position (snapped, pin resolved) and sheet for the result text. */
const placeOf = (result: Changed, fallback: unknown): string => {
	const at = result.focus?.at ?? (typeof fallback === "object" && fallback !== null ? (fallback as Point) : undefined);
	return at && typeof at.x === "number" && typeof at.y === "number" ? `${showPoint(at)}${result.focus ? ` on ${result.focus.sheet}` : ""}` : String(fallback);
};

// ── the package ──────────────────────────────────────────────────────

export function createToolPackage(deps: SchematicDeps): ToolPackage {
	type R = { render?: boolean };
	const tools: AnyEislerTool[] = [
		writeTool<R & Parameters<SchematicEditor["createProject"]>[0]>(
			deps,
			{
				name: "sch_create_project",
				description: "Create the KiCad project file (if absent) and the root schematic sheet with its title block. Run once before any other sch_ tool; running it again only updates title, company, revision and paper.",
				parameters: object({ title: { type: "string" }, company: { type: "string" }, revision: { type: "string" }, paper: { type: "string", enum: ["A4", "A3"], description: "A4 is 297 × 210 mm, A3 420 × 297 mm (landscape)" }, render }, ["title"]),
			},
			async (editor, args) => ({ result: await editor.createProject(args), done: "Project and root schematic are in place." }),
		),
		writeTool<R & Parameters<SchematicEditor["addSheet"]>[0]>(
			deps,
			{
				name: "sch_add_sheet",
				description: `Add a hierarchical sheet: a sheet symbol on the parent and a new, empty schematic file. Use one sheet per functional block when the design does not fit one page. Calling it again with the same name moves or resizes the sheet symbol (its pins follow; wires on them do not and are reported). Sheet pins appear on the symbol when you add a hierarchical label inside the sheet (sch_label kind "hierarchical"). ${GRID_NOTE}`,
				parameters: object(
					{
						name: { type: "string", description: "Sheet name, unique in the project; also how other tools address the sheet" },
						file: { type: "string", description: "File name, default <name>.kicad_sch" },
						parent: { type: "string", description: 'Sheet that holds the sheet symbol, default "/"' },
						at: { ...point, description: "Top-left corner of the sheet symbol, mm" },
						size: object({ w: { type: "number" }, h: { type: "number" } }, ["w", "h"]),
						render,
					},
					["name", "at"],
				),
			},
			async (editor, args) => {
				const result = await editor.addSheet(args);
				return { result, done: `Sheet "${args.name}" is at ${placeOf(result, args.at)}.` };
			},
		),
		writeTool<R & Parameters<SchematicEditor["addSymbol"]>[0]>(
			deps,
			{
				name: "sch_add_symbol",
				description: `Place a part on a sheet. Give "ipn" for a part from the parts database (its symbol, footprint, value, datasheet, IPN, MPN and manufacturer are stamped on the symbol) or "symbol" for a library symbol that is not a part (mounting hole, power symbol). The part's symbol must already be in the project library (library_sync). Returns the absolute position of every pin, so you never compute pin positions. Calling it again with the same ref moves / updates that symbol. Multi-unit parts: one call per unit with the same, numbered ref ("U3"; a "?" ref is refused for them). A ref ending in "?" ("R?") is numbered later by sch_annotate. A pin that lands on another pin or on a wire end is connected by KiCad; a pin on the middle of a wire is not — both are reported as warnings, as is a body overlap or a position off the page. Lay signal flow out left to right, power at the top, ground at the bottom. ${GRID_NOTE} ${PIN_NOTE}`,
				parameters: object(
					{
						ref: { type: "string", description: 'Reference designator, e.g. "R1", "U3"' },
						ipn: { type: "string", description: "Internal part number" },
						symbol: { type: "string", description: "Library symbol name (no nickname) when there is no part" },
						sheet,
						at: { ...point, description: "Symbol origin, mm" },
						rotation,
						mirror: { type: "string", enum: ["x", "y"], description: '"x" flips top/bottom, "y" flips left/right (applied after the rotation)' },
						unit: { type: "integer", minimum: 1, description: "Unit of a multi-unit part, default 1" },
						value: { type: "string", description: "Overrides the part's value text" },
						dnp: { type: "boolean", description: "Do not populate" },
						fields: { ...stringMap, description: 'Extra fields, e.g. { "Sim.Device": "R" }' },
						render,
					},
					["ref", "at"],
				),
			},
			async (editor, args) => {
				const result = await editor.addSymbol(args);
				return { result, done: `${args.ref} placed at ${placeOf(result, args.at)}.`, extra: `Pins (number name (x, y) mm): ${pinList(result.pins)}`, data: { pins: result.pins as unknown as JsonValue } };
			},
		),
		writeTool<R & Parameters<SchematicEditor["moveSymbol"]>[0]>(
			deps,
			{
				name: "sch_move_symbol",
				description: `Move, rotate or mirror a placed symbol. Wires stay where they are unless dragWires is true, in which case wire ends on its pins follow (a wire that becomes diagonal is reported). Pins that land on another pin or wire are reported. ${GRID_NOTE}`,
				parameters: object({ ref: { type: "string" }, unit: { type: "integer", minimum: 1 }, at: point, rotation, mirror: { type: "string", enum: ["x", "y", "none"] }, dragWires: { type: "boolean" }, render }, ["ref", "at"]),
			},
			async (editor, args) => {
				const result = await editor.moveSymbol(args);
				return { result, done: `${args.ref} is at ${placeOf(result, args.at)}.` };
			},
		),
		writeTool<R & Parameters<SchematicEditor["setFields"]>[0]>(
			deps,
			{
				name: "sch_set_fields",
				description: "Set the value, the do-not-populate flag or extra fields of a placed part (all its units). The reference cannot be changed here.",
				parameters: object({ ref: { type: "string" }, value: { type: "string" }, dnp: { type: "boolean" }, fields: stringMap, render }, ["ref"]),
			},
			async (editor, args) => ({ result: await editor.setFields(args), done: `${args.ref} updated.` }),
		),
		writeTool<R & Parameters<SchematicEditor["removeSymbol"]>[0]>(
			deps,
			{
				name: "sch_remove_symbol",
				description: "Remove a placed part (all its units) and its no-connect markers. Removing a part that is not there changes nothing and says so. With cascade: true the wire stubs and labels that served only this part go too; otherwise its wires are left and reported.",
				parameters: object({ ref: { type: "string" }, cascade: { type: "boolean" }, render }, ["ref"]),
			},
			async (editor, args) => ({ result: await editor.removeSymbol(args), done: `${args.ref} removed.` }),
		),
		writeTool<R & Parameters<SchematicEditor["addPower"]>[0]>(
			deps,
			{
				name: "sch_add_power",
				description: `Put a power symbol (GND, +5V, VBUS, PWR_FLAG …) on a pin or at a point. On a pin it is placed one grid step away from the pin and wired to it; at a point it is placed there, and joins a wire that runs through the point. Every pin tied to the same power symbol name is one net across all sheets; putting a second, different power net (or global label) on the same net is refused as a short. A warning tells you when the symbol lands on top of neighbouring pins or power symbols — then wire the pin into free space first and place the symbol there. The power symbol must be in the project library (sym_create with power: true, library_verify, library_sync with extraSymbols). Convention: supply rails point up, ground points down. ${GRID_NOTE} ${PIN_NOTE}`,
				parameters: object({ net: { type: "string", description: 'Power symbol / net name, e.g. "GND", "+5V"' }, at: pinOrPoint, sheet, rotation, render }, ["net", "at"]),
			},
			async (editor, args) => {
				const result = await editor.addPower(args);
				return { result, done: `${args.net} placed at ${placeOf(result, args.at)}${typeof args.at === "string" ? `, wired to ${args.at}` : ""}.` };
			},
		),
		writeTool<R & Parameters<SchematicEditor["connect"]>[0]>(
			deps,
			{
				name: "sch_connect",
				description: `Draw a wire between two ends, each a pin or a point. The wire runs horizontally and vertically: straight when the ends are aligned, otherwise with one or two corners, leaving pins along their own direction; "via" points force the route. A junction dot is added where the wire ends on another wire. The call is refused, with the obstruction named, when the route would run over a symbol body, over a pin it is not meant to connect, or over another wire's end — then choose via points around it. Wire within a functional block; join distant blocks with labels (sch_label) instead of long wires. ${GRID_NOTE} ${PIN_NOTE}`,
				parameters: object({ from: pinOrPoint, to: pinOrPoint, via: { type: "array", items: point, description: "Points the wire passes through, in order" }, sheet: { ...sheet, description: `Sheet of point ends (default "/"); pins know their sheet. ${SHEET_NOTE}` }, render }, ["from", "to"]),
			},
			async (editor, args) => ({ result: await editor.connect(args), done: "Connected." }),
		),
		writeTool<R & Parameters<SchematicEditor["label"]>[0]>(
			deps,
			{
				name: "sch_label",
				description: `Name a net with a label on a pin or at a point of a wire. Two labels with the same text join their nets: "local" within one sheet, "global" across all sheets, "hierarchical" from a sub-sheet up to its sheet symbol (the matching sheet pin is added to the sheet symbol on the parent; wire to it there as "<sheet name>.<net>"). On a pin the label sits at the end of a short wire stub (stubMm, default 2.54) pointing away from the part; a stub that would end on another pin or wire is refused (choose another stubMm). ${GRID_NOTE} ${PIN_NOTE}`,
				parameters: object(
					{
						net: { type: "string", description: "Net name" },
						at: pinOrPoint,
						kind: { type: "string", enum: ["local", "global", "hierarchical"], description: "Default local" },
						shape: { type: "string", enum: ["input", "output", "bidirectional", "passive"], description: "Arrow shape of global and hierarchical labels, default passive. A hierarchical output puts its sheet pin on the right edge of the sheet symbol, everything else on the left." },
						stubMm: { type: "number", minimum: 0 },
						sheet,
						render,
					},
					["net", "at"],
				),
			},
			async (editor, args) => {
				const result = await editor.label(args);
				return { result, done: `Label "${args.net}" is at ${placeOf(result, args.at)}.` };
			},
		),
		writeTool<R & Parameters<SchematicEditor["noConnect"]>[0]>(
			deps,
			{ name: "sch_no_connect", description: `Mark a pin as intentionally unconnected (the X marker), so ERC does not report it. ${PIN_NOTE}`, parameters: object({ pin: { type: "string" }, render }, ["pin"]) },
			async (editor, args) => ({ result: await editor.noConnect(args), done: `${args.pin} marked no-connect.` }),
		),
		writeTool<R & { at?: Point; sheet?: string; uuid?: string }>(
			deps,
			{
				name: "sch_remove_wire",
				description: `Remove wire segments: every segment passing through a point of a sheet, or one segment by uuid. Junction dots that are no longer needed go with them. ${GRID_NOTE}`,
				parameters: object({ at: point, sheet, uuid: { type: "string" }, render }),
			},
			async (editor, args) => {
				if (args.uuid === undefined && args.at === undefined) throw new Error('Give "at" (a point on the wire) or "uuid".');
				const input = args.uuid !== undefined ? { uuid: args.uuid } : { at: args.at as Point, ...(args.sheet !== undefined ? { sheet: args.sheet } : {}) };
				return { result: await editor.removeWire(input), done: "Wire removed." };
			},
		),
		writeTool<R & Parameters<SchematicEditor["removeLabel"]>[0]>(
			deps,
			{
				name: "sch_remove_label",
				description: `Remove labels by net name: the one at a point, all on one sheet, or (with neither) all in the project. The wire stub sch_label drew from a pin goes with its label; a sheet pin whose hierarchical label is gone is removed too. ${SHEET_NOTE}`,
				parameters: object({ net: { type: "string" }, at: point, sheet, render }, ["net"]),
			},
			async (editor, args) => ({ result: await editor.removeLabel(args), done: `Label "${args.net}" removed.` }),
		),
		writeTool<R & Parameters<SchematicEditor["addText"]>[0]>(
			deps,
			{
				name: "sch_add_text",
				description: `Put a text note on a sheet (block titles, design notes). "key" identifies the note: the same key again replaces it. ${GRID_NOTE}`,
				parameters: object({ text: { type: "string" }, at: point, sizeMm: { type: "number", exclusiveMinimum: 0, description: "Text height, default 1.27" }, sheet, key: { type: "string" }, render }, ["text", "at", "key"]),
			},
			async (editor, args) => ({ result: await editor.addText(args), done: "Text placed." }),
		),
		writeTool<R & { sheet?: string }>(
			deps,
			{
				name: "sch_annotate",
				description: 'Number every reference that ends in "?" (R? → R1, R2 …), left to right, top to bottom, skipping numbers already in use. Other references are left alone.',
				parameters: object({ sheet, render }),
			},
			async (editor, args) => {
				const result = await editor.annotate(args.sheet !== undefined ? { sheet: args.sheet } : undefined);
				const assigned = Object.entries(result.assigned);
				return { result, done: `${assigned.length} reference(s) assigned.`, extra: assigned.map(([from, to]) => `${from} → ${to}`).join("\n"), data: { assigned: result.assigned } };
			},
		),
		writeTool<R & Parameters<SchematicEditor["setTitleBlock"]>[0]>(
			deps,
			{
				name: "sch_set_title_block",
				description: "Set title-block fields of a sheet. Fields not given keep their value.",
				parameters: object({ title: { type: "string" }, revision: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD" }, company: { type: "string" }, comments: { type: "array", items: { type: "string" }, maxItems: 9 }, sheet, render }),
			},
			async (editor, args) => ({ result: await editor.setTitleBlock(args), done: "Title block updated." }),
		),
		readTool<Record<string, never>>(
			{
				name: "sch_describe",
				description: "Read the schematic back: sheets with the area in use, components, nets with every pin on them (from KiCad's own netlist), pins that are connected to nothing, named nets with a single pin, and BOM parts without an IPN. Run it before finishing: every component must be connected. ERC itself is kicad_erc.",
				parameters: object({}),
			},
			async (_args, context) => {
				const summary = await describeSchematic(context.project, deps);
				const lines = [
					`Sheets: ${summary.sheets.map((entry) => `${entry.name} (${entry.symbolCount} symbols, in use x ${entry.bbox.x1}…${entry.bbox.x2}, y ${entry.bbox.y1}…${entry.bbox.y2})`).join("; ")}`,
					`Components (${summary.components.length}): ${summary.components.map((part) => `${part.ref}=${part.value}${part.dnp ? " [DNP]" : ""}`).join(", ")}`,
					`Nets (${summary.nets.length}):`,
					...summary.nets.map((net) => `  ${net.name}: ${net.nodes.join(" ")}`),
					`Unconnected pins: ${summary.unconnectedPins.join(", ") || "none"}`,
					`Single-pin nets: ${summary.singleNodeNets.join(", ") || "none"}`,
					`Parts without IPN: ${summary.missingIpn.join(", ") || "none"}`,
					...summary.warnings.map((warning) => `Warning: ${warning}`),
				];
				return { text: lines.join("\n"), data: summary as unknown as JsonValue };
			},
		),
		readTool<{ ref: string }>(
			{ name: "sch_list_pins", description: `List the pins of one placed component: number, name, electrical type, sheet, absolute position (mm) and the net KiCad puts it on. ${PIN_NOTE}`, parameters: object({ ref: { type: "string" } }, ["ref"]) },
			async (args, context) => {
				const pins = await listPins(context.project, deps, args.ref);
				const lines = pins.map((pin) => `${pin.pin} ${pin.name || "-"} [${pin.type}] ${showPoint(pin.at)} on ${pin.sheet}: ${pin.net ? `net ${pin.net} (${pin.netPins} pin${pin.netPins === 1 ? "" : "s"})` : pin.noConnect ? "no-connect" : "UNCONNECTED"}`);
				return { text: lines.join("\n"), data: { pins: pins as unknown as JsonValue } };
			},
		),
		readTool<{ sheet?: string; w: number; h: number; clearanceMm?: number }>(
			{
				name: "sch_find_space",
				description: `Find a free rectangle of the given size on a sheet: nothing drawn inside it or within the clearance (default 2.54 mm), clear of the frame and the title block. The search runs from the top-left. ${GRID_NOTE}`,
				parameters: object({ sheet, w: { type: "number", exclusiveMinimum: 0, description: "Width, mm" }, h: { type: "number", exclusiveMinimum: 0, description: "Height, mm" }, clearanceMm: { type: "number", minimum: 0 } }, ["w", "h"]),
			},
			async (args, context) => {
				const box = await findSpace(context.project, args);
				if (!box) return { text: `No free ${args.w} × ${args.h} mm rectangle on this sheet. Use a larger paper (sch_create_project paper "A3") or another sheet (sch_add_sheet).`, isError: true };
				return { text: `Free: x ${box.x1}…${box.x2}, y ${box.y1}…${box.y2} mm (top-left ${showPoint({ x: box.x1, y: box.y1 })}).`, data: box as unknown as JsonValue };
			},
		),
		readTool<{ sheet?: string; region?: Region; dpi?: number }>(
			{
				name: "sch_render",
				description: `Render a sheet, or a region of it, to a PNG so you can look at the drawing. Writes only an image under .eisler/renders/. ${SHEET_NOTE}`,
				parameters: object({ sheet, region: object({ x: { type: "number" }, y: { type: "number" }, width: { type: "number", exclusiveMinimum: 0 }, height: { type: "number", exclusiveMinimum: 0 } }, ["x", "y", "width", "height"]), dpi: { type: "integer", minimum: 50, maximum: 600 } }),
			},
			async (args, context) => {
				const path = await renderSheet(deps, context.project, args);
				return { text: `Rendered ${args.sheet ?? "/"} to ${path}.`, images: [{ path, mimeType: "image/png" }] };
			},
		),
	];
	return { name: "kicad-sch", tools };
}
