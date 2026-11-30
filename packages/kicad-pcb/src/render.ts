import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ProjectPaths } from "@eisler/contracts";
import { Board, footprintExtent } from "./board.js";
import { round6, unionBox } from "./geom.js";
import type { BoardDeps, Box, Pt } from "./types.js";

export interface RenderOptions {
	/** Layers to draw, bottom of the pile first. Default: every copper layer (back first), `F.Fab`, `Edge.Cuts`. */
	layers?: string[];
	/** Board area to show, mm. Default: the outline and every footprint, with a margin. */
	region?: Box;
	/**
	 * Long side of the PNG in pixels (300–4000). Default: 1600 for the whole board; a region gets 50 px per mm (fab
	 * reference text of 0.5 mm is 25 px high), at least 600 and at most 1600 px.
	 */
	sizePx?: number;
	/** Draw a millimetre grid with coordinate labels (default true). */
	grid?: boolean;
	/** Write pad numbers on the pads: `"auto"` does so when the view is at most 80 mm wide. Default: none. */
	padLabels?: boolean | "auto";
	/** Thin lines to draw on top, e.g. the airwires still to route. */
	overlayLines?: { from: Pt; to: Pt }[];
	/** Red boxes with a label on top, e.g. numbered findings. */
	overlayBoxes?: { box: Box; label: string }[];
	/** Absolute path of the PNG; default `.eisler/renders/pcb_render-<hash>.png`. */
	out?: string;
}

export interface RenderResult {
	file: string;
	region: Box;
	layers: string[];
	mmPerPixel: number;
	/** Pixel size of the PNG. */
	widthPx: number;
	heightPx: number;
	gridMm?: number;
}

/** Long side of a whole-board render. */
export const BOARD_RENDER_PX = 1600;
/** A region is drawn at this many pixels per millimetre, between REGION_MIN_PX and BOARD_RENDER_PX on its long side. */
const REGION_PX_PER_MM = 50;
const REGION_MIN_PX = 600;
const SIZE_LIMITS = { min: 300, max: 4000 };
/** A KiCad plot has few colours: a 256-colour palette PNG looks the same at about a third of the bytes. */
const PALETTE_COLORS = 256;
const MARGIN = 2;
const GRID_STEPS = [0.5, 1, 2, 5, 10, 20, 50];

/**
 * Bottom copper first, so the top side is drawn over it, then the fabrication outlines (the back side's only when
 * a footprint is there, so its body and reference are in the picture) and the board edge.
 */
export function defaultRenderLayers(board: Board): string[] {
	const backSide = board.footprints().some((footprint) => footprint.side === "back");
	return [...board.copperLayers().reverse(), ...(backSide ? ["B.Fab"] : []), "F.Fab", "Edge.Cuts"];
}

function defaultRegion(board: Board): Box {
	let box = board.outline().bbox;
	for (const footprint of board.footprints()) box = unionBox(box, footprintExtent(footprint));
	for (const track of board.tracks()) box = unionBox(box, { x1: Math.min(track.from.x, track.to.x), y1: Math.min(track.from.y, track.to.y), x2: Math.max(track.from.x, track.to.x), y2: Math.max(track.from.y, track.to.y) });
	if (!box) throw new Error("The board is empty: there is no outline, footprint or track to show");
	return { x1: box.x1 - MARGIN, y1: box.y1 - MARGIN, x2: box.x2 + MARGIN, y2: box.y2 + MARGIN };
}

function normalizeRegion(region: Box): Box {
	const box = { x1: Math.min(region.x1, region.x2), y1: Math.min(region.y1, region.y2), x2: Math.max(region.x1, region.x2), y2: Math.max(region.y1, region.y2) };
	if (![box.x1, box.y1, box.x2, box.y2].every(Number.isFinite) || box.x2 - box.x1 < 0.5 || box.y2 - box.y1 < 0.5) throw new Error("region must be a box { x1, y1, x2, y2 } in mm at least 0.5 mm wide and high");
	return box;
}

/** About ten grid lines across the longer side. */
function gridStep(region: Box): number {
	const span = Math.max(region.x2 - region.x1, region.y2 - region.y1);
	return GRID_STEPS.find((step) => span / step <= 12) ?? 100;
}

const PAD_LABEL_MAX_SPAN = 80;

interface PadLabel {
	at: Pt;
	text: string;
	size: number;
}

function padLabels(board: Board, region: Box, mode: RenderOptions["padLabels"]): PadLabel[] {
	if (mode === undefined || mode === false) return [];
	if (mode === "auto" && region.x2 - region.x1 > PAD_LABEL_MAX_SPAN) return [];
	return board.footprints().flatMap((footprint) =>
		footprint.pads
			.filter((pad) => pad.number !== "" && pad.at.x >= region.x1 && pad.at.x <= region.x2 && pad.at.y >= region.y1 && pad.at.y <= region.y2)
			.map((pad) => ({ at: pad.at, text: pad.number, size: Math.max(0.3, Math.min(pad.size.x, pad.size.y, 1.6) * 0.6) / Math.max(1, pad.number.length * 0.6) })),
	);
}

function overlay(region: Box, options: RenderOptions, step: number | undefined, labels: PadLabel[]): string {
	const [width, height] = [region.x2 - region.x1, region.y2 - region.y1];
	const unit = Math.max(width, height) / 1000;
	const parts: string[] = [];
	if (step !== undefined) {
		const lines: string[] = [];
		const labels: string[] = [];
		const label = (value: number): string => String(round6(value));
		for (let x = Math.ceil(region.x1 / step) * step; x <= region.x2; x += step) {
			lines.push(`<path d="M${x} ${region.y1} L${x} ${region.y2}"/>`);
			labels.push(`<text x="${x + unit * 3}" y="${region.y1 + unit * 22}">${label(x)}</text>`);
		}
		for (let y = Math.ceil(region.y1 / step) * step; y <= region.y2; y += step) {
			lines.push(`<path d="M${region.x1} ${y} L${region.x2} ${y}"/>`);
			if (y - region.y1 > unit * 40) labels.push(`<text x="${region.x1 + unit * 3}" y="${y - unit * 4}">${label(y)}</text>`);
		}
		parts.push(`<g stroke="#707070" stroke-width="${unit * 0.8}" fill="none" opacity="0.6">${lines.join("")}</g>`);
		parts.push(`<g font-family="sans-serif" font-size="${unit * 20}" fill="#000000" stroke="#ffffff" stroke-width="${unit * 0.6}">${labels.join("")}</g>`);
	}
	if (labels.length > 0) {
		const texts = labels.map((label) => `<text x="${label.at.x}" y="${round6(label.at.y + label.size * 0.36)}" font-size="${round6(label.size)}">${label.text.replace(/[<&>]/g, "")}</text>`);
		parts.push(`<g font-family="sans-serif" font-weight="bold" text-anchor="middle" fill="#000000">${texts.join("")}</g>`);
	}
	if (options.overlayLines && options.overlayLines.length > 0) {
		const lines = options.overlayLines.map(({ from, to }) => `<path d="M${from.x} ${from.y} L${to.x} ${to.y}"/>`);
		parts.push(`<g stroke="#00a000" stroke-width="${unit * 2}" fill="none">${lines.join("")}</g>`);
	}
	if (options.overlayBoxes && options.overlayBoxes.length > 0) {
		const pad = unit * 6;
		const boxes = options.overlayBoxes.map(({ box }) => `<rect x="${box.x1 - pad}" y="${box.y1 - pad}" width="${box.x2 - box.x1 + 2 * pad}" height="${box.y2 - box.y1 + 2 * pad}"/>`);
		const labels = options.overlayBoxes.map(({ box, label }) => `<text x="${box.x2 + pad * 1.5}" y="${box.y1 - pad * 1.5}">${label.replace(/[<&>]/g, "")}</text>`);
		parts.push(`<g stroke="#e00000" stroke-width="${unit * 3}" fill="none">${boxes.join("")}</g>`);
		parts.push(`<g font-family="sans-serif" font-weight="bold" font-size="${unit * 30}" fill="#e00000" stroke="#ffffff" stroke-width="${unit * 1.5}">${labels.join("")}</g>`);
	}
	return parts.join("");
}

/** Long side in pixels: what the caller asked for, else the board size or 50 px/mm for a region. */
function longSidePx(region: Box, wholeBoard: boolean, sizePx: number | undefined): number {
	if (sizePx !== undefined) {
		if (!(Number.isFinite(sizePx) && sizePx >= SIZE_LIMITS.min && sizePx <= SIZE_LIMITS.max)) throw new Error(`sizePx must be between ${SIZE_LIMITS.min} and ${SIZE_LIMITS.max}, got ${sizePx}`);
		return Math.round(sizePx);
	}
	if (wholeBoard) return BOARD_RENDER_PX;
	const longSideMm = Math.max(region.x2 - region.x1, region.y2 - region.y1);
	return Math.round(Math.min(BOARD_RENDER_PX, Math.max(REGION_MIN_PX, longSideMm * REGION_PX_PER_MM)));
}

/** Turns KiCad's full-page plot (viewBox = the page, units = board mm) into a plot of `region` only. */
function cropSvg(svg: string, region: Box, extra: string): string {
	const [width, height] = [round6(region.x2 - region.x1), round6(region.y2 - region.y1)];
	const root = /<svg\b[^>]*>/.exec(svg);
	if (!root || !/\sviewBox="[^"]*"/.test(root[0])) throw new Error("KiCad's board plot has no <svg viewBox>; cannot crop it");
	const cropped = root[0].replace(/\swidth="[^"]*"/, ` width="${width}mm"`).replace(/\sheight="[^"]*"/, ` height="${height}mm"`).replace(/\sviewBox="[^"]*"/, ` viewBox="${region.x1} ${region.y1} ${width} ${height}"`);
	const end = svg.lastIndexOf("</svg>");
	return `${svg.slice(0, root.index)}${cropped}${svg.slice(root.index + root[0].length, end)}${extra}</svg>\n`;
}

/**
 * Renders layers of the project board, optionally only a region, to a PNG in board coordinates (top view, Y down)
 * with a labelled millimetre grid. One KiCad plot and one rasteriser run.
 */
export async function renderBoard(project: ProjectPaths, deps: BoardDeps, options: RenderOptions = {}): Promise<RenderResult> {
	const board = await Board.load(project.kicadBoard);
	const known = new Set(board.layers().map((layer) => layer.name));
	const layers = options.layers && options.layers.length > 0 ? options.layers : defaultRenderLayers(board);
	const unknown = layers.filter((layer) => !known.has(layer));
	if (unknown.length > 0) throw new Error(`Not layers of this board: ${unknown.join(", ")}. Layers: ${[...known].join(", ")}`);
	const region = options.region ? normalizeRegion(options.region) : defaultRegion(board);
	const sizePx = longSidePx(region, options.region === undefined, options.sizePx);
	const step = options.grid === false ? undefined : gridStep(region);

	const labels = padLabels(board, region, options.padLabels);
	const id = createHash("sha256").update(JSON.stringify({ layers, region, sizePx, step, labels: labels.length, lines: options.overlayLines ?? [], boxes: options.overlayBoxes ?? [] })).digest("hex").slice(0, 10);
	const base = join(project.renders, `pcb_render-${id}`);
	const out = options.out ?? `${base}.png`;
	await mkdir(project.renders, { recursive: true });
	await mkdir(dirname(out), { recursive: true });
	// Hole marks are right on copper and noise on a plot of only non-copper layers.
	const plot = await deps.kicad.boardSvg(project.kicadBoard, `${base}.plot.svg`, { layers, fitToBoard: false, drawingSheet: false, drillMarks: layers.some((layer) => layer.endsWith(".Cu")) });
	await writeFile(`${base}.svg`, cropSvg(await readFile(plot, "utf8"), region, overlay(region, options, step, labels)));
	const [widthMm, heightMm] = [region.x2 - region.x1, region.y2 - region.y1];
	// Two decimals: rounding to whole dots per inch alone would move the size by up to 0.3 % at board scale.
	const dpi = Math.round((sizePx / Math.max(widthMm, heightMm)) * 25.4 * 100) / 100;
	await deps.kicad.rasterize(`${base}.svg`, out, { dpi, colors: PALETTE_COLORS });
	const pxPerMm = dpi / 25.4;
	const result: RenderResult = { file: out, region, layers, mmPerPixel: round6(1 / pxPerMm), widthPx: Math.round(widthMm * pxPerMm), heightPx: Math.round(heightMm * pxPerMm) };
	if (step !== undefined) result.gridMm = step;
	return result;
}
