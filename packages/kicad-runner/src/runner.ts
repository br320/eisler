import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import type { CheckResult } from "@eisler/contracts";
import { parseNetlistXml } from "./netlist.js";
import { defaultSandboxRoot, findRepoRoot, isInside, relativeTo, sandboxPath } from "./paths.js";
import { JobQueue, KicadError, runProcess } from "./process.js";
import type { CommandResult } from "./process.js";
import { rasterize } from "./rasterize.js";
import { buildRelease } from "./release.js";
import { errorResult, parseDrcReport, parseErcReport, violationsResult } from "./reports.js";
import type { CheckHeader, ViolationDetail } from "./reports.js";
import type { BoardStats, CheckRunOptions, KicadRunner, KicadRunnerOptions } from "./types.js";

const MIN_KICAD_MAJOR = 10;
/** `pcb export svg|pdf`: 0 = no pad/via drill shape (KiCad's default is 2, the actual shape). */
const NO_DRILL_MARKS = ["--drill-shape-opt", "0"];

const isNonEmptyFile = (file: string): boolean => existsSync(file) && statSync(file).isFile() && statSync(file).size > 0;
const outputText = (command: CommandResult): string => [command.stderr.trim(), command.stdout.trim()].filter(Boolean).join("\n");

/** Lines of KiCad output that report a problem (KiCad mixes them into stdout and stderr). */
function warningLines(command: CommandResult): string[] {
	const lines = `${command.stderr}\n${command.stdout}`.split("\n").map((line) => line.trim());
	return [...new Set(lines.filter((line) => /warn|error|cannot|could not|fail|not found|missing/i.test(line)))];
}

/** Absolute paths KiCad says it wrote (`Plotted to '…'`, `… to '…'`), limited to files inside `dir`. */
function writtenFiles(command: CommandResult, dir: string, extension: string): string[] {
	const found = new Set<string>();
	for (const match of `${command.stdout}\n${command.stderr}`.matchAll(/'(\/[^'\n]+)'/g)) {
		const file = match[1];
		if (file && file.endsWith(extension) && isInside(dir, file)) found.add(file);
	}
	return [...found];
}

function parseMillimetres(value: unknown, field: string): number {
	const number = typeof value === "number" ? value : Number.parseFloat(typeof value === "string" ? value : "");
	if (!Number.isFinite(number)) throw new Error(`board statistics: "${field}" is not a number (${JSON.stringify(value)})`);
	return number;
}

/** KiCad prints INT_MAX nanometres (`"2147.4836 mm"`) for a minimum when the board has nothing to measure. */
const NOTHING_TO_MEASURE_MM = 2147.48;

function parseMinimum(value: unknown, field: string): number | null {
	const number = parseMillimetres(value, field);
	return number >= NOTHING_TO_MEASURE_MM ? null : number;
}

/** KiCad exits 0 and writes an empty parity list when it cannot read the schematic; that is a check that did not run. */
function parityNotRun(command: CommandResult): string | undefined {
	const text = outputText(command);
	if (!/Failed to fetch schematic netlist/i.test(text)) return undefined;
	return `KiCad could not compare the board with its schematic, so schematic parity was not checked: ${text}`;
}

/** What one ERC/DRC run needs: the command, how to read its report, and which results to keep. */
interface ReportCheck {
	header: Omit<CheckHeader, "startedAt" | "tool">;
	subcommand: [string, string];
	input: string;
	flags: string[];
	options: CheckRunOptions;
	parse: (text: string) => { kicadVersion: string; violations: ViolationDetail[] };
	keep?: (violation: ViolationDetail) => boolean;
	/** Returns a reason when KiCad's output shows the check (or a requested part of it) did not happen. */
	notRun?: (command: CommandResult) => string | undefined;
}

export function createKicadRunner(options: KicadRunnerOptions = {}): KicadRunner {
	const repoRoot = options.repoRoot ?? findRepoRoot();
	const cliPath = options.cli ?? join(repoRoot, "bin", "kicad-cli");
	const timeoutMs = options.timeoutMs ?? 120_000;
	const sandboxRoot = options.sandboxRoot === undefined ? defaultSandboxRoot() : options.sandboxRoot;
	const scratchRoot = options.scratchDir ?? join(repoRoot, ".tmp", "kicad-runner");
	const queue = new JobQueue(options.concurrency ?? 1);
	let cachedVersion: Promise<string> | undefined;

	const seen = (path: string): string => sandboxPath(path, sandboxRoot);

	function cli(args: string[], run: { cwd?: string; signal?: AbortSignal } = {}): Promise<CommandResult> {
		return queue.run(() => runProcess(cliPath, args, { ...run, timeoutMs }));
	}

	/** Runs `job` with a fresh scratch directory KiCad can see, removed afterwards. */
	async function withScratch<T>(job: (dir: string) => Promise<T>): Promise<T> {
		const root = seen(scratchRoot);
		mkdirSync(root, { recursive: true });
		const dir = mkdtempSync(join(root, "run-"));
		try {
			return await job(dir);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	function existingInput(path: string, what: string): string {
		const file = seen(path);
		if (!existsSync(file)) throw new Error(`${what} does not exist: ${file}`);
		return file;
	}

	/** An output file path, with its directory created and any previous file removed so existence proves this run. */
	function freshOutput(path: string): string {
		const file = seen(path);
		mkdirSync(dirname(file), { recursive: true });
		rmSync(file, { force: true });
		return file;
	}

	function outputDir(path: string): string {
		const dir = seen(path);
		mkdirSync(dir, { recursive: true });
		return dir;
	}

	/**
	 * Runs an export that writes exactly `outFile`. The file is the proof: a zero exit code without it is a failure,
	 * and (`tolerateExitCode`) a non-zero exit code with it is a success with warnings.
	 */
	async function exportFile(args: string[], outFile: string, tolerateExitCode = false): Promise<CommandResult> {
		const command = await cli(args);
		if (!isNonEmptyFile(outFile)) throw new KicadError(`KiCad did not write ${outFile}`, command);
		if (command.exitCode !== 0 && !tolerateExitCode) throw new KicadError(`KiCad reported a failure writing ${outFile}`, command);
		return command;
	}

	/** Runs an export that writes several files into `dir` and returns the ones KiCad names in its output. */
	async function exportFiles(args: string[], dir: string, extension: string): Promise<string[]> {
		const command = await cli(args);
		const files = writtenFiles(command, dir, extension);
		if (command.exitCode !== 0) throw new KicadError(`KiCad export into ${dir} failed`, command);
		const missing = files.filter((file) => !isNonEmptyFile(file));
		if (files.length === 0 || missing.length > 0) {
			throw new KicadError(files.length === 0 ? `KiCad wrote no ${extension} file into ${dir}` : `KiCad did not write ${missing.join(", ")}`, command);
		}
		return files.sort();
	}

	async function mustSucceed(args: string[], what: string): Promise<CommandResult> {
		const command = await cli(args);
		if (command.exitCode !== 0) throw new KicadError(`${what} failed`, command);
		return command;
	}

	async function version(): Promise<string> {
		cachedVersion ??= (async () => {
			const command = await cli(["version"]);
			const text = command.stdout.trim();
			const major = Number(/^(\d+)\./.exec(text)?.[1]);
			if (command.exitCode !== 0 || !Number.isInteger(major)) throw new KicadError("could not read the KiCad version", command);
			if (major < MIN_KICAD_MAJOR) throw new KicadError(`KiCad ${text} is too old; Eisler needs KiCad ${MIN_KICAD_MAJOR}`, command);
			return text;
		})();
		try {
			return await cachedVersion;
		} catch (error) {
			cachedVersion = undefined;
			throw error;
		}
	}

	/**
	 * Runs KiCad for a check. A command that could not start or timed out is returned as a `status: "error"` result
	 * (the check did not run); an aborted `signal` still throws, because the caller asked for that.
	 */
	async function cliForCheck(header: CheckHeader, args: string[], signal?: AbortSignal): Promise<CommandResult | CheckResult> {
		try {
			return await cli(args, { signal });
		} catch (error) {
			if (signal?.aborted || !(error instanceof KicadError)) throw error;
			return errorResult(header, `KiCad could not run: ${error.message}`);
		}
	}

	/** Shared ERC/DRC flow: run KiCad with a JSON report, then turn the report into a CheckResult. */
	async function reportCheck(check: ReportCheck): Promise<CheckResult> {
		const { header, subcommand, input, flags, options, parse, keep = () => true } = check;
		const started: CheckHeader = { ...header, tool: `kicad-cli ${subcommand.join(" ")}`, startedAt: new Date() };
		const file = seen(input);
		const keptReport = options.reportFile ? seen(options.reportFile) : options.outDir ? join(seen(options.outDir), `${subcommand[1]}.json`) : undefined;
		if (!existsSync(file)) return errorResult(started, `file does not exist: ${file}`);

		const run = async (report: string): Promise<CheckResult> => {
			mkdirSync(dirname(report), { recursive: true });
			rmSync(report, { force: true });
			const command = await cliForCheck(started, [...subcommand, "--format", "json", "--severity-all", ...flags, "-o", report, file], options.signal);
			if (!("exitCode" in command)) return command;
			if (command.exitCode !== 0 || !isNonEmptyFile(report)) {
				return errorResult(started, `KiCad could not check ${file} (exit code ${command.exitCode}): ${outputText(command) || "no output"}`);
			}
			const reason = check.notRun?.(command);
			if (reason) return errorResult(started, reason);
			try {
				const parsed = parse(readFileSync(report, "utf8"));
				const tool = `kicad-cli ${parsed.kicadVersion} ${subcommand.join(" ")}`.replace(/\s+/g, " ");
				return violationsResult({ ...started, tool }, relativeTo(options.relativeTo, file), {
					kicadVersion: parsed.kicadVersion,
					report: keptReport ?? "",
					violations: parsed.violations.filter(keep),
				});
			} catch (error) {
				return errorResult(started, `KiCad report ${report} could not be read: ${error instanceof Error ? error.message : String(error)}`);
			}
		};
		return keptReport ? run(keptReport) : withScratch((dir) => run(join(dir, "report.json")));
	}

	async function loadCheck(input: string, options: { signal?: AbortSignal } = {}): Promise<CheckResult> {
		const kind = extname(input);
		if (kind !== ".kicad_sch" && kind !== ".kicad_pcb") throw new Error(`loadCheck takes a .kicad_sch or .kicad_pcb file, got ${input}`);
		const isSchematic = kind === ".kicad_sch";
		const header: CheckHeader = {
			checkId: isSchematic ? "kicad.sch-loads" : "kicad.pcb-loads",
			title: isSchematic ? "Schematic loads in KiCad" : "Board loads in KiCad",
			tool: `kicad-cli ${isSchematic ? "sch erc" : "pcb export stats"}`,
			startedAt: new Date(),
		};
		const file = seen(input);
		if (!existsSync(file)) return errorResult(header, `file does not exist: ${file}`);
		return withScratch(async (dir) => {
			const out = join(dir, "load.json");
			const args = isSchematic ? ["sch", "erc", "--format", "json", "-o", out, file] : ["pcb", "export", "stats", "--format", "json", "-o", out, file];
			const command = await cliForCheck(header, args, options.signal);
			if (!("exitCode" in command)) return command;
			if (command.exitCode !== 0 || !isNonEmptyFile(out)) {
				return errorResult(header, `KiCad could not load ${file} (exit code ${command.exitCode}): ${outputText(command) || "no output"}`);
			}
			const counts = { error: 0, warning: 0, info: 0, excluded: 0 };
			return {
				checkId: header.checkId,
				title: header.title,
				tool: header.tool,
				status: "pass",
				summary: `KiCad loaded ${basename(file)}`,
				issues: [],
				counts,
				startedAt: header.startedAt.toISOString(),
				durationMs: Date.now() - header.startedAt.getTime(),
			};
		});
	}

	async function upgrade(input: string, options: { force?: boolean } = {}): Promise<void> {
		const file = existingInput(input, "file to upgrade");
		const force = options.force ? ["--force"] : [];
		const kind = extname(file);
		if (kind === ".kicad_sch") await mustSucceed(["sch", "upgrade", ...force, file], `upgrading ${file}`);
		else if (kind === ".kicad_pcb") await mustSucceed(["pcb", "upgrade", ...force, file], `upgrading ${file}`);
		else if (kind === ".kicad_sym") await mustSucceed(["sym", "upgrade", ...force, file], `upgrading ${file}`);
		else if (kind === ".pretty") await mustSucceed(["fp", "upgrade", ...force, file], `upgrading ${file}`);
		else if (kind === ".kicad_mod") await upgradeFootprintFile(file, force);
		else throw new Error(`upgrade: unsupported file type "${kind}" (expected .kicad_sch, .kicad_pcb, .kicad_sym, .kicad_mod or a .pretty directory): ${file}`);
	}

	/** `fp upgrade` only takes a library directory, so a single footprint is upgraded inside a scratch `.pretty`. */
	async function upgradeFootprintFile(file: string, force: string[]): Promise<void> {
		await withScratch(async (dir) => {
			const library = join(dir, "upgrade.pretty");
			mkdirSync(library);
			const copy = join(library, basename(file));
			cpSync(file, copy);
			await mustSucceed(["fp", "upgrade", ...force, library], `upgrading ${file}`);
			if (!isNonEmptyFile(copy)) throw new Error(`upgrading ${file}: KiCad left no footprint file behind`);
			cpSync(copy, file);
		});
	}

	async function boardStats(input: string): Promise<BoardStats> {
		const board = existingInput(input, "board");
		return withScratch(async (dir) => {
			const out = join(dir, "stats.json");
			await exportFile(["pcb", "export", "stats", "--format", "json", "-o", out, board], out);
			const raw: unknown = JSON.parse(readFileSync(out, "utf8"));
			const fields = (raw as { board?: Record<string, unknown> }).board;
			if (!fields) throw new Error(`board statistics for ${board} have no "board" section`);
			// Without a closed outline KiCad reports `has_outline: false` and null dimensions.
			const hasOutline = fields.has_outline !== false && fields.width !== null;
			const dimension = (field: string): number | null => (hasOutline ? parseMillimetres(fields[field], field) : null);
			return {
				hasOutline,
				widthMm: dimension("width"),
				heightMm: dimension("height"),
				areaMm2: dimension("area"),
				minTrackWidthMm: parseMinimum(fields.min_track_width, "min_track_width"),
				minClearanceMm: parseMinimum(fields.min_track_clearance, "min_track_clearance"),
				minDrillMm: parseMinimum(fields.min_drill_diameter, "min_drill_diameter"),
				thicknessMm: parseMillimetres(fields.board_thickness, "board_thickness"),
				raw,
			};
		});
	}

	const runner: KicadRunner = {
		version,

		run(args, run = {}) {
			for (const arg of args) if (isAbsolute(arg)) seen(arg);
			return cli(args, run);
		},

		loadCheck,

		erc(schematic, options = {}) {
			return reportCheck({
				header: { checkId: "kicad.erc", title: "Electrical rules check (ERC)" },
				subcommand: ["sch", "erc"],
				input: schematic,
				flags: [],
				options,
				parse: parseErcReport,
			});
		},

		drc(board, options = {}) {
			const flags = [...(options.parity ? ["--schematic-parity"] : []), ...(options.refillZones ? ["--refill-zones", "--save-board"] : [])];
			const keep = options.ignoreUnconnected ? (violation: ViolationDetail) => violation.list !== "unconnected_items" : undefined;
			return reportCheck({
				header: { checkId: "kicad.drc", title: "Design rules check (DRC)" },
				subcommand: ["pcb", "drc"],
				input: board,
				flags,
				options,
				parse: parseDrcReport,
				keep,
				notRun: options.parity ? parityNotRun : undefined,
			});
		},

		async refillZones(input) {
			const board = existingInput(input, "board");
			await withScratch(async (dir) => {
				const report = join(dir, "refill.json");
				await exportFile(["pcb", "drc", "--format", "json", "--refill-zones", "--save-board", "-o", report, board], report);
			});
		},

		upgrade,

		async netlist(input) {
			const schematic = existingInput(input, "schematic");
			return withScratch(async (dir) => {
				const out = join(dir, "netlist.xml");
				await exportFile(["sch", "export", "netlist", "--format", "kicadxml", "-o", out, schematic], out);
				return parseNetlistXml(readFileSync(out, "utf8"));
			});
		},

		async spiceNetlist(input, outFile) {
			const out = freshOutput(outFile);
			await exportFile(["sch", "export", "netlist", "--format", "spice", "-o", out, existingInput(input, "schematic")], out);
		},

		async bom(input, outFile, bomOptions = {}) {
			const out = freshOutput(outFile);
			const list = (flag: string, values?: string[]) => (values?.length ? [flag, values.join(",")] : []);
			const args = ["sch", "export", "bom", ...list("--fields", bomOptions.fields), ...list("--labels", bomOptions.labels), ...list("--group-by", bomOptions.groupBy), ...(bomOptions.excludeDnp ? ["--exclude-dnp"] : [])];
			await exportFile([...args, "-o", out, existingInput(input, "schematic")], out);
		},

		boardStats,

		async schematicSvg(input, outDir, svgOptions = {}) {
			const schematic = existingInput(input, "schematic");
			const dir = outputDir(outDir);
			const files = await exportFiles(["sch", "export", "svg", ...(svgOptions.excludeDrawingSheet ? ["--exclude-drawing-sheet"] : []), "-o", dir, schematic], dir, ".svg");
			const rootName = basename(schematic, ".kicad_sch");
			return files
				.map((file) => {
					const name = basename(file, ".svg");
					return { sheet: name === rootName ? "/" : name.startsWith(`${rootName}-`) ? name.slice(rootName.length + 1) : name, file };
				})
				.sort((a, b) => (a.sheet === "/" ? -1 : b.sheet === "/" ? 1 : a.sheet.localeCompare(b.sheet)));
		},

		async schematicPdf(input, outFile) {
			const out = freshOutput(outFile);
			await exportFile(["sch", "export", "pdf", "-o", out, existingInput(input, "schematic")], out);
			return out;
		},

		async boardSvg(input, outFile, svg) {
			const out = freshOutput(outFile);
			const flags = [
				...(svg.mirror ? ["--mirror"] : []),
				...(svg.fitToBoard ? ["--fit-page-to-board"] : []),
				...(svg.drawingSheet ? [] : ["--exclude-drawing-sheet"]),
				...(svg.blackAndWhite ? ["--black-and-white"] : []),
				...(svg.drillMarks === false ? NO_DRILL_MARKS : []),
			];
			await exportFile(["pcb", "export", "svg", "--mode-single", "--layers", layerList(svg.layers), ...flags, "-o", out, existingInput(input, "board")], out);
			return out;
		},

		async boardPdf(input, outFile, pdf) {
			const out = freshOutput(outFile);
			const flags = [...(pdf.mirror ? ["--mirror"] : []), ...(pdf.drawingSheet ? ["--include-border-title"] : []), ...(pdf.drillMarks === false ? NO_DRILL_MARKS : [])];
			await exportFile(["pcb", "export", "pdf", "--mode-single", "--layers", layerList(pdf.layers), ...flags, "-o", out, existingInput(input, "board")], out);
			return out;
		},

		async boardRender(input, outFile, render = {}) {
			const out = freshOutput(outFile);
			const flags = [
				"--side",
				render.side ?? "top",
				...(render.width ? ["--width", String(render.width)] : []),
				...(render.height ? ["--height", String(render.height)] : []),
				...(render.rotate ? ["--rotate", render.rotate] : []),
			];
			await exportFile(["pcb", "render", ...flags, "-o", out, existingInput(input, "board")], out);
			return out;
		},

		async boardGlb(input, outFile) {
			const out = freshOutput(outFile);
			await exportFile(["pcb", "export", "glb", "--force", "--subst-models", "-o", out, existingInput(input, "board")], out, true);
			return out;
		},

		async boardStep(input, outFile) {
			const out = freshOutput(outFile);
			const command = await exportFile(["pcb", "export", "step", "--force", "--subst-models", "-o", out, existingInput(input, "board")], out, true);
			return { file: out, warnings: warningLines(command) };
		},

		async symbolSvg(library, outDir, symbolOptions = {}) {
			const dir = outputDir(outDir);
			const flags = symbolOptions.symbol ? ["--symbol", symbolOptions.symbol] : [];
			return exportFiles(["sym", "export", "svg", ...flags, "-o", dir, existingInput(library, "symbol library")], dir, ".svg");
		},

		async footprintSvg(prettyDir, outDir, footprintOptions = {}) {
			const dir = outputDir(outDir);
			const flags = [
				...(footprintOptions.footprint ? ["--footprint", footprintOptions.footprint] : []),
				...(footprintOptions.layers?.length ? ["--layers", layerList(footprintOptions.layers)] : []),
			];
			return exportFiles(["fp", "export", "svg", ...flags, "-o", dir, existingInput(prettyDir, "footprint library")], dir, ".svg");
		},

		rasterize,

		release(project, revision, releaseOptions = {}) {
			return buildRelease(runner, project, revision, releaseOptions);
		},
	};
	return runner;
}

function layerList(layers: string[]): string {
	if (layers.length === 0) throw new Error("at least one layer is required");
	return layers.join(",");
}
