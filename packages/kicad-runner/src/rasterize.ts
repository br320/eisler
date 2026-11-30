import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { delimiter, dirname, extname, join, resolve } from "node:path";
import { KicadError, runProcess } from "./process.js";
import type { CommandResult } from "./process.js";

const RASTER_TIMEOUT_MS = 120_000;

function findProgram(name: string): string | undefined {
	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		if (dir && existsSync(join(dir, name))) return join(dir, name);
	}
	return undefined;
}

async function runTool(program: string, args: string[], outFile: string): Promise<CommandResult> {
	const command = await runProcess(program, args, { timeoutMs: RASTER_TIMEOUT_MS });
	if (command.exitCode !== 0 || !existsSync(outFile) || statSync(outFile).size === 0) {
		throw new KicadError(`rasterising to ${outFile} failed`, command);
	}
	return command;
}

/** Number of pages in a PDF (`pdfinfo`, from the same poppler-utils package as `pdftoppm`). */
export async function pdfPageCount(pdf: string): Promise<number> {
	const pdfinfo = findProgram("pdfinfo");
	if (!pdfinfo) throw new Error("pdfinfo not found; install poppler-utils");
	const command = await runProcess(pdfinfo, [resolve(pdf)], { timeoutMs: RASTER_TIMEOUT_MS });
	const pages = /^Pages:\s+(\d+)/m.exec(command.stdout)?.[1];
	if (command.exitCode !== 0 || !pages) throw new KicadError(`could not read the page count of ${pdf}`, command);
	return Number(pages);
}

export interface RasterizeOptions {
	dpi?: number;
	/** PDF page, 1-based. */
	page?: number;
	/**
	 * Reduce the PNG to a palette of at most this many colours (no dithering). A KiCad plot has few colours, so 256
	 * look the same and the file is about a third of the size. Needs ImageMagick; without it the PNG stays full colour.
	 */
	colors?: number;
}

/** ImageMagick arguments that write a palette PNG without dithering. */
const paletteArgs = (colors: number, target: string): string[] => ["+dither", "-colors", String(Math.round(colors)), `PNG8:${target}`];

/**
 * Converts one PDF page or an SVG to a PNG. PDF uses `pdftoppm`; SVG uses `rsvg-convert` when installed and
 * ImageMagick `convert` otherwise. SVGs get a white background because KiCad plots have none.
 */
export async function rasterize(input: string, outFile: string, options: RasterizeOptions = {}): Promise<string> {
	const source = resolve(input);
	const target = resolve(outFile);
	const dpi = options.dpi ?? 150;
	if (!existsSync(source)) throw new Error(`rasterize: input does not exist: ${source}`);
	if (extname(target).toLowerCase() !== ".png") throw new Error(`rasterize: output must be a .png file, got ${target}`);
	if (options.colors !== undefined && !(options.colors >= 2 && options.colors <= 256)) throw new Error(`rasterize: colors must be between 2 and 256, got ${options.colors}`);
	mkdirSync(dirname(target), { recursive: true });
	rmSync(target, { force: true });
	const convert = findProgram("magick") ?? findProgram("convert");

	const kind = extname(source).toLowerCase();
	if (kind === ".pdf") {
		const pdftoppm = findProgram("pdftoppm");
		if (!pdftoppm) throw new Error("pdftoppm not found; install poppler-utils");
		const page = String(options.page ?? 1);
		await runTool(pdftoppm, ["-png", "-r", String(dpi), "-f", page, "-l", page, "-singlefile", source, target.slice(0, -".png".length)], target);
		return reducePalette(convert, target, options.colors);
	}
	if (kind === ".svg") {
		const rsvg = findProgram("rsvg-convert");
		if (rsvg) {
			await runTool(rsvg, ["--dpi-x", String(dpi), "--dpi-y", String(dpi), "--background-color", "white", "-o", target, source], target);
			return reducePalette(convert, target, options.colors);
		}
		if (!convert) throw new Error("no SVG rasteriser found: install librsvg2-bin (rsvg-convert) or ImageMagick");
		const output = options.colors === undefined ? [target] : paletteArgs(options.colors, target);
		await runTool(convert, ["-density", String(dpi), "-background", "white", source, "-flatten", ...output], target);
		return target;
	}
	throw new Error(`rasterize: unsupported input type "${kind}" (expected .pdf or .svg): ${source}`);
}

/** Rewrites a PNG in place as a palette PNG; leaves it as it is when no palette is asked for or ImageMagick is missing. */
async function reducePalette(convert: string | undefined, target: string, colors: number | undefined): Promise<string> {
	if (colors === undefined || convert === undefined) return target;
	await runTool(convert, [target, ...paletteArgs(colors, target)], target);
	return target;
}
