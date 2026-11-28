import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { countIssues } from "@eisler/contracts";
import type { CheckContext, CheckDefinition, CheckIssue, CheckResult } from "@eisler/contracts";
import { copperLayers, hashInputs, releaseManifests, RELEASE_ROLES, sha256File } from "./release.js";
import { filterViolations } from "./reports.js";
import { createKicadRunner } from "./runner.js";
import type { KicadRunner } from "./types.js";

let sharedRunner: KicadRunner | undefined;
/** The runner used by the exported `checks` and `toolPackage` constants: default options, created on first use. */
export function defaultRunner(): KicadRunner {
	sharedRunner ??= createKicadRunner();
	return sharedRunner;
}

/** Stages in which the board is fully routed, so DRC refills zones first (stale fills give false violations). */
const STAGES_THAT_REFILL_ZONES = new Set(["routing", "release"]);

/** Where a check keeps KiCad's raw report: absolute path for KiCad, project-relative path for the result. */
function reportPaths(context: CheckContext, checkId: string): { reportFile: string; rawReport: string } {
	const reportFile = join(resolve(context.project.state), "kicad", `${checkId}.json`);
	return { reportFile, rawReport: relative(resolve(context.project.root), reportFile).split("\\").join("/") };
}

const withReport = (result: CheckResult, rawReport: string): CheckResult => (result.status === "error" ? result : { ...result, rawReport });

function releaseComplete(context: CheckContext): CheckResult {
	const startedAt = new Date();
	const root = resolve(context.project.root);
	const issues: CheckIssue[] = [];
	const problem = (code: string, message: string, path?: string) => issues.push({ code, severity: "error", message, ...(path ? { at: { path } } : {}) });
	const { manifests, unreadable } = releaseManifests(context.project);
	const newest = manifests[0];
	for (const bad of unreadable) {
		const path = relative(root, bad.file).split("\\").join("/");
		problem("unreadable-manifest", `${path} cannot be read (${bad.reason}); build that release again`, path);
	}

	if (!newest) {
		problem("no-release", `no release manifest under ${context.project.release}; run release_build`);
	} else {
		const { manifest } = newest;
		for (const role of RELEASE_ROLES) {
			if (!manifest.files.some((file) => file.role === role)) problem("missing-role", `release ${manifest.revision} has no "${role}" file`);
		}
		for (const file of manifest.files) {
			const path = join(root, file.path);
			if (!existsSync(path)) problem("missing-file", `${file.path} is listed in the manifest but does not exist`, file.path);
			else if (statSync(path).size === 0) problem("empty-file", `${file.path} is empty`, file.path);
			else if (sha256File(path) !== file.sha256) problem("file-changed", `${file.path} changed after the release was cut`, file.path);
		}
		const board = resolve(context.project.kicadBoard);
		if (existsSync(board)) {
			const plotted = new Set(manifest.files.filter((file) => file.role === "gerber" && existsSync(join(root, file.path))).map((file) => file.layer));
			for (const layer of copperLayers(readFileSync(board, "utf8"))) {
				if (!plotted.has(layer)) problem("missing-copper-layer", `the gerber set has no file for copper layer ${layer}`);
			}
		}
		const current = new Map(hashInputs(context.project).map((input) => [input.path, input.sha256]));
		for (const input of manifest.inputs) {
			const now = current.get(input.path);
			if (now === undefined) problem("input-missing", `${input.path} was a release input and no longer exists`, input.path);
			else if (now !== input.sha256) problem("input-changed", `${input.path} changed after release ${manifest.revision} was cut; build the release again`, input.path);
		}
	}

	const revision = newest?.manifest.revision;
	return {
		checkId: "release.complete",
		title: "Release is complete and current",
		status: issues.length > 0 ? "fail" : "pass",
		summary: issues.length > 0 ? `${issues.length} problems${revision ? ` in release ${revision}` : ""}: ${issues[0]?.message}` : `release ${revision} is complete (${newest?.manifest.files.length} files)`,
		issues,
		counts: countIssues(issues),
		startedAt: startedAt.toISOString(),
		durationMs: Date.now() - startedAt.getTime(),
		...(newest ? { rawReport: relative(root, newest.file).split("\\").join("/") } : {}),
	};
}

/** Builds the check definitions against a specific runner (tests, or an app with non-default options). */
export function createChecks(runner?: KicadRunner): CheckDefinition[] {
	const kicad = (): KicadRunner => runner ?? defaultRunner();

	const drc = async (context: CheckContext, checkId: string, extra: { ignoreUnconnected?: boolean; refillZones?: boolean } = {}): Promise<CheckResult> => {
		const paths = reportPaths(context, checkId);
		const result = await kicad().drc(context.project.kicadBoard, {
			parity: true,
			...extra,
			reportFile: paths.reportFile,
			relativeTo: context.project.root,
			signal: context.signal,
		});
		return withReport(result, paths.rawReport);
	};

	const definitions: CheckDefinition[] = [
		{
			id: "kicad.sch-loads",
			title: "Schematic loads in KiCad",
			description: "KiCad 10 opens the project schematic without a load error.",
			run: (context) => kicad().loadCheck(context.project.kicadSchematic, { signal: context.signal }),
		},
		{
			id: "kicad.pcb-loads",
			title: "Board loads in KiCad",
			description: "KiCad 10 opens the project board without a load error.",
			run: (context) => kicad().loadCheck(context.project.kicadBoard, { signal: context.signal }),
		},
		{
			id: "kicad.erc",
			title: "Electrical rules check (ERC)",
			description: "KiCad ERC on the project schematic. Fails on any unexcluded error; warnings are reported but do not fail.",
			async run(context) {
				const paths = reportPaths(context, "kicad.erc");
				const result = await kicad().erc(context.project.kicadSchematic, { reportFile: paths.reportFile, relativeTo: context.project.root, signal: context.signal });
				return withReport(result, paths.rawReport);
			},
		},
		{
			id: "kicad.drc",
			title: "Design rules check (DRC)",
			description:
				"KiCad DRC on the project board with schematic parity: rule violations, unconnected items and parity issues all count; a parity issue always fails. In the routing and release stages zones are refilled (and the board saved) first.",
			run: (context) => drc(context, "kicad.drc", { refillZones: STAGES_THAT_REFILL_ZONES.has(context.stageKey) }),
		},
		{
			id: "kicad.drc-placement",
			title: "Design rules check for placement",
			description: "KiCad DRC with schematic parity, ignoring unconnected items (nothing is routed yet at placement).",
			async run(context) {
				const result = await drc(context, "kicad.drc-placement", { ignoreUnconnected: true });
				return { ...result, checkId: "kicad.drc-placement", title: "Design rules check for placement" };
			},
		},
		{
			id: "kicad.parity",
			title: "Board matches schematic",
			description:
				"Only the schematic-parity part of KiCad DRC: every schematic part and net is on the board and nothing else is. Any parity entry that is not excluded fails, whatever severity the project gives the rule.",
			async run(context) {
				const result = await drc(context, "kicad.parity");
				return filterViolations(result, { checkId: "kicad.parity", title: "Board matches schematic" }, (violation) => violation.list === "schematic_parity");
			},
		},
		{
			id: "release.complete",
			title: "Release is complete and current",
			description:
				"The newest release manifest has every output role, no missing, empty or altered file, a gerber for each copper layer of the board, and inputs that still match the design files.",
			run: async (context) => releaseComplete(context),
		},
	];
	// Every result names the stage it ran for; the harness adds the iteration when it stores the result.
	return definitions.map((definition) => ({ ...definition, run: async (context) => ({ ...(await definition.run(context)), stageKey: context.stageKey }) }));
}

/** `kicad.sch-loads`, `kicad.pcb-loads`, `kicad.erc`, `kicad.drc`, `kicad.drc-placement`, `kicad.parity`, `release.complete`. */
export const checks: CheckDefinition[] = createChecks();
