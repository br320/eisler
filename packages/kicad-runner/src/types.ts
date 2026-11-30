import type { CheckResult, ProjectPaths, ReleaseManifest } from "@eisler/contracts";
import type { Netlist } from "./netlist.js";
import type { CommandResult } from "./process.js";
import type { RasterizeOptions } from "./rasterize.js";

export type { RasterizeOptions } from "./rasterize.js";

export interface KicadRunnerOptions {
	/** Where `bin/` lives; default: found by walking up from this package. */
	repoRoot?: string;
	/** Default `<repoRoot>/bin/kicad-cli`. */
	cli?: string;
	/** Default `<repoRoot>/bin/kicad-python`. */
	python?: string;
	/** Per command; default 120 000. */
	timeoutMs?: number;
	/** KiCad processes running at once; default 1 (memory on a Raspberry Pi). */
	concurrency?: number;
	/**
	 * Directory KiCad can see; every path handed to KiCad must be inside it. Default `$HOME` (the Flatpak sandbox).
	 * `null` disables the rule — only for a native KiCad install.
	 */
	sandboxRoot?: string | null;
	/** Scratch directory for intermediate files; must be inside the sandbox. Default `<repoRoot>/.tmp/kicad-runner`. */
	scratchDir?: string;
}

export interface CheckRunOptions {
	/** Directory that receives the raw KiCad report (`erc.json` / `drc.json`). Without it the report is not kept. */
	outDir?: string;
	/** Exact file for the raw report; wins over `outDir`. */
	reportFile?: string;
	/** Issue paths (`CheckIssue.at.path`) are written relative to this directory — normally the project root. */
	relativeTo?: string;
	signal?: AbortSignal;
}

export interface DrcOptions extends CheckRunOptions {
	/** Compare the board with its schematic (`--schematic-parity`). */
	parity?: boolean;
	/** Drop `unconnected_items` (placement stage: nothing is routed yet). */
	ignoreUnconnected?: boolean;
	/** Refill zones and save the board before checking. Modifies the board file. */
	refillZones?: boolean;
}

export interface BoardStats {
	/** False when `Edge.Cuts` holds no closed outline; width, height and area are then null. */
	hasOutline: boolean;
	widthMm: number | null;
	heightMm: number | null;
	areaMm2: number | null;
	/** Null when the board has no track to measure. */
	minTrackWidthMm: number | null;
	/** Null when the board has no pair of tracks to measure a clearance between. */
	minClearanceMm: number | null;
	/** Null when the board has no drilled hole. */
	minDrillMm: number | null;
	thicknessMm: number;
	raw: unknown;
}

export type { ReleaseManifest, ReleaseRole } from "@eisler/contracts";

export interface KicadRunner {
	/** `"10.0.5"`; throws when the major version is below 10. */
	version(): Promise<string>;
	/** Raw `kicad-cli` call. Absolute-path arguments are checked against the sandbox; the exit code is not judged. */
	run(args: string[], options?: { cwd?: string; signal?: AbortSignal }): Promise<CommandResult>;

	// Checks. They never throw for violations; `status: "error"` when KiCad could not start, timed out or could not
	// load the file. They throw only for a path outside the sandbox and for an aborted `signal`.
	loadCheck(file: string, options?: { signal?: AbortSignal }): Promise<CheckResult>;
	erc(schematic: string, options?: CheckRunOptions): Promise<CheckResult>;
	drc(board: string, options?: DrcOptions): Promise<CheckResult>;

	// Engine operations.
	refillZones(board: string): Promise<void>;
	upgrade(file: string, options?: { force?: boolean }): Promise<void>;

	// Data exports.
	netlist(schematic: string): Promise<Netlist>;
	spiceNetlist(schematic: string, outFile: string): Promise<void>;
	bom(schematic: string, outFile: string, options?: { fields?: string[]; labels?: string[]; groupBy?: string[]; excludeDnp?: boolean }): Promise<void>;
	boardStats(board: string): Promise<BoardStats>;

	// Renders. All return absolute output paths; output directories are created first.
	/** One SVG per sheet; `excludeDrawingSheet` leaves out the frame and title block (only the design is drawn). */
	schematicSvg(schematic: string, outDir: string, options?: { excludeDrawingSheet?: boolean }): Promise<{ sheet: string; file: string }[]>;
	schematicPdf(schematic: string, outFile: string): Promise<string>;
	/**
	 * `drawingSheet` (default false) plots the page frame and title block. Without `fitToBoard` the SVG keeps the
	 * full page as its `viewBox`, so its coordinates are the board file's millimetres.
	 */
	/** `drillMarks: false` plots no pad/via holes (default true: every layer, even an empty one, carries a filled circle per drill). */
	boardSvg(board: string, outFile: string, options: { layers: string[]; mirror?: boolean; fitToBoard?: boolean; blackAndWhite?: boolean; drawingSheet?: boolean; drillMarks?: boolean }): Promise<string>;
	boardPdf(board: string, outFile: string, options: { layers: string[]; mirror?: boolean; drawingSheet?: boolean; drillMarks?: boolean }): Promise<string>;
	boardRender(board: string, outFile: string, options?: { side?: "top" | "bottom"; width?: number; height?: number; rotate?: string }): Promise<string>;
	boardGlb(board: string, outFile: string): Promise<string>;
	boardStep(board: string, outFile: string): Promise<{ file: string; warnings: string[] }>;
	symbolSvg(library: string, outDir: string, options?: { symbol?: string }): Promise<string[]>;
	footprintSvg(prettyDir: string, outDir: string, options?: { footprint?: string; layers?: string[] }): Promise<string[]>;
	/** `.pdf` or `.svg` → `.png`; `colors` writes a palette PNG of at most that many colours (about a third of the size). */
	rasterize(input: string, outFile: string, options?: RasterizeOptions): Promise<string>;

	release(project: ProjectPaths, revision: string, options?: { commit?: string | null }): Promise<ReleaseManifest>;
}
