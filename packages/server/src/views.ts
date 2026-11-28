import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rm, stat, utimes } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import type { SvgFrame, ViewDescriptor } from "@eisler/contracts";
import type { KicadRunner } from "@eisler/kicad-runner";
import { readJson, sha256File, writeJson } from "@eisler/store";
import { HttpError, badRequest, notFound, publicMessage, unavailable } from "./errors.js";
import { contentTypeOf, safePath } from "./files.js";

export interface DescribeViewInput {
	/** Project or library root. */
	root: string;
	/** Path of the artifact relative to `root` (a file, or a directory for sets). */
	relativePath: string;
	/** URL prefix of this root's API, e.g. `/api/projects/demo` or `/api/library`; files are served at `<urlBase>/files/…`. */
	urlBase: string;
	/** Where derived files are kept. Must be inside `root`, because they are served by the files route. */
	cacheDir: string;
	kicad: KicadRunner;
	/** `3d` asks for the board's 3D model instead of its layers. */
	variant?: "3d";
	/** GLB for a STEP file that has none beside it; absent → such a model is a `download`. */
	modelGlb?: (stepPath: string) => Promise<string>;
	/**
	 * Where the file origin sits in the fitted SVG of a symbol or footprint file (absolute path). With a frame the
	 * descriptor carries `unitsPerMm: 1` and `frame`; absent or `undefined` → whole-artifact anchors only.
	 */
	itemFrame?: (path: string) => Promise<SvgFrame | undefined>;
	/** Upper bound of the cache directory; least recently used entries are deleted above it. Default 500 MB. */
	cacheLimitBytes?: number;
}

const DEFAULT_CACHE_LIMIT = 500 * 1024 * 1024;
const META_FILE = "view.json";
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);

/** Renders in progress, by cache entry directory: concurrent requests for one view share one KiCad run. */
const inFlight = new Map<string, Promise<unknown>>();
const pruning = new Set<string>();

interface Context extends DescribeViewInput {
	readonly absolute: string;
	readonly relative: string;
}

/**
 * Maps an artifact to the way a browser can display it and makes sure the derived files exist under
 * `<cacheDir>/<sha256 of the source>/…`, so a view is rendered once per content. Throws {@link HttpError}:
 * `not_found`, `bad_request`, `unavailable` (KiCad cannot run) or `internal` (KiCad ran and failed).
 */
export async function describeView(input: DescribeViewInput): Promise<ViewDescriptor> {
	const path = await safePath(input.root, input.relativePath);
	const info = await stat(path.absolute).catch(() => undefined);
	if (!info) throw notFound(`No artifact "${input.relativePath}"`);
	const context: Context = { ...input, absolute: path.absolute, relative: path.relative };
	if (info.isDirectory()) return describeDirectory(context);
	if (!info.isFile()) throw notFound(`No artifact "${input.relativePath}"`);

	const url = fileUrl(context, path.absolute);
	const extension = extname(path.absolute).toLowerCase();
	switch (extension) {
		case ".kicad_sch":
			return schematicView(context);
		case ".kicad_pcb":
			return input.variant === "3d" ? boardModelView(context) : boardLayersView(context);
		case ".kicad_sym":
			return symbolView(context);
		case ".kicad_mod":
			return footprintView(context);
		case ".step":
		case ".stp":
			return stepView(context);
		case ".glb":
			return { kind: "model", glbUrl: url, ...(await previewOf(context, path.absolute)) };
		case ".pdf":
			return { kind: "pdf", url };
		case ".md":
			return { kind: "markdown", url };
		case ".json":
		case ".jsonl":
		case ".kicad_pro":
			return { kind: "json", url };
		case ".csv":
			return { kind: "csv", url };
		case ".html":
			return { kind: "html", url };
	}
	if (IMAGE_EXTENSIONS.has(extension)) return { kind: "image", url };
	if (contentTypeOf(path.absolute).startsWith("text/plain")) return { kind: "text", url };
	return { kind: "download", url };
}

/** URL of a file below the root on the files route, each segment percent-encoded. */
function fileUrl(context: DescribeViewInput, absolute: string): string {
	const offset = relative(resolve(context.root), absolute);
	if (offset.startsWith("..")) throw new Error(`"${absolute}" is outside ${context.root}; it cannot be served by the files route`);
	return `${context.urlBase}/files/${offset.split(sep).map(encodeURIComponent).join("/")}`;
}

// ── directories ────────────────────────────────────────────────────────────────────────────────────────────────

async function describeDirectory(context: Context): Promise<ViewDescriptor> {
	const release = /^release\/([^/]+)\/(?:gerbers|drill)$/.exec(context.relative);
	if (release) return gerberView(context, join(resolve(context.root), "release", release[1] ?? ""));
	const analysis = /^analysis\/([^/]+)$/.exec(context.relative);
	if (analysis) return { kind: "analysis", analysisId: analysis[1] ?? "", filesUrl: fileUrl(context, context.absolute) };
	const index = join(context.absolute, "index.html");
	if ((await stat(index).catch(() => undefined))?.isFile()) return { kind: "html", url: fileUrl(context, index) };
	throw badRequest(`"${context.relative}" is a directory without a view`);
}

async function gerberView(context: Context, releaseDir: string): Promise<ViewDescriptor> {
	const list = async (directory: string, keep: (name: string) => boolean, role: "gerber" | "drill") => {
		const names = await readdir(join(releaseDir, directory)).catch(() => [] as string[]);
		return names
			.filter(keep)
			.sort()
			.map((name) => ({ name, url: fileUrl(context, join(releaseDir, directory, name)), role }));
	};
	const gerbers = await list("gerbers", (name) => !name.startsWith(".") && !name.toLowerCase().endsWith(".gbrjob"), "gerber");
	const drills = await list("drill", (name) => name.toLowerCase().endsWith(".drl"), "drill");
	return { kind: "gerber", files: [...gerbers, ...drills] };
}

// ── KiCad renders ──────────────────────────────────────────────────────────────────────────────────────────────

interface PagesMeta {
	readonly pages: readonly { readonly id: string; readonly title: string; readonly file: string }[];
}
interface LayersMeta {
	readonly layers: readonly { readonly id: string; readonly title: string; readonly file: string }[];
}
interface FileMeta {
	readonly file: string;
}

async function schematicView(context: Context): Promise<ViewDescriptor> {
	const root = await rootSchematic(context.absolute);
	const sheetFiles = (await readdir(dirname(root))).filter((name) => name.endsWith(".kicad_sch")).sort();
	const hash = createHash("sha256").update(`root:${basename(root)}\n`);
	for (const name of sheetFiles) hash.update(`${name}\0${await sha256File(join(dirname(root), name))}\n`);

	const { directory, meta } = await rendered<PagesMeta>(context, hash.digest("hex"), "pages", async (out) => {
		const sheets = await context.kicad.schematicSvg(root, out);
		return {
			pages: sheets.map(({ sheet, file }) => ({
				// Same form as the `sheet` of KiCad's ERC anchors: `/` for the root, `/<name>/` below it.
				id: sheet === "/" ? "/" : `/${sheet}/`,
				title: sheet === "/" ? "Root sheet" : sheet,
				file: relative(out, file),
			})),
		};
	});
	return { kind: "svg-pages", pages: meta.pages.map((page) => ({ id: page.id, title: page.title, url: fileUrl(context, join(directory, page.file)) })), unitsPerMm: 1 };
}

/** The schematic KiCad must be given: the one named like the `.kicad_pro` beside the requested sheet, else the sheet itself. */
async function rootSchematic(schematic: string): Promise<string> {
	const directory = dirname(schematic);
	const projects = (await readdir(directory)).filter((name) => name.endsWith(".kicad_pro")).sort();
	for (const project of projects) {
		const candidate = join(directory, `${basename(project, ".kicad_pro")}.kicad_sch`);
		if ((await stat(candidate).catch(() => undefined))?.isFile()) return candidate;
	}
	return schematic;
}

const BOARD_LAYER_CLASS = /(?:\.Cu|\.SilkS|\.Silkscreen|\.Mask|\.Paste|\.Fab|\.CrtYd|\.Courtyard)$|^(?:Edge\.Cuts|Dwgs\.User|Cmts\.User)$/;
const BOARD_DEFAULT_VISIBLE = new Set(["F.Cu", "F.SilkS", "F.Silkscreen", "Edge.Cuts"]);
const FOOTPRINT_DEFAULT_VISIBLE = new Set(["F.Cu", "F.SilkS", "F.Fab"]);
const LAYER_ORDER = ["F.Cu", "B.Cu", "F.SilkS", "B.SilkS", "F.Mask", "B.Mask", "F.Paste", "B.Paste", "F.Fab", "B.Fab", "F.CrtYd", "B.CrtYd", "Edge.Cuts", "Dwgs.User", "Cmts.User"];

/** Layers enabled in a board's `(layers …)` table that the layer view shows, in file order. */
export function boardLayers(boardText: string): { id: string; title: string }[] {
	const table = /\n\s*\(layers\s*\n((?:\s*\(\s*\d+\s[^\n]*\)\s*\n)+)/.exec(boardText);
	if (!table) return [];
	const layers: { id: string; title: string }[] = [];
	for (const row of (table[1] ?? "").matchAll(/\(\s*\d+\s+"?([^"\s)]+)"?\s+\w+(?:\s+"([^"]*)")?\s*\)/g)) {
		const id = row[1] ?? "";
		if (BOARD_LAYER_CLASS.test(id)) layers.push({ id, title: row[2] ? `${id} (${row[2]})` : id });
	}
	return layers;
}

/** Layers a footprint draws on, wildcards expanded to the outer layers, in a fixed display order. */
export function footprintLayers(footprintText: string): string[] {
	const found = new Set<string>();
	for (const token of footprintText.matchAll(/\(layers?((?:\s+"[^"]+")+)\s*\)/g)) {
		for (const name of (token[1] ?? "").matchAll(/"([^"]+)"/g)) {
			const layer = name[1] ?? "";
			const wildcard = /^(?:\*|F&B)\.(.+)$/.exec(layer);
			if (wildcard) for (const side of ["F", "B"]) found.add(`${side}.${wildcard[1]}`);
			else found.add(layer);
		}
	}
	const rank = (layer: string): number => (LAYER_ORDER.includes(layer) ? LAYER_ORDER.indexOf(layer) : LAYER_ORDER.length);
	return [...found].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

const layerFileName = (layer: string): string => layer.replace(/[^A-Za-z0-9]+/g, "_");
const isCopperLayer = (layer: string): boolean => layer.endsWith(".Cu");
/** Cache variant of board layers. Renamed from `layers` when drill marks left the non-copper layers, so entries with holes are not served. */
const BOARD_LAYERS_VARIANT = "layers-2";

async function boardLayersView(context: Context): Promise<ViewDescriptor> {
	const layers = boardLayers(await readFile(context.absolute, "utf8"));
	if (layers.length === 0) throw new HttpError("internal", `Found no layer table in board "${context.relative}"`);
	const { directory, meta } = await rendered<LayersMeta>(context, await sha256File(context.absolute), BOARD_LAYERS_VARIANT, async (out) => {
		const files: { id: string; title: string; file: string }[] = [];
		for (const layer of layers) {
			const file = `${layerFileName(layer.id)}.svg`;
			// Never fitted to the board: a fitted plot moves the origin to the board's corner, and anchors are file coordinates.
			await context.kicad.boardSvg(context.absolute, join(out, file), {
				layers: [layer.id],
				fitToBoard: false,
				drawingSheet: false,
				// Holes belong to copper only; on every other layer they would be painted again by each stacked layer.
				drillMarks: isCopperLayer(layer.id),
			});
			files.push({ ...layer, file });
		}
		return { layers: files };
	});
	return {
		kind: "svg-layers",
		layers: meta.layers.map((layer) => ({ id: layer.id, title: layer.title, url: fileUrl(context, join(directory, layer.file)), defaultVisible: BOARD_DEFAULT_VISIBLE.has(layer.id) })),
		unitsPerMm: 1,
	};
}

async function boardModelView(context: Context): Promise<ViewDescriptor> {
	const { directory, meta } = await rendered<FileMeta>(context, await sha256File(context.absolute), "3d", async (out) => {
		await context.kicad.boardGlb(context.absolute, join(out, "board.glb"));
		return { file: "board.glb" };
	});
	return { kind: "model", glbUrl: fileUrl(context, join(directory, meta.file)), downloadUrl: fileUrl(context, context.absolute) };
}

async function symbolView(context: Context): Promise<ViewDescriptor> {
	const { directory, meta } = await rendered<PagesMeta>(context, await sha256File(context.absolute), "pages", async (out) => {
		const files = await context.kicad.symbolSvg(context.absolute, out);
		return {
			pages: files.sort().map((file) => {
				const id = basename(file, ".svg");
				const unit = /^(.*)_unit(\d+)$/.exec(id);
				return { id, title: unit ? `${unit[1]} — unit ${unit[2]}` : id, file: relative(out, file) };
			}),
		};
	});
	return {
		kind: "svg-pages",
		pages: meta.pages.map((page) => ({ id: page.id, title: page.title, url: fileUrl(context, join(directory, page.file)) })),
		...(await frameOf(context)),
	};
}

async function footprintView(context: Context): Promise<ViewDescriptor> {
	const layers = footprintLayers(await readFile(context.absolute, "utf8"));
	if (layers.length === 0) throw new HttpError("internal", `Footprint "${context.relative}" names no layer`);
	const footprint = basename(context.absolute, ".kicad_mod");
	const { directory, meta } = await rendered<LayersMeta>(context, await sha256File(context.absolute), "layers", async (out) => {
		const files: { id: string; title: string; file: string }[] = [];
		for (const layer of layers) {
			const layerDirectory = join(out, layerFileName(layer));
			const [file] = await context.kicad.footprintSvg(dirname(context.absolute), layerDirectory, { footprint, layers: [layer] });
			if (!file) throw new Error(`KiCad wrote no SVG for layer ${layer} of footprint ${footprint}`);
			files.push({ id: layer, title: layer, file: relative(out, file) });
		}
		return { layers: files };
	});
	return {
		kind: "svg-layers",
		layers: meta.layers.map((layer) => ({ id: layer.id, title: layer.title, url: fileUrl(context, join(directory, layer.file)), defaultVisible: FOOTPRINT_DEFAULT_VISIBLE.has(layer.id) })),
		...(await frameOf(context)),
	};
}

/**
 * Symbol and footprint exports are fitted to the item, so points need the injected frame. Without one the
 * descriptor has no `unitsPerMm` and the viewer offers whole-artifact anchors only.
 */
async function frameOf(context: Context): Promise<{ unitsPerMm: 1; frame: SvgFrame } | Record<string, never>> {
	const frame = await context.itemFrame?.(context.absolute);
	return frame ? { unitsPerMm: 1, frame } : {};
}

/** The PNG a release renders beside its model (`3d/<slug>-top.png` for `<slug>.step` / `<slug>.glb`), when it exists. */
async function previewOf(context: Context, model: string): Promise<{ previewUrl?: string }> {
	const preview = join(dirname(model), `${basename(model, extname(model))}-top.png`);
	return (await stat(preview).catch(() => undefined))?.isFile() ? { previewUrl: fileUrl(context, preview) } : {};
}

async function stepView(context: Context): Promise<ViewDescriptor> {
	const downloadUrl = fileUrl(context, context.absolute);
	const beside = join(dirname(context.absolute), `${basename(context.absolute, extname(context.absolute))}.glb`);
	if ((await stat(beside).catch(() => undefined))?.isFile()) return { kind: "model", glbUrl: fileUrl(context, beside), downloadUrl, ...(await previewOf(context, context.absolute)) };
	const modelGlb = context.modelGlb;
	if (!modelGlb) return { kind: "download", url: downloadUrl };
	const { directory, meta } = await rendered<FileMeta>(context, await sha256File(context.absolute), "glb", async (out) => {
		await copyFile(await modelGlb(context.absolute), join(out, "model.glb"));
		return { file: "model.glb" };
	});
	return { kind: "model", glbUrl: fileUrl(context, join(directory, meta.file)), downloadUrl, ...(await previewOf(context, context.absolute)) };
}

// ── cache ──────────────────────────────────────────────────────────────────────────────────────────────────────

const filesOf = (meta: PagesMeta | LayersMeta | FileMeta): string[] =>
	"pages" in meta ? meta.pages.map((page) => page.file) : "layers" in meta ? meta.layers.map((layer) => layer.file) : [meta.file];

async function cachedMeta<M extends PagesMeta | LayersMeta | FileMeta>(directory: string): Promise<M | undefined> {
	const meta = await readJson<M>(join(directory, META_FILE)).catch(() => undefined);
	if (!meta) return undefined;
	const present = await Promise.all(filesOf(meta).map((file) => stat(join(directory, file)).then((info) => info.isFile() && info.size > 0, () => false)));
	return present.every(Boolean) ? meta : undefined;
}

/**
 * Returns the cache entry `<cacheDir>/<sourceHash>/<variant>/`, rendering it first when it is missing or incomplete.
 * The entry counts as complete only once `view.json` is written, which happens last.
 */
async function rendered<M extends PagesMeta | LayersMeta | FileMeta>(
	context: Context,
	sourceHash: string,
	variant: string,
	render: (outDir: string) => Promise<M>,
): Promise<{ directory: string; meta: M }> {
	const entry = join(resolve(context.cacheDir), sourceHash);
	const directory = join(entry, variant);
	const cached = await cachedMeta<M>(directory);
	if (cached) {
		const now = new Date();
		await utimes(entry, now, now).catch(() => undefined); // recency for the size bound
		return { directory, meta: cached };
	}
	let pending = inFlight.get(directory) as Promise<M> | undefined;
	if (!pending) {
		pending = renderEntry(context, directory, render).finally(() => {
			inFlight.delete(directory);
			void pruneCache(resolve(context.cacheDir), context.cacheLimitBytes ?? DEFAULT_CACHE_LIMIT);
		});
		inFlight.set(directory, pending);
	}
	return { directory, meta: await pending };
}

async function renderEntry<M extends object>(context: Context, directory: string, render: (outDir: string) => Promise<M>): Promise<M> {
	try {
		await rm(directory, { recursive: true, force: true });
		await mkdir(directory, { recursive: true });
		const meta = await render(directory);
		await writeJson(join(directory, META_FILE), meta);
		return meta;
	} catch (error) {
		await rm(directory, { recursive: true, force: true }).catch(() => undefined);
		if (error instanceof HttpError) throw error;
		const kicadRuns = await context.kicad.version().then(() => true, () => false);
		if (!kicadRuns) throw unavailable(`KiCad is not available, so "${context.relative}" cannot be rendered: ${publicMessage(error)}`);
		throw new HttpError("internal", `Could not render "${context.relative}": ${publicMessage(error)}`);
	}
}

async function directorySize(directory: string): Promise<number> {
	let total = 0;
	for (const child of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
		const path = join(directory, child.name);
		if (child.isDirectory()) total += await directorySize(path);
		else total += (await stat(path).catch(() => undefined))?.size ?? 0;
	}
	return total;
}

/** Deletes least recently used entries until the cache is within `limitBytes`. Entries being rendered are kept. */
export async function pruneCache(cacheDir: string, limitBytes: number): Promise<void> {
	if (pruning.has(cacheDir)) return;
	pruning.add(cacheDir);
	try {
		const entries: { path: string; usedAt: number; bytes: number }[] = [];
		for (const child of await readdir(cacheDir, { withFileTypes: true }).catch(() => [])) {
			if (!child.isDirectory()) continue;
			const path = join(cacheDir, child.name);
			const info = await stat(path).catch(() => undefined);
			if (info) entries.push({ path, usedAt: info.mtimeMs, bytes: await directorySize(path) });
		}
		entries.sort((a, b) => b.usedAt - a.usedAt);
		let kept = 0;
		for (const entry of entries) {
			kept += entry.bytes;
			const busy = [...inFlight.keys()].some((directory) => directory.startsWith(entry.path + sep));
			if (kept > limitBytes && !busy) {
				kept -= entry.bytes;
				await rm(entry.path, { recursive: true, force: true }).catch(() => undefined);
			}
		}
	} finally {
		pruning.delete(cacheDir);
	}
}
