import type { AnalysisAssertion, AnalysisDefinition, AnalysisQuantity, AnalysisSeries, JsonValue, SourceRef } from "@eisler/contracts";

export const ANALYSIS_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SERIES_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const KINDS = ["calculation", "spice", "thermal"] as const;
const RUNTIMES = ["node", "python", "ngspice", "builtin-thermal"] as const;
const MAX_SERIES = 32;
const MAX_SERIES_ROWS = 200_000;

type Axis = AnalysisSeries["x"];

/** One series as a script hands it over: the table itself, before Eisler writes the CSV and the chart. */
export interface DraftSeries {
	readonly id: string;
	readonly title: string;
	readonly x: Axis;
	readonly y: Axis;
	/** Column names; the first is x. */
	readonly columns: readonly string[];
	readonly rows: readonly (readonly number[])[];
}

/** What a `node` / `python` script writes to its result-draft file. */
export interface ResultDraft {
	readonly outputs: readonly AnalysisQuantity[];
	readonly assertions: readonly AnalysisAssertion[];
	readonly series: readonly DraftSeries[];
	readonly sources: readonly SourceRef[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const describe = (value: unknown): string => (JSON.stringify(value) ?? String(value)).slice(0, 80);

function text(value: unknown, what: string): string {
	if (typeof value !== "string" || value.trim() === "") throw new Error(`${what} must be a non-empty string, got ${describe(value)}`);
	return value;
}
function optionalText(value: unknown, what: string): string | undefined {
	return value === undefined || value === null ? undefined : text(value, what);
}
function list(value: unknown, what: string): unknown[] {
	if (!Array.isArray(value)) throw new Error(`${what} must be an array, got ${describe(value)}`);
	return value;
}
function record(value: unknown, what: string): Record<string, unknown> {
	if (!isRecord(value)) throw new Error(`${what} must be an object, got ${describe(value)}`);
	return value;
}
function finite(value: unknown, what: string): number {
	if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${what} must be a finite number, got ${describe(value)}`);
	return value;
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
	if (typeof value !== "string" || !allowed.includes(value as T)) throw new Error(`${what} must be one of ${allowed.join(", ")}; got ${describe(value)}`);
	return value as T;
}
function sourceRef(value: unknown, what: string): SourceRef {
	const source = record(value, what);
	text(source.document, `${what}.document`);
	return source as unknown as SourceRef;
}

/** A relative POSIX path with no empty, `.` or `..` segment. */
export function relativePath(value: unknown, what: string): string {
	const path = text(value, what).split("\\").join("/");
	const parts = path.split("/");
	if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || parts.some((part) => part === "" || part === "." || part === "..")) {
		throw new Error(`${what} must be a relative path without "." or ".." segments, got "${path}"`);
	}
	return path;
}

/** A file an analysis may own: anything in its directory except the definition and the run history. */
export function analysisFilePath(value: unknown, what: string): string {
	const path = relativePath(value, what);
	if (path === "definition.json" || path === "runs" || path.startsWith("runs/")) throw new Error(`${what} "${path}" is reserved (definition.json and runs/ are written by Eisler)`);
	return path;
}

function spiceSection(value: unknown): NonNullable<AnalysisDefinition["spice"]> {
	const spice = record(value, "definition.spice");
	const plot = spice.plot === undefined ? undefined : list(spice.plot, "definition.spice.plot").map((vector, index) => text(vector, `definition.spice.plot[${index}]`));
	for (const vector of plot ?? []) {
		// The names go on a `write` command line inside a .control block; keep them to expression characters.
		if (!/^[\w()#.:+\-*/,]+$/.test(vector)) throw new Error(`definition.spice.plot: "${vector}" is not a vector name or expression without spaces`);
	}
	const limits =
		spice.limits === undefined
			? undefined
			: list(spice.limits, "definition.spice.limits").map((entry, index) => {
					const what = `definition.spice.limits[${index}]`;
					const limit = record(entry, what);
					const min = limit.min === undefined || limit.min === null ? undefined : finite(limit.min, `${what}.min`);
					const max = limit.max === undefined || limit.max === null ? undefined : finite(limit.max, `${what}.max`);
					if (min === undefined && max === undefined) throw new Error(`${what} needs min, max or both`);
					return {
						id: text(limit.id, `${what}.id`),
						description: text(limit.description, `${what}.description`),
						measure: text(limit.measure, `${what}.measure`),
						...(min === undefined ? {} : { min }),
						...(max === undefined ? {} : { max }),
					};
				});
	return { ...(plot ? { plot } : {}), ...(limits ? { limits } : {}) };
}

/** Checks an analysis definition of unknown origin (a tool call, a file on disk) and returns it in canonical form. */
export function parseDefinition(value: unknown): AnalysisDefinition {
	const raw = record(value, "definition");
	const id = text(raw.id, "definition.id");
	if (!ANALYSIS_ID_PATTERN.test(id) || id.length > 64) throw new Error(`definition.id must be kebab-case (a-z, 0-9, dashes; at most 64 characters), got "${id}"`);
	const inputs: { [name: string]: AnalysisDefinition["inputs"][string] } = {};
	for (const [name, entry] of Object.entries(raw.inputs === undefined ? {} : record(raw.inputs, "definition.inputs"))) {
		const input = record(entry, `definition.inputs.${name}`);
		if (input.value === undefined) throw new Error(`definition.inputs.${name} needs a value`);
		const unit = optionalText(input.unit, `definition.inputs.${name}.unit`);
		const source = input.source === undefined || input.source === null ? undefined : typeof input.source === "string" ? input.source : sourceRef(input.source, `definition.inputs.${name}.source`);
		inputs[name] = { value: input.value as JsonValue, ...(unit === undefined ? {} : { unit }), ...(source === undefined ? {} : { source }) };
	}
	const supports = raw.supports === undefined ? undefined : list(raw.supports, "definition.supports").map((entry, index) => text(entry, `definition.supports[${index}]`));
	const stageKey = optionalText(raw.stageKey, "definition.stageKey");
	return {
		schema: 1,
		id,
		kind: oneOf(raw.kind, KINDS, "definition.kind"),
		title: text(raw.title, "definition.title"),
		purpose: text(raw.purpose, "definition.purpose"),
		entry: analysisFilePath(raw.entry, "definition.entry"),
		runtime: oneOf(raw.runtime, RUNTIMES, "definition.runtime"),
		inputs,
		dependsOn: (raw.dependsOn === undefined ? [] : list(raw.dependsOn, "definition.dependsOn")).map((entry, index) => relativePath(entry, `definition.dependsOn[${index}]`)),
		...(supports ? { supports } : {}),
		...(stageKey === undefined ? {} : { stageKey }),
		...(raw.spice === undefined || raw.spice === null ? {} : { spice: spiceSection(raw.spice) }),
	};
}

function axis(value: unknown, what: string): Axis {
	const raw = record(value, what);
	const unit = optionalText(raw.unit, `${what}.unit`);
	const scale = raw.scale === undefined || raw.scale === null ? undefined : oneOf(raw.scale, ["linear", "log"] as const, `${what}.scale`);
	return { label: text(raw.label, `${what}.label`), ...(unit === undefined ? {} : { unit }), ...(scale === undefined ? {} : { scale }) };
}

function draftSeries(value: unknown, what: string): DraftSeries {
	const raw = record(value, what);
	const id = text(raw.id, `${what}.id`);
	if (!SERIES_ID_PATTERN.test(id)) throw new Error(`${what}.id must be a file-name-safe id (letters, digits, "_", ".", "-"), got "${id}"`);
	const columns = list(raw.columns, `${what}.columns`).map((column, index) => text(column, `${what}.columns[${index}]`));
	if (columns.length < 2) throw new Error(`${what}.columns needs an x column and at least one y column`);
	const rows = list(raw.rows, `${what}.rows`);
	if (rows.length > MAX_SERIES_ROWS) throw new Error(`${what}.rows has ${rows.length} rows; the limit is ${MAX_SERIES_ROWS}`);
	rows.forEach((row, index) => {
		if (!Array.isArray(row) || row.length !== columns.length || row.some((cell) => typeof cell !== "number" || !Number.isFinite(cell))) {
			throw new Error(`${what}.rows[${index}] must be ${columns.length} finite numbers (one per column), got ${describe(row)}`);
		}
	});
	return { id, title: text(raw.title, `${what}.title`), x: axis(raw.x, `${what}.x`), y: axis(raw.y, `${what}.y`), columns, rows: rows as number[][] };
}

/** Checks the draft a script wrote. Throws with the path of the first field that is wrong. */
export function parseDraft(value: unknown): ResultDraft {
	const raw = record(value, "result draft");
	const outputs = list(raw.outputs, "draft.outputs").map((entry, index): AnalysisQuantity => {
		const what = `draft.outputs[${index}]`;
		const output = record(entry, what);
		const kind = typeof output.value;
		if ((kind !== "number" && kind !== "string" && kind !== "boolean") || (kind === "number" && !Number.isFinite(output.value))) {
			throw new Error(`${what}.value must be a finite number, a string or a boolean, got ${describe(output.value)}`);
		}
		const unit = optionalText(output.unit, `${what}.unit`);
		const description = optionalText(output.description, `${what}.description`);
		return {
			name: text(output.name, `${what}.name`),
			value: output.value as number | string | boolean,
			...(unit === undefined ? {} : { unit }),
			...(description === undefined ? {} : { description }),
		};
	});
	const assertions = list(raw.assertions ?? [], "draft.assertions").map((entry, index): AnalysisAssertion => {
		const what = `draft.assertions[${index}]`;
		const assertion = record(entry, what);
		if (typeof assertion.pass !== "boolean") throw new Error(`${what}.pass must be true or false, got ${describe(assertion.pass)}`);
		const actual = assertion.actual;
		if (typeof actual !== "string" && !(typeof actual === "number" && Number.isFinite(actual))) throw new Error(`${what}.actual must be a finite number or a string, got ${describe(actual)}`);
		return { id: text(assertion.id, `${what}.id`), description: text(assertion.description, `${what}.description`), pass: assertion.pass, actual, limit: text(assertion.limit, `${what}.limit`) };
	});
	const series = list(raw.series ?? [], "draft.series").map((entry, index) => draftSeries(entry, `draft.series[${index}]`));
	if (series.length > MAX_SERIES) throw new Error(`draft.series has ${series.length} entries; the limit is ${MAX_SERIES}`);
	for (const [what, ids] of [["outputs", outputs.map((output) => output.name)], ["assertions", assertions.map((assertion) => assertion.id)], ["series", series.map((entry) => entry.id)]] as const) {
		const repeated = ids.find((id, index) => ids.indexOf(id) !== index);
		if (repeated !== undefined) throw new Error(`draft.${what}: "${repeated}" appears more than once`);
	}
	const sources = list(raw.sources ?? [], "draft.sources").map((entry, index) => sourceRef(entry, `draft.sources[${index}]`));
	return { outputs, assertions, series, sources };
}

/**
 * A stand-in definition for an analysis whose `definition.json` cannot be used: the id is the directory name, and
 * every other field is taken from the stored value when it has a usable type, otherwise an empty placeholder
 * (`kind: "calculation"`, `runtime: "node"`, empty strings). Only for display next to `AnalysisSummary.loadError`.
 */
export function recoverDefinition(id: string, stored: unknown): AnalysisDefinition {
	const found = isRecord(stored) ? stored : {};
	const string = (value: unknown): string => (typeof value === "string" ? value : "");
	const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
	return {
		schema: 1,
		id,
		kind: KINDS.find((kind) => kind === found.kind) ?? "calculation",
		title: string(found.title),
		purpose: string(found.purpose),
		entry: string(found.entry),
		runtime: RUNTIMES.find((runtime) => runtime === found.runtime) ?? "node",
		inputs: {},
		dependsOn: strings(found.dependsOn),
		...(typeof found.stageKey === "string" && found.stageKey !== "" ? { stageKey: found.stageKey } : {}),
	};
}
