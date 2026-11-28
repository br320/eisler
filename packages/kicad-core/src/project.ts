/** Parsed `.kicad_pro` JSON. */
export type KicadProject = { [key: string]: unknown };

type Container = Record<string, unknown> | unknown[];

/**
 * Source text of numbers as read, per container and key. KiCad writes whole-valued doubles as `1.0`, which
 * JSON.parse turns into `1`; remembering the text lets an unchanged value be written back byte for byte.
 */
const numberSource = new WeakMap<Container, Map<string, string>>();

function rememberSource(holder: Container, key: string, source: string): void {
	let sources = numberSource.get(holder);
	if (sources === undefined) numberSource.set(holder, (sources = new Map()));
	sources.set(key, source);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @throws SyntaxError (from JSON.parse) or Error when the text is not a JSON object. */
export function readProject(text: string): KicadProject {
	const parsed: unknown = JSON.parse(text, function (this: Container, key: string, value: unknown, context?: { source?: string }) {
		const source = context?.source;
		if (typeof value === "number" && source !== undefined && source !== String(value)) rememberSource(this, key, source);
		return value;
	} as (this: unknown, key: string, value: unknown) => unknown);
	if (!isPlainObject(parsed)) throw new Error("readProject: a .kicad_pro file must contain a JSON object");
	return parsed;
}

function numberText(holder: Container, key: string, value: number): string {
	if (!Number.isFinite(value)) throw new RangeError(`writeProject: ${value} at key "${key}" is not valid JSON`);
	const source = numberSource.get(holder)?.get(key);
	return source !== undefined && Number(source) === value ? source : JSON.stringify(value);
}

function writeValue(holder: Container, key: string, value: unknown, indent: string, out: string[]): void {
	if (typeof value === "number") {
		out.push(numberText(holder, key, value));
	} else if (Array.isArray(value)) {
		if (value.length === 0) return void out.push("[]");
		const inner = `${indent}  `;
		out.push("[");
		value.forEach((item, index) => {
			out.push(index === 0 ? "\n" : ",\n", inner);
			writeValue(value, String(index), item === undefined ? null : item, inner, out);
		});
		out.push("\n", indent, "]");
	} else if (isPlainObject(value)) {
		const keys = Object.keys(value)
			.filter((k) => value[k] !== undefined)
			.sort();
		if (keys.length === 0) return void out.push("{}");
		const inner = `${indent}  `;
		out.push("{");
		keys.forEach((k, index) => {
			out.push(index === 0 ? "\n" : ",\n", inner, JSON.stringify(k), ": ");
			writeValue(value, k, value[k], inner, out);
		});
		out.push("\n", indent, "}");
	} else if (value === null || typeof value === "string" || typeof value === "boolean") {
		out.push(JSON.stringify(value));
	} else {
		throw new TypeError(`writeProject: value of type ${typeof value} at key "${key}" cannot be written as JSON`);
	}
}

/** 2-space JSON with keys sorted (as KiCad's own writer does) and a trailing newline. */
export function writeProject(project: KicadProject): string {
	const out: string[] = [];
	writeValue([], "", project, "", out);
	out.push("\n");
	return out.join("");
}

function clone(value: unknown): unknown {
	if (Array.isArray(value)) {
		const copy = value.map(clone);
		copySources(value, copy);
		return copy;
	}
	if (isPlainObject(value)) {
		const copy: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(value)) copy[key] = clone(item);
		copySources(value, copy);
		return copy;
	}
	return value;
}

function copySources(from: Container, to: Container): void {
	const sources = numberSource.get(from);
	if (sources !== undefined) numberSource.set(to, new Map(sources));
}

function merge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
	const result = clone(base) as Record<string, unknown>;
	for (const [key, item] of Object.entries(patch)) {
		const current = result[key];
		if (item === undefined) {
			delete result[key];
		} else if (isPlainObject(item) && isPlainObject(current)) {
			result[key] = merge(current, item);
		} else {
			result[key] = clone(item);
			const source = numberSource.get(patch)?.get(key);
			if (source !== undefined) rememberSource(result, key, source);
			else numberSource.get(result)?.delete(key);
			keepUnchangedNumberText(base, result, key);
		}
	}
	return result;
}

/**
 * A patch that restates a value (`1` over a file's `1.0`, or a replaced array holding the same numbers at the same
 * positions) keeps the file's spelling, so the patch causes no diff against a KiCad-saved project.
 */
function keepUnchangedNumberText(from: Container, to: Container, key: string): void {
	const before = (from as Record<string, unknown>)[key];
	const after = (to as Record<string, unknown>)[key];
	if (typeof after === "number") {
		const source = numberSource.get(from)?.get(key);
		if (before === after && source !== undefined && numberSource.get(to)?.get(key) === undefined) rememberSource(to, key, source);
	} else if ((Array.isArray(before) && Array.isArray(after)) || (isPlainObject(before) && isPlainObject(after))) {
		for (const inner of Object.keys(after)) keepUnchangedNumberText(before, after, inner);
	}
}

/**
 * Deep merge that returns a new project and leaves both arguments untouched. Objects merge key by key; arrays and
 * scalars in the patch replace the existing value; a key set to `undefined` in the patch is removed.
 */
export function patchProject(project: KicadProject, patch: KicadProject): KicadProject {
	return merge(project, patch);
}

/**
 * The Default net class exactly as KiCad 10.0.5 writes it into a fresh project. KiCad does not complete a class
 * from its built-in defaults: a field missing here is unset, and a Default class without `clearance` switches the
 * net-class clearance check off in DRC. Every class in `net_settings.classes` therefore needs every field;
 * `overrides` replaces fields (`{ name: "Power", track_width: 0.5 }`) to make further complete classes.
 */
export function defaultNetClass(overrides?: Record<string, unknown>): Record<string, unknown> {
	return {
		bus_width: 12,
		clearance: 0.2,
		diff_pair_gap: 0.25,
		diff_pair_via_gap: 0.25,
		diff_pair_width: 0.2,
		line_style: 0,
		microvia_diameter: 0.3,
		microvia_drill: 0.1,
		name: "Default",
		pcb_color: "rgba(0, 0, 0, 0.000)",
		priority: 2147483647,
		schematic_color: "rgba(0, 0, 0, 0.000)",
		track_width: 0.2,
		tuning_profile: "",
		via_diameter: 0.6,
		via_drill: 0.3,
		wire_width: 6,
		...overrides,
	};
}

/**
 * A small project file for `<name>.kicad_sch` / `<name>.kicad_pcb`. Sections left empty are filled with KiCad's
 * defaults when it loads the project; the Default net class is written in full because KiCad takes a partial
 * class literally (see `defaultNetClass`).
 */
export function newProject(name: string): KicadProject {
	return {
		board: { design_settings: {} },
		libraries: { pinned_footprint_libs: [], pinned_symbol_libs: [] },
		meta: { filename: `${name}.kicad_pro`, version: 3 },
		net_settings: {
			classes: [defaultNetClass()],
			meta: { version: 5 },
		},
		schematic: {},
		text_variables: {},
	};
}
