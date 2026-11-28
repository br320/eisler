/** Reading what ngspice writes: the ASCII raw file and the `.meas` results in the batch log. */

export interface RawFile {
	title: string;
	plot: string;
	variables: { name: string; type: string }[];
	/** One row per point, one column per variable (the first is the scale: time, frequency or the swept source). */
	values: number[][];
}

/**
 * Parses the first plot of an ngspice ASCII raw file (`set filetype=ascii`).
 *
 * Complex plots (AC analysis) store `real,imaginary` pairs. A variable whose imaginary part is zero at every point
 * (frequency, `db()`, `ph()`) keeps its signed real part; any other variable is reduced to its magnitude.
 */
export function parseRawFile(text: string): RawFile {
	const lines = text.split(/\r?\n/);
	const header = new Map<string, string>();
	let index = 0;
	for (; index < lines.length; index += 1) {
		const line = lines[index] ?? "";
		if (/^Variables:/.test(line)) break;
		const match = /^([A-Za-z. ]+):\s*(.*)$/.exec(line);
		if (match?.[1]) header.set(match[1].trim().toLowerCase(), (match[2] ?? "").trim());
	}
	if (index >= lines.length) throw new Error("not an ngspice ASCII raw file: no \"Variables:\" section");
	const variableCount = Number(header.get("no. variables"));
	const pointCount = Number(header.get("no. points"));
	if (!Number.isInteger(variableCount) || variableCount < 1 || !Number.isInteger(pointCount) || pointCount < 0) {
		throw new Error(`ngspice raw file header is incomplete (No. Variables: ${header.get("no. variables")}, No. Points: ${header.get("no. points")})`);
	}
	const variables: RawFile["variables"] = [];
	for (index += 1; variables.length < variableCount; index += 1) {
		const fields = (lines[index] ?? "").trim().split(/\s+/);
		if (fields.length < 3 || fields[1] === undefined || fields[2] === undefined) throw new Error(`ngspice raw file: bad variable line ${index + 1}: "${lines[index] ?? ""}"`);
		variables.push({ name: fields[1], type: fields[2] });
	}
	while (index < lines.length && !/^Values:/.test(lines[index] ?? "")) {
		if (/^Binary:/.test(lines[index] ?? "")) throw new Error("ngspice raw file is binary; write it with `set filetype=ascii`");
		index += 1;
	}
	if (index >= lines.length) throw new Error("ngspice raw file: no \"Values:\" section");

	const complex = /complex/i.test(header.get("flags") ?? "");
	const real: number[][] = [];
	const imaginary: number[][] = [];
	const tokens: string[] = [];
	const needed = pointCount * (variableCount + 1);
	for (index += 1; index < lines.length && tokens.length < needed; index += 1) {
		for (const token of (lines[index] ?? "").trim().split(/\s+/)) if (token) tokens.push(token);
	}
	if (tokens.length < needed) throw new Error(`ngspice raw file is truncated: expected ${pointCount} points of ${variableCount} variables`);
	for (let point = 0; point < pointCount; point += 1) {
		const base = point * (variableCount + 1) + 1; // skip the point index
		const realRow: number[] = [];
		const imaginaryRow: number[] = [];
		for (let variable = 0; variable < variableCount; variable += 1) {
			const [re, im] = (tokens[base + variable] ?? "").split(",");
			realRow.push(Number(re));
			imaginaryRow.push(complex ? Number(im ?? 0) : 0);
		}
		real.push(realRow);
		imaginary.push(imaginaryRow);
	}
	const hasImaginary = variables.map((_, variable) => imaginary.some((row) => row[variable] !== 0));
	const values = real.map((row, point) => row.map((value, variable) => (hasImaginary[variable] ? Math.hypot(value, imaginary[point]?.[variable] ?? 0) : value)));
	return { title: header.get("title") ?? "", plot: header.get("plotname") ?? "", variables, values };
}

/** Names declared by `.meas` / `.measure` statements, lower-cased as ngspice prints them. */
export function declaredMeasures(netlist: string): string[] {
	const names: string[] = [];
	for (const match of netlist.matchAll(/^\s*\.meas(?:ure)?\s+\S+\s+(\S+)/gim)) {
		if (match[1]) names.push(match[1].toLowerCase());
	}
	return [...new Set(names)];
}

/**
 * `.meas` results from an ngspice batch log (`name = 1.23e-03 targ= … trig= …`). When `declared` is not empty only
 * those names are accepted, so other `x = y` lines in a log are never mistaken for a measurement.
 */
export function parseMeasures(log: string, declared: readonly string[] = []): Map<string, number> {
	const wanted = new Set(declared);
	const found = new Map<string, number>();
	for (const match of log.matchAll(/^\s*([A-Za-z_][\w.#]*)\s+=\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(?:\s|$)/gm)) {
		const name = (match[1] ?? "").toLowerCase();
		if (wanted.size > 0 && !wanted.has(name)) continue;
		found.set(name, Number(match[2]));
	}
	return found;
}

/**
 * Eisler `.include`s the entry netlist from a wrapper, so its first line is ordinary netlist text, not the title line
 * a stand-alone SPICE deck starts with: ngspice would parse a plain title as a component. Returns the offending line.
 */
export function plainTitleLine(netlist: string): string | undefined {
	const first = netlist.split(/\r?\n/).find((line) => line.trim() !== "")?.trim();
	return first === undefined || first.startsWith("*") || first.startsWith(".") ? undefined : first;
}

const LOG_FAILURES: readonly { readonly pattern: RegExp; readonly reason: string }[] = [
	{ pattern: /please correct the input file/i, reason: "ngspice rejected a line of the netlist and simulated a different circuit" },
	{ pattern: /simulation\(s\) aborted/i, reason: "ngspice aborted the simulation before it finished" },
	{ pattern: /simulation interrupted/i, reason: "the simulation was interrupted before it finished" },
];

/**
 * ngspice exits 0 and still writes a raw file when a netlist line is rejected or an analysis aborts part-way. Returns
 * the reason and the log lines that show it when the batch log reports such a failure.
 */
export function simulationFailure(log: string): string | undefined {
	const lines = log.split(/\r?\n/).filter((line) => line.trim() !== "");
	for (const { pattern, reason } of LOG_FAILURES) {
		const at = lines.findIndex((line) => pattern.test(line));
		if (at >= 0) return `${reason}: ${lines.slice(Math.max(0, at - 2), at + 1).map((line) => line.trim()).join(" / ")}`;
	}
	return undefined;
}
