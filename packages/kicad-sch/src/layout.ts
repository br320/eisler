import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { child, children, isList, stringValue } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import type { ProjectPaths } from "@eisler/contracts";
import { loadProject } from "./context.js";
import type { ProjectSchematics, SheetEntry, SymbolEntry } from "./context.js";
import { paperSize } from "./describe.js";
import { placeBody, placePins, pointOf, uuidOf } from "./doc.js";
import type { SchematicDeps } from "./editor.js";
import { boxesOverlap, growBox, isHorizontal, isVertical, normaliseBox, onSegment, samePoint, segmentCrossesBox, showPoint, unionBox } from "./geometry.js";
import type { Box, Point } from "./geometry.js";

/**
 * Drafting-quality check of a schematic: what a reviewer sees on the printed sheet. Text extents are measured on
 * KiCad's own SVG plot (every stroked text is a `<g class="stroked-text"><desc>…</desc>` group in mm), so overlaps
 * are real, not estimated. Everything else comes from the files: wires, bodies, labels, power symbols, hierarchy.
 */

export type LayoutSeverity = "error" | "warning" | "info";

export interface LayoutIssue {
	/** Stable code, e.g. `text-overlap`, `label-island`. The standard (`kb:design.schematic-layout`) explains each. */
	code: string;
	severity: LayoutSeverity;
	message: string;
	/** `/` or `/<name>/`. */
	sheet: string;
	/** Project-relative file of the sheet. */
	file: string;
	/** Where to look: a box in sheet mm. */
	box?: Box;
	/** Stable key for a waiver in `kicad/layout-waivers.json`. */
	key: string;
	/** True when a waiver with a reason covers it. */
	waived?: boolean;
}

export interface SheetStats {
	sheet: string;
	file: string;
	symbols: number;
	wires: number;
	localLabels: number;
	/** Small parts joined to the rest only through labels. */
	islands: number;
	/** Area of the drawn content over the usable page area, 0…1. */
	fill: number;
}

export interface LayoutReport {
	issues: LayoutIssue[];
	sheets: SheetStats[];
	/** Waivers whose key matched no issue (fixed since, or mistyped). */
	staleWaivers: string[];
}

export interface Waiver {
	key: string;
	reason: string;
}

export const LAYOUT_WAIVERS_FILE = "layout-waivers.json";

const PAGE_MARGIN_MM = 10;
const TITLE_BLOCK_MM = { w: 110, h: 35 };
/** Below this share of the usable page a sheet is reported as sparse. */
const SPARSE_FILL = 0.12;
/** Two labels of one local net closer than this should be a wire. */
const LABEL_SHORTCUT_MM = 50.8;
/** A decoupling capacitor farther than this from every supply pin it serves is reported. */
const DECOUPLING_MM = 25.4;
/** Largest capacitance (µF) treated as a decoupling capacitor that belongs at a pin. */
const DECOUPLING_MAX_UF = 1;
/** Overlap below this (mm, each axis) is stroke contact, not text printed over text. */
const OVERLAP_MIN_MM = 0.15;

const GROUND = /^(?:[ADP]?GND[A-Z0-9_]*|GND|VSS[A-Z0-9_]*|0V|EARTH|CHASSIS)$/i;
const NEGATIVE = /^(?:-|VEE|VNEG|V-)/i;

// ── text measured on the plot ───────────────────────────────────────

export interface PlotText {
	text: string;
	box: Box;
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&#39;": "'" };
const decode = (text: string): string => text.replace(/&(?:amp|lt|gt|quot|apos|#39);/g, (entity) => ENTITIES[entity] ?? entity);

/** Every stroked text of one KiCad SVG plot with the box of its strokes (mm). */
export function plotTexts(svg: string): PlotText[] {
	const texts: PlotText[] = [];
	for (const match of svg.matchAll(/<g class="stroked-text"><desc>([\s\S]*?)<\/desc>([\s\S]*?)<\/g>/g)) {
		const numbers = [...(match[2] ?? "").matchAll(/\sd="([^"]*)"/g)].flatMap((path) => (path[1] ?? "").match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
		if (numbers.length < 2) continue;
		const xs = numbers.filter((_, index) => index % 2 === 0);
		const ys = numbers.filter((_, index) => index % 2 === 1);
		texts.push({ text: decode(match[1] ?? "").trim(), box: { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) } });
	}
	return texts;
}

type TextKind = "field" | "pin" | "label" | "note" | "sheet" | "other";

interface OwnedText extends PlotText {
	kind: TextKind;
	/** uuid of the item the text belongs to. */
	owner: string;
	/** How the issue names the item: `C31 value`, `label "SW1"`. */
	what: string;
}

interface Candidate {
	kind: TextKind;
	owner: string;
	what: string;
	text: string;
	anchor: Point;
	/** Farthest the anchor may be from the text box for a match. */
	reach: number;
}

const normaliseText = (text: string): string => text.replace(/~\{([^}]*)\}/g, "$1").replace(/\s+/g, " ").trim();

function isHidden(property: List): boolean {
	if (stringValue(child(property, "hide")) === "yes") return true;
	const effects = child(property, "effects");
	return effects !== undefined && effects.children.some((entry) => (!isList(entry) && String(entry.value) === "hide") || (isList(entry) && entry.tag === "hide" && stringValue(entry) !== "no"));
}

function distanceToBox(point: Point, box: Box): number {
	const dx = Math.max(box.x1 - point.x, 0, point.x - box.x2);
	const dy = Math.max(box.y1 - point.y, 0, point.y - box.y2);
	return Math.hypot(dx, dy);
}

function candidatesOn(context: ProjectSchematics, sheet: SheetEntry): Candidate[] {
	const found: Candidate[] = [];
	for (const entry of context.symbols(sheet)) {
		const { placed, node } = entry;
		for (const property of children(node, "property")) {
			if (isHidden(property)) continue;
			const name = stringValue(property) ?? "";
			const text = stringValue(property, 1) ?? "";
			if (text === "") continue;
			const label = name === "Reference" ? `${placed.ref} reference` : name === "Value" ? `${placed.ref} value "${text}"` : `${placed.ref} field ${name}`;
			found.push({ kind: "field", owner: placed.uuid, what: entry.model?.flags.power ? `power symbol ${text}` : label, text, anchor: pointOf(child(property, "at")), reach: 3 });
		}
		for (const pin of entry.model ? placePins(entry.model, placed.unit, placed.at, placed.rotation, placed.mirror) : []) {
			for (const text of [pin.number, pin.name]) {
				if (text && text !== "~") found.push({ kind: "pin", owner: placed.uuid, what: `${placed.ref} pin text "${text}"`, text, anchor: pin.at, reach: 12 });
			}
		}
	}
	for (const label of sheet.doc.labels()) found.push({ kind: "label", owner: label.uuid, what: `${label.kind} label "${label.text}"`, text: label.text, anchor: label.at, reach: 3 });
	for (const entry of sheet.doc.sheets()) {
		const corner = entry.at;
		found.push({ kind: "sheet", owner: entry.uuid, what: `sheet "${entry.name}" name`, text: entry.name, anchor: corner, reach: 6 });
		found.push({ kind: "sheet", owner: entry.uuid, what: `sheet "${entry.name}" file name`, text: `File: ${entry.file}`, anchor: { x: corner.x, y: corner.y + entry.size.h }, reach: 6 });
		for (const pin of entry.pins) found.push({ kind: "sheet", owner: entry.uuid, what: `sheet pin "${pin.name}"`, text: pin.name, anchor: pin.at, reach: 4 });
	}
	for (const node of sheet.doc.items("text")) {
		const text = stringValue(node) ?? "";
		found.push({ kind: "note", owner: uuidOf(node), what: `note "${text.length > 30 ? `${text.slice(0, 27)}…` : text}"`, text, anchor: pointOf(child(node, "at")), reach: 4 });
	}
	return found;
}

/** Distance from an anchor to the nearest point a text can be justified on: corners, edge midpoints, centre. */
function anchorDistance(anchor: Point, box: Box): number {
	const xs = [box.x1, (box.x1 + box.x2) / 2, box.x2];
	const ys = [box.y1, (box.y1 + box.y2) / 2, box.y2];
	return Math.min(...xs.flatMap((x) => ys.map((y) => Math.hypot(anchor.x - x, anchor.y - y))));
}

const sameText = (candidate: Candidate, text: string): boolean => {
	const wanted = normaliseText(candidate.text);
	// A multi-unit reference prints with its unit letter (U3A).
	return wanted === text || (candidate.kind === "field" && text.startsWith(wanted) && /^[A-Z]$/.test(text.slice(wanted.length)));
};

/**
 * Gives each plotted text its owner: one plotted text per candidate, best-fitting pairs first, so equal values on
 * neighbouring parts go to their own part. KiCad plots some texts twice; duplicates are dropped first. Unmatched
 * text is kept as `other`.
 */
function attribute(plotted: readonly PlotText[], candidates: readonly Candidate[]): OwnedText[] {
	const seen = new Set<string>();
	const texts = plotted.filter((entry) => {
		const key = `${entry.text}@${entry.box.x1.toFixed(2)},${entry.box.y1.toFixed(2)},${entry.box.x2.toFixed(2)},${entry.box.y2.toFixed(2)}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
	const pairs: { text: number; candidate: number; score: number }[] = [];
	texts.forEach((entry, textIndex) => {
		const text = normaliseText(entry.text);
		candidates.forEach((candidate, candidateIndex) => {
			if (!sameText(candidate, text)) return;
			const outside = distanceToBox(candidate.anchor, entry.box);
			if (outside > candidate.reach) return;
			pairs.push({ text: textIndex, candidate: candidateIndex, score: 10 * outside + anchorDistance(candidate.anchor, entry.box) });
		});
	});
	pairs.sort((a, b) => a.score - b.score);
	const owner = new Map<number, Candidate>();
	const taken = new Set<number>();
	for (const pair of pairs) {
		if (owner.has(pair.text) || taken.has(pair.candidate)) continue;
		owner.set(pair.text, candidates[pair.candidate] as Candidate);
		taken.add(pair.candidate);
	}
	return texts.map((entry, index) => {
		const best = owner.get(index);
		return best ? { ...entry, kind: best.kind, owner: best.owner, what: best.what } : { ...entry, kind: "other", owner: `other-${index}`, what: `text "${entry.text}"` };
	});
}

// ── connectivity on one sheet ────────────────────────────────────────

class UnionFind {
	private parent = new Map<string, string>();
	find(key: string): string {
		let root = this.parent.get(key) ?? key;
		if (root !== key) {
			root = this.find(root);
			this.parent.set(key, root);
		}
		return root;
	}
	union(a: string, b: string): void {
		const ra = this.find(a);
		const rb = this.find(b);
		if (ra !== rb) this.parent.set(ra, rb);
	}
}

interface PinNode {
	key: string;
	ref: string;
	number: string;
	at: Point;
	electrical: string;
	power: boolean;
	symbol: SymbolEntry;
}

interface Connectivity {
	groupOf(key: string): string;
	pins: PinNode[];
	/** Names on each group: power symbol values and label texts with their kind. */
	names: Map<string, { name: string; kind: "power" | "local" | "global" | "hierarchical" }[]>;
}

function connectivity(context: ProjectSchematics, sheet: SheetEntry): Connectivity {
	const sets = new UnionFind();
	const wires = sheet.doc.wires();
	wires.forEach((wire, i) => {
		sets.find(`w${i}`);
		wires.forEach((other, j) => {
			if (j <= i) return;
			if ([wire.from, wire.to].some((end) => onSegment(end, other)) || [other.from, other.to].some((end) => onSegment(end, wire))) sets.union(`w${i}`, `w${j}`);
		});
	});
	const atWireEnd = (point: Point): number[] => wires.flatMap((wire, i) => (samePoint(wire.from, point) || samePoint(wire.to, point) ? [i] : []));
	const pins: PinNode[] = context.symbols(sheet).flatMap((symbol) =>
		symbol.model
			? placePins(symbol.model, symbol.placed.unit, symbol.placed.at, symbol.placed.rotation, symbol.placed.mirror).map((pin) => ({
					key: `p${symbol.placed.uuid}:${pin.number}`,
					ref: symbol.placed.ref,
					number: pin.number,
					at: pin.at,
					electrical: pin.pin.electrical,
					power: symbol.model?.flags.power ?? false,
					symbol,
				}))
			: [],
	);
	for (const pin of pins) {
		for (const i of atWireEnd(pin.at)) sets.union(pin.key, `w${i}`);
		for (const other of pins) if (other !== pin && samePoint(other.at, pin.at)) sets.union(pin.key, other.key);
	}
	const named: { key: string; name: string; kind: "power" | "local" | "global" | "hierarchical" }[] = [];
	sheet.doc.labels().forEach((label, i) => {
		const key = `l${i}`;
		sets.find(key);
		wires.forEach((wire, w) => {
			if (onSegment(label.at, wire)) sets.union(key, `w${w}`);
		});
		for (const pin of pins) if (samePoint(pin.at, label.at)) sets.union(key, pin.key);
		named.push({ key, name: label.text, kind: label.kind });
	});
	for (const pin of pins) if (pin.power && pin.symbol.placed.value !== "PWR_FLAG") named.push({ key: pin.key, name: pin.symbol.placed.value, kind: "power" });
	sheet.doc.sheets().forEach((entry) => {
		for (const pin of entry.pins) {
			const key = `s${entry.uuid}:${pin.name}`;
			for (const i of atWireEnd(pin.at)) sets.union(key, `w${i}`);
		}
	});
	const names = new Map<string, { name: string; kind: "power" | "local" | "global" | "hierarchical" }[]>();
	for (const entry of named) {
		const group = sets.find(entry.key);
		names.set(group, [...(names.get(group) ?? []), { name: entry.name, kind: entry.kind }]);
	}
	return { groupOf: (key) => sets.find(key), pins, names };
}

// ── helpers ──────────────────────────────────────────────────────────

const boxText = (box: Box): string => `x ${box.x1.toFixed(1)}…${box.x2.toFixed(1)}, y ${box.y1.toFixed(1)}…${box.y2.toFixed(1)} mm`;
const shrink = (box: Box, by: number): Box => growBox(box, -by);

function overlapSize(a: Box, b: Box): { w: number; h: number } {
	return { w: Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1), h: Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) };
}

/** Capacitance in µF from a value like `100n`, `4.7u`, `4u7`, `10µF`; undefined when it is not one. */
export function microfarads(value: string): number | undefined {
	const match = /^(\d+(?:\.\d+)?)([pnuµm])(\d*)/i.exec(value.trim());
	if (!match) return undefined;
	const number = Number(`${match[1]}${match[3] ? `.${match[3]}` : ""}`);
	const unit = (match[2] ?? "").toLowerCase();
	const scale: Record<string, number> = { p: 1e-6, n: 1e-3, u: 1, µ: 1, m: 1e3 };
	return number * (scale[unit] ?? NaN);
}

function partBox(part: SymbolEntry): Box {
	const { placed, model } = part;
	return (model ? placeBody(model, placed.at, placed.rotation, placed.mirror) : undefined) ?? growBox(normaliseBox(placed.at, placed.at), 2.54);
}

const words = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "");

// ── the report ───────────────────────────────────────────────────────

export function readWaivers(project: ProjectPaths): Waiver[] {
	const file = join(project.root, "kicad", LAYOUT_WAIVERS_FILE);
	if (!existsSync(file)) return [];
	let data: unknown;
	try {
		data = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		throw new Error(`kicad/${LAYOUT_WAIVERS_FILE} is not valid JSON (${error instanceof Error ? error.message : String(error)}); it must be an array of { "key", "reason" }.`);
	}
	if (!Array.isArray(data)) throw new Error(`kicad/${LAYOUT_WAIVERS_FILE} must be an array of { "key", "reason" }.`);
	return data.map((entry: unknown, index) => {
		const waiver = entry as Partial<Waiver> | null;
		if (typeof waiver?.key !== "string" || typeof waiver.reason !== "string" || waiver.reason.trim() === "") throw new Error(`kicad/${LAYOUT_WAIVERS_FILE} entry ${index} needs a "key" and a non-empty "reason".`);
		return { key: waiver.key, reason: waiver.reason };
	});
}

/** Plots every sheet without the drawing sheet and returns the measured texts per sheet path. */
async function measureTexts(context: ProjectSchematics, deps: SchematicDeps): Promise<Map<string, PlotText[]>> {
	const dir = join(context.project.renders, "layout-svg");
	await rm(dir, { recursive: true, force: true });
	await mkdir(dir, { recursive: true });
	const files = await deps.kicad.schematicSvg(context.project.kicadSchematic, dir, { excludeDrawingSheet: true });
	const result = new Map<string, PlotText[]>();
	for (const sheet of context.sheets) {
		// The runner names sub-sheets by the export file suffix: the sheet name, or the path joined with "-" below one level.
		const wanted = sheet.path === "/" ? "/" : sheet.path.replace(/^\/|\/$/g, "").replace(/\//g, "-");
		const file = files.find((entry) => entry.sheet === wanted) ?? files.find((entry) => entry.sheet === sheet.name);
		if (!file) throw new Error(`KiCad's SVG export has no file for sheet ${sheet.path} (got ${files.map((entry) => entry.sheet).join(", ")}).`);
		result.set(sheet.path, plotTexts(await readFile(file.file, "utf8")));
	}
	return result;
}

export async function layoutReport(project: ProjectPaths, deps: SchematicDeps): Promise<LayoutReport> {
	const context = await loadProject(project);
	const texts = await measureTexts(context, deps);
	const issues: LayoutIssue[] = [];
	const stats: SheetStats[] = [];
	for (const sheet of context.sheets) {
		const file = relative(project.root, sheet.doc.path).split("\\").join("/");
		const add = (issue: Omit<LayoutIssue, "sheet" | "file" | "key"> & { subject: string }): void => {
			const { subject, ...rest } = issue;
			issues.push({ ...rest, sheet: sheet.path, file, key: `${issue.code}:${sheet.path}:${subject}` });
		};
		const owned = attribute(texts.get(sheet.path) ?? [], candidatesOn(context, sheet));
		textIssues(context, sheet, owned, add);
		const sheetStats = geometryIssues(context, sheet, owned, add);
		stats.push({ sheet: sheet.path, file, ...sheetStats });
	}
	hierarchyIssues(context, issues);
	const unique = new Map<string, LayoutIssue>();
	for (const issue of issues) if (!unique.has(issue.key)) unique.set(issue.key, issue);
	issues.splice(0, issues.length, ...unique.values());
	const waivers = readWaivers(project);
	const used = new Set<string>();
	for (const issue of issues) {
		const waiver = waivers.find((entry) => entry.key === issue.key);
		if (waiver) {
			issue.waived = true;
			issue.message += ` Waived: ${waiver.reason}`;
			used.add(waiver.key);
		}
	}
	return { issues, sheets: stats, staleWaivers: waivers.filter((entry) => !used.has(entry.key)).map((entry) => entry.key) };
}

type Add = (issue: Omit<LayoutIssue, "sheet" | "file" | "key"> & { subject: string }) => void;

function textIssues(context: ProjectSchematics, sheet: SheetEntry, texts: readonly OwnedText[], add: Add): void {
	// Text printed over text of another item.
	for (let i = 0; i < texts.length; i++) {
		for (let j = i + 1; j < texts.length; j++) {
			const a = texts[i] as OwnedText;
			const b = texts[j] as OwnedText;
			if (a.owner === b.owner) continue;
			const size = overlapSize(a.box, b.box);
			if (size.w < OVERLAP_MIN_MM || size.h < OVERLAP_MIN_MM) continue;
			const [first, second] = [a.what, b.what].sort();
			add({ code: "text-overlap", severity: "error", subject: `${first}|${second}`, message: `${a.what} prints over ${b.what} (${boxText(unionBox([a.box, b.box]) as Box)}). Move the text (sch_move_field), the label, or the part.`, box: unionBox([a.box, b.box]) as Box });
		}
	}
	// Text that a wire or another part's body runs through. Pin numbers and names belong to their symbol's drawing.
	const wires = sheet.doc.wires();
	const bodies = context.bodiesOn(sheet);
	const sheetBoxes = sheet.doc.sheets().map((entry) => ({ uuid: entry.uuid, name: entry.name, box: normaliseBox(entry.at, { x: entry.at.x + entry.size.w, y: entry.at.y + entry.size.h }) }));
	const labels = sheet.doc.labels();
	for (const text of texts) {
		if (text.kind === "pin" || text.kind === "other") continue;
		const inner = shrink(text.box, 0.1);
		if (inner.x2 <= inner.x1 || inner.y2 <= inner.y1) continue;
		const own = text.kind === "label" ? labels.find((label) => label.uuid === text.owner) : undefined;
		const crossing = wires.filter((wire) => !(own && onSegment(own.at, wire)) && segmentCrossesBox(wire, inner));
		if (crossing.length > 0) {
			add({ code: "text-over-wire", severity: "error", subject: text.what, message: `A wire runs through ${text.what} (${boxText(text.box)}). Move the text clear of the wire.`, box: text.box });
		}
		for (const body of bodies) {
			if (body.uuid === text.owner || !boxesOverlap(inner, body.box)) continue;
			add({ code: "text-over-symbol", severity: "error", subject: `${text.what}|${body.ref}`, message: `${text.what} prints over the body of ${body.ref} (${boxText(text.box)}). Move the text or the part.`, box: unionBox([text.box, body.box]) as Box });
		}
		for (const entry of sheetBoxes) {
			if (entry.uuid === text.owner || !boxesOverlap(inner, entry.box)) continue;
			add({ code: "text-over-symbol", severity: "error", subject: `${text.what}|sheet ${entry.name}`, message: `${text.what} prints over the sheet symbol "${entry.name}".`, box: text.box });
		}
	}
}

function geometryIssues(context: ProjectSchematics, sheet: SheetEntry, texts: readonly OwnedText[], add: Add): Omit<SheetStats, "sheet" | "file"> {
	const wires = sheet.doc.wires();
	const symbols = context.symbols(sheet);
	const parts = symbols.filter((entry) => !entry.model?.flags.power);
	const labels = sheet.doc.labels();

	for (const wire of wires) {
		if (!isHorizontal(wire) && !isVertical(wire)) add({ code: "diagonal-wire", severity: "error", subject: `${showPoint(wire.from)}-${showPoint(wire.to)}`, message: `The wire ${showPoint(wire.from)} → ${showPoint(wire.to)} is diagonal. Wires run horizontally and vertically.`, box: normaliseBox(wire.from, wire.to) });
	}
	for (const shape of context.shapesOn(sheet)) {
		const crossing = wires.find((wire) => segmentCrossesBox(wire, shape.box));
		if (crossing) add({ code: "wire-over-symbol", severity: "error", subject: `${shape.ref}`, message: `A wire runs over the body of ${shape.ref} (${showPoint(crossing.from)} → ${showPoint(crossing.to)}). Route it around the part.`, box: shape.box });
	}
	const ends = new Map<string, { at: Point; count: number }>();
	for (const wire of wires) {
		for (const end of [wire.from, wire.to]) {
			const key = `${end.x.toFixed(3)},${end.y.toFixed(3)}`;
			ends.set(key, { at: end, count: (ends.get(key)?.count ?? 0) + 1 });
		}
	}
	for (const { at, count } of ends.values()) {
		if (count >= 4) add({ code: "four-way-junction", severity: "warning", subject: showPoint(at), message: `Four wires meet at ${showPoint(at)}; offset one branch so each junction is a T.`, box: growBox(normaliseBox(at, at), 2) });
	}

	// Power symbols point the way the rail runs: supplies up, ground down.
	for (const entry of symbols) {
		const { model, placed } = entry;
		if (!model?.flags.power || placed.value === "PWR_FLAG") continue;
		const body = placeBody(model, placed.at, placed.rotation, placed.mirror);
		const pin = placed.pins[0];
		if (!body || !pin) continue;
		const centre = { x: (body.x1 + body.x2) / 2, y: (body.y1 + body.y2) / 2 };
		const down = centre.y > pin.at.y + 0.1;
		const up = centre.y < pin.at.y - 0.1;
		const ground = GROUND.test(placed.value) || NEGATIVE.test(placed.value);
		const subject = `${placed.ref}`;
		if (ground && !down) add({ code: "ground-not-down", severity: up ? "error" : "warning", subject, message: `The ${placed.value} symbol ${placed.ref} at ${showPoint(placed.at)} points ${up ? "up" : "sideways"}; ground and negative rails point down.`, box: body });
		if (!ground && !up) add({ code: "supply-not-up", severity: down ? "error" : "warning", subject, message: `The ${placed.value} supply symbol ${placed.ref} at ${showPoint(placed.at)} points ${down ? "down" : "sideways"}; positive supplies point up.`, box: body });
	}

	// Label soup: small parts that touch nothing but labels and power symbols.
	const net = connectivity(context, sheet);
	let islands = 0;
	for (const part of parts) {
		const pins = net.pins.filter((pin) => pin.symbol === part || (pin.symbol.placed.uuid === part.placed.uuid));
		if (pins.length < 2 || pins.length > 4) continue;
		const groups = pins.map((pin) => net.groupOf(pin.key));
		const neighbour = net.pins.some((pin) => !pin.power && pin.symbol.placed.uuid !== part.placed.uuid && groups.includes(net.groupOf(pin.key)));
		if (neighbour) continue;
		const named = groups.flatMap((group) => net.names.get(group) ?? []);
		const local = named.filter((name) => name.kind === "local").map((name) => name.name);
		if (named.some((name) => name.kind !== "power")) islands += 1;
		if (local.length === 0) continue;
		const box = partBox(part);
		add({
			code: "label-island",
			severity: "error",
			subject: part.placed.ref,
			message: `${part.placed.ref} is drawn as an island: none of its pins is wired to another part; it connects only through the local label(s) ${[...new Set(local)].map((name) => `"${name}"`).join(", ")}. Draw it beside the pin it serves and wire it there (sch_add_symbol with attach).`,
			box,
		});
	}

	// Two labels of one local net close together: a wire reads better.
	const byText = new Map<string, Point[]>();
	for (const label of labels) if (label.kind === "local") byText.set(label.text, [...(byText.get(label.text) ?? []), label.at]);
	for (const [text, points] of byText) {
		const close = points.some((a, i) => points.some((b, j) => j > i && Math.hypot(a.x - b.x, a.y - b.y) < LABEL_SHORTCUT_MM));
		if (close) add({ code: "label-shortcut", severity: "warning", subject: text, message: `The local label "${text}" appears ${points.length} times within ${LABEL_SHORTCUT_MM} mm (${points.map(showPoint).join(", ")}); draw the wire instead.`, box: growBox(normaliseBox(points[0] as Point, points[0] as Point), 2) });
	}

	// Decoupling capacitors belong at the supply pin they serve.
	// Supply pins of ICs: inputs it decouples, and regulator outputs, whose output capacitor sits beside them.
	const supplyPins = net.pins.filter((pin) => !pin.power && (pin.electrical === "power_in" || pin.electrical === "power_out") && (pin.symbol.model?.pins.length ?? 0) >= 5);
	for (const part of parts) {
		if (!/^C\d/.test(part.placed.ref)) continue;
		const capacitance = microfarads(part.placed.value);
		if (capacitance === undefined || capacitance > DECOUPLING_MAX_UF) continue;
		const pins = net.pins.filter((pin) => pin.symbol.placed.uuid === part.placed.uuid);
		if (pins.length !== 2) continue;
		const groupNames = pins.map((pin) => ({ pin, group: net.groupOf(pin.key), names: (net.names.get(net.groupOf(pin.key)) ?? []).map((name) => name.name) }));
		const grounded = groupNames.find((entry) => entry.names.some((name) => GROUND.test(name)));
		const rail = groupNames.find((entry) => entry !== grounded);
		if (!grounded || !rail) continue;
		const served = supplyPins.filter((pin) => net.groupOf(pin.key) === rail.group || (net.names.get(net.groupOf(pin.key)) ?? []).some((name) => rail.names.includes(name.name)));
		if (served.length === 0) continue;
		const nearest = Math.min(...served.map((pin) => Math.min(...pins.map((own) => Math.hypot(own.at.x - pin.at.x, own.at.y - pin.at.y)))));
		if (nearest > DECOUPLING_MM) {
			const target = served.map((pin) => `${pin.ref}.${pin.number}`).slice(0, 4).join(", ");
			add({ code: "decoupling-far", severity: "warning", subject: part.placed.ref, message: `Decoupling capacitor ${part.placed.ref} (${part.placed.value}) is ${nearest.toFixed(0)} mm from the nearest supply pin it serves (${target}); draw it beside that pin.`, box: partBox(part) });
		}
	}

	// Page use: content within the frame, clear of the title block, and not lost in an empty page.
	const page = paperSize(context, sheet);
	const usable: Box = { x1: PAGE_MARGIN_MM, y1: PAGE_MARGIN_MM, x2: page.w - PAGE_MARGIN_MM, y2: page.h - PAGE_MARGIN_MM };
	const titleBlock: Box = { x1: page.w - PAGE_MARGIN_MM - TITLE_BLOCK_MM.w, y1: page.h - PAGE_MARGIN_MM - TITLE_BLOCK_MM.h, x2: page.w - PAGE_MARGIN_MM, y2: page.h - PAGE_MARGIN_MM };
	const drawn: Box[] = [
		...context.bodiesOn(sheet).map((body) => body.box),
		...net.pins.map((pin) => normaliseBox(pin.at, pin.at)),
		...wires.map((wire) => normaliseBox(wire.from, wire.to)),
		...texts.map((text) => text.box),
		...sheet.doc.sheets().map((entry) => normaliseBox(entry.at, { x: entry.at.x + entry.size.w, y: entry.at.y + entry.size.h })),
	];
	const content = unionBox(drawn);
	for (const box of drawn) {
		if (box.x1 < usable.x1 || box.y1 < usable.y1 || box.x2 > usable.x2 || box.y2 > usable.y2) {
			add({ code: "outside-frame", severity: "error", subject: boxText(box), message: `Something is drawn outside the page frame (${boxText(box)}).`, box });
			break;
		}
	}
	const overTitle = drawn.find((box) => boxesOverlap(box, titleBlock));
	if (overTitle) add({ code: "over-title-block", severity: "error", subject: "title-block", message: `Something is drawn over the title block (${boxText(overTitle)}).`, box: overTitle });
	const usableArea = (usable.x2 - usable.x1) * (usable.y2 - usable.y1);
	const fill = content ? ((content.x2 - content.x1) * (content.y2 - content.y1)) / usableArea : 0;
	if (content && fill < SPARSE_FILL && parts.length > 0) {
		add({ code: "sparse-sheet", severity: "warning", subject: "fill", message: `The drawing covers ${(fill * 100).toFixed(0)} % of the page; spread it out to a readable scale, use a smaller paper size, or merge the block into another sheet.`, box: content });
	}

	// A sub-sheet's title names its own block.
	if (sheet.parent) {
		const title = stringValue(child(child(sheet.doc.root, "title_block") ?? { kind: "list", tag: "", children: [] }, "title")) ?? "";
		if (title === "") add({ code: "title-missing", severity: "warning", subject: "title", message: `Sheet ${sheet.path} has no title in its title block (sch_set_title_block).` });
		else if (!words(title).includes(words(sheet.name))) add({ code: "title-mismatch", severity: "warning", subject: "title", message: `The title block of sheet ${sheet.path} reads "${title}", which does not name the sheet "${sheet.name}".` });
	}

	return { symbols: parts.length, wires: wires.length, localLabels: labels.filter((label) => label.kind === "local").length, islands, fill: Number(fill.toFixed(3)) };
}

/** The root sheet of a hierarchical design is a block diagram: sheets joined by wired sheet pins; no sheet is empty. */
function hierarchyIssues(context: ProjectSchematics, issues: LayoutIssue[]): void {
	const file = (sheet: SheetEntry): string => relative(context.project.root, sheet.doc.path).split("\\").join("/");
	for (const sheet of context.sheets.slice(1)) {
		if (context.symbols(sheet).length === 0) {
			issues.push({ code: "empty-sheet", severity: "error", sheet: sheet.path, file: file(sheet), key: `empty-sheet:${sheet.path}:`, message: `Sheet ${sheet.path} holds no parts. Remove it (a block without circuitry needs no sheet) or draw its circuit.` });
		}
	}
	for (const parent of context.sheets) {
		const symbols = parent.doc.sheets();
		if (symbols.length < 2) continue;
		const pins = symbols.flatMap((entry) => entry.pins);
		if (pins.length === 0) {
			issues.push({
				code: "unconnected-blocks",
				severity: "error",
				sheet: parent.path,
				file: file(parent),
				key: `unconnected-blocks:${parent.path}:`,
				message: `The sheet symbols on ${parent.path} have no sheet pins, so the page shows no connection between the blocks. Carry the signals and rails between blocks on hierarchical labels (they add sheet pins) and wire the pins together, so ${parent.path === "/" ? "the root sheet reads as the block diagram" : "the page shows how the blocks connect"}.`,
			});
			continue;
		}
		const wires = parent.doc.wires();
		for (const entry of symbols) {
			for (const pin of entry.pins) {
				if (!wires.some((wire) => samePoint(wire.from, pin.at) || samePoint(wire.to, pin.at))) {
					issues.push({ code: "sheet-pin-unwired", severity: "warning", sheet: parent.path, file: file(parent), key: `sheet-pin-unwired:${parent.path}:${entry.name}.${pin.name}`, message: `Sheet pin ${entry.name}.${pin.name} on ${parent.path} has no wire; wire it to the block it connects to.`, box: growBox(normaliseBox(pin.at, pin.at), 2.54) });
				}
			}
		}
	}
}

/** One line per issue, grouped by sheet, for a tool result or a check summary. */
export function describeLayout(report: LayoutReport): string {
	const lines: string[] = [];
	for (const stats of report.sheets) {
		const own = report.issues.filter((issue) => issue.sheet === stats.sheet);
		const count = (severity: LayoutSeverity): number => own.filter((issue) => issue.severity === severity && !issue.waived).length;
		lines.push(`${stats.sheet} (${stats.file}): ${count("error")} error(s), ${count("warning")} warning(s); ${stats.symbols} parts, ${stats.wires} wires, ${stats.localLabels} local labels, ${stats.islands} label-only part(s), page fill ${(stats.fill * 100).toFixed(0)} %`);
		for (const issue of own) lines.push(`  - [${issue.waived ? "waived" : issue.severity}] ${issue.code}: ${issue.message} (waiver key: ${issue.key})`);
	}
	for (const key of report.staleWaivers) lines.push(`Stale waiver (matches no issue): ${key}`);
	return lines.join("\n");
}
