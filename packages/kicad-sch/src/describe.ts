import { relative } from "node:path";
import { EISLER_LIB_NICKNAME, PART_FIELDS } from "@eisler/contracts";
import type { ProjectPaths } from "@eisler/contracts";
import { child, stringValue } from "@eisler/kicad-core";
import { loadProject } from "./context.js";
import type { ProjectSchematics, SheetEntry } from "./context.js";
import { placeBody, placePins, pointOf } from "./doc.js";
import type { SchematicDoc } from "./doc.js";
import type { SchematicDeps } from "./editor.js";
import { boxesOverlap, growBox, normaliseBox, PAPER_SIZES, samePoint, segmentBox, snap, unionBox } from "./geometry.js";
import type { Box, Point } from "./geometry.js";
import { TEXT_SIZE_MM } from "./nodes.js";

export interface SchematicSummary {
	sheets: { name: string; file: string; symbolCount: number; bbox: Box }[];
	components: { ref: string; value: string; ipn?: string; footprint: string; sheet: string; at: Point; dnp: boolean }[];
	/** From KiCad's netlist. Nodes are `U3.7`. */
	nets: { name: string; nodes: string[] }[];
	/** Pins in no net and without a no-connect marker. */
	unconnectedPins: string[];
	/** Named nets with a single pin: usually a label that pairs with nothing. */
	singleNodeNets: string[];
	/** BOM parts without an `IPN` field. */
	missingIpn: string[];
	/** Placed symbols that break a house rule the parts checks will also report (library nickname, footprint). */
	warnings: string[];
}

export interface PinReport {
	pin: string;
	number: string;
	name: string;
	type: string;
	sheet: string;
	at: Point;
	/** Net name from KiCad's netlist; absent when the pin is in no net. */
	net?: string;
	/** How many pins the net joins, this one included; 0 when the pin is in no net. Power symbols are not counted. */
	netPins: number;
	noConnect: boolean;
}

const UNCONNECTED_NET = /^unconnected-\(/;
const PAGE_MARGIN_MM = 12.7;
/** KiCad's default title block, measured from the bottom-right corner of the frame. */
const TITLE_BLOCK_MM = { w: 110, h: 35 };

/** The root schematic and every sheet below it (each use of a sheet once), without the editing machinery. */
export async function openProjectSchematics(project: ProjectPaths): Promise<{ root: SchematicDoc; sheets: SchematicDoc[] }> {
	const context = await loadProject(project);
	return { root: context.root.doc, sheets: context.sheets.slice(1).map((sheet) => sheet.doc) };
}

function textBox(at: Point, text: string, rotation: number, size = TEXT_SIZE_MM): Box {
	const length = Math.max(1, text.length) * size;
	const end = rotation === 180 ? { x: at.x - length, y: at.y } : rotation === 90 ? { x: at.x, y: at.y - length } : rotation === 270 ? { x: at.x, y: at.y + length } : { x: at.x + length, y: at.y };
	return growBox(normaliseBox(at, end), size);
}

/** Boxes of everything drawn on a sheet, for free-space search and the occupancy summary. */
export function occupiedBoxes(context: ProjectSchematics, sheet: SheetEntry): Box[] {
	const { doc } = sheet;
	const boxes: Box[] = [];
	for (const entry of context.symbols(sheet)) {
		const pins = entry.model ? placePins(entry.model, entry.placed.unit, entry.placed.at, entry.placed.rotation, entry.placed.mirror).map((pin) => pin.at) : [];
		const points = [entry.placed.at, ...pins];
		const body = entry.model ? placeBody(entry.model, entry.placed.at, entry.placed.rotation, entry.placed.mirror) : undefined;
		const extent = unionBox([...points.map((point) => normaliseBox(point, point)), ...(body ? [body] : [])]);
		if (extent) boxes.push(extent);
		for (const property of entry.node.children) {
			if (property.kind !== "list" || property.tag !== "property" || stringValue(child(property, "hide")) === "yes") continue;
			boxes.push(textBox(pointOf(child(property, "at")), stringValue(property, 1) ?? "", 0));
		}
	}
	for (const wire of doc.wires()) boxes.push(segmentBox(wire));
	for (const label of doc.labels()) boxes.push(textBox(label.at, label.text, label.rotation));
	for (const point of [...doc.junctions(), ...doc.noConnects()]) boxes.push(normaliseBox(point, point));
	for (const entry of doc.sheets()) boxes.push(normaliseBox(entry.at, { x: entry.at.x + entry.size.w, y: entry.at.y + entry.size.h }));
	for (const text of doc.items("text")) boxes.push(textBox(pointOf(child(text, "at")), stringValue(text) ?? "", 0));
	return boxes;
}

/** Drops floating-point noise (15.239999999999998) from a reported box. */
const tidyBox = (box: Box): Box => ({ x1: snap(box.x1, 0.0001), y1: snap(box.y1, 0.0001), x2: snap(box.x2, 0.0001), y2: snap(box.y2, 0.0001) });

export function paperSize(context: ProjectSchematics, sheet: SheetEntry): { w: number; h: number } {
	const paper = stringValue(child(sheet.doc.root, "paper")) ?? "A4";
	return PAPER_SIZES[paper] ?? (PAPER_SIZES.A4 as { w: number; h: number });
}

/**
 * A free rectangle of the requested size on a sheet: the first position, scanning rows from the top left on the
 * 2.54 mm grid, that keeps `clearance` from everything drawn, the page frame and the title block.
 */
export async function findSpace(project: ProjectPaths, input: { sheet?: string; w: number; h: number; clearanceMm?: number }): Promise<Box | undefined> {
	if (!(input.w > 0) || !(input.h > 0)) throw new Error("w and h must be positive (mm).");
	const context = await loadProject(project);
	const sheet = context.sheet(input.sheet);
	const page = paperSize(context, sheet);
	const clearance = input.clearanceMm ?? 2.54;
	const titleBlock: Box = { x1: page.w - 10 - TITLE_BLOCK_MM.w, y1: page.h - 10 - TITLE_BLOCK_MM.h, x2: page.w, y2: page.h };
	const occupied = [...occupiedBoxes(context, sheet).map((box) => growBox(box, clearance)), titleBlock];
	const step = 2.54;
	const start = snap(PAGE_MARGIN_MM, step) + step;
	for (let y = start; y + input.h <= page.h - PAGE_MARGIN_MM; y = snap(y + step, step)) {
		for (let x = start; x + input.w <= page.w - PAGE_MARGIN_MM; x = snap(x + step, step)) {
			const candidate: Box = { x1: x, y1: y, x2: snap(x + input.w, 0.0001), y2: snap(y + input.h, 0.0001) };
			if (!occupied.some((box) => boxesOverlap(candidate, box))) return tidyBox(candidate);
		}
	}
	return undefined;
}

interface PinFact extends PinReport {
	ref: string;
	power: boolean;
}

async function pinFacts(project: ProjectPaths, deps: SchematicDeps, context: ProjectSchematics): Promise<{ pins: PinFact[]; nets: SchematicSummary["nets"] }> {
	const netlist = await deps.kicad.netlist(project.kicadSchematic);
	const nets = netlist.nets.map((net) => ({ name: net.name, nodes: net.nodes.map((node) => `${node.ref}.${node.pin}`) }));
	const netOf = new Map<string, { name: string; size: number }>();
	for (const net of nets) for (const node of net.nodes) netOf.set(node, { name: net.name, size: net.nodes.length });
	const pins: PinFact[] = [];
	for (const sheet of context.sheets) {
		const markers = sheet.doc.noConnects();
		for (const entry of context.symbols(sheet)) {
			if (!entry.model) continue;
			for (const pin of placePins(entry.model, entry.placed.unit, entry.placed.at, entry.placed.rotation, entry.placed.mirror)) {
				const id = `${entry.placed.ref}.${pin.number}`;
				const net = netOf.get(id);
				const fact: PinFact = {
					ref: entry.placed.ref,
					power: entry.model.flags.power || entry.placed.ref.startsWith("#"),
					pin: id,
					number: pin.number,
					name: pin.name,
					type: pin.pin.electrical,
					sheet: sheet.path,
					at: pin.at,
					netPins: net && !UNCONNECTED_NET.test(net.name) ? net.size : 0,
					noConnect: pin.pin.electrical === "no_connect" || markers.some((marker) => samePoint(marker, pin.at)),
				};
				if (net && !UNCONNECTED_NET.test(net.name)) fact.net = net.name;
				pins.push(fact);
			}
		}
	}
	return { pins, nets };
}

/** Pins of one component with absolute positions and the net KiCad puts each on. */
export async function listPins(project: ProjectPaths, deps: SchematicDeps, ref: string): Promise<PinReport[]> {
	const context = await loadProject(project);
	context.requireUnits(ref);
	const { pins } = await pinFacts(project, deps, context);
	return pins.filter((pin) => pin.ref === ref).map(({ ref: _ref, power: _power, ...report }) => report);
}

/** Agent-readable description: components, nets (from KiCad's netlist), unconnected pins, per-sheet occupancy. */
export async function describeSchematic(project: ProjectPaths, deps: SchematicDeps): Promise<SchematicSummary> {
	const context = await loadProject(project);
	const { pins, nets } = await pinFacts(project, deps, context);
	const components: SchematicSummary["components"] = [];
	const missingIpn: string[] = [];
	const warnings: string[] = [];
	const seen = new Set<string>();
	const pending = new Map<string, number>();
	for (const entry of context.symbols()) {
		const { placed } = entry;
		if (!placed.libId.startsWith(`${EISLER_LIB_NICKNAME}:`)) warnings.push(`${placed.ref} uses ${placed.libId}; every symbol must come from the "${EISLER_LIB_NICKNAME}" library.`);
		if (placed.ref.startsWith("#") || entry.model?.flags.power) continue;
		// Symbols still called "R?" are separate parts that share a placeholder; further units of a real ref are one part.
		const unannotated = placed.ref.endsWith("?");
		if (unannotated) pending.set(placed.ref, (pending.get(placed.ref) ?? 0) + 1);
		if (seen.has(placed.ref) && !unannotated) continue;
		seen.add(placed.ref);
		const ipn = placed.fields[PART_FIELDS.ipn];
		components.push({ ref: placed.ref, value: placed.value, ...(ipn ? { ipn } : {}), footprint: placed.footprint, sheet: placed.sheet, at: placed.at, dnp: placed.dnp });
		if (!placed.inBom) continue;
		if (!ipn) missingIpn.push(placed.ref);
		if (placed.onBoard && !placed.footprint.startsWith(`${EISLER_LIB_NICKNAME}:`)) warnings.push(`${placed.ref} has footprint "${placed.footprint}"; it must be ${EISLER_LIB_NICKNAME}:<name>.`);
	}
	for (const [ref, count] of pending) {
		warnings.push(`${count} symbol(s) still have the reference ${ref}; run sch_annotate.${count > 1 ? ` Until then their pins are reported together as ${ref}.<pin>.` : ""}`);
	}
	const sheets = context.sheets.map((sheet) => ({
		name: sheet.path,
		file: relative(project.root, sheet.doc.path).split("\\").join("/"),
		symbolCount: sheet.doc.items("symbol").length,
		bbox: tidyBox(unionBox(occupiedBoxes(context, sheet)) ?? { x1: 0, y1: 0, x2: 0, y2: 0 }),
	}));
	return {
		sheets,
		components,
		nets: nets.filter((net) => !UNCONNECTED_NET.test(net.name)),
		unconnectedPins: [...new Set(pins.filter((pin) => !pin.power && pin.net === undefined && !pin.noConnect).map((pin) => pin.pin))],
		singleNodeNets: nets.filter((net) => net.nodes.length === 1 && !UNCONNECTED_NET.test(net.name)).map((net) => net.name),
		missingIpn,
		warnings,
	};
}
