import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { countIssues } from "@eisler/contracts";
import type { CheckContext, CheckDefinition, CheckIssue, CheckResult, JsonValue, ProjectPaths, Severity } from "@eisler/contracts";
import { child, children, defaultNetClass, isList, numberValue, stringValue } from "@eisler/kicad-core";
import { minDrillForThickness, projectRuleOrigins, projectRulePatch, renderDesignRules } from "@eisler/knowledge";
import type { FabProfile } from "@eisler/knowledge";
import { toProjectRelative } from "@eisler/store";
import { Board } from "./board.js";
import { ESCAPE_WAIVERS_FILE, escapeReport } from "./escape.js";
import type { EscapeFinding, EscapeReport } from "./escape.js";
import { pointInPolygon } from "./geom.js";
import { overridingRuleProblems, parseCustomRules, readProjectFile, ruleCanary, rulesFile } from "./rules.js";
import { copperNames, readStackup } from "./template.js";
import type { BoardDeps, StackupLayer } from "./types.js";

const TOLERANCE = 1e-6;

class Issues {
	readonly list: CheckIssue[] = [];
	constructor(private readonly path: string) {}
	add(severity: Severity, code: string, message: string, path = this.path): void {
		this.list.push({ code, severity, message, at: { path } });
	}
	error(code: string, message: string, path?: string): void {
		this.add("error", code, message, path);
	}
}

function finish(id: string, title: string, started: number, issues: readonly CheckIssue[], context: CheckContext, tool?: string): CheckResult {
	const counts = countIssues(issues);
	return {
		checkId: id,
		stageKey: context.stageKey,
		title,
		status: counts.error > 0 ? "fail" : "pass",
		summary: counts.error > 0 ? `${counts.error} error(s): ${issues.filter((issue) => issue.severity === "error").slice(0, 3).map((issue) => issue.message).join(" | ")}` : `passed${counts.warning + counts.info > 0 ? ` with ${counts.warning} warning(s), ${counts.info} note(s)` : ""}`,
		issues,
		counts,
		startedAt: new Date(started).toISOString(),
		durationMs: Date.now() - started,
		...(tool === undefined ? {} : { tool }),
	};
}

/** A check that could not look at the board at all is `error`, never a pass. */
function couldNotRun(id: string, title: string, started: number, context: CheckContext, message: string): CheckResult {
	const issues: CheckIssue[] = [{ code: "could-not-run", severity: "error", message }];
	return { ...finish(id, title, started, issues, context), status: "error", summary: message };
}

async function loadBoard(project: ProjectPaths): Promise<Board | string> {
	try {
		return await Board.load(project.kicadBoard);
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

async function checkOutline(context: CheckContext, deps: BoardDeps): Promise<CheckResult> {
	const [id, title, started] = ["pcb.outline", "Board outline is one closed shape", Date.now()];
	const board = await loadBoard(context.project);
	if (typeof board === "string") return couldNotRun(id, title, started, context, board);
	const issues = new Issues(toProjectRelative(context.project, board.path));
	const outline = board.outline();
	if (outline.loops.length === 0) issues.error("outline-missing", "Edge.Cuts holds no closed shape; set the outline with pcb_set_outline");
	else if (!outline.closed) issues.error("outline-open", "Edge.Cuts has lines or arcs that do not join into a closed loop (ends must coincide within 1 µm)");
	const [outer, ...inner] = outline.loops;
	if (outer) {
		const outside = inner.filter((loop) => !loop.every((point) => pointInPolygon(point, outer)));
		if (outside.length > 0) issues.error("outline-multiple", `${outside.length} closed Edge.Cuts shape(s) lie outside the largest one: a board has exactly one outer outline, and cutouts must be inside it`);
	}
	const stats = await deps.kicad.boardStats(board.path);
	if (!stats.hasOutline || stats.areaMm2 === null || !(stats.areaMm2 > 0)) issues.error("kicad-no-outline", "KiCad finds no closed board outline (board statistics report no outline or no area)");
	return finish(id, title, started, issues.list, context, "kicad-cli pcb export stats");
}

const isLaminate = (layer: StackupLayer): boolean => layer.type === "copper" || layer.type === "core" || layer.type === "prepreg";

async function checkStackup(context: CheckContext, deps: BoardDeps): Promise<CheckResult> {
	const [id, title, started] = ["pcb.stackup", "Stackup is complete and symmetric", Date.now()];
	const board = await loadBoard(context.project);
	if (typeof board === "string") return couldNotRun(id, title, started, context, board);
	const issues = new Issues(toProjectRelative(context.project, board.path));
	const stackup = readStackup(board.root);
	const copper = board.copperLayers();
	const expected = copperNames(copper.length);
	if (copper.join() !== expected.join()) issues.error("copper-layers", `The layer table has copper layers ${copper.join(", ")}; a ${copper.length}-layer board needs ${expected.join(", ")}`);
	if (stackup.length === 0) {
		issues.error("stackup-missing", "The board has no stackup in its setup; create it with pcb_create_board");
		return finish(id, title, started, issues.list, context);
	}
	const stackCopper = stackup.filter((layer) => layer.type === "copper").map((layer) => layer.name);
	if (stackCopper.join() !== copper.join()) issues.error("stackup-copper-count", `The stackup lists copper ${stackCopper.join(", ") || "none"} but the layer table has ${copper.join(", ")}`);
	const laminate = stackup.filter(isLaminate);
	laminate.forEach((layer, index) => {
		const mirror = laminate[laminate.length - 1 - index] as StackupLayer;
		if (index >= laminate.length / 2) return;
		const sameThickness = Math.abs((layer.thicknessMm ?? 0) - (mirror.thicknessMm ?? 0)) <= TOLERANCE * 1000;
		if (layer.type !== mirror.type || !sameThickness || (layer.type !== "copper" && layer.material !== mirror.material)) {
			issues.error("stackup-asymmetric", `Stackup is not symmetric: "${layer.name}" (${layer.type}, ${layer.thicknessMm ?? "?"} mm) does not mirror "${mirror.name}" (${mirror.type}, ${mirror.thicknessMm ?? "?"} mm); an asymmetric board warps`);
		}
	});
	const missing = laminate.filter((layer) => !(layer.thicknessMm !== undefined && layer.thicknessMm > 0));
	if (missing.length > 0) issues.error("stackup-thickness-missing", `Stackup layers without a thickness: ${missing.map((layer) => layer.name).join(", ")}`);
	const total = stackup.reduce((sum, layer) => sum + (layer.thicknessMm ?? 0), 0);
	const nominal = board.thickness();
	if (Math.abs(total - nominal) > nominal * 0.1) issues.error("stackup-thickness", `Stackup layers add up to ${total.toFixed(3)} mm but the board thickness is ${nominal} mm (more than 10 % apart)`);
	const fab = deps.fab();
	if (fab.stackups.length === 0) issues.add("info", "fab-stackups-unknown", `Fab profile ${fab.id} lists no standard stackups, so this one is not matched against the fab; state it on the fabrication drawing`);
	else if (!fab.stackups.some((candidate) => candidate.layers === copper.length && Math.abs(candidate.thicknessMm - nominal) <= nominal * 0.1)) {
		issues.error("stackup-not-offered", `No stackup of fab profile ${fab.id} has ${copper.length} layers at ${nominal} mm (offered: ${fab.stackups.map((candidate) => `${candidate.layers}L ${candidate.thicknessMm} mm`).join(", ")})`);
	}
	return finish(id, title, started, issues.list, context);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const dig = (value: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((current, key) => (isRecord(current) ? current[key] : undefined), value);

/** Net-class fields that must not be below a project floor. */
const CLASS_FLOORS: readonly [field: string, floor: string][] = [
	["clearance", "min_clearance"],
	["track_width", "min_track_width"],
	["via_diameter", "min_via_diameter"],
	["via_drill", "min_through_hole_diameter"],
	["diff_pair_width", "min_track_width"],
	["diff_pair_gap", "min_clearance"],
];

function checkProjectRules(issues: Issues, project: unknown, fab: FabProfile, thickness: number, path: string): void {
	const floors = (dig(projectRulePatch(fab), "board", "design_settings", "rules") ?? {}) as Record<string, number>;
	const origins = projectRuleOrigins(fab);
	const rules = dig(project, "board", "design_settings", "rules");
	for (const [key, floor] of Object.entries(floors)) {
		const value = isRecord(rules) ? rules[key] : undefined;
		if (typeof value !== "number") issues.error("project-minimum-missing", `${key} is not set in the project's board rules; the fab minimum is ${floor} mm (fab rule ${origins[key] ?? key}). Run pcb_set_rules`, path);
		else if (value < floor - TOLERANCE) issues.error("project-minimum-below-fab", `${key} is ${value} mm, below the fab minimum ${floor} mm (fab rule ${origins[key] ?? key})`, path);
	}
	const classes = dig(project, "net_settings", "classes");
	if (!Array.isArray(classes) || classes.length === 0) {
		issues.error("net-classes-missing", "The project has no net classes; run pcb_set_rules", path);
		return;
	}
	const required = Object.keys(defaultNetClass());
	const drillFloor = Math.max(floors.min_through_hole_diameter ?? 0, minDrillForThickness(fab, thickness) ?? 0);
	for (const entry of classes.filter(isRecord)) {
		const name = String(entry.name ?? "?");
		const absent = required.filter((field) => !(field in entry));
		if (absent.length > 0) issues.error("net-class-incomplete", `Net class "${name}" lacks ${absent.join(", ")}: KiCad does not default a missing field (a class without clearance switches the clearance check off)`, path);
		for (const [field, floorKey] of CLASS_FLOORS) {
			const floor = field === "via_drill" ? drillFloor : floors[floorKey];
			const value = entry[field];
			if (floor !== undefined && typeof value === "number" && value < floor - TOLERANCE) {
				issues.error("net-class-below-fab", `Net class "${name}" ${field} is ${value} mm, below the fab minimum ${floor} mm (fab rule ${field === "via_drill" && floor > (floors[floorKey] ?? 0) ? "hole.aspect-ratio" : (origins[floorKey] ?? floorKey)})`, path);
			}
		}
	}
}

function checkRuleFile(issues: Issues, text: string | undefined, fab: FabProfile, thickness: number, path: string): void {
	const expected = renderDesignRules(fab);
	if (text === undefined) {
		issues.error("rule-file-missing", "There is no .kicad_dru rule file; run pcb_set_rules", path);
		return;
	}
	if (!text.startsWith(expected)) {
		issues.error("rule-file-fab-block", `The rule file does not begin with the fab rules of profile ${fab.id} unchanged; run pcb_set_rules again (put project rules in extraRules)`, path);
		return;
	}
	try {
		for (const rule of parseCustomRules(text.slice(expected.length))) {
			for (const problem of overridingRuleProblems(rule, fab, thickness)) issues.error(problem.code, `Custom ${problem.message}`, path);
		}
	} catch (error) {
		issues.error("rule-file-syntax", `${error instanceof Error ? error.message : String(error)} — KiCad ignores the whole rule file when it cannot parse it`, path);
	}
}

function checkBoardGeometry(issues: Issues, board: Board, fab: FabProfile): void {
	const k = fab.kicad;
	const setup = child(board.root, "setup");
	const maskExpansion = numberValue(setup && child(setup, "pad_to_mask_clearance")) ?? 0;
	const maskWeb = numberValue(setup && child(setup, "solder_mask_min_width")) ?? 0;
	if (k.solderMaskExpansion !== undefined && maskExpansion < k.solderMaskExpansion - TOLERANCE) issues.error("mask-expansion", `Solder mask expansion (pad_to_mask_clearance) is ${maskExpansion} mm, below the fab's ${k.solderMaskExpansion} mm; run pcb_create_board again`);
	if (k.minSolderMaskWeb !== undefined && maskWeb < k.minSolderMaskWeb - TOLERANCE) issues.error("mask-web", `Solder mask minimum web (solder_mask_min_width) is ${maskWeb} mm, below the fab's ${k.minSolderMaskWeb} mm; run pcb_create_board again`);

	const aspectDrill = minDrillForThickness(fab, board.thickness());
	for (const via of board.vias()) {
		if (aspectDrill !== undefined && via.drill < aspectDrill - TOLERANCE) issues.error("drill-aspect-ratio", `Via at (${via.at.x}, ${via.at.y}) has a ${via.drill} mm drill; a ${board.thickness()} mm board needs at least ${aspectDrill} mm (fab rule hole.aspect-ratio)`);
	}
	for (const footprint of board.footprintNodes()) {
		const ref = stringValue(children(footprint, "property").find((property) => stringValue(property) === "Reference"), 1) ?? "?";
		for (const pad of children(footprint, "pad")) {
			const drill = child(pad, "drill");
			if (!drill) continue;
			const sizes = drill.children.filter((entry) => !isList(entry) && entry.kind === "number").map((entry) => (entry as { value: number }).value);
			const smallest = Math.min(...sizes);
			const plated = pad.children[1] !== undefined && !isList(pad.children[1]) && pad.children[1].value === "thru_hole";
			const label = `${ref} pad "${stringValue(pad) ?? ""}"`;
			const isSlot = drill.children.some((entry) => !isList(entry) && entry.value === "oval") && sizes.length > 1 && sizes[0] !== sizes[1];
			if (isSlot && k.minSlotWidth !== undefined && smallest < k.minSlotWidth - TOLERANCE) issues.error("slot-width", `${label} has a ${smallest} mm wide slot, below the fab minimum ${k.minSlotWidth} mm (fab rule slot.min-width)`);
			if (plated && sizes.length > 0 && aspectDrill !== undefined && smallest < aspectDrill - TOLERANCE) issues.error("drill-aspect-ratio", `${label} has a ${smallest} mm plated hole; a ${board.thickness()} mm board needs at least ${aspectDrill} mm (fab rule hole.aspect-ratio)`);
		}
	}
}

async function checkFabRules(context: CheckContext, deps: BoardDeps): Promise<CheckResult> {
	const [id, title, started] = ["pcb.fab-rules", "Fab rules are in force", Date.now()];
	const board = await loadBoard(context.project);
	if (typeof board === "string") return couldNotRun(id, title, started, context, board);
	const fab = deps.fab();
	const project = context.project;
	const issues = new Issues(toProjectRelative(project, board.path));
	const [projectPath, rulesPath] = [toProjectRelative(project, project.kicadProject), toProjectRelative(project, rulesFile(project))];

	let projectJson: unknown;
	let projectText: string | undefined;
	try {
		projectJson = await readProjectFile(project);
		projectText = projectJson === undefined ? undefined : await readFile(project.kicadProject, "utf8");
	} catch (error) {
		issues.error("project-unreadable", `${error instanceof Error ? error.message : String(error)} — KiCad silently falls back to its defaults for a project file it cannot read`, projectPath);
	}
	if (projectJson === undefined && issues.list.length === 0) issues.error("project-missing", "There is no .kicad_pro project file; run pcb_set_rules", projectPath);
	if (projectJson !== undefined) checkProjectRules(issues, projectJson, fab, board.thickness(), projectPath);
	const rulesText = await readFile(rulesFile(project), "utf8").catch(() => undefined);
	checkRuleFile(issues, rulesText, fab, board.thickness(), rulesPath);
	checkBoardGeometry(issues, board, fab);

	const stats = await deps.kicad.boardStats(board.path);
	const k = fab.kicad;
	const holeFloor = Math.min(k.minViaDrill ?? Number.POSITIVE_INFINITY, k.minThroughHole ?? Number.POSITIVE_INFINITY);
	// A null statistic means the board has nothing of that kind yet: nothing to measure, nothing to fail.
	const measured: readonly [number | null, number | undefined, string][] = [
		[stats.minTrackWidthMm, k.minTrackWidth, "narrowest track"],
		[stats.minClearanceMm, k.minClearance, "smallest track clearance"],
		[stats.minDrillMm, Number.isFinite(holeFloor) ? holeFloor : undefined, "smallest drill"],
	];
	for (const [value, floor, what] of measured) {
		if (value !== null && floor !== undefined && value < floor - TOLERANCE) issues.error("board-below-fab", `The ${what} on the board is ${value} mm, below the fab minimum ${floor} mm`);
	}

	// KiCad says nothing about a rule or project file it cannot parse, so prove both are applied.
	if (projectText !== undefined && rulesText !== undefined) {
		for (const problem of await ruleCanary(project, deps, { projectText, rulesText })) issues.error("rules-not-applied", problem, problem.includes(".kicad_dru") ? rulesPath : projectPath);
	}
	return finish(id, title, started, issues.list, context, "kicad-cli pcb drc / stats");
}

export const ESCAPE_CHECK_ID = "pcb.escape";
const ESCAPE_TITLE = "Every pad can be routed out";

/** One finding as a check issue: an error at the pad, excluded when waived. */
export function escapeIssue(finding: EscapeFinding, boardPath: string): CheckIssue {
	const layer = finding.layers.length === 1 ? { layer: finding.layers[0] as string } : {};
	return {
		code: finding.code,
		severity: "error",
		message: `${finding.message} [waiver key: ${finding.key}]${finding.waived ? ` Waived: ${finding.reason ?? ""}` : ""}`,
		at: { path: boardPath, anchor: { kind: "point", x: finding.at.x, y: finding.at.y, ...layer, uuid: finding.uuid } },
		...(finding.waived ? { excluded: true } : {}),
	};
}

/** Everything the report says besides the findings: stale or unreadable waivers, undecided pads, notes. */
export function escapeSideIssues(report: EscapeReport): CheckIssue[] {
	const issues: CheckIssue[] = [];
	const at = { path: ESCAPE_WAIVERS_FILE };
	if (report.waiverError !== undefined) issues.push({ code: "escape-waivers-invalid", severity: "error", message: `${report.waiverError} No finding was waived.`, at });
	for (const key of report.staleWaivers) issues.push({ code: "stale-waiver", severity: "warning", message: `The waiver "${key}" in ${ESCAPE_WAIVERS_FILE} matches no finding; remove it.`, at });
	if (report.undecided.length > 0) issues.push({ code: "escape-undecided", severity: "info", message: `The search around ${report.undecided.join(", ")} grew too large to finish and was counted as escaping.` });
	for (const note of report.notes) issues.push({ code: "escape-note", severity: "info", message: note });
	return issues;
}

async function checkEscape(context: CheckContext, deps: BoardDeps): Promise<CheckResult> {
	const started = Date.now();
	let report: EscapeReport;
	try {
		report = await escapeReport(context.project, deps);
	} catch (error) {
		return couldNotRun(ESCAPE_CHECK_ID, ESCAPE_TITLE, started, context, error instanceof Error ? error.message : String(error));
	}
	const boardPath = toProjectRelative(context.project, context.project.kicadBoard);
	const issues = [...report.findings.map((finding) => escapeIssue(finding, boardPath)), ...escapeSideIssues(report)];
	const reportFile = join(context.project.state, "kicad", `${ESCAPE_CHECK_ID}.json`);
	await mkdir(join(context.project.state, "kicad"), { recursive: true });
	await writeFile(reportFile, `${JSON.stringify(report, null, 1)}\n`);
	const result = finish(ESCAPE_CHECK_ID, ESCAPE_TITLE, started, issues, context, "eisler pad escape analysis");
	const blocked = report.findings.filter((finding) => !finding.waived);
	const waived = report.findings.length - blocked.length;
	const summary =
		blocked.length > 0
			? `${blocked.length} pad(s) cannot be routed out: ${blocked.slice(0, 12).map((finding) => `${finding.ref}.${finding.pad}`).join(", ")}${blocked.length > 12 ? ", …" : ""}. Run pcb_escape_check with render: true to see them marked.`
			: `all ${report.checkedPads} pads that still need a connection can be routed out${waived > 0 ? ` (${waived} waived)` : ""}`;
	return { ...result, summary: result.status === "fail" && blocked.length === 0 ? result.summary : summary, rawReport: toProjectRelative(context.project, reportFile), data: { checkedPads: report.checkedPads, offBoard: report.offBoard, rules: report.rules } as unknown as JsonValue };
}

/** `pcb.outline`, `pcb.stackup`, `pcb.fab-rules`, `pcb.escape`. */
export function createChecks(deps: BoardDeps): CheckDefinition[] {
	return [
		{ id: "pcb.outline", title: "Board outline is one closed shape", description: "Edge.Cuts forms exactly one closed outer loop with any cutouts inside it, and KiCad reports a board outline with a positive area.", run: (context) => checkOutline(context, deps) },
		{ id: "pcb.stackup", title: "Stackup is complete and symmetric", description: "The stackup has the layer table's copper layers, is symmetric, adds up to the board thickness within 10 %, and matches a fab stackup when the fab profile lists any.", run: (context) => checkStackup(context, deps) },
		{
			id: "pcb.fab-rules",
			title: "Fab rules are in force",
			description: "Project rule minimums and every net class are at or above the fab profile, the rule file starts with the fab's custom rules and no rule after them overrides a constraint unconditionally, below the fab minimum or with a lowered severity, mask values and drills fit the fab, and a probe confirms KiCad really applies both files.",
			run: (context) => checkFabRules(context, deps),
		},
		{
			id: ESCAPE_CHECK_ID,
			title: ESCAPE_TITLE,
			description: `Every pad that still needs a connection (its net has another pad or a zone, and no track, via or fill of the net touches it yet) on a footprint inside the outline can be routed out: a track of the net-class width, necked to the pad's narrow side and never below the board minimum, at the net-class clearance, can leave it and get max(1 mm, 2 × pad pitch, at most 2 mm) away on its layer without crossing another net's pads, tracks, vias or holes (through-hole pads block every layer), the board edge clearance or a keepout; or a minimum via fits within that reach, clear on every copper layer, and the track gets out from it on another layer. Unfilled and filled zones never block. A pad that is hemmed in on purpose is waived in ${ESCAPE_WAIVERS_FILE} with its key and a reason.`,
			run: (context) => checkEscape(context, deps),
		},
	];
}
