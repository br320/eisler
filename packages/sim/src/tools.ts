import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { defineEislerTool } from "@eisler/contracts";
import type { AnalysisDefinition, AnalysisRun, AnalysisSummary, AnyEislerTool, JsonValue, ToolContext, ToolImage, ToolPackage, ToolResult } from "@eisler/contracts";
import { runProcess } from "./process.js";
import type { RunComparison, Sim } from "./sim.js";
import type { ThermalModel } from "./thermal.js";

export interface SimToolOptions {
	/** Converts a chart SVG to the PNG a model is shown. Default: `rsvg-convert`, else ImageMagick. */
	rasterize?: (svgFile: string, pngFile: string) => Promise<void>;
}

const MAX_CHART_IMAGES = 4;
const DEFAULT_RERUN_TOLERANCE = 1e-9;

function findProgram(names: readonly string[]): string | undefined {
	for (const name of names) {
		for (const dir of (process.env.PATH ?? "").split(delimiter)) {
			if (dir && existsSync(join(dir, name))) return join(dir, name);
		}
	}
	return undefined;
}

/** Default rasteriser for chart SVGs. Throws when no converter is installed or the conversion fails. */
export async function rasterizeSvg(svgFile: string, pngFile: string): Promise<void> {
	const rsvg = findProgram(["rsvg-convert"]);
	const magick = findProgram(["magick", "convert"]);
	const program = rsvg ?? magick;
	if (!program) throw new Error("no SVG rasteriser found: install librsvg2-bin (rsvg-convert) or ImageMagick");
	await mkdir(dirname(pngFile), { recursive: true });
	const args = rsvg ? ["-o", pngFile, svgFile] : ["-density", "144", svgFile, pngFile];
	const result = await runProcess(program, args, { cwd: dirname(pngFile), env: process.env, timeoutMs: 60_000, maxOutputBytes: 65_536 });
	if (result.exitCode !== 0 || !existsSync(pngFile)) throw new Error(`${program} could not convert ${svgFile}: ${result.spawnError ?? result.output.trim()}`);
}

const number = (value: number | string | boolean): string => (typeof value === "number" ? String(Number(value.toPrecision(6))) : String(value));
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;

async function guarded(work: () => Promise<ToolResult>): Promise<ToolResult> {
	try {
		return await work();
	} catch (error) {
		return { text: error instanceof Error ? error.message : String(error), isError: true };
	}
}

/** `directory` is where the run's files are when that is not the analysis's run history (a verification re-run). */
function describeRun(run: AnalysisRun, directory?: string): string {
	const lines = [`Run ${run.runId}: ${run.status.toUpperCase()} (${run.command.join(" ")}${run.toolVersion ? `; ${run.toolVersion}` : ""})`];
	if (run.error) lines.push(`Error: ${run.error}`);
	if (run.outputs.length > 0) lines.push("Outputs:", ...run.outputs.map((output) => `  ${output.name} = ${number(output.value)}${output.unit ? ` ${output.unit}` : ""}${output.description ? ` — ${output.description}` : ""}`));
	if (run.assertions.length > 0) {
		lines.push("Assertions:", ...run.assertions.map((assertion) => `  ${assertion.pass ? "PASS" : "FAIL"} ${assertion.id}: ${assertion.description} (actual ${number(assertion.actual)}, limit ${assertion.limit})`));
	}
	const base = directory ?? `analysis/${run.analysisId}/runs/${run.runId}`;
	if (run.series.length > 0) lines.push("Series:", ...run.series.map((series) => `  ${series.id}: ${series.title} — ${base}/${series.data}${series.plot ? `, ${base}/${series.plot}` : ""}`));
	lines.push(`Files: ${base}/result.json, ${base}/inputs.json, ${base}/log.txt`);
	return lines.join("\n");
}

function describeSummary(summary: AnalysisSummary): string {
	const { definition, latest } = summary;
	if (summary.loadError !== undefined) return `${definition.id} — UNREADABLE: ${summary.loadError}; ${summary.runCount} run(s)`;
	const state = !latest ? "never run" : summary.stale ? `STALE (last run ${latest.runId}: ${latest.status})` : `${latest.status} (run ${latest.runId})`;
	return `${definition.id} [${definition.runtime}${definition.stageKey ? `, ${definition.stageKey}` : ""}] ${definition.title} — ${state}; ${summary.runCount} run(s)`;
}

function describeComparison(comparison: RunComparison, runA: string, runB: string): string {
	const lines = [`Comparing ${runA} (a) with ${runB} (b). Inputs ${comparison.inputsChanged ? "CHANGED" : "are the same"} between the two runs.`, "Outputs:"];
	for (const output of comparison.outputs) {
		const change = output.delta === undefined ? (output.a === output.b ? "same" : "differs") : output.delta === 0 ? "same" : `delta ${number(output.delta)}${output.relative === undefined ? "" : ` (${number(output.relative * 100)} %)`}`;
		lines.push(`  ${output.name}: a=${output.a === undefined ? "—" : number(output.a)} b=${output.b === undefined ? "—" : number(output.b)} ${change}`);
	}
	const mark = (pass: boolean | undefined): string => (pass === undefined ? "—" : pass ? "pass" : "FAIL");
	if (comparison.assertions.length > 0) lines.push("Assertions:", ...comparison.assertions.map((assertion) => `  ${assertion.id}: a=${mark(assertion.a)} b=${mark(assertion.b)}`));
	return lines.join("\n");
}

/** Outputs and assertions of two runs agree: numbers within the relative tolerance, everything else exactly. */
function mismatches(comparison: RunComparison, tolerance: number): string[] {
	const found: string[] = [];
	for (const output of comparison.outputs) {
		if (typeof output.a === "number" && typeof output.b === "number") {
			const scale = Math.max(Math.abs(output.a), Math.abs(output.b));
			if (Math.abs(output.b - output.a) > tolerance * scale) found.push(`output ${output.name}: recorded ${output.a}, re-run ${output.b}`);
		} else if (output.a !== output.b) found.push(`output ${output.name}: recorded ${String(output.a)}, re-run ${String(output.b)}`);
	}
	for (const assertion of comparison.assertions) {
		if (assertion.a !== assertion.b) found.push(`assertion ${assertion.id}: recorded ${String(assertion.a)}, re-run ${String(assertion.b)}`);
	}
	return found;
}

const ID_PARAMETER = { type: "string", description: "Analysis id (kebab-case), e.g. buck-inductor-ripple." } as const;
const SOURCE_SCHEMA = {
	description: "Where the value comes from: a short text, or a citation { document, page?, locator?, quote? }.",
	anyOf: [
		{ type: "string" },
		{
			type: "object",
			properties: { document: { type: "string" }, sha256: { type: "string" }, page: { type: "number" }, locator: { type: "string" }, quote: { type: "string" } },
			required: ["document"],
		},
	],
} as const;

const DEFINITION_SCHEMA = {
	type: "object",
	properties: {
		id: ID_PARAMETER,
		kind: { type: "string", enum: ["calculation", "spice", "thermal"] },
		title: { type: "string" },
		purpose: { type: "string", description: "The question the analysis answers and what would make it fail." },
		entry: { type: "string", description: "Entry file inside the analysis directory: calc.mjs, calc.py, circuit.cir or thermal.json." },
		runtime: { type: "string", enum: ["node", "python", "ngspice", "builtin-thermal"] },
		inputs: {
			type: "object",
			description: "Named inputs. Scripts read them from inputs.json as { name: { value, unit } }; ngspice gets every numeric one as a .param in params.inc.",
			additionalProperties: { type: "object", properties: { value: {}, unit: { type: "string" }, source: SOURCE_SCHEMA }, required: ["value"] },
		},
		dependsOn: { type: "array", items: { type: "string" }, description: "Project-relative files or directories the result depends on; a change makes the latest run stale." },
		supports: { type: "array", items: { type: "string" }, description: "Requirement / assumption ids this analysis supports." },
		stageKey: { type: "string", description: "Stage that owns the analysis. Default: the stage you are working on." },
		spice: {
			type: "object",
			description: "ngspice only.",
			properties: {
				plot: { type: "array", items: { type: "string" }, description: "Vectors to keep as series, e.g. v(out). Default: up to 8 node voltages." },
				limits: {
					type: "array",
					items: {
						type: "object",
						properties: { id: { type: "string" }, description: { type: "string" }, measure: { type: "string", description: "Name of a .meas result." }, min: { type: "number" }, max: { type: "number" } },
						required: ["id", "description", "measure"],
					},
				},
			},
		},
	},
	required: ["id", "kind", "title", "purpose", "entry", "runtime"],
} as const;

const THERMAL_MODEL_SCHEMA = {
	type: "object",
	properties: {
		ambientC: { type: "number" },
		limitMarginC: { type: "number", description: "Required margin below each part's Tj max, °C. Default 15." },
		parts: {
			type: "array",
			items: {
				type: "object",
				properties: {
					ref: { type: "string" },
					powerW: { type: "number" },
					thetaJaCPerW: { type: "number", description: "Datasheet junction-to-ambient resistance. Preferred." },
					thetaJcCPerW: { type: "number" },
					thetaCaCPerW: { type: "number" },
					tjMaxC: { type: "number" },
					copperAreaMm2: { type: "number", description: "Copper area tied to the part; used (as a flagged estimate) only when no θJA or θJC+θCA is given." },
					source: SOURCE_SCHEMA,
				},
				required: ["ref", "powerW", "tjMaxC"],
			},
		},
		board: { type: "object", properties: { areaMm2: { type: "number" }, copperLayers: { type: "number" }, note: { type: "string" } }, required: ["areaMm2", "copperLayers"] },
	},
	required: ["ambientC", "parts"],
} as const;

/** The agent-facing tools: analysis_define, analysis_run, analysis_list, analysis_get, analysis_compare, analysis_rerun, thermal_estimate. */
export function createToolPackage(sim: Sim, options: SimToolOptions = {}): ToolPackage {
	const rasterize = options.rasterize ?? rasterizeSvg;

	/** PNG copies of a run's charts for the model to look at; they live in the git-ignored render cache. */
	async function chartImages(context: ToolContext, run: AnalysisRun): Promise<{ images: ToolImage[]; note?: string }> {
		const images: ToolImage[] = [];
		for (const series of run.series.slice(0, MAX_CHART_IMAGES)) {
			if (!series.plot) continue;
			const svg = join(context.project.analysis, run.analysisId, "runs", run.runId, series.plot);
			const png = join(context.project.renders, "analysis", run.analysisId, run.runId, `${series.id}.png`);
			try {
				if (!existsSync(png)) await rasterize(svg, png);
				images.push({ path: png, mimeType: "image/png" });
			} catch (error) {
				return { images, note: `Chart image not attached: ${error instanceof Error ? error.message : String(error)}` };
			}
		}
		return { images };
	}

	async function runResult(context: ToolContext, id: string, force: boolean, prefix: string[] = []): Promise<ToolResult> {
		const before = (await sim.runs(context.project, id)).at(-1)?.runId;
		context.progress(`running analysis ${id}`);
		const run = await sim.run(context.project, id, { signal: context.signal, reuseIfCurrent: !force });
		const reused = run.runId === before;
		const charts = await chartImages(context, run);
		const text = [...prefix, reused ? "Inputs are unchanged since the latest run; returning it (pass force: true to run again)." : undefined, describeRun(run), charts.note].filter((line) => line !== undefined).join("\n");
		return {
			text,
			data: json(run),
			...(reused ? {} : { changed: [{ path: `analysis/${id}/runs/${run.runId}/result.json` }] }),
			...(charts.images.length > 0 ? { images: charts.images } : {}),
			...(run.status === "ok" ? {} : { isError: true }),
		};
	}

	const define = defineEislerTool<{ definition: AnalysisDefinition; files?: { path: string; content: string }[] }>({
		name: "analysis_define",
		description:
			"Creates or updates an analysis (calculation script, ngspice netlist or thermal model) in analysis/<id>/. Runtimes: node (`node <entry> inputs.json result-draft.json`; the script writes { outputs: [{name,value,unit?,description?}], assertions: [{id,description,pass,actual,limit}], series?: [{id,title,x:{label,unit?,scale?},y:{...},columns,rows}], sources? }), python (same protocol), ngspice (netlist with `.include params.inc`, its own analysis line and .meas statements; it is .included from a wrapper, so its first line must be a `* comment` or `.title ...`, never a plain title), builtin-thermal (thermal.json). Files you do not resend are kept. Every dependsOn path must exist. Redefining keeps old runs; they become stale. Does not run it: call analysis_run.",
		parameters: {
			type: "object",
			properties: {
				definition: DEFINITION_SCHEMA,
				files: { type: "array", description: "Files to write into the analysis directory (the entry file and helpers).", items: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } },
			},
			required: ["definition"],
		},
		effect: "write",
		execute: (args, context) =>
			guarded(async () => {
				// A model may omit the optional parts of a definition; sim.define validates the rest.
				const given: Partial<AnalysisDefinition> & Pick<AnalysisDefinition, "id" | "entry" | "runtime"> = args.definition;
				const definition = { ...args.definition, schema: 1 as const, inputs: given.inputs ?? {}, dependsOn: given.dependsOn ?? [], stageKey: given.stageKey ?? context.stageKey };
				const files = args.files ?? [];
				const { changed } = await sim.define(context.project, definition, files);
				const base = `analysis/${definition.id}`;
				return {
					text: changed ? `Analysis ${definition.id} written to ${base}/ (entry ${definition.entry}, runtime ${definition.runtime}). Run it with analysis_run.` : `Analysis ${definition.id} is unchanged.`,
					data: { id: definition.id, changed },
					...(changed ? { changed: [{ path: `${base}/definition.json` }, ...files.map((file) => ({ path: `${base}/${file.path}` }))] } : {}),
				};
			}),
	});

	const run = defineEislerTool<{ id: string; force?: boolean }>({
		name: "analysis_run",
		description:
			"Runs one analysis against the current design and stores the run in analysis/<id>/runs/<runId>/ (result.json, inputs.json, log.txt, a CSV and an SVG chart per series). Returns outputs, assertions and the charts. When nothing the analysis depends on has changed since its latest run, that run is returned instead; force: true runs again.",
		parameters: { type: "object", properties: { id: ID_PARAMETER, force: { type: "boolean", description: "Run even when the latest run is current. Default false." } }, required: ["id"] },
		effect: "write",
		execute: (args, context) => guarded(() => runResult(context, args.id, args.force === true)),
	});

	const list = defineEislerTool<Record<string, never>>({
		name: "analysis_list",
		description: "Lists the project's analyses with the status of each one's latest run and whether it is stale (its inputs changed since).",
		parameters: { type: "object", properties: {} },
		effect: "read",
		execute: (_args, context) =>
			guarded(async () => {
				const summaries = await sim.list(context.project);
				return { text: summaries.length === 0 ? "No analyses are defined." : summaries.map(describeSummary).join("\n"), data: json(summaries.map((summary) => ({ id: summary.definition.id, title: summary.definition.title, runtime: summary.definition.runtime, stageKey: summary.definition.stageKey ?? null, status: summary.latest?.status ?? null, latestRun: summary.latest?.runId ?? null, stale: summary.stale, runCount: summary.runCount, loadError: summary.loadError ?? null }))) };
			}),
	});

	const get = defineEislerTool<{ id: string }>({
		name: "analysis_get",
		description: "Shows one analysis: its definition (purpose, inputs with units and sources, dependencies), whether it is stale, and its latest run with outputs, assertions and charts.",
		parameters: { type: "object", properties: { id: ID_PARAMETER }, required: ["id"] },
		effect: "read",
		execute: (args, context) =>
			guarded(async () => {
				const summary = await sim.get(context.project, args.id);
				if (!summary) return { text: `No analysis "${args.id}". Use analysis_list to see what exists.`, isError: true };
				if (summary.loadError !== undefined) return { text: `Analysis "${args.id}" could not be loaded: ${summary.loadError}`, data: json(summary), isError: true };
				const { definition, latest } = summary;
				const inputs = Object.entries(definition.inputs).map(([name, input]) => `  ${name} = ${JSON.stringify(input.value)}${input.unit ? ` ${input.unit}` : ""}${input.source ? ` (source: ${typeof input.source === "string" ? input.source : `${input.source.document}${input.source.page === undefined ? "" : ` p.${input.source.page}`}`})` : " (no source given)"}`);
				const lines = [describeSummary(summary), `Purpose: ${definition.purpose}`, `Entry: analysis/${definition.id}/${definition.entry}`, ...(inputs.length > 0 ? ["Inputs:", ...inputs] : []), ...(definition.dependsOn.length > 0 ? [`Depends on: ${definition.dependsOn.join(", ")}`] : []), ...(definition.supports?.length ? [`Supports: ${definition.supports.join(", ")}`] : [])];
				if (!latest) return { text: lines.join("\n"), data: json(summary) };
				const charts = await chartImages(context, latest);
				return { text: [...lines, describeRun(latest), charts.note].filter((line) => line !== undefined).join("\n"), data: json(summary), ...(charts.images.length > 0 ? { images: charts.images } : {}) };
			}),
	});

	const compare = defineEislerTool<{ id: string; runA: string; runB: string }>({
		name: "analysis_compare",
		description: "Compares two runs of one analysis: each output in both runs with the difference, each assertion's result, and whether the inputs changed between them. Run ids come from analysis_get or analysis_run.",
		parameters: { type: "object", properties: { id: ID_PARAMETER, runA: { type: "string" }, runB: { type: "string" } }, required: ["id", "runA", "runB"] },
		effect: "read",
		execute: (args, context) =>
			guarded(async () => {
				const comparison = await sim.compare(context.project, args.id, args.runA, args.runB);
				return { text: describeComparison(comparison, args.runA, args.runB), data: json(comparison) };
			}),
	});

	const rerun = defineEislerTool<{ id: string; tolerance?: number }>({
		name: "analysis_rerun",
		description:
			"For reviewers: runs the analysis again from its stored script and inputs and reports whether the outputs and assertions match the recorded latest run. Changes nothing in the project: the re-run is written to a scratch directory under .eisler/ and never replaces the recorded run, so it does not alter what the stage checks see.",
		parameters: { type: "object", properties: { id: ID_PARAMETER, tolerance: { type: "number", description: "Relative tolerance for numeric outputs. Default 1e-9." } }, required: ["id"] },
		effect: "read",
		execute: (args, context) =>
			guarded(async () => {
				context.progress(`re-running analysis ${args.id}`);
				const { recorded, recordedWasStale, rerun: fresh, directory, comparison } = await sim.rerun(context.project, args.id, { signal: context.signal });
				const differences = mismatches(comparison, args.tolerance ?? DEFAULT_RERUN_TOLERANCE);
				if (recorded.status !== fresh.status) differences.unshift(`status: recorded ${recorded.status}, re-run ${fresh.status}`);
				const matches = differences.length === 0;
				const lines = [
					matches ? `MATCH: the re-run reproduces recorded run ${recorded.runId}.` : `MISMATCH: the re-run differs from recorded run ${recorded.runId}:`,
					...differences.map((difference) => `  ${difference}`),
					recordedWasStale ? "Note: the recorded run was STALE — the inputs or dependencies changed after it, so a difference may be the design changing, not the script." : undefined,
					`The re-run is not stored in the run history; ${recorded.runId} is still the latest run.`,
					describeRun(fresh, directory),
				];
				return { text: lines.filter((line) => line !== undefined).join("\n"), data: json({ matches, recordedRun: recorded.runId, rerun: fresh, rerunDirectory: directory, recordedWasStale, differences, comparison }), ...(matches ? {} : { isError: true }) };
			}),
	});

	const thermal = defineEislerTool<{ id: string; title: string; purpose?: string; model: ThermalModel; dependsOn?: string[]; supports?: string[]; force?: boolean }>({
		name: "thermal_estimate",
		description:
			"Defines and runs a lumped thermal estimate: per part Tj = ambient + P × θJA (or θJC + θCA; or, flagged as an estimate, a copper-area correlation), asserting each part keeps limitMarginC (default 15 °C) below its Tj max; optional whole-board mean rise. First-order only — the run's log.txt states every formula and its validity. Give each part a source for its θ and Tj max.",
		parameters: {
			type: "object",
			properties: {
				id: ID_PARAMETER,
				title: { type: "string" },
				purpose: { type: "string" },
				model: THERMAL_MODEL_SCHEMA,
				dependsOn: { type: "array", items: { type: "string" } },
				supports: { type: "array", items: { type: "string" } },
				force: { type: "boolean" },
			},
			required: ["id", "title", "model"],
		},
		effect: "write",
		execute: (args, context) =>
			guarded(async () => {
				const definition: AnalysisDefinition = {
					schema: 1,
					id: args.id,
					kind: "thermal",
					title: args.title,
					purpose: args.purpose ?? "Shows that every listed part stays the required margin below its maximum junction temperature at the stated ambient.",
					entry: "thermal.json",
					runtime: "builtin-thermal",
					inputs: {},
					dependsOn: args.dependsOn ?? [],
					...(args.supports ? { supports: args.supports } : {}),
					stageKey: context.stageKey,
				};
				const { changed } = await sim.define(context.project, definition, [{ path: "thermal.json", content: `${JSON.stringify(args.model, null, 2)}\n` }]);
				const result = await runResult(context, args.id, args.force === true, [changed ? `Thermal analysis ${args.id} defined.` : `Thermal analysis ${args.id} is unchanged.`]);
				const defined = changed ? [{ path: `analysis/${args.id}/definition.json` }, { path: `analysis/${args.id}/thermal.json` }] : [];
				const all = [...defined, ...(result.changed ?? [])];
				return { ...result, ...(all.length > 0 ? { changed: all } : {}) };
			}),
	});

	const tools: AnyEislerTool[] = [define, run, list, get, compare, rerun, thermal] as unknown as AnyEislerTool[];
	return { name: "sim", tools };
}
