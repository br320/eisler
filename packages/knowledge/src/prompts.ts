import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { AGENT_ROLES, STAGE_IDS } from "@eisler/contracts";
import type { AgentRole, StageId } from "@eisler/contracts";
import { CONTENT_ROOT } from "./paths.js";

const PLACEHOLDER = /\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g;
const cache = new Map<string, string>();

function readPrompt(relative: string): string {
	let text = cache.get(relative);
	if (text === undefined) {
		const file = path.join(CONTENT_ROOT, "prompts", relative);
		if (!existsSync(file)) throw new Error(`knowledge content is missing prompt file ${file}`);
		text = readFileSync(file, "utf8");
		cache.set(relative, text);
	}
	return text;
}

function fill(template: string, vars: Record<string, string>, what: string): string {
	const missing = new Set<string>();
	const text = template.replace(PLACEHOLDER, (whole, name: string) => {
		const value = vars[name];
		if (value === undefined) missing.add(name);
		return value ?? whole;
	});
	if (missing.size > 0) throw new Error(`${what}: no value for variable(s) ${[...missing].map((name) => `{{${name}}}`).join(", ")}`);
	return text;
}

/** The system prompt of an agent role: who it is, what it may and may not do, how it finishes. */
export function rolePrompt(role: AgentRole): string {
	if (!AGENT_ROLES.includes(role)) throw new Error(`unknown agent role "${String(role)}"; known: ${AGENT_ROLES.join(", ")}`);
	return fill(readPrompt(`roles/${role}.md`), { common: readPrompt("roles/_common.md").trim() }, `role prompt ${role}`);
}

function stageTemplate(stage: StageId): string {
	if (!STAGE_IDS.includes(stage)) throw new Error(`unknown stage "${String(stage)}"; known: ${STAGE_IDS.join(", ")}`);
	return readPrompt(`stages/${stage}.md`).replace("{{reviewPackage}}", readPrompt("stages/_review-package.md").trim());
}

/**
 * Brief variables computed from a supplied one instead of being supplied. `stageDir` is the directory of a stage
 * key under `reviews/` and `checks/`, by the rule of contracts `iterationDir`: `concept:power` → `concept_power`.
 */
const DERIVED: Readonly<Record<string, { readonly from: string; readonly value: (source: string) => string }>> = {
	stageDir: { from: "stageKey", value: (key) => key.replace(/[^a-z0-9._-]+/gi, "_") },
};

/** Names of the variables a caller must supply for a stage's brief (`slug`, `stageKey`, and `item` for per-item stages). */
export function stageBriefVariables(stage: StageId): string[] {
	const used = [...stageTemplate(stage).matchAll(PLACEHOLDER)].map((match) => match[1] ?? "");
	return [...new Set(used.map((name) => DERIVED[name]?.from ?? name))].sort();
}

/**
 * The brief a stage's generator is given: goal, contract, working order, reading list, stage files. Throws when
 * `vars` lacks a variable the template needs; extra variables are ignored.
 */
export function stageBrief(stage: StageId, vars: Record<string, string>): string {
	const missing = stageBriefVariables(stage).filter((name) => vars[name] === undefined);
	if (missing.length > 0) throw new Error(`stage brief ${stage}: no value for variable(s) ${missing.map((name) => `{{${name}}}`).join(", ")}`);
	const derived: Record<string, string> = {};
	for (const [name, rule] of Object.entries(DERIVED)) {
		const source = vars[rule.from];
		if (source !== undefined) derived[name] = rule.value(source);
	}
	return fill(stageTemplate(stage), { ...derived, ...vars }, `stage brief ${stage}`);
}

/**
 * What the critics of a stage are told besides the generic critic brief: the stage's review checklist, or undefined
 * when the stage has none (`prompts/critics/<stage>.md`; also readable as knowledge section `review.<stage>`).
 */
export function criticStageNotes(stage: StageId): string | undefined {
	if (!STAGE_IDS.includes(stage)) throw new Error(`unknown stage "${String(stage)}"; known: ${STAGE_IDS.join(", ")}`);
	const file = path.join(CONTENT_ROOT, "prompts", "critics", `${stage}.md`);
	return existsSync(file) ? readPrompt(`critics/${stage}.md`).trim() : undefined;
}
