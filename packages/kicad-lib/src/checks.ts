import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { countIssues } from "@eisler/contracts";
import type { CheckContext, CheckDefinition, CheckIssue, CheckResult, JsonValue } from "@eisler/contracts";
import { readFootprint } from "./footprint-read.js";
import { lintFootprint, lintSymbol } from "./lint.js";
import { stepBoundingBox } from "./step.js";
import { readSymbolLibrary } from "./symbol-read.js";
import type { LintIssue } from "./types.js";

/** Names inside a project's `kicad/lib/` snapshot (PLAN §5.6; written by `parts.syncProjectLibrary`). */
export const SNAPSHOT = { symbols: "eisler.kicad_sym", footprints: "eisler.pretty", models: "3d" } as const;

async function listDirectory(path: string): Promise<string[]> {
	try {
		return (await readdir(path)).sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

async function readOptional(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A rule lint could not evaluate is shown as a warning that says so; it never counts as a pass of that rule. */
function toCheckIssues(item: string, path: string, issues: readonly LintIssue[]): CheckIssue[] {
	return issues.map((issue) => ({
		code: issue.ruleId,
		severity: issue.severity === "error" ? "error" : "warning",
		message: `${item}: ${issue.severity === "not-checked" ? "[not checked] " : ""}${issue.message}`,
		at: { path },
	}));
}

/**
 * Lints every symbol, footprint and model of the project's `kicad/lib/` snapshot. Beyond `lintSymbol` /
 * `lintFootprint` it checks what only the snapshot can show: an unreadable item, a footprint whose model file is
 * not in `3d/`, and a model file no footprint is named after.
 */
async function runLibraryLint(context: CheckContext): Promise<CheckResult> {
	const started = Date.now();
	const lib = context.project.kicadLib;
	const projectPath = (file: string): string => relative(context.project.root, file).split("\\").join("/");
	const issues: CheckIssue[] = [];
	const counted = { symbols: 0, footprints: 0, models: 0 };

	const symbolFile = join(lib, SNAPSHOT.symbols);
	const symbolText = await readOptional(symbolFile);
	if (symbolText !== undefined) {
		try {
			for (const symbol of readSymbolLibrary(symbolText).symbols) {
				counted.symbols += 1;
				issues.push(...toCheckIssues(`symbol ${symbol.name}`, projectPath(symbolFile), lintSymbol(symbol)));
			}
		} catch (error) {
			issues.push({ code: "lib.unreadable", severity: "error", message: `Cannot read ${projectPath(symbolFile)}: ${message(error)}`, at: { path: projectPath(symbolFile) } });
		}
	}

	const modelDir = join(lib, SNAPSHOT.models);
	const modelFiles = (await listDirectory(modelDir)).filter((name) => /\.(step|stp)$/i.test(name));
	const footprintDir = join(lib, SNAPSHOT.footprints);
	const footprintNames = new Set<string>();
	for (const name of (await listDirectory(footprintDir)).filter((entry) => entry.endsWith(".kicad_mod"))) {
		const file = join(footprintDir, name);
		counted.footprints += 1;
		try {
			const footprint = readFootprint(await readFile(file, "utf8"));
			footprintNames.add(footprint.name);
			issues.push(...toCheckIssues(`footprint ${footprint.name}`, projectPath(file), lintFootprint(footprint)));
			for (const model of footprint.models) {
				const base = model.path.split(/[\\/]/).pop() ?? "";
				if (!modelFiles.includes(base)) {
					issues.push({ code: "lib.footprint.model-missing", severity: "error", message: `footprint ${footprint.name}: its model "${model.path}" is not in ${projectPath(modelDir)}/`, at: { path: projectPath(file) } });
				}
			}
		} catch (error) {
			issues.push({ code: "lib.unreadable", severity: "error", message: `Cannot read ${projectPath(file)}: ${message(error)}`, at: { path: projectPath(file) } });
		}
	}

	for (const name of modelFiles) {
		const file = join(modelDir, name);
		counted.models += 1;
		try {
			stepBoundingBox(await readFile(file, "utf8"));
		} catch (error) {
			issues.push({ code: "lib.unreadable", severity: "error", message: `Cannot read ${projectPath(file)}: ${message(error)}`, at: { path: projectPath(file) } });
		}
		if (!/\.step$/.test(name)) issues.push({ code: "model.format", severity: "error", message: `model ${name}: models are named <Footprint>.step`, at: { path: projectPath(file) } });
		if (!footprintNames.has(name.replace(/\.[^.]+$/, ""))) {
			issues.push({ code: "name.model", severity: "warning", message: `model ${name}: no footprint in the snapshot has this name (a model is named exactly like its footprint)`, at: { path: projectPath(file) } });
		}
	}

	const total = counted.symbols + counted.footprints + counted.models;
	if (total === 0) issues.push({ code: "lib.empty-snapshot", severity: "info", message: `No library items in ${projectPath(lib)}/ yet; nothing was linted.` });
	const counts = countIssues(issues);
	return {
		checkId: "library.lint",
		stageKey: context.stageKey,
		title: "Library house style",
		status: counts.error > 0 ? "fail" : "pass",
		summary: `${counted.symbols} symbols, ${counted.footprints} footprints, ${counted.models} models linted: ${counts.error} errors, ${counts.warning} warnings`,
		issues,
		counts,
		startedAt: new Date(started).toISOString(),
		durationMs: Date.now() - started,
		tool: "@eisler/kicad-lib lint",
		data: counted as unknown as JsonValue,
	};
}

export const checks: CheckDefinition[] = [
	{
		id: "library.lint",
		title: "Library house style",
		description: "Lints every symbol, footprint and 3D model in the project's kicad/lib/ snapshot against the library house style and structural rules. Fails on errors.",
		run: runLibraryLint,
	},
];
