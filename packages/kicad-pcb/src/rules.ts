import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { KICAD_FORMAT } from "@eisler/contracts";
import type { ProjectPaths } from "@eisler/contracts";
import { child, children, defaultNetClass, isList, list, newProject, parse, patchProject, readProject, serialize, stringValue, sym, writeProject } from "@eisler/kicad-core";
import type { KicadProject, List, Node } from "@eisler/kicad-core";
import { checkData } from "@eisler/kicad-runner";
import { customRuleKeys, designRuleName, fabRuleFor, minDrillForThickness, projectRuleOrigins, projectRulePatch, renderDesignRules } from "@eisler/knowledge";
import type { FabProfile, KicadConstraintKey } from "@eisler/knowledge";
import { writeFileAtomic } from "@eisler/store";
import type { BoardDeps, NetClass, SetRulesInput } from "./types.js";

/**
 * Constraint types for which a matching custom rule replaces net-class and board-setup values (knowledge notes,
 * "Fab rules in KiCad"). A rule with one of these and no condition would silence every net class, and a conditional
 * one with a `(min …)` below the fab value silences the fab minimum for whatever it matches.
 */
export const OVERRIDING_CONSTRAINTS = ["clearance", "track_width", "via_diameter", "hole_size", "annular_width", "edge_clearance", "hole_clearance", "hole_to_hole"] as const;

const fabRuleName = (fab: FabProfile, key: Parameters<typeof fabRuleFor>[1]): string => `fab rule ${fabRuleFor(fab, key)?.id ?? key}`;

export const rulesFile = (project: ProjectPaths): string => project.kicadBoard.replace(/\.kicad_pcb$/, ".kicad_dru");

export interface RuleLimit {
	/** Constraint type, e.g. `edge_clearance`. */
	type: string;
	/** The `(min …)` value as written (`0.2mm`); absent when the constraint sets no minimum. */
	min?: string;
}

export interface CustomRuleInfo {
	name: string;
	conditional: boolean;
	/** The condition expressions, joined; empty when there is none. */
	condition: string;
	/** `(severity …)` as written; absent = KiCad's default (error). */
	severity?: string;
	constraints: string[];
	limits: RuleLimit[];
}

const atomString = (node: Node | undefined): string | undefined => (node === undefined || isList(node) ? undefined : node.kind === "number" ? node.raw : String(node.value));

/** Reads the rules of a `.kicad_dru` text (without its `(version 1)` line requirement). Throws on a syntax error. */
export function parseCustomRules(text: string): CustomRuleInfo[] {
	const body = text.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
	let root: List;
	try {
		root = parse(`(rules\n${body}\n)`);
	} catch (error) {
		throw new Error(`custom rules are not valid KiCad rule syntax: ${error instanceof Error ? error.message : String(error)}`);
	}
	const unknown = root.children.find((entry) => !isList(entry) || (entry.tag !== "rule" && entry.tag !== "version"));
	if (unknown !== undefined) throw new Error(`custom rules may only contain (rule …) forms; found ${isList(unknown) ? `(${unknown.tag} …)` : `"${String(unknown.value)}"`}`);
	return children(root, "rule").map((rule) => {
		const limits = children(rule, "constraint").map((constraint): RuleLimit => {
			const min = atomString(child(constraint, "min")?.children[0]);
			return { type: stringValue(constraint) ?? "", ...(child(constraint, "min") === undefined ? {} : { min: min ?? "" }) };
		});
		const severity = atomString(child(rule, "severity")?.children[0]);
		return {
			name: stringValue(rule) ?? "",
			conditional: children(rule, "condition").length > 0,
			condition: children(rule, "condition").map((condition) => stringValue(condition) ?? "").join(" && "),
			...(severity === undefined ? {} : { severity }),
			constraints: limits.map((limit) => limit.type),
			limits,
		};
	});
}

const UNIT_MM: Record<string, number> = { mm: 1, mil: 0.0254, in: 25.4, um: 0.001 };

/** A length of the rule language (`0.2mm`, `8mil`, `0.01in`) in millimetres; nothing for anything else. */
export function ruleLengthMm(text: string): number | undefined {
	const match = /^(\d+\.?\d*|\.\d+)(mm|mil|in|um)$/.exec(text.trim());
	return match ? Number(match[1]) * (UNIT_MM[match[2] as string] as number) : undefined;
}

interface Floor {
	mm: number;
	rule: string;
}

/**
 * The smallest `(min …)` a custom rule may give a constraint: the fab value the rule would replace. Rules later in
 * the file outrank the fab block's two plated-pad rules, so `hole_size` and `annular_width` are held to the pad
 * values unless the condition visibly limits the rule to vias.
 */
function overrideFloor(type: string, condition: string, fab: FabProfile, thicknessMm: number): Floor | undefined {
	const viasOnly = /\bA\.Type\s*==\s*'Via'/.test(condition) && !condition.includes("||");
	const fabValue = (key: KicadConstraintKey): Floor[] => {
		const mm = fab.kicad[key];
		return mm === undefined ? [] : [{ mm, rule: fabRuleName(fab, key) }];
	};
	const aspect = minDrillForThickness(fab, thicknessMm);
	const candidates: Record<string, () => Floor[]> = {
		clearance: () => fabValue("minClearance"),
		track_width: () => fabValue("minTrackWidth"),
		via_diameter: () => fabValue("minViaDiameter"),
		edge_clearance: () => fabValue("copperToEdge"),
		hole_clearance: () => fabValue("minHoleClearance"),
		hole_to_hole: () => fabValue("minHoleToHole"),
		hole_size: () => [...fabValue("minViaDrill"), ...(aspect === undefined ? [] : [{ mm: aspect, rule: `fab rule hole.aspect-ratio on a ${thicknessMm} mm board` }]), ...(viasOnly ? [] : fabValue("minThroughHole"))],
		annular_width: () => [...fabValue("minAnnularRing"), ...(viasOnly ? [] : fabValue("minPadAnnularRing"))],
	};
	return (candidates[type]?.() ?? []).reduce<Floor | undefined>((highest, floor) => (highest === undefined || floor.mm > highest.mm ? floor : highest), undefined);
}

export interface RuleProblem {
	code: "rule-unconditional-override" | "rule-below-fab" | "rule-severity";
	message: string;
}

/**
 * Why a custom rule would take a fab minimum out of force, or nothing. Measured on KiCad 10.0.5: a matching rule
 * replaces the board-setup minimum of its constraint also when it is conditional (`edge_clearance (min 0.01mm)`
 * for one net class removed that class's edge violation); a rule without `(min …)` keeps the board minimum; and
 * `(severity ignore)` hides the violations of everything the rule matches.
 */
export function overridingRuleProblems(rule: CustomRuleInfo, fab: FabProfile, thicknessMm: number): RuleProblem[] {
	const overriding = rule.limits.filter((limit) => (OVERRIDING_CONSTRAINTS as readonly string[]).includes(limit.type));
	if (overriding.length === 0) return [];
	const types = [...new Set(overriding.map((limit) => limit.type))].join(", ");
	if (!rule.conditional) {
		return [{ code: "rule-unconditional-override", message: `rule "${rule.name}" sets ${types} without a (condition …): in KiCad a matching custom rule replaces the net-class and board-setup values, so an unconditional one would silence every net class and the fab minimums. Add a condition (net class, layer, area), e.g. (condition "A.NetClass == 'Power'")` }];
	}
	const problems: RuleProblem[] = [];
	if (rule.severity !== undefined && rule.severity !== "error") {
		problems.push({ code: "rule-severity", message: `rule "${rule.name}" sets ${types} with (severity ${rule.severity}): the rule replaces the board minimum for what it matches, so its violations — fab minimums included — would no longer be errors. Remove the (severity …)` });
	}
	for (const limit of overriding) {
		if (limit.min === undefined) continue;
		const floor = overrideFloor(limit.type, rule.condition, fab, thicknessMm);
		const value = ruleLengthMm(limit.min);
		if (value === undefined) problems.push({ code: "rule-below-fab", message: `rule "${rule.name}": ${limit.type} (min ${limit.min}) is not a plain length, so it cannot be compared with the fab minimum; write a number with a unit (mm, mil or in), e.g. (min 0.2mm)` });
		else if (floor !== undefined && value < floor.mm - 1e-9) {
			problems.push({ code: "rule-below-fab", message: `rule "${rule.name}": ${limit.type} (min ${limit.min}) is below the fab minimum ${floor.mm} mm (${floor.rule}). A custom rule replaces the board minimum for what it matches, also with a condition, so its minimum must be at least the fab's` });
		}
	}
	return problems;
}

/** Why `extraRules` cannot be accepted, or nothing. */
export function extraRuleProblems(extraRules: string, fab: FabProfile, thicknessMm: number): string[] {
	const problems: string[] = [];
	if (/^\s*\(version\b/m.test(extraRules)) problems.push("extraRules must not contain a (version …) line; the rule file already starts with one");
	let rules: CustomRuleInfo[];
	try {
		rules = parseCustomRules(extraRules.replace(/^\s*\(version\b[^)]*\)/m, ""));
	} catch (error) {
		return [...problems, error instanceof Error ? error.message : String(error)];
	}
	for (const rule of rules) {
		if (rule.name === "") problems.push("every rule needs a name: (rule \"name\" …)");
		if (rule.name.startsWith("fab:")) problems.push(`rule name "${rule.name}" uses the reserved prefix "fab:"`);
		if (rule.constraints.length === 0) problems.push(`rule "${rule.name}" has no (constraint …)`);
		problems.push(...overridingRuleProblems(rule, fab, thicknessMm).map((problem) => problem.message));
	}
	return problems;
}

/** Why a requested net class is below what the fab builds, each naming the fab rule; empty when it is fine. */
export function netClassProblems(netClass: NetClass, fab: FabProfile, thicknessMm: number): string[] {
	const problems: string[] = [];
	const k = fab.kicad;
	const below = (what: string, value: number, limit: number | undefined, rule: string): void => {
		if (limit !== undefined && value < limit - 1e-9) problems.push(`net class "${netClass.name}": ${what} ${value} mm is below the fab minimum ${limit} mm (${rule})`);
	};
	for (const [field, value] of Object.entries(netClass)) {
		if (field !== "name" && value !== undefined && !(typeof value === "number" && Number.isFinite(value) && value > 0)) problems.push(`net class "${netClass.name}": ${field} must be a positive number of millimetres`);
	}
	if (problems.length > 0) return problems;
	below("track width", netClass.trackWidthMm, k.minTrackWidth, fabRuleName(fab, "minTrackWidth"));
	below("clearance", netClass.clearanceMm, k.minClearance, fabRuleName(fab, "minClearance"));
	below("via diameter", netClass.viaDiameterMm, k.minViaDiameter, fabRuleName(fab, "minViaDiameter"));
	below("via drill", netClass.viaDrillMm, k.minViaDrill, fabRuleName(fab, "minViaDrill"));
	below("via drill", netClass.viaDrillMm, minDrillForThickness(fab, thicknessMm), `fab rule hole.aspect-ratio on a ${thicknessMm} mm board`);
	below("via annular ring", (netClass.viaDiameterMm - netClass.viaDrillMm) / 2, k.minAnnularRing, fabRuleName(fab, "minAnnularRing"));
	if (netClass.diffPairWidthMm !== undefined) below("differential pair width", netClass.diffPairWidthMm, k.minTrackWidth, fabRuleName(fab, "minTrackWidth"));
	if (netClass.diffPairGapMm !== undefined) below("differential pair gap", netClass.diffPairGapMm, k.minClearance, fabRuleName(fab, "minClearance"));
	return problems;
}

/** A complete KiCad net class (all 17 fields): KiCad does not default a field that is absent. */
function kicadNetClass(netClass: NetClass): Record<string, unknown> {
	return defaultNetClass({
		name: netClass.name,
		track_width: netClass.trackWidthMm,
		clearance: netClass.clearanceMm,
		via_diameter: netClass.viaDiameterMm,
		via_drill: netClass.viaDrillMm,
		...(netClass.diffPairWidthMm === undefined ? { diff_pair_width: netClass.trackWidthMm } : { diff_pair_width: netClass.diffPairWidthMm }),
		...(netClass.diffPairGapMm === undefined ? { diff_pair_gap: Math.max(netClass.clearanceMm, 0.25) } : { diff_pair_gap: netClass.diffPairGapMm, diff_pair_via_gap: netClass.diffPairGapMm }),
		// A class that is not Default must outrank it; KiCad gives Default the lowest priority (INT_MAX).
		...(netClass.name === "Default" ? {} : { priority: 0 }),
	});
}

export async function readProjectFile(project: ProjectPaths): Promise<KicadProject | undefined> {
	try {
		return readProject(await readFile(project.kicadProject, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw new Error(`${project.kicadProject} is not a readable KiCad project: ${error instanceof Error ? error.message : String(error)}`);
	}
}

export interface RuleFiles {
	projectText: string;
	rulesText: string;
}

/** The `.kicad_pro` and `.kicad_dru` texts for a rule set. Throws listing every problem when the input is refused. */
export function buildRuleFiles(existing: KicadProject | undefined, slug: string, input: SetRulesInput, fab: FabProfile, thicknessMm: number): RuleFiles {
	const problems: string[] = [];
	if (!Array.isArray(input.netClasses)) throw new Error("netClasses must be an array (it may be empty: the Default class is always written)");
	const names = input.netClasses.map((netClass) => netClass.name);
	for (const name of names) {
		if (typeof name !== "string" || name.trim() === "") problems.push("every net class needs a name");
		else if (names.indexOf(name) !== names.lastIndexOf(name)) problems.push(`net class "${name}" is listed more than once`);
	}
	for (const netClass of input.netClasses) problems.push(...netClassProblems(netClass, fab, thicknessMm));
	for (const assignment of input.assignments ?? []) {
		if (assignment.netClass !== "Default" && !names.includes(assignment.netClass)) problems.push(`assignment "${assignment.pattern}" names net class "${assignment.netClass}", which is not in netClasses`);
		if (typeof assignment.pattern !== "string" || assignment.pattern === "") problems.push("every assignment needs a pattern (a net name; * and ? are wildcards)");
	}
	if (input.extraRules !== undefined && input.extraRules.trim() !== "") problems.push(...extraRuleProblems(input.extraRules, fab, thicknessMm));
	if (problems.length > 0) throw new Error(`Rules refused:\n- ${[...new Set(problems)].join("\n- ")}`);

	const classes = [...(names.includes("Default") ? [] : [defaultNetClass()]), ...input.netClasses.map(kicadNetClass)];
	const patterns = (input.assignments ?? []).map((assignment) => ({ netclass: assignment.netClass, pattern: assignment.pattern }));
	const project = patchProject(patchProject(existing ?? newProject(slug), projectRulePatch(fab)), { net_settings: { classes, netclass_patterns: patterns } });
	const extra = input.extraRules?.trim() ?? "";
	return { projectText: writeProject(project), rulesText: `${renderDesignRules(fab)}${extra === "" ? "" : `# Project rules (pcb_set_rules extraRules).\n${extra}\n`}` };
}

// ── canary ───────────────────────────────────────────────────────────

const CANARY_DIR = "pcb-rule-canary";

interface Probe {
	/** Board items that must violate. */
	nodes: List[];
	/** What must appear in a violation for the rule to count as loaded. */
	expect: (description: string) => boolean;
	what: string;
}

function customRuleProbe(fab: FabProfile): Probe | undefined {
	const keys = customRuleKeys(fab);
	const silk = fab.kicad.minSilkLineWidth;
	if (keys.includes("minSilkLineWidth") && silk !== undefined) {
		const name = designRuleName(fab, "minSilkLineWidth");
		const line = list("gr_line", list("start", 100, 120), list("end", 110, 120), list("stroke", list("width", Math.round(silk * 500) / 1000), list("type", sym("default"))), list("layer", "F.SilkS"), list("uuid", "00000000-0000-4000-8000-0000000000c1"));
		return { nodes: [line], expect: (description) => description.includes(name), what: `custom rule "${name}"` };
	}
	const hole = fab.kicad.minThroughHole;
	if (keys.includes("minThroughHole") && hole !== undefined) {
		const name = designRuleName(fab, "minThroughHole");
		const drill = Math.round(hole * 500) / 1000;
		const pad = list("pad", "1", sym("thru_hole"), sym("circle"), list("at", 0, 0), list("size", drill + 1, drill + 1), list("drill", drill), list("layers", "*.Cu", "*.Mask"), list("uuid", "00000000-0000-4000-8000-0000000000c3"));
		const footprint = list("footprint", "canary:pad", list("layer", "F.Cu"), list("uuid", "00000000-0000-4000-8000-0000000000c2"), list("at", 100, 120), list("attr", sym("through_hole"), sym("board_only")), pad);
		return { nodes: [footprint], expect: (description) => description.includes(name), what: `custom rule "${name}"` };
	}
	return undefined;
}

function floorProbe(fab: FabProfile): Probe | undefined {
	const width = fab.kicad.minTrackWidth;
	if (width === undefined) return undefined;
	const origin = projectRuleOrigins(fab).min_track_width ?? "min_track_width";
	const track = list("segment", list("start", 100, 100), list("end", 110, 100), list("width", Math.round(width * 500) / 1000), list("layer", "F.Cu"), list("net", "CANARY"), list("uuid", "00000000-0000-4000-8000-0000000000c0"));
	return { nodes: [track], expect: (description) => /board setup constraints/i.test(description), what: `project minimum min_track_width (fab rule ${origin})` };
}

function canaryBoard(probes: Probe[]): string {
	const root = list(
		"kicad_pcb",
		list("version", KICAD_FORMAT.board),
		list("generator", KICAD_FORMAT.generator),
		list("generator_version", KICAD_FORMAT.generatorVersion),
		list("general", list("thickness", 1.6)),
		list("paper", "A4"),
		list("layers", list("0", "F.Cu", sym("signal")), list("2", "B.Cu", sym("signal")), list("5", "F.SilkS", sym("user")), list("1", "F.Mask", sym("user")), list("3", "B.Mask", sym("user")), list("25", "Edge.Cuts", sym("user"))),
		list("gr_rect", list("start", 80, 80), list("end", 130, 140), list("stroke", list("width", 0.1), list("type", sym("default"))), list("fill", sym("no")), list("layer", "Edge.Cuts"), list("uuid", "00000000-0000-4000-8000-0000000000ce")),
		...probes.flatMap((probe) => probe.nodes),
	);
	return serialize(root);
}

/**
 * KiCad ignores a malformed `.kicad_dru` or `.kicad_pro` without a word. This runs DRC on a probe board beside
 * copies of the given rule texts; each probe breaks one fab rule and the rule's name must show up. Returns what
 * did not: an empty list means both files were read and applied.
 */
export async function ruleCanary(project: ProjectPaths, deps: BoardDeps, files: RuleFiles): Promise<string[]> {
	const fab = deps.fab();
	const probes = [customRuleProbe(fab), floorProbe(fab)].filter((probe) => probe !== undefined);
	if (probes.length === 0) return [];
	const dir = join(project.state, CANARY_DIR);
	await rm(dir, { recursive: true, force: true });
	await mkdir(dir, { recursive: true });
	try {
		const board = join(dir, "canary.kicad_pcb");
		await writeFileAtomic(board, canaryBoard(probes));
		await writeFileAtomic(join(dir, "canary.kicad_pro"), files.projectText);
		await writeFileAtomic(join(dir, "canary.kicad_dru"), files.rulesText);
		const result = await deps.kicad.drc(board, { parity: false });
		if (result.status === "error") return [`KiCad could not check the rule probe: ${result.summary}`];
		const descriptions = (checkData(result)?.violations ?? []).map((violation) => violation.description);
		return probes.filter((probe) => !descriptions.some(probe.expect)).map((probe) => `KiCad did not apply ${probe.what}: a probe that breaks it raised no such violation, so the ${probe.what.startsWith("custom") ? ".kicad_dru" : ".kicad_pro"} file was ignored (KiCad does this silently for a file it cannot parse)`);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
