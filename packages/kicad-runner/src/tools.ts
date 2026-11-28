import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve } from "node:path";
import { defineEislerTool } from "@eisler/contracts";
import type { AnyEislerTool, CheckResult, JsonValue, ToolContext, ToolImage, ToolPackage, ToolResult } from "@eisler/contracts";
import { defaultRunner } from "./checks.js";
import { pdfPageCount } from "./rasterize.js";
import type { KicadRunner } from "./types.js";

const MAX_LISTED_ISSUES = 40;
const MAX_SCHEMATIC_PAGES = 8;
const DEFAULT_BOARD_LAYERS = ["B.Cu", "F.Cu", "F.SilkS", "Edge.Cuts"];

const png = (path: string): ToolImage => ({ path, mimeType: "image/png" });
const projectRelative = (context: ToolContext, file: string): string => relative(resolve(context.project.root), file).split("\\").join("/");
const reportFile = (context: ToolContext, name: string): string => join(resolve(context.project.state), "kicad", `${name}.json`);

const OUT_PARAMETER = {
	type: "string",
	description:
		"Project-relative .png path to write, under report/assets/ (an image the report shows) or .eisler/renders/. Default: .eisler/renders/<tool>-<hash of the arguments>.png.",
} as const;
const WRITES_NO_DESIGN_FILE = "Writes only the image (never a design file), so every role may call it.";

interface RenderTarget {
	/** Absolute path of the PNG to write. */
	file: string;
	/** Absolute path without extension, under `.eisler/renders/`, for intermediate files and default names. */
	scratchBase: string;
	/** True when `file` is under `report/assets/`, i.e. a project artifact the harness must hear about. */
	inReport: boolean;
}

/** Resolves a render tool's `out` argument; anything outside `report/assets/` and `.eisler/renders/` is refused. */
function renderTarget(context: ToolContext, tool: string, args: JsonValue, out: string | undefined): RenderTarget {
	const hash = createHash("sha256").update(JSON.stringify(args)).digest("hex").slice(0, 10);
	const scratchBase = join(resolve(context.project.renders), `${tool}-${hash}`);
	if (out === undefined) return { file: `${scratchBase}.png`, scratchBase, inReport: false };
	const assets = `${projectRelative(context, resolve(context.project.report, "assets"))}/`;
	const renders = `${projectRelative(context, resolve(context.project.renders))}/`;
	const path = out.split("\\").join("/");
	const allowed = !isAbsolute(out) && !path.split("/").includes("..") && path.endsWith(".png") && (path.startsWith(assets) || path.startsWith(renders));
	if (!allowed) throw new Error(`out must be a project-relative .png path under ${assets} or ${renders}, without "..": got "${out}"`);
	return { file: join(resolve(context.project.root), path), scratchBase, inReport: path.startsWith(assets) };
}

/** `ToolResult.changed` for rendered images: only report assets are project artifacts. */
const changedBy = (context: ToolContext, target: RenderTarget, files: string[]): Pick<ToolResult, "changed"> =>
	target.inReport ? { changed: files.map((file) => ({ path: projectRelative(context, file) })) } : {};

/** A failed KiCad call is something the agent should react to, not a crash of the harness. */
async function reportFailure(work: () => Promise<ToolResult>): Promise<ToolResult> {
	try {
		return await work();
	} catch (error) {
		return { text: error instanceof Error ? error.message : String(error), isError: true };
	}
}

function describeCheck(result: CheckResult, report: string): string {
	const lines = [`${result.title}: ${result.status.toUpperCase()} — ${result.summary}`];
	const order = { error: 0, warning: 1, info: 2 };
	const open = result.issues.filter((issue) => !issue.excluded).sort((a, b) => order[a.severity] - order[b.severity]);
	for (const issue of open.slice(0, MAX_LISTED_ISSUES)) {
		const anchor = issue.at?.anchor;
		const where = anchor?.kind === "point" ? ` at (${anchor.x}, ${anchor.y})${anchor.sheet ? ` sheet ${anchor.sheet}` : ""}` : "";
		lines.push(`- [${issue.severity}] ${issue.code}${where}: ${issue.message}`);
	}
	if (open.length > MAX_LISTED_ISSUES) lines.push(`… ${open.length - MAX_LISTED_ISSUES} more in the raw report`);
	if (result.status !== "error") lines.push(`Raw KiCad report: ${report}`);
	return lines.join("\n");
}

const checkToolResult = (result: CheckResult, report: string): ToolResult => ({
	text: describeCheck(result, report),
	data: result as unknown as JsonValue,
	isError: result.status === "error",
});

/** Builds the agent tools against a specific runner (tests, or an app with non-default options). */
export function createToolPackage(runner?: KicadRunner): ToolPackage {
	const kicad = (): KicadRunner => runner ?? defaultRunner();

	const ercTool = defineEislerTool<Record<string, never>>({
		name: "kicad_erc",
		description:
			"Run KiCad's electrical rules check on the project schematic. Returns every violation with its type, position in mm and sheet. Errors must be fixed; warnings are reported for judgement.",
		parameters: { type: "object", properties: {}, additionalProperties: false },
		effect: "read",
		execute: (_args, context) =>
			reportFailure(async () => {
				const file = reportFile(context, "tool-erc");
				const result = await kicad().erc(context.project.kicadSchematic, { reportFile: file, relativeTo: context.project.root, signal: context.signal });
				return checkToolResult(result, projectRelative(context, file));
			}),
	});

	const drcTool = defineEislerTool<{ parity?: boolean; ignoreUnconnected?: boolean }>({
		name: "kicad_drc",
		description:
			"Run KiCad's design rules check on the project board. Returns rule violations, unconnected items and (with parity) differences between board and schematic, each with its position in mm. Does not refill zones.",
		parameters: {
			type: "object",
			properties: {
				parity: { type: "boolean", description: "Also compare the board with the schematic. Default true." },
				ignoreUnconnected: { type: "boolean", description: "Leave unconnected items out (useful before routing). Default false." },
			},
			additionalProperties: false,
		},
		effect: "read",
		execute: (args, context) =>
			reportFailure(async () => {
				const file = reportFile(context, "tool-drc");
				const result = await kicad().drc(context.project.kicadBoard, {
					parity: args.parity ?? true,
					ignoreUnconnected: args.ignoreUnconnected ?? false,
					reportFile: file,
					relativeTo: context.project.root,
					signal: context.signal,
				});
				return checkToolResult(result, projectRelative(context, file));
			}),
	});

	const renderSchematic = defineEislerTool<{ page?: number; dpi?: number; out?: string }>({
		name: "render_schematic",
		description: `Render the project schematic to PNG images so you can look at it: one image per sheet (at most ${MAX_SCHEMATIC_PAGES}), or a single page. With several pages each file gets "-<page>" before ".png". ${WRITES_NO_DESIGN_FILE}`,
		parameters: {
			type: "object",
			properties: {
				page: { type: "integer", minimum: 1, description: "Render only this page (1 = root sheet). Default: all pages." },
				dpi: { type: "integer", minimum: 50, maximum: 400, description: "Resolution. Default 120." },
				out: OUT_PARAMETER,
			},
			additionalProperties: false,
		},
		effect: "read",
		execute: (args, context) =>
			reportFailure(async () => {
				const dpi = args.dpi ?? 120;
				const target = renderTarget(context, "render_schematic", { page: args.page ?? null, dpi }, args.out);
				const pageFile = (page: number): string => (args.page !== undefined ? target.file : target.file.replace(/\.png$/, `-${page}.png`));
				const pdf = await kicad().schematicPdf(context.project.kicadSchematic, `${target.scratchBase}.pdf`);
				const pageCount = await pdfPageCount(pdf);
				if (args.page !== undefined && args.page > pageCount) return { text: `The schematic has ${pageCount} pages; page ${args.page} does not exist.`, isError: true };
				const pages = args.page !== undefined ? [args.page] : Array.from({ length: Math.min(pageCount, MAX_SCHEMATIC_PAGES) }, (_, index) => index + 1);
				const images: ToolImage[] = [];
				for (const page of pages) {
					context.progress(`rendering schematic page ${page} of ${pageCount}`);
					images.push(png(await kicad().rasterize(pdf, pageFile(page), { dpi, page })));
				}
				const skipped = args.page === undefined && pageCount > pages.length ? ` Pages ${pages.length + 1}–${pageCount} were not rendered; ask for them by page.` : "";
				return {
					text: `Rendered schematic page${pages.length > 1 ? "s" : ""} ${pages.join(", ")} of ${pageCount}.${skipped}`,
					data: { pageCount, files: images.map((image) => projectRelative(context, image.path)) },
					...changedBy(context, target, images.map((image) => image.path)),
					images,
				};
			}),
	});

	const renderBoard = defineEislerTool<{ layers?: string[]; mirror?: boolean; dpi?: number; out?: string }>({
		name: "render_board",
		description:
			`Render board layers to one PNG (2D plot cropped to the board) so you can look at placement, routing and silkscreen. Layers are KiCad names such as F.Cu, B.Cu, In1.Cu, F.SilkS, F.Fab, F.CrtYd, Edge.Cuts. ${WRITES_NO_DESIGN_FILE}`,
		parameters: {
			type: "object",
			properties: {
				layers: { type: "array", items: { type: "string" }, minItems: 1, description: `Default ${DEFAULT_BOARD_LAYERS.join(", ")}.` },
				mirror: { type: "boolean", description: "Mirror the plot (view bottom layers as seen from the bottom). Default false." },
				dpi: { type: "integer", minimum: 50, maximum: 1200, description: "Resolution. Default 300." },
				out: OUT_PARAMETER,
			},
			additionalProperties: false,
		},
		effect: "read",
		execute: (args, context) =>
			reportFailure(async () => {
				const layers = args.layers?.length ? args.layers : DEFAULT_BOARD_LAYERS;
				const mirror = args.mirror ?? false;
				const dpi = args.dpi ?? 300;
				const target = renderTarget(context, "render_board", { layers, mirror, dpi }, args.out);
				const svg = await kicad().boardSvg(context.project.kicadBoard, `${target.scratchBase}.svg`, { layers, mirror, fitToBoard: true });
				const image = await kicad().rasterize(svg, target.file, { dpi });
				return {
					text: `Rendered board layers ${layers.join(", ")}${args.mirror ? " (mirrored)" : ""}.`,
					data: { svg: projectRelative(context, svg), png: projectRelative(context, image) },
					...changedBy(context, target, [image]),
					images: [png(image)],
				};
			}),
	});

	const renderBoard3d = defineEislerTool<{ side?: "top" | "bottom"; rotate?: string; out?: string }>({
		name: "render_board_3d",
		description: `Render a 3D view of the assembled board to a PNG (components shown where their footprints have 3D models). ${WRITES_NO_DESIGN_FILE}`,
		parameters: {
			type: "object",
			properties: {
				side: { type: "string", enum: ["top", "bottom"], description: "Default top." },
				rotate: { type: "string", pattern: "^-?\\d+(\\.\\d+)?,-?\\d+(\\.\\d+)?,-?\\d+(\\.\\d+)?$", description: "Rotation 'X,Y,Z' in degrees, e.g. '-45,0,45' for an isometric view." },
				out: OUT_PARAMETER,
			},
			additionalProperties: false,
		},
		effect: "read",
		execute: (args, context) =>
			reportFailure(async () => {
				const side = args.side ?? "top";
				const target = renderTarget(context, "render_board_3d", { side, rotate: args.rotate ?? null }, args.out);
				const image = await kicad().boardRender(context.project.kicadBoard, target.file, { side, rotate: args.rotate });
				return { text: `Rendered the board in 3D from the ${side}.`, data: { png: projectRelative(context, image) }, ...changedBy(context, target, [image]), images: [png(image)] };
			}),
	});

	const releaseBuild = defineEislerTool<{ revision: string }>({
		name: "release_build",
		description:
			"Build the manufacturing release release/<revision>/ from the board and schematic on disk: gerbers, drill files, position file, BOM, fabrication and assembly drawings, schematic PDF, STEP, 3D renders, IPC-D-356 netlist, manifest.json and a zip. Refills zones first (the board file may change). Running it again for the same revision replaces that release directory, including files other tools added to it afterwards. The manifest records commit: null; the harness stamps the commit after the release stage is committed.",
		parameters: {
			type: "object",
			properties: { revision: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$", description: "Release revision, e.g. A or 1.0." } },
			required: ["revision"],
			additionalProperties: false,
		},
		effect: "write",
		execute: (args, context) =>
			reportFailure(async () => {
				context.progress(`building release ${args.revision}`);
				const manifest = await kicad().release(context.project, args.revision);
				const byRole = new Map<string, number>();
				for (const file of manifest.files) byRole.set(file.role, (byRole.get(file.role) ?? 0) + 1);
				const releaseDir = projectRelative(context, resolve(context.project.release, args.revision));
				return {
					text: `Release ${args.revision} written to ${releaseDir}/ (${manifest.files.length} files: ${[...byRole].map(([role, count]) => `${role} ×${count}`).join(", ")}). Manifest: ${releaseDir}/manifest.json${warningText(manifest.warnings)}`,
					data: manifest as unknown as JsonValue,
					changed: [{ path: releaseDir }, { path: projectRelative(context, resolve(context.project.kicadBoard)) }],
				};
			}),
	});

	const tools: AnyEislerTool[] = [ercTool, drcTool, renderSchematic, renderBoard, renderBoard3d, releaseBuild] as unknown as AnyEislerTool[];
	return { name: "kicad-runner", tools };
}

function warningText(warnings: readonly string[] | undefined): string {
	return warnings?.length ? `\nWarnings:\n- ${warnings.join("\n- ")}` : "";
}

/** `kicad_erc`, `kicad_drc`, `render_schematic`, `render_board`, `render_board_3d`, `release_build`. */
export const toolPackage: ToolPackage = createToolPackage();
