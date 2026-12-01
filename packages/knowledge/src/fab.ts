import { fabRuleFor } from "./content.js";
import type { FabProfile, KicadConstraintKey } from "./types.js";

/** A `.kicad_pro` `board.design_settings.rules` key and the profile constraints it is the floor for. */
interface ProjectFloor {
	setting: string;
	/** When the project has one key for two profile constraints, the smaller value goes into the project. */
	keys: readonly KicadConstraintKey[];
}

/**
 * Minimums the project file holds. KiCad applies these as floors: a net class or a later custom rule can ask for
 * more and still be checked. Keys were read from a project saved by KiCad 10.0.5.
 */
const PROJECT_FLOORS: readonly ProjectFloor[] = [
	{ setting: "min_track_width", keys: ["minTrackWidth"] },
	{ setting: "min_clearance", keys: ["minClearance"] },
	{ setting: "min_via_diameter", keys: ["minViaDiameter"] },
	{ setting: "min_through_hole_diameter", keys: ["minViaDrill", "minThroughHole"] },
	{ setting: "min_via_annular_width", keys: ["minAnnularRing", "minPadAnnularRing"] },
	{ setting: "min_hole_to_hole", keys: ["minHoleToHole"] },
	{ setting: "min_hole_clearance", keys: ["minHoleClearance"] },
	{ setting: "min_copper_edge_clearance", keys: ["copperToEdge"] },
	{ setting: "min_text_thickness", keys: ["minSilkLineWidth"] },
	{ setting: "min_text_height", keys: ["minSilkTextHeight"] },
];

interface CustomRule {
	key: KicadConstraintKey;
	condition: string;
	/** The constraint clause for a limit already formatted in mm. */
	constraint: (limit: string) => string;
	/** Emit even when the project floor carries the same value, because the floor does not cover these objects. */
	always?: boolean;
}

const PLATED_PAD = "A.Type == 'Pad' && A.isPlated()";

/**
 * The only constraints written as KiCad custom rules: those the project file cannot express. A matching custom
 * rule *replaces* net-class and board-setup values for its constraint type (KiCad 10.0.5: an unconditional
 * `clearance` rule at the fab minimum silenced a 0.5 mm net-class clearance), so a fab minimum must never be an
 * unconditional custom rule. Each rule here is conditional and tighter than the project floor it sits on.
 */
const CUSTOM_RULES: readonly CustomRule[] = [
	{ key: "minViaDrill", condition: "A.Type == 'Via'", constraint: (limit) => `hole_size (min ${limit})` },
	{ key: "minThroughHole", condition: PLATED_PAD, constraint: (limit) => `hole_size (min ${limit})` },
	{ key: "minAnnularRing", condition: "A.Type == 'Via'", constraint: (limit) => `annular_width (min ${limit})` },
	{ key: "minPadAnnularRing", condition: PLATED_PAD, constraint: (limit) => `annular_width (min ${limit})` },
	// The project's min_text_thickness covers text only. Fill-only shapes (stroke width 0) are not lines.
	{ key: "minSilkLineWidth", condition: "A.Type == 'Graphic' && A.existsOnLayer('?.SilkS')", constraint: (limit) => `assertion "A.Line_Width == 0mm || A.Line_Width >= ${limit}"`, always: true },
];

/** Constraints neither the project minimums nor a custom rule can hold. */
const NOT_IN_KICAD_RULES: Partial<Record<KicadConstraintKey, string>> = {
	solderMaskExpansion: "board setup: solder mask expansion (pad_to_mask_clearance)",
	minSolderMaskWeb: "board setup: solder mask minimum web width (solder_mask_min_width)",
	minSlotWidth: "no KiCad constraint; checked by pcb.fab-rules against oval drills and Edge.Cuts slots",
};

function mm(value: number): string {
	return `${Number(value.toFixed(4))}mm`;
}

function smallest(values: readonly (number | undefined)[]): number | undefined {
	const defined = values.filter((value) => value !== undefined);
	return defined.length === 0 ? undefined : Math.min(...defined);
}

function floorFor(key: KicadConstraintKey): ProjectFloor | undefined {
	return PROJECT_FLOORS.find((floor) => floor.keys.includes(key));
}

function floorValue(profile: FabProfile, floor: ProjectFloor): number | undefined {
	return smallest(floor.keys.map((key) => profile.kicad[key]));
}

/** The name a DRC violation shows for a fab rule: `fab:<profile>:<rule id>`. */
export function designRuleName(profile: FabProfile, key: KicadConstraintKey): string {
	return `fab:${profile.id}:${fabRuleFor(profile, key)?.id ?? key}`;
}

function customRulesFor(profile: FabProfile): CustomRule[] {
	return CUSTOM_RULES.filter((rule) => {
		const value = profile.kicad[rule.key];
		if (value === undefined) return false;
		const floor = floorFor(rule.key);
		const projectValue = floor === undefined ? undefined : floorValue(profile, floor);
		return rule.always === true || projectValue === undefined || value > projectValue;
	});
}

/** The profile constraints `renderDesignRules` writes as custom rules (the rest are project minimums). */
export function customRuleKeys(profile: FabProfile): KicadConstraintKey[] {
	return customRulesFor(profile).map((rule) => rule.key);
}

/**
 * Text of a `.kicad_dru` file for the fab's minimums: `(version 1)`, then one conditional rule for each constraint
 * the project file cannot express, then comments saying where every other constraint lives. Deterministic, so a
 * project file can be checked to still begin with it.
 *
 * It is only half of the fab rules: the floors (track, clearance, via, hole, edge, text) are the project minimums
 * from `projectRulePatch` and must be written too. They are deliberately not custom rules, because a matching
 * custom rule replaces stricter net-class and board-setup values instead of adding a floor under them.
 *
 * KiCad ignores a rule file with a syntax error **silently** (exit 0, no message, no rule applied), so callers
 * that add rules after this block must confirm the rules took effect, not just that DRC ran.
 */
export function renderDesignRules(profile: FabProfile): string {
	const lines = [
		"(version 1)",
		`# Fab minimums: ${profile.fab} ${profile.tier}, profile ${profile.id}, source pages retrieved ${profile.retrievedAt}.`,
		"# Generated by @eisler/knowledge renderDesignRules(); do not edit this block. Add project rules after it.",
		"# Never add an unconditional rule for clearance, track_width, hole_clearance, edge_clearance, hole_to_hole or",
		"# via_diameter: it would replace stricter net-class and board-setup values. Those floors are project minimums.",
	];
	const custom = customRulesFor(profile);
	for (const rule of custom) {
		const value = profile.kicad[rule.key];
		if (value === undefined) continue;
		lines.push(`(rule "${designRuleName(profile, rule.key)}"`, `\t(condition "${rule.condition}")`, `\t(constraint ${rule.constraint(mm(value))}))`);
	}
	for (const floor of PROJECT_FLOORS) {
		for (const key of floor.keys) {
			const value = profile.kicad[key];
			const rule = custom.find((candidate) => candidate.key === key);
			if (value === undefined || (rule !== undefined && rule.always !== true)) continue;
			lines.push(`# ${designRuleName(profile, key)} = ${mm(value)} is ${rule === undefined ? "" : "also "}the project minimum ${floor.setting}${rule === undefined ? ", not a custom rule" : ""}.`);
		}
	}
	for (const [key, where] of Object.entries(NOT_IN_KICAD_RULES) as [KicadConstraintKey, string][]) {
		const value = profile.kicad[key];
		if (value !== undefined) lines.push(`# ${designRuleName(profile, key)} = ${mm(value)} is not a custom rule (${where}).`);
	}
	return `${lines.join("\n")}\n`;
}

/**
 * Patch for kicad-core `patchProject()`: the profile's minimums as `.kicad_pro` `board.design_settings.rules`.
 * These are the fab floors; `renderDesignRules` adds only what the project cannot say. The project has one
 * through-hole minimum and one annular minimum for vias and pads alike, so the smaller of each pair goes here and
 * a conditional custom rule holds the larger.
 */
export function projectRulePatch(profile: FabProfile): Record<string, unknown> {
	const rules: Record<string, number> = {};
	for (const floor of PROJECT_FLOORS) {
		const value = floorValue(profile, floor);
		if (value !== undefined) rules[floor.setting] = value;
	}
	return { board: { design_settings: { rules } } };
}

/**
 * The fab rule behind each project minimum, e.g. `{ min_track_width: "trace.outer-1oz.min-width" }`. KiCad reports
 * a floor violation as "board setup constraints …" without a rule name; this maps it back to the profile.
 */
export function projectRuleOrigins(profile: FabProfile): Record<string, string> {
	const origins: Record<string, string> = {};
	for (const floor of PROJECT_FLOORS) {
		const value = floorValue(profile, floor);
		const key = floor.keys.find((candidate) => profile.kicad[candidate] === value);
		const rule = key === undefined ? undefined : fabRuleFor(profile, key);
		if (rule !== undefined) origins[floor.setting] = rule.id;
	}
	return origins;
}

/** Smallest plated hole the fab's aspect-ratio limit allows in a board of the given thickness, or undefined. */
export function minDrillForThickness(profile: FabProfile, boardThicknessMm: number): number | undefined {
	const ratio = profile.rules.find((rule) => rule.id === "hole.aspect-ratio")?.valueRatio;
	return ratio === undefined ? undefined : Math.round((boardThicknessMm / ratio) * 1e4) / 1e4;
}

function ruleValue(rule: FabProfile["rules"][number]): string {
	const parts: string[] = [];
	if (rule.valueIn !== undefined && rule.valueMm !== undefined) parts.push(`${rule.valueIn}" (${rule.valueMm} mm)`);
	else if (rule.valueMm !== undefined) parts.push(`${rule.valueMm} mm`);
	if (rule.valueText !== undefined) parts.push(rule.valueText);
	else if (rule.valueRatio !== undefined) parts.push(`${rule.valueRatio}:1`);
	return parts.join("; ");
}

/** The profile as text for an agent: every rule with its value, provenance and where it came from. */
export function describeFabProfile(profile: FabProfile): string {
	const lines = [`# Fab rules: ${profile.fab} — ${profile.tier} (profile ${profile.id})`, "", `Source pages retrieved ${profile.retrievedAt}. ${profile.selectionPolicy ?? ""}`.trim(), "", "## KiCad constraints (mm)", ""];
	for (const [key, value] of Object.entries(profile.kicad)) lines.push(`- ${key}: ${value} mm — rule ${fabRuleFor(profile, key as KicadConstraintKey)?.id ?? "?"}`);
	lines.push("", "## Rules", "");
	for (const rule of profile.rules) {
		lines.push(`- **${rule.id}** [${rule.provenance}] ${rule.description} Value: ${ruleValue(rule)}.${rule.basis === undefined ? "" : ` Basis: ${rule.basis}`} Source: ${rule.source.document}${rule.source.locator === undefined ? "" : `, ${rule.source.locator}`}.`);
	}
	lines.push("", "## Stackups", "");
	if (profile.stackups.length === 0) lines.push("None recorded: the fab's standard stackups were not readable (see open questions). Design a symmetric stackup from the thickness options and prepreg guidance above and state it on the fabrication drawing.");
	for (const stackup of profile.stackups) {
		const plies = stackup.layerStack === undefined ? "" : ` Plies (top to bottom, mm): ${stackup.layerStack.map((ply) => `${ply.kind}${ply.material === undefined ? "" : ` ${ply.material}`} ${ply.thicknessMm}`).join(" / ")}.`;
		lines.push(`- ${stackup.id} [${stackup.provenance}]: ${stackup.layers} layers, ${stackup.thicknessMm} mm, outer ${stackup.copperOz.outer} oz${stackup.copperOz.inner === undefined ? "" : `, inner ${stackup.copperOz.inner} oz`}${stackup.note === undefined ? "" : ` — ${stackup.note}`}${plies}`);
	}
	if (profile.openQuestions !== undefined && profile.openQuestions.length > 0) lines.push("", "## Open questions for the fab", "", ...profile.openQuestions.map((question) => `- ${question}`));
	return `${lines.join("\n")}\n`;
}
