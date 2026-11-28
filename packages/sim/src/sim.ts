import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import type {
	AnalysisAssertion,
	AnalysisDefinition,
	AnalysisQuantity,
	AnalysisRun,
	AnalysisSeries,
	AnalysisService,
	AnalysisSummary,
	DesignRevision,
	ProjectPaths,
	SourceRef,
	VersionStore,
} from "@eisler/contracts";
import { readJson, resolveInside, stableStringify, writeFileAtomic, writeJson } from "@eisler/store";
import { renderChart } from "./chart.js";
import { analysisFilePath, parseDefinition, parseDraft, recoverDefinition } from "./definition.js";
import type { DraftSeries } from "./definition.js";
import { runProcess } from "./process.js";
import type { ProcessResult } from "./process.js";
import { declaredMeasures, parseMeasures, parseRawFile, plainTitleLine, simulationFailure } from "./rawfile.js";
import type { RawFile } from "./rawfile.js";
import { stageInScope } from "./stages.js";
import { evaluateThermal } from "./thermal.js";
import type { ThermalModel } from "./thermal.js";

export interface SimOptions {
	/** Project repository, for the `DesignRevision` of each run. `init()` must already have been called on it. */
	versions: (project: ProjectPaths) => VersionStore;
	/** Default "ngspice". */
	ngspice?: string;
	/** Default `process.execPath`. */
	node?: string;
	/** Default "python3". */
	python?: string;
	/** Default 120 000. */
	timeoutMs?: number;
	now?: () => Date;
}

export interface RunComparison {
	outputs: { name: string; a?: number | string | boolean; b?: number | string | boolean; delta?: number; relative?: number }[];
	assertions: { id: string; a?: boolean; b?: boolean }[];
	inputsChanged: boolean;
}

export interface ToolVersions {
	ngspice?: string;
	node: string;
	python?: string;
}

/** A verification re-run next to the recorded run it was checked against. */
export interface RerunResult {
	/** The analysis's latest stored run. It stays the latest: the re-run is not part of the run history. */
	recorded: AnalysisRun;
	/** True when the inputs or dependencies changed after the recorded run, so a difference may be the design. */
	recordedWasStale: boolean;
	rerun: AnalysisRun;
	/** Project-relative directory holding the re-run's files (git-ignored state, replaced by the next re-run). */
	directory: string;
	/** `a` is the recorded run, `b` the re-run. */
	comparison: RunComparison;
}

export interface Sim extends AnalysisService {
	define(project: ProjectPaths, definition: AnalysisDefinition, files: { path: string; content: string }[]): Promise<{ changed: boolean }>;
	get(project: ProjectPaths, analysisId: string): Promise<AnalysisSummary | undefined>;
	run(project: ProjectPaths, analysisId: string, options?: { signal?: AbortSignal; reuseIfCurrent?: boolean }): Promise<AnalysisRun>;
	runAll(project: ProjectPaths, options?: { stageKey?: string; onlyStale?: boolean }): Promise<AnalysisRun[]>;
	compare(project: ProjectPaths, analysisId: string, runA: string, runB: string): Promise<RunComparison>;
	/**
	 * Runs the analysis again and compares it with the latest stored run, without touching `analysis/`: the re-run is
	 * written under the project's git-ignored state directory, so it never becomes the latest run a gate sees.
	 */
	rerun(project: ProjectPaths, analysisId: string, options?: { signal?: AbortSignal }): Promise<RerunResult>;
	toolVersions(): Promise<ToolVersions>;
}

export const BUILTIN_THERMAL_VERSION = "eisler builtin-thermal 1";
const MAX_LOG_BYTES = 1024 * 1024;
const MAX_DRAFT_BYTES = 32 * 1024 * 1024;
const MAX_RAW_BYTES = 64 * 1024 * 1024;
const MAX_DEFAULT_VECTORS = 8;
const ERROR_LOG_TAIL_LINES = 25;
const VERSION_TIMEOUT_MS = 15_000;
/** ngspice compatibility mode written to the scratch `.spiceinit` (LTspice + PSpice syntax, as KiCad's simulator uses). */
const NGSPICE_BEHAVIOUR = "ltpsa";
const RAW_UNITS: { readonly [type: string]: string } = { voltage: "V", current: "A", time: "s", frequency: "Hz", decibel: "dB" };

type Runtime = AnalysisDefinition["runtime"];

/** What a runtime produced, before it is written to the run directory. */
interface Outcome {
	readonly command: readonly string[];
	readonly outputs: readonly AnalysisQuantity[];
	readonly assertions: readonly AnalysisAssertion[];
	readonly series: readonly DraftSeries[];
	readonly sources: readonly SourceRef[];
	readonly log: string;
	/** Set when the analysis could not be evaluated; the run is then stored with `status: "error"`. */
	readonly error?: string;
	/** Scratch files copied into the run directory for audit (`raw.txt`, `params.inc`, `wrapper.cir`). */
	readonly keep: readonly string[];
}

interface RunContext {
	readonly project: ProjectPaths;
	readonly definition: AnalysisDefinition;
	readonly scratch: string;
	readonly inputs: { readonly [name: string]: { readonly value: unknown; readonly unit?: string } };
	readonly signal?: AbortSignal;
}

class Aborted extends Error {}

const analysisDir = (project: ProjectPaths, id: string): string => join(project.analysis, id);
const tail = (text: string, lines: number): string => text.trimEnd().split("\n").slice(-lines).join("\n");
const isoSeconds = (date: Date): string => `${date.toISOString().slice(0, 19)}Z`;
const stamp = (time: number): string => isoSeconds(new Date(time)).replace(/[-:]/g, "");
const stampTime = (value: string): number => Date.parse(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 11)}:${value.slice(11, 13)}:${value.slice(13, 15)}Z`);
const csvCell = (value: string): string => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException | null)?.code === "ENOENT";

/** Leftover of an interrupted atomic write (`.<name>.<random>.tmp`); never part of an analysis. */
const isTempFile = (name: string): boolean => /^\..*\.tmp$/.test(name);

/** Regular files below `dir/sub` (symlinks are not followed or listed), as POSIX paths relative to `dir`. */
async function filesBelow(dir: string, sub: string): Promise<string[]> {
	const files: string[] = [];
	for (const entry of await readdir(join(dir, sub), { withFileTypes: true })) {
		const path = `${sub}/${entry.name}`;
		if (isTempFile(entry.name)) continue;
		if (entry.isDirectory()) files.push(...(await filesBelow(dir, path)));
		else if (entry.isFile()) files.push(path);
	}
	return files;
}

async function readText(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if (isMissing(error)) return undefined;
		throw error;
	}
}

async function directoryNames(path: string): Promise<string[]> {
	try {
		return (await readdir(path, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
	} catch (error) {
		if (isMissing(error)) return [];
		throw error;
	}
}

/** Files that make up an analysis (everything except the run history), relative to its directory, sorted. */
async function analysisFiles(dir: string): Promise<string[]> {
	const files: string[] = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (entry.name === "runs" || isTempFile(entry.name)) continue;
		if (entry.isDirectory()) files.push(...(await filesBelow(dir, entry.name)));
		else if (entry.isFile()) files.push(entry.name);
	}
	return files.sort();
}

function describeFailure(runtime: Runtime, program: string, result: ProcessResult, timeoutMs: number): string | undefined {
	if (result.missing) return `runtime "${runtime}" is not available: cannot start "${program}" (not found). Install it or configure its path.`;
	if (result.spawnError) return `could not start "${program}": ${result.spawnError}`;
	if (result.timedOut) return `"${program}" was stopped after the ${timeoutMs} ms time limit`;
	if (result.exitCode !== 0) return `"${program}" exited with code ${result.exitCode}`;
	return undefined;
}

/** `dependsOn` entries that name nothing in the project. Such a path cannot bind a result to the design. */
function missingDependencies(project: ProjectPaths, definition: AnalysisDefinition): string[] {
	return definition.dependsOn.filter((dependency) => !existsSync(resolveInside(project.root, dependency)));
}

const titleLineError = (entry: string, line: string): string =>
	`${entry} starts with the plain line "${line.slice(0, 60)}". Eisler .includes the netlist from a wrapper, so ngspice would read that line as a component, not as a title. Start the file with a "* comment" or ".title ..." line.`;

function compareRuns(a: AnalysisRun, b: AnalysisRun): RunComparison {
	const names = [...new Set([...a.outputs, ...b.outputs].map((output) => output.name))];
	const assertionIds = [...new Set([...a.assertions, ...b.assertions].map((assertion) => assertion.id))];
	return {
		outputs: names.map((name) => compareValues(a.outputs.find((output) => output.name === name), b.outputs.find((output) => output.name === name), name)),
		assertions: assertionIds.map((assertionId) => {
			const passA = a.assertions.find((assertion) => assertion.id === assertionId)?.pass;
			const passB = b.assertions.find((assertion) => assertion.id === assertionId)?.pass;
			return { id: assertionId, ...(passA === undefined ? {} : { a: passA }), ...(passB === undefined ? {} : { b: passB }) };
		}),
		inputsChanged: a.revision.inputsHash !== b.revision.inputsHash,
	};
}

function objectSources(candidates: readonly (SourceRef | string | undefined)[]): SourceRef[] {
	const unique = new Map<string, SourceRef>();
	for (const candidate of candidates) {
		if (candidate !== undefined && typeof candidate !== "string") unique.set(stableStringify(candidate), candidate);
	}
	return [...unique.values()];
}

function compareValues(a: AnalysisQuantity | undefined, b: AnalysisQuantity | undefined, name: string): RunComparison["outputs"][number] {
	const row: RunComparison["outputs"][number] = { name };
	if (a) row.a = a.value;
	if (b) row.b = b.value;
	if (typeof a?.value === "number" && typeof b?.value === "number") {
		row.delta = b.value - a.value;
		if (a.value !== 0) row.relative = row.delta / Math.abs(a.value);
	}
	return row;
}

/** Splits the vectors of a raw file into one series per quantity type, so one chart never mixes units on an axis. */
function rawSeries(raw: RawFile, requested: boolean): DraftSeries[] {
	const scale = raw.variables[0];
	if (!scale || raw.values.length === 0) return [];
	const columns = raw.variables.map((variable, index) => ({ ...variable, index })).slice(1);
	const chosen = requested ? columns : columns.filter((column) => column.type === "voltage").slice(0, MAX_DEFAULT_VECTORS);
	const xs = raw.values.map((row) => row[0] ?? Number.NaN);
	const positive = xs.filter((value) => value > 0);
	const logX = scale.type === "frequency" && positive.length === xs.length && Math.max(...xs) / Math.min(...xs) >= 100;
	const xUnit = RAW_UNITS[scale.type];
	const x = { label: scale.type === "time" ? "Time" : scale.type === "frequency" ? "Frequency" : scale.name, ...(xUnit ? { unit: xUnit } : {}), ...(logX ? { scale: "log" as const } : {}) };
	const series: DraftSeries[] = [];
	for (const type of [...new Set(chosen.map((column) => column.type))]) {
		const members = chosen.filter((column) => column.type === type);
		const unit = RAW_UNITS[type];
		const rows = raw.values.map((row) => [row[0] ?? Number.NaN, ...members.map((member) => row[member.index] ?? Number.NaN)]).filter((row) => row.every(Number.isFinite));
		series.push({
			id: type.replace(/[^A-Za-z0-9_.-]+/g, "-") || "vectors",
			title: `${raw.plot || "Simulation"} — ${type}`,
			x,
			y: { label: type.charAt(0).toUpperCase() + type.slice(1), ...(unit ? { unit } : {}) },
			columns: [scale.name, ...members.map((member) => member.name)],
			rows,
		});
	}
	return series;
}

function limitAssertions(definition: AnalysisDefinition, measures: ReadonlyMap<string, number>): AnalysisAssertion[] {
	return (definition.spice?.limits ?? []).map((limit) => {
		const actual = measures.get(limit.measure.toLowerCase());
		const bounds = [limit.min === undefined ? undefined : `>= ${limit.min}`, limit.max === undefined ? undefined : `<= ${limit.max}`].filter(Boolean).join(" and ");
		const pass = actual !== undefined && (limit.min === undefined || actual >= limit.min) && (limit.max === undefined || actual <= limit.max);
		return { id: limit.id, description: limit.description, pass, actual: actual ?? "not measured", limit: `${limit.measure} ${bounds}` };
	});
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Enough of the `AnalysisRun` shape for a summary and the `sim.analyses` check to use the stored value safely. */
function isStoredRun(value: unknown): value is AnalysisRun {
	if (typeof value !== "object" || value === null) return false;
	const run = value as { [key: string]: unknown };
	const revision = run.revision as { inputsHash?: unknown } | null | undefined;
	return (
		typeof run.runId === "string" &&
		(run.status === "ok" || run.status === "failed" || run.status === "error") &&
		typeof revision === "object" &&
		revision !== null &&
		typeof revision.inputsHash === "string" &&
		Array.isArray(run.outputs) &&
		Array.isArray(run.assertions) &&
		Array.isArray(run.series)
	);
}

export function createSim(options: SimOptions): Sim {
	const timeoutMs = options.timeoutMs ?? 120_000;
	const programs: { readonly [runtime in Exclude<Runtime, "builtin-thermal">]: string } = {
		node: options.node ?? process.execPath,
		python: options.python ?? "python3",
		ngspice: options.ngspice ?? "ngspice",
	};
	let versions: Promise<ToolVersions> | undefined;

	async function probe(program: string, pattern: RegExp): Promise<string | undefined> {
		const result = await runProcess(program, ["--version"], { cwd: process.cwd(), env: process.env, timeoutMs: VERSION_TIMEOUT_MS, maxOutputBytes: 65_536 });
		return result.exitCode === 0 ? (pattern.exec(result.output)?.[0] ?? result.output.trim().split("\n")[0]) : undefined;
	}

	function toolVersions(): Promise<ToolVersions> {
		versions ??= (async () => {
			const [ngspice, python, node] = await Promise.all([
				probe(programs.ngspice, /ngspice-\S+/),
				probe(programs.python, /Python \S+/),
				options.node === undefined ? Promise.resolve(`node ${process.version}`) : probe(programs.node, /v\d\S*/).then((found) => (found ? `node ${found}` : undefined)),
			]);
			return { node: node ?? `unavailable (${programs.node})`, ...(ngspice ? { ngspice } : {}), ...(python ? { python } : {}) };
		})();
		return versions;
	}

	async function toolVersionOf(runtime: Runtime): Promise<string | undefined> {
		if (runtime === "builtin-thermal") return BUILTIN_THERMAL_VERSION;
		return (await toolVersions())[runtime];
	}

	async function readDefinition(project: ProjectPaths, id: string): Promise<AnalysisDefinition | undefined> {
		const file = join(analysisDir(project, id), "definition.json");
		const stored = await readJson<unknown>(file);
		if (stored === undefined) return undefined;
		try {
			return parseDefinition(stored);
		} catch (error) {
			throw new Error(`${file} is not a valid analysis definition: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	async function requireDefinition(project: ProjectPaths, id: string): Promise<AnalysisDefinition> {
		const definition = await readDefinition(project, id);
		if (!definition) throw new Error(`no analysis "${id}" in ${project.analysis} (define it with analysis_define first)`);
		return definition;
	}

	/** The run's inputs: the definition, the entry and helper files, and every file named in `dependsOn`. */
	async function currentRevision(project: ProjectPaths, definition: AnalysisDefinition): Promise<DesignRevision> {
		const own = (await analysisFiles(analysisDir(project, definition.id))).map((file) => `analysis/${definition.id}/${file}`);
		return options.versions(project).revision([...own, ...definition.dependsOn]);
	}

	async function runs(project: ProjectPaths, id: string): Promise<AnalysisRun[]> {
		const base = join(analysisDir(project, id), "runs");
		const found: AnalysisRun[] = [];
		for (const runId of await directoryNames(base)) {
			// A directory without result.json is a run that crashed before it finished; it is not a result.
			const run = await readJson<AnalysisRun>(join(base, runId, "result.json"));
			if (run) found.push(run);
		}
		return found;
	}

	/** Project-relative name of a stored file, for messages that must tell the reader which file to repair. */
	const projectFile = (project: ProjectPaths, file: string): string => relative(project.root, file).split(sep).join("/");

	/** The newest finished run for a summary. Unlike `runs`, an unreadable `result.json` is reported, not thrown. */
	async function newestRun(project: ProjectPaths, id: string): Promise<{ latest?: AnalysisRun; error?: string; runCount: number }> {
		const base = join(analysisDir(project, id), "runs");
		const finished = (await directoryNames(base)).filter((runId) => existsSync(join(base, runId, "result.json")));
		const newest = finished.at(-1);
		if (newest === undefined) return { runCount: 0 };
		const file = join(base, newest, "result.json");
		try {
			const stored = await readJson<unknown>(file);
			if (!isStoredRun(stored)) throw new Error("it is not an analysis run (runId, status, revision.inputsHash, outputs, assertions and series are required)");
			return { latest: stored, runCount: finished.length };
		} catch (error) {
			return { error: `${projectFile(project, file)} cannot be read: ${reason(error)}`, runCount: finished.length };
		}
	}

	/**
	 * One analysis directory as a summary, or undefined when it has no `definition.json`. A definition or newest
	 * result that cannot be read gives a summary with `loadError` (and `stale: true`) instead of an exception, so one
	 * damaged analysis does not hide the others.
	 */
	async function get(project: ProjectPaths, id: string): Promise<AnalysisSummary | undefined> {
		const file = join(analysisDir(project, id), "definition.json");
		let stored: unknown;
		let definition: AnalysisDefinition | undefined;
		let definitionError: string | undefined;
		try {
			stored = await readJson<unknown>(file);
			if (stored === undefined) return undefined;
			definition = parseDefinition(stored);
		} catch (error) {
			definitionError = `${projectFile(project, file)} ${stored === undefined ? "cannot be read" : "is not a valid analysis definition"}: ${reason(error)}`;
		}
		const newest = await newestRun(project, id);
		const latest = newest.latest === undefined ? {} : { latest: newest.latest };
		if (definition === undefined) return { definition: recoverDefinition(id, stored), loadError: definitionError ?? "unreadable", ...latest, stale: true, runCount: newest.runCount };
		if (newest.error !== undefined) return { definition, loadError: newest.error, stale: true, runCount: newest.runCount };
		const stale = newest.latest !== undefined && newest.latest.revision.inputsHash !== (await currentRevision(project, definition)).inputsHash;
		return { definition, ...latest, stale, runCount: newest.runCount };
	}

	async function list(project: ProjectPaths): Promise<AnalysisSummary[]> {
		const summaries: AnalysisSummary[] = [];
		for (const id of await directoryNames(project.analysis)) {
			const summary = await get(project, id);
			if (summary) summaries.push(summary);
		}
		return summaries;
	}

	async function define(project: ProjectPaths, input: AnalysisDefinition, files: { path: string; content: string }[]): Promise<{ changed: boolean }> {
		const definition = parseDefinition(input);
		const dir = analysisDir(project, definition.id);
		const absent = missingDependencies(project, definition);
		if (absent.length > 0) {
			throw new Error(`analysis "${definition.id}": dependsOn names ${absent.map((path) => `"${path}"`).join(", ")}, which ${absent.length === 1 ? "does" : "do"} not exist in the project. A result can only be bound to files that exist: correct the path, or create the file first.`);
		}
		const writes = files.map((file, index) => {
			const path = analysisFilePath(file.path, `files[${index}].path`);
			if (typeof file.content !== "string") throw new Error(`files[${index}].content must be a string`);
			return { path, absolute: resolveInside(dir, path), content: file.content };
		});
		const entryGiven = writes.some((file) => file.path === definition.entry);
		if (!entryGiven && (await readText(resolveInside(dir, definition.entry))) === undefined) {
			throw new Error(`analysis "${definition.id}": entry file "${definition.entry}" is neither in files nor already in ${dir}`);
		}
		if (definition.runtime === "ngspice") {
			const netlist = writes.find((file) => file.path === definition.entry)?.content ?? (await readText(resolveInside(dir, definition.entry))) ?? "";
			const title = plainTitleLine(netlist);
			if (title !== undefined) throw new Error(`analysis "${definition.id}": ${titleLineError(definition.entry, title)}`);
		}
		let changed = false;
		for (const file of writes) {
			if ((await readText(file.absolute)) === file.content) continue;
			await writeFileAtomic(file.absolute, file.content);
			changed = true;
		}
		// The definition goes last: until it is written, a half-applied define still shows the previous definition.
		const definitionFile = join(dir, "definition.json");
		const existing = await readJson<unknown>(definitionFile);
		if (existing === undefined || stableStringify(existing) !== stableStringify(definition)) {
			await writeJson(definitionFile, definition);
			changed = true;
		}
		return { changed };
	}

	/** Creates `<base>/<runId>/`. The time part is always later than every existing run's in `base`, so run ids sort by age. */
	async function allocateRun(base: string, inputsHash: string, startedAt: Date): Promise<{ runId: string; runDir: string }> {
		await mkdir(base, { recursive: true });
		const newest = (await directoryNames(base)).at(-1)?.slice(0, 16);
		let time = Math.floor(startedAt.getTime() / 1000) * 1000;
		if (newest !== undefined && /^\d{8}T\d{6}Z$/.test(newest) && stamp(time) <= newest) time = stampTime(newest) + 1000;
		for (let attempt = 0; attempt < 1000; attempt += 1, time += 1000) {
			const runId = `${stamp(time)}-${inputsHash.slice(0, 8)}`;
			try {
				await mkdir(join(base, runId));
				return { runId, runDir: join(base, runId) };
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			}
		}
		throw new Error(`could not allocate a run directory in ${base}`);
	}

	function environment(context: RunContext, home: string | undefined): NodeJS.ProcessEnv {
		return {
			PATH: process.env.PATH ?? "",
			HOME: home ?? process.env.HOME ?? context.scratch,
			TZ: "UTC",
			LC_ALL: "C",
			LANG: "C",
			PYTHONHASHSEED: "0",
			PYTHONDONTWRITEBYTECODE: "1",
			MPLBACKEND: "Agg",
			EISLER_PROJECT_ROOT: resolve(context.project.root),
			EISLER_ANALYSIS_ID: context.definition.id,
		};
	}

	async function execute(context: RunContext, runtime: Exclude<Runtime, "builtin-thermal">, args: readonly string[], home?: string): Promise<{ result: ProcessResult; failure?: string }> {
		const program = programs[runtime];
		const result = await runProcess(program, args, { cwd: context.scratch, env: environment(context, home), timeoutMs, maxOutputBytes: MAX_LOG_BYTES, ...(context.signal ? { signal: context.signal } : {}) });
		if (result.aborted) throw new Aborted(`analysis "${context.definition.id}" was aborted`);
		const failure = describeFailure(runtime, program, result, timeoutMs);
		return { result, ...(failure === undefined ? {} : { failure }) };
	}

	async function runScript(context: RunContext, runtime: "node" | "python"): Promise<Outcome> {
		const args = [context.definition.entry, "inputs.json", "result-draft.json"];
		const base = { command: [programs[runtime], ...args], outputs: [], assertions: [], series: [], sources: [], keep: [] };
		const { result, failure } = await execute(context, runtime, args);
		const log =
			result.output +
			(result.outputTruncated ? `\n[eisler] output truncated at ${MAX_LOG_BYTES} bytes\n` : "") +
			(result.leftProcesses ? "\n[eisler] the script exited but left a process running that still held its output; that process was killed\n" : "");
		if (failure) return { ...base, log, error: failure };
		const draftFile = join(context.scratch, "result-draft.json");
		const size = await stat(draftFile).then((info) => info.size, () => undefined);
		if (size === undefined) return { ...base, log, error: `the script exited normally but did not write its result draft (argument 2, "result-draft.json")` };
		if (size > MAX_DRAFT_BYTES) return { ...base, log, error: `the result draft is ${size} bytes; the limit is ${MAX_DRAFT_BYTES}` };
		try {
			const draft = parseDraft(JSON.parse(await readFile(draftFile, "utf8")) as unknown);
			return { ...base, ...draft, log };
		} catch (error) {
			return { ...base, log, error: `invalid result draft: ${error instanceof Error ? error.message : String(error)}` };
		}
	}

	async function runNgspice(context: RunContext): Promise<Outcome> {
		const { definition, scratch } = context;
		const notes: string[] = [];
		const params: string[] = ["* generated by Eisler from definition.inputs"];
		for (const [name, input] of Object.entries(context.inputs)) {
			if (typeof input.value === "number" && Number.isFinite(input.value) && /^[A-Za-z_]\w*$/.test(name)) params.push(`.param ${name}=${input.value}`);
			else notes.push(`[eisler] input "${name}" is not a number with an identifier name; it was not written to params.inc`);
		}
		const vectors = definition.spice?.plot ?? [];
		const wrapper = [`* Eisler wrapper for analysis ${definition.id}`, `.include ${definition.entry}`, ".control", "set filetype=ascii", "run", `write raw.txt${vectors.map((vector) => ` ${vector}`).join("")}`, "quit", ".endc", ".end"];
		await writeFileAtomic(join(scratch, "params.inc"), `${params.join("\n")}\n`);
		await writeFileAtomic(join(scratch, "wrapper.cir"), `${wrapper.join("\n")}\n`);
		// A fixed init file instead of the user's ~/.spiceinit, so the same netlist behaves the same on every machine.
		if ((await readText(join(scratch, ".spiceinit"))) === undefined) await writeFileAtomic(join(scratch, ".spiceinit"), `set ngbehavior=${NGSPICE_BEHAVIOUR}\n`);
		await rm(join(scratch, "raw.txt"), { force: true });
		await rm(join(scratch, "log.txt"), { force: true });

		const args = ["-b", "-o", "log.txt", "wrapper.cir"];
		const base = { command: [programs.ngspice, ...args], outputs: [], assertions: [], series: [], sources: [], keep: ["params.inc", "wrapper.cir"] };
		const title = plainTitleLine((await readText(join(scratch, definition.entry))) ?? "");
		if (title !== undefined) return { ...base, log: notes.join("\n"), error: titleLineError(definition.entry, title) };
		const { result, failure } = await execute(context, "ngspice", args, scratch);
		const log = [(await readText(join(scratch, "log.txt"))) ?? "", result.output, ...notes].filter((part) => part.trim() !== "").join("\n");
		if (failure) return { ...base, log, error: failure };

		const netlists = await Promise.all((await analysisFiles(scratch)).map(async (file) => ((await stat(join(scratch, file))).size < 1024 * 1024 ? ((await readText(join(scratch, file))) ?? "") : "")));
		const declared = declaredMeasures(netlists.join("\n"));
		const measures = parseMeasures(log, declared);
		const outputs: AnalysisQuantity[] = [...measures].map(([name, value]) => ({ name, value, description: ".meas result" }));
		const missing = declared.filter((name) => !measures.has(name));
		const measured = { ...base, outputs, assertions: limitAssertions(definition, measures) };
		const rawSize = await stat(join(scratch, "raw.txt")).then((info) => info.size, () => undefined);
		if (rawSize === undefined) return { ...measured, log, error: "ngspice wrote no raw file: the simulation did not run to completion or a vector in spice.plot does not exist (see the log)" };
		if (rawSize > MAX_RAW_BYTES) return { ...measured, log, error: `the raw file is ${rawSize} bytes; the limit is ${MAX_RAW_BYTES}. Name fewer vectors in spice.plot or simulate fewer points.` };
		// ngspice exits 0 and writes a raw file for the failures below, so neither is proof that the circuit was simulated.
		const kept = { ...measured, keep: [...base.keep, "raw.txt"] };
		const failed = simulationFailure(log);
		if (failed !== undefined) return { ...kept, log, error: failed };
		try {
			const raw = parseRawFile(await readFile(join(scratch, "raw.txt"), "utf8"));
			if (raw.plot.trim().toLowerCase() === "constants") {
				return { ...kept, log, error: `ngspice ran no analysis: ${definition.entry} (with the files it includes) has no analysis line such as .tran, .ac, .dc or .op` };
			}
			if (missing.length > 0) {
				return { ...kept, log, error: `.meas without a result: ${missing.join(", ")}. ngspice could not evaluate ${missing.length === 1 ? "it" : "them"} (see "Error: measure" / "failed!" in the log); a declared measurement that is not produced is not a result.` };
			}
			return { ...kept, series: rawSeries(raw, vectors.length > 0), log };
		} catch (error) {
			return { ...measured, log, error: `could not read the raw file: ${error instanceof Error ? error.message : String(error)}` };
		}
	}

	async function runThermal(context: RunContext): Promise<Outcome> {
		const entry = context.definition.entry;
		const base = { command: ["builtin-thermal", entry], outputs: [], assertions: [], series: [], sources: [], keep: [] };
		try {
			const model = JSON.parse(await readFile(join(context.scratch, entry), "utf8")) as ThermalModel;
			const result = evaluateThermal(model);
			const outputs: AnalysisQuantity[] = [{ name: "total_power", value: result.totalPowerW, unit: "W", description: "Sum of the dissipation of every part in the model" }];
			if (result.boardRiseC !== undefined) outputs.push({ name: "board_rise", value: result.boardRiseC, unit: "°C", description: "Mean rise of the whole board above ambient (indicator, not added to Tj)" });
			const assertions: AnalysisAssertion[] = [];
			for (const part of result.parts) {
				const how = part.estimate ? "ESTIMATE from the copper-area correlation" : part.method === "theta-ja" ? "from θJA" : "from θJC + θCA";
				outputs.push(
					{ name: `${part.ref}.tj`, value: part.tjC, unit: "°C", description: `Junction temperature, ${how}` },
					{ name: `${part.ref}.rise`, value: part.riseC, unit: "°C", description: "Junction rise above ambient" },
					{ name: `${part.ref}.margin`, value: part.marginC, unit: "°C", description: "Tj max − Tj" },
					{ name: `${part.ref}.theta`, value: part.thetaCPerW, unit: "°C/W", description: "Junction-to-ambient resistance used" },
					{ name: `${part.ref}.estimate`, value: part.estimate, description: "True when θ is the copper-area estimate, not a datasheet figure" },
				);
				assertions.push({
					id: `${part.ref.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-tj-margin`,
					description: `${part.ref}: junction temperature stays at least ${result.limitMarginC} °C below Tj max${part.estimate ? " (estimate)" : ""}`,
					pass: part.pass,
					actual: Number(part.marginC.toFixed(3)),
					limit: `margin >= ${result.limitMarginC} °C`,
				});
			}
			const log = ["Thermal estimate — method, sources and validity:", ...result.notes.map((note) => `- ${note}`)].join("\n");
			return { ...base, outputs, assertions, sources: objectSources(model.parts.map((part) => part.source)), log: `${log}\n` };
		} catch (error) {
			return { ...base, log: "", error: `${entry}: ${error instanceof Error ? error.message : String(error)}` };
		}
	}

	async function evaluate(context: RunContext): Promise<Outcome> {
		const { definition } = context;
		const absent = missingDependencies(context.project, definition);
		if (absent.length > 0) {
			// Nothing is run: a result that cannot be bound to the files it claims to depend on would never go stale.
			const error = `dependsOn names ${absent.map((path) => `"${path}"`).join(", ")}, which ${absent.length === 1 ? "does" : "do"} not exist in the project, so the result could not be bound to the design. Correct dependsOn with analysis_define or restore the file.`;
			return { command: [], outputs: [], assertions: [], series: [], sources: [], log: "", keep: [], error };
		}
		if (definition.runtime === "ngspice") return runNgspice(context);
		if (definition.runtime === "builtin-thermal") return runThermal(context);
		return runScript(context, definition.runtime);
	}

	async function writeSeries(runDir: string, series: DraftSeries): Promise<AnalysisSeries> {
		const csv = [series.columns.map(csvCell).join(","), ...series.rows.map((row) => row.join(","))].join("\n");
		await writeFileAtomic(join(runDir, `${series.id}.csv`), `${csv}\n`);
		const lines = series.columns.slice(1).map((name, index) => ({ name, points: series.rows.map((row): [number, number] => [row[0] ?? Number.NaN, row[index + 1] ?? Number.NaN]) }));
		await writeFileAtomic(join(runDir, `${series.id}.svg`), renderChart({ title: series.title, x: series.x, y: series.y, lines }));
		return { id: series.id, title: series.title, x: series.x, y: series.y, data: `${series.id}.csv`, plot: `${series.id}.svg` };
	}

	async function run(project: ProjectPaths, id: string, runOptions: { signal?: AbortSignal; reuseIfCurrent?: boolean } = {}): Promise<AnalysisRun> {
		const definition = await requireDefinition(project, id);
		const revision = await currentRevision(project, definition);
		if (runOptions.reuseIfCurrent) {
			// An `error` run is never reused: it says the analysis could not be evaluated (often the environment), not what the design does.
			const latest = (await runs(project, id)).at(-1);
			if (latest && latest.status !== "error" && latest.revision.inputsHash === revision.inputsHash) return latest;
		}
		return performRun(project, definition, revision, { base: join(analysisDir(project, id), "runs"), scratchTag: "", ...(runOptions.signal ? { signal: runOptions.signal } : {}) });
	}

	async function rerun(project: ProjectPaths, id: string, rerunOptions: { signal?: AbortSignal } = {}): Promise<RerunResult> {
		const definition = await requireDefinition(project, id);
		const recorded = (await runs(project, id)).at(-1);
		if (!recorded) throw new Error(`analysis "${id}" has no recorded run to verify; run it with analysis_run first`);
		const revision = await currentRevision(project, definition);
		const base = join(project.state, "sim-reruns", id);
		const fresh = await performRun(project, definition, revision, { base, scratchTag: ".rerun", ...(rerunOptions.signal ? { signal: rerunOptions.signal } : {}) });
		// Only the newest re-run is kept. A directory without result.json belongs to a re-run that is still going.
		for (const other of await directoryNames(base)) {
			if (other !== fresh.runId && existsSync(join(base, other, "result.json"))) await rm(join(base, other), { recursive: true, force: true });
		}
		return {
			recorded,
			recordedWasStale: recorded.revision.inputsHash !== revision.inputsHash,
			rerun: fresh,
			directory: relative(project.root, join(base, fresh.runId)).split(sep).join("/"),
			comparison: compareRuns(recorded, fresh),
		};
	}

	/** Evaluates the analysis once and stores the run in `<target.base>/<runId>/`. */
	async function performRun(project: ProjectPaths, definition: AnalysisDefinition, revision: DesignRevision, target: { base: string; scratchTag: string; signal?: AbortSignal }): Promise<AnalysisRun> {
		const id = definition.id;
		const dir = analysisDir(project, id);
		const started = (options.now ?? (() => new Date()))();
		const clock = performance.now();
		const { runId, runDir } = await allocateRun(target.base, revision.inputsHash, started);
		const scratch = join(project.state, "sim", `${id}.${runId}${target.scratchTag}`);
		const inputs = Object.fromEntries(Object.entries(definition.inputs).map(([name, input]) => [name, { value: input.value, ...(input.unit === undefined ? {} : { unit: input.unit }) }]));
		try {
			await rm(scratch, { recursive: true, force: true });
			for (const file of await analysisFiles(dir)) {
				await mkdir(dirname(join(scratch, file)), { recursive: true });
				await cp(join(dir, file), join(scratch, file));
			}
			const inputsText = `${stableStringify(inputs, 2)}\n`;
			await writeFileAtomic(join(scratch, "inputs.json"), inputsText);
			const context: RunContext = { project, definition, scratch, inputs, ...(target.signal ? { signal: target.signal } : {}) };
			const outcome = await evaluate(context);

			await writeFileAtomic(join(runDir, "inputs.json"), inputsText);
			for (const file of outcome.keep) await cp(join(scratch, file), join(runDir, file));
			let error = outcome.error;
			const series: AnalysisSeries[] = [];
			if (error === undefined) {
				for (const entry of outcome.series) series.push(await writeSeries(runDir, entry));
			}
			const failedAssertion = outcome.assertions.some((assertion) => !assertion.pass);
			const status: AnalysisRun["status"] = error !== undefined ? "error" : failedAssertion ? "failed" : "ok";
			const logText = error === undefined ? outcome.log : `${outcome.log.trimEnd()}\n[eisler] ERROR: ${error}\n`;
			await writeFileAtomic(join(runDir, "log.txt"), logText);
			if (error !== undefined && outcome.log.trim() !== "") error = `${error}\n--- last lines of log.txt ---\n${tail(outcome.log, ERROR_LOG_TAIL_LINES)}`;
			const toolVersion = await toolVersionOf(definition.runtime);
			const sources = objectSources([...outcome.sources, ...Object.values(definition.inputs).map((input) => input.source)]);
			const result: AnalysisRun = {
				schema: 1,
				analysisId: id,
				runId,
				status,
				revision,
				startedAt: isoSeconds(started),
				durationMs: Math.round(performance.now() - clock),
				command: outcome.command,
				...(toolVersion === undefined ? {} : { toolVersion }),
				outputs: outcome.outputs,
				assertions: outcome.assertions,
				series,
				...(sources.length > 0 ? { sources } : {}),
				log: "log.txt",
				...(error === undefined ? {} : { error }),
			};
			// result.json is written last: a run directory without it is ignored by every reader.
			await writeJson(join(runDir, "result.json"), result);
			return result;
		} catch (error) {
			await rm(runDir, { recursive: true, force: true });
			throw error;
		} finally {
			await rm(scratch, { recursive: true, force: true });
		}
	}

	async function runAll(project: ProjectPaths, runOptions: { stageKey?: string; onlyStale?: boolean } = {}): Promise<AnalysisRun[]> {
		const results: AnalysisRun[] = [];
		for (const summary of await list(project)) {
			if (runOptions.stageKey !== undefined && !stageInScope(summary.definition.stageKey, runOptions.stageKey)) continue;
			const current = summary.latest !== undefined && !summary.stale && summary.latest.status !== "error";
			if (runOptions.onlyStale && current) continue;
			results.push(await run(project, summary.definition.id));
		}
		return results;
	}

	async function compare(project: ProjectPaths, id: string, runA: string, runB: string): Promise<RunComparison> {
		const history = await runs(project, id);
		const find = (runId: string): AnalysisRun => {
			const found = history.find((candidate) => candidate.runId === runId);
			if (!found) throw new Error(`analysis "${id}" has no run "${runId}"; runs: ${history.map((candidate) => candidate.runId).join(", ") || "none"}`);
			return found;
		};
		return compareRuns(find(runA), find(runB));
	}

	return { list, runs, define, get, run, rerun, runAll, compare, toolVersions };
}
