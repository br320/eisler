import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import type { ProjectPaths } from "@eisler/contracts";
import { loadProject } from "./context.js";
import { paperSize } from "./describe.js";
import type { SchematicDeps } from "./editor.js";
import type { Box } from "./geometry.js";

const run = promisify(execFile);

export interface Region {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Marks drawn on a copy of a sheet before plotting: boxes with a number, and an optional millimetre grid. */
export interface Overlay {
	boxes?: { box: Box; label: string }[];
	/** Grid line spacing in mm (labelled every line); omitted for no grid. */
	gridMm?: number;
}

export interface RenderInput {
	sheet?: string;
	region?: Region;
	dpi?: number;
	overlay?: Overlay;
}

const RED = "(color 220 0 0 1)";
const BLUE = "(color 0 110 220 0.55)";

function overlayItems(overlay: Overlay, page: { w: number; h: number }): string[] {
	const items: string[] = [];
	const uuid = (): string => `(uuid "${randomUUID()}")`;
	const text = (value: string, x: number, y: number, size: number, color: string): string =>
		`(text "${value.replace(/["\\]/g, "")}" (exclude_from_sim no) (at ${x.toFixed(3)} ${y.toFixed(3)} 0) (effects (font (size ${size} ${size}) (thickness ${(size / 6).toFixed(2)}) ${color}) (justify left bottom)) ${uuid()})`;
	if (overlay.gridMm !== undefined && overlay.gridMm > 0) {
		const step = overlay.gridMm;
		const show = (value: number): string => String(Number(value.toFixed(2)));
		for (let index = 1; index * step < page.w; index++) {
			const x = index * step;
			items.push(`(polyline (pts (xy ${show(x)} 0) (xy ${show(x)} ${page.h})) (stroke (width 0.05) (type dash) ${BLUE}) ${uuid()})`);
			items.push(text(show(x), x + 0.5, 4, 1.5, BLUE));
		}
		for (let index = 1; index * step < page.h; index++) {
			const y = index * step;
			items.push(`(polyline (pts (xy 0 ${show(y)}) (xy ${page.w} ${show(y)})) (stroke (width 0.05) (type dash) ${BLUE}) ${uuid()})`);
			items.push(text(show(y), 1, y - 0.5, 1.5, BLUE));
		}
	}
	for (const { box, label } of overlay.boxes ?? []) {
		const pad = 0.8;
		const x1 = box.x1 - pad;
		const y1 = box.y1 - pad;
		items.push(`(rectangle (start ${x1.toFixed(3)} ${y1.toFixed(3)}) (end ${(box.x2 + pad).toFixed(3)} ${(box.y2 + pad).toFixed(3)}) (stroke (width 0.35) (type solid) ${RED}) (fill (type none)) ${uuid()})`);
		items.push(text(label, x1, y1 - 0.4, 2, RED));
	}
	return items;
}

/** Copies the project's schematic files into a scratch directory and draws the overlay into one sheet's file. */
async function overlayCopy(project: ProjectPaths, sheetFile: string, overlay: Overlay, page: { w: number; h: number }): Promise<string> {
	const source = dirname(project.kicadSchematic);
	const hash = createHash("sha256").update(JSON.stringify([sheetFile, overlay])).digest("hex").slice(0, 10);
	const dir = join(project.renders, "overlay", hash);
	await rm(dir, { recursive: true, force: true });
	await mkdir(dir, { recursive: true });
	for (const name of await readdir(source)) {
		if (name.endsWith(".kicad_sch") || name.endsWith(".kicad_pro")) await copyFile(join(source, name), join(dir, name));
	}
	const target = join(dir, basename(sheetFile));
	const text = (await readFile(target, "utf8")).trimEnd();
	if (!text.endsWith(")")) throw new Error(`${sheetFile} does not end with ")"; cannot draw an overlay on it.`);
	await writeFile(target, `${text.slice(0, -1)}\n${overlayItems(overlay, page).map((item) => `\t${item}`).join("\n")}\n)\n`);
	return join(dir, basename(project.kicadSchematic));
}

/** Plots the schematic and rasterises one sheet, or a region of it, to `.eisler/renders/`; with an overlay, of a marked copy. */
export async function renderSheet(deps: SchematicDeps, project: ProjectPaths, input: RenderInput): Promise<string> {
	const context = await loadProject(project);
	const target = context.sheet(input.sheet);
	const page = [...context.sheets].sort((a, b) => Number(a.page) - Number(b.page)).indexOf(target) + 1;
	const dpi = input.dpi ?? (input.region ? 200 : 110);
	const paper = paperSize(context, target);
	const hash = createHash("sha256").update(JSON.stringify([target.path, input.region ?? null, dpi, input.overlay ?? null])).digest("hex").slice(0, 10);
	await mkdir(project.renders, { recursive: true });
	const schematic = input.overlay ? await overlayCopy(project, target.doc.path, input.overlay, paper) : project.kicadSchematic;
	const pdf = await deps.kicad.schematicPdf(schematic, join(project.renders, input.overlay ? `sch_overlay-${hash}.pdf` : "sch_render.pdf"));
	const out = join(project.renders, `sch_render-${hash}.png`);
	if (!input.region) return deps.kicad.rasterize(pdf, out, { dpi, page });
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
