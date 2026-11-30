import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { countIssues } from "@eisler/contracts";
import type { CheckContext, CheckDefinition, CheckIssue, CheckResult, ProjectPaths } from "@eisler/contracts";
import { copperLayers, hashInputs, releaseManifests, RELEASE_ROLES, sha256File } from "./release.js";
import { checkData, errorResult, filterViolations, violationsResult } from "./reports.js";
import type { ViolationDetail } from "./reports.js";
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

/**
 * Silkscreen problems KiCad 10.0.5 reports as warnings: silk over silk, silk clipped by a mask opening (over a pad),
 * silk at the board edge, and text below the minimum height / thickness. `kicad.silkscreen` fails on each of them.
 */
export const SILKSCREEN_TYPES: readonly string[] = ["silk_overlap", "silk_over_copper", "silk_edge_clearance", "text_height", "text_thickness"];

/** Hash of what a DRC result depends on besides the schematic (which only the parity list reads). */
async function drcInputHash(project: ProjectPaths): Promise<string> {
	const hash = createHash("sha256");
	for (const file of [project.kicadBoard, project.kicadProject, project.kicadBoard.replace(/\.kicad_pcb$/, ".kicad_dru")]) {
		hash.update(file);
		hash.update(await readFile(file).catch(() => "absent"));
	}
	return hash.digest("hex");
}

const MEMO_SIZE = 4;

/**
 * DRC results of one check set, keyed by the content of the files they were computed from, so a later check of the
 * same board content (same gate round) reads them instead of running KiCad again. A run that refills zones saves the
 * board, so a result is filed under the content after the run; a run still in progress is found by the content
 * before it. Results that are `status: "error"` are never kept.
 */
class DrcMemo {
	private readonly done = new Map<string, CheckResult>();
	private readonly running = new Map<string, Promise<CheckResult>>();

	async around(project: ProjectPaths, run: () => Promise<CheckResult>): Promise<CheckResult> {
		const before = await drcInputHash(project);
		const pending = run();
		this.running.set(before, pending);
		try {
			const result = await pending;
			if (result.status !== "error") this.remember(await drcInputHash(project), result);
			return result;
		} finally {
			if (this.running.get(before) === pending) this.running.delete(before);
		}
	}

	async lookup(project: ProjectPaths): Promise<CheckResult | undefined> {
		const key = await drcInputHash(project);
		const found = this.done.get(key) ?? (await this.running.get(key)?.catch(() => undefined));
		return found?.status === "error" ? undefined : found;
	}

	private remember(key: string, result: CheckResult): void {
		this.done.delete(key);
		this.done.set(key, result);
		while (this.done.size > MEMO_SIZE) this.done.delete(this.done.keys().next().value as string);
	}
}

/** `"Reference field of TP4"`, `"Pad 2 [GND] of C5 on F.Cu"` → `TP4`, `C5`. */
function referencesOf(violation: ViolationDetail): string[] {
	const refs = violation.items.flatMap((item) => [...item.description.matchAll(/ of ([A-Za-z_]+\d[\w.-]*)(?= on |$)/g)].map((match) => match[1] as string));
	return [...new Set(refs)];
}

/**
 * The silkscreen items of a DRC result as their own check: every unexcluded one is an error (KiCad's own severity is
 * kept in `reportedSeverity`), and each message starts with the references involved.
 */
function silkscreenResult(source: CheckResult, context: CheckContext, startedAt: Date): CheckResult {
	const header = { checkId: "kicad.silkscreen", title: "Silkscreen is clean", tool: source.tool ?? "kicad-cli pcb drc", startedAt };
	const data = checkData(source);
	if (source.status === "error" || !data) return errorResult(header, `DRC could not run, so the silkscreen was not checked: ${source.summary}`);
	const silk = data.violations
		.filter((violation) => violation.list === "violations" && SILKSCREEN_TYPES.includes(violation.type))
		.map((violation): ViolationDetail => (violation.excluded || violation.severity === "error" ? violation : { ...violation, severity: "error", reportedSeverity: violation.severity }));
	const board = relative(resolve(context.project.root), resolve(context.project.kicadBoard)).split("\\").join("/");
	const result = violationsResult(header, board, { ...data, violations: silk });
	const issues = result.issues.map((issue, index) => {
		const refs = referencesOf(silk[index] as ViolationDetail);
		return refs.length === 0 ? issue : { ...issue, message: `${refs.join(", ")}: ${issue.message}` };
	});
	const open = silk.filter((violation) => !violation.excluded);
	const byType = new Map<string, number>();
	const byRef = new Map<string, number>();
	for (const violation of open) {
		byType.set(violation.type, (byType.get(violation.type) ?? 0) + 1);
		for (const ref of referencesOf(violation)) byRef.set(ref, (byRef.get(ref) ?? 0) + 1);
	}
	const top = [...byRef].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([ref, count]) => `${ref} ×${count}`);
	const summary =
		open.length === 0
			? `no silkscreen problems${result.counts.excluded > 0 ? ` (${result.counts.excluded} excluded)` : ""}`
			: `${open.length} silkscreen problem(s) (${[...byType].map(([type, count]) => `${type} ×${count}`).join(", ")}); most involved: ${top.join(", ")}. Move or hide reference texts (pcb_move_ref_text) and keep silk off pads and the board edge.`;
	return { ...result, issues, summary, durationMs: Date.now() - startedAt.getTime(), ...(source.rawReport ? { rawReport: source.rawReport } : {}) };
}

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
	const memo = new DrcMemo();

	const drc = (context: CheckContext, checkId: string, extra: { parity?: boolean; ignoreUnconnected?: boolean; refillZones?: boolean } = {}): Promise<CheckResult> =>
		memo.around(context.project, async () => {
			const paths = reportPaths(context, checkId);
			const result = await kicad().drc(context.project.kicadBoard, {
				parity: true,
				...extra,
				reportFile: paths.reportFile,
				relativeTo: context.project.root,
				signal: context.signal,
			});
			return withReport(result, paths.rawReport);
		});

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
			id: "kicad.silkscreen",
			title: "Silkscreen is clean",
			description:
				"KiCad DRC's silkscreen items: silk over silk (silk_overlap), silk clipped by a mask opening over copper (silk_over_copper), silk at the board edge (silk_edge_clearance), and text below the minimum height or thickness. KiCad reports them as warnings, so kicad.drc passes with any number of them; here every one that is not excluded is an error, named by the references involved. Reuses the DRC run of kicad.drc, kicad.drc-placement or kicad.parity when the board, project and rule files are unchanged since.",
			async run(context) {
				const startedAt = new Date();
				const source = (await memo.lookup(context.project)) ?? (await drc(context, "kicad.silkscreen", { parity: false, ignoreUnconnected: true }));
				return silkscreenResult(source, context, startedAt);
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

/** `kicad.sch-loads`, `kicad.pcb-loads`, `kicad.erc`, `kicad.drc`, `kicad.drc-placement`, `kicad.parity`, `kicad.silkscreen`, `release.complete`. */
export const checks: CheckDefinition[] = createChecks();
