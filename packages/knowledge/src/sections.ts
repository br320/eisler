import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { LibraryItemKind } from "@eisler/contracts";
import { checklist, DEFAULT_FAB_PROFILE, fabProfile, fabProfileIds, isEnforceable, ruleScope, styleRules } from "./content.js";
import { describeFabProfile } from "./fab.js";
import { CONTENT_ROOT, PACKAGE_ROOT, SOURCES_ROOT } from "./paths.js";
import { readSourceRegistry, sourceText } from "./sources.js";
import { ITEM_CLASSES, LIBRARY_ITEM_KINDS } from "./types.js";
import type { ChecklistItem, KnowledgeSection, RuleScope, StyleRule } from "./types.js";

/**
 * Markdown content directories and the id prefix of their sections. The critics' stage checklists are sections too
 * (`review.<stage>`), so a generator can read the standard its stage is reviewed against.
 */
const MARKDOWN_DIRECTORIES = [
	{ directory: "design", prefix: "design" },
	{ directory: "iec", prefix: "iec" },
	{ directory: "prompts/critics", prefix: "review" },
] as const;

function markdownSections(): KnowledgeSection[] {
	return MARKDOWN_DIRECTORIES.flatMap(({ directory, prefix }) =>
		readdirSync(path.join(CONTENT_ROOT, directory))
			.filter((name) => name.endsWith(".md"))
			.sort()
			.map((name) => {
				const file = path.join(CONTENT_ROOT, directory, name);
				const text = readFileSync(file, "utf8");
				const base = name.slice(0, -".md".length);
				const title = /^#\s+(.+)$/m.exec(text)?.[1];
				if (title === undefined) throw new Error(`invalid knowledge content ${file}: no "# title" line`);
				return { id: `${prefix}.${base}`, title, path: path.relative(PACKAGE_ROOT, file), tags: [prefix, ...base.split("-")], text };
			}),
	);
}

function checkText(rule: StyleRule): string {
	if (rule.check === undefined) return "";
	const value = Array.isArray(rule.check.value) ? rule.check.value.join(" | ") : String(rule.check.value);
	return ` Check: ${rule.check.property} ${rule.check.kind} ${value}${rule.check.unit === undefined ? "" : ` ${rule.check.unit}`}.`;
}

const SCOPE_NOUNS: Record<RuleScope, string> = { "library-item": "library item", "placed-symbol": "placed symbol", "part-number": "part number", schematic: "schematic" };

/** One rule as a line of guidance, labelled so an agent knows whether it binds. */
export function describeStyleRule(rule: StyleRule): string {
	const scope = ruleScope(rule);
	const checker = scope === "library-item" ? "enforced by lint" : `checked on a ${SCOPE_NOUNS[scope]}, not by library lint`;
	const standing = isEnforceable(rule) ? checker : rule.provenance === "verified" || rule.provenance === "internal" ? "binding, judged by review" : "guidance only, not enforced";
	const exempt = rule.exempt === undefined || rule.exempt.length === 0 ? "" : ` Does not apply to: ${rule.exempt.join(", ")}.`;
	const source = `${rule.source.document}${rule.source.locator === undefined ? "" : ` (${rule.source.locator})`}`;
	return `- **${rule.id}** [${rule.provenance}; ${standing}] ${rule.statement}${checkText(rule)}${exempt}${rule.basis === undefined ? "" : ` Basis: ${rule.basis}.`} Source: ${source}.`;
}

const STYLE_TITLES: Record<StyleRule["appliesTo"], string> = { symbol: "Symbol style rules", footprint: "Footprint style rules", model3d: "3D model style rules", naming: "Library naming rules" };
const STYLE_HEADER =
	"This is Eisler's house style for library items (REQUIREMENTS §3). It is authoritative: every rule binds. Rules with a check are enforced by `library.lint`; the others are judged by the verifier and the critics. The rules are Eisler's own (`internal`), built on generic conventions (KiCad 10 defaults, IPC-7351 zero-orientation and land-pattern practice, IEC 60617 symbol shapes); each rule's basis says which, and no standard clause is quoted because the standards were not read. Layer line widths: F.SilkS 0.15 mm, F.Fab 0.10 mm, F.CrtYd 0.05 mm, symbol graphics 0.254 mm.";

export function describeStyleRules(kind: StyleRule["appliesTo"]): string {
	return `# ${STYLE_TITLES[kind]}\n\n${STYLE_HEADER}\n\n${styleRules({ appliesTo: kind }).map(describeStyleRule).join("\n")}\n`;
}

export function describeChecklist(items: readonly ChecklistItem[]): string {
	return items.map((item) => `- **${item.id}**${item.needsDatasheet ? " (needs datasheet)" : ""}: ${item.description} How: ${item.how}`).join("\n");
}

/** The checklist of an ordinary item, then the list for each item class whose list differs from it. */
function describeChecklists(kind: LibraryItemKind): string {
	const ordinary = checklist(kind);
	const ids = (items: readonly ChecklistItem[]) => items.map((item) => item.id).join(" ");
	const perClass = ITEM_CLASSES.map((itemClass) => ({ itemClass, items: checklist(kind, [itemClass]) })).filter((entry) => ids(entry.items) !== ids(ordinary));
	return `# Verification checklist: ${kind}\n\n${describeChecklist(ordinary)}\n${perClass.map((entry) => `\n## For a ${entry.itemClass} (the complete list for that class)\n\n${describeChecklist(entry.items)}\n`).join("")}`;
}

function generatedSections(): KnowledgeSection[] {
	const fab = fabProfileIds().map((id) => {
		const alternative = id !== DEFAULT_FAB_PROFILE;
		const title = `Fab rules: ${fabProfile(id).fab} ${fabProfile(id).tier}${alternative ? ` (alternative profile; the default is ${DEFAULT_FAB_PROFILE})` : ""}`;
		return { id: `fab.${id}`, title, path: `content/fab/${id}.json`, tags: ["fab", "manufacturing", "rules", "drc", ...(alternative ? [ALTERNATIVE_FAB_TAG] : [])], text: describeFabProfile(fabProfile(id)) };
	});
	const style = (Object.keys(STYLE_TITLES) as StyleRule["appliesTo"][]).map((kind) => ({ id: `style.${kind}`, title: STYLE_TITLES[kind], path: "content/style", tags: ["style", "library", kind], text: describeStyleRules(kind) }));
	const lists = LIBRARY_ITEM_KINDS.map((kind) => ({ id: `checklist.${kind}`, title: `Verification checklist: ${kind}`, path: `content/checklists/${kind}.json`, tags: ["checklist", "verification", kind], text: describeChecklists(kind) }));
	return [...fab, ...style, ...lists];
}

/** Saved source documents that still await digestion are readable as they are, so agents can consult the original. */
function sourceSections(): KnowledgeSection[] {
	return readSourceRegistry()
		.filter((entry) => entry.digest === true && entry.status === "obtained" && entry.text !== undefined)
		.map((entry) => ({ id: `source.${entry.id}`, title: `${entry.title} (source text)`, path: path.relative(PACKAGE_ROOT, path.join(SOURCES_ROOT, entry.text ?? "")), tags: ["source", ...(entry.collection === undefined ? [] : [entry.collection])], text: sourceText(entry) ?? "" }));
}

let cached: KnowledgeSection[] | undefined;

/** Everything an agent can read with `kb_read`: design guidance, conventions, and rule sets rendered as text. */
export function sections(): KnowledgeSection[] {
	cached ??= [...markdownSections(), ...generatedSections(), ...sourceSections()];
	return cached;
}

export function section(id: string): KnowledgeSection | undefined {
	return sections().find((candidate) => candidate.id === id);
}

/**
 * Rule `number` of a guidance section's "## Rules" list, as written (continuation lines joined), or undefined
 * when the section or the rule does not exist. This is what an internal reference `kb:<id>`, "rule N" cites.
 */
export function sectionRule(id: string, number: number): string | undefined {
	const text = section(id)?.text;
	if (text === undefined || !Number.isInteger(number) || number < 1) return undefined;
	const rules = /^## Rules\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? "";
	const start = new RegExp(`^${number}\\.\\s+`, "m").exec(rules);
	if (start === null) return undefined;
	const [first = "", ...more] = rules.slice(start.index + start[0].length).split("\n");
	const continuation = more.findIndex((line) => !/^\s+\S/.test(line));
	const lines = [first, ...(continuation === -1 ? more : more.slice(0, continuation))];
	return lines.join(" ").replace(/\s+/g, " ").trim();
}

function tokens(text: string): string[] {
	return text.toLowerCase().match(/[\p{L}\p{N}]+(?:[.'-][\p{L}\p{N}]+)*/gu) ?? [];
}

function countOccurrences(haystack: string, needle: string): number {
	let count = 0;
	for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) count += 1;
	return count;
}

const MAX_TERM_HITS = 5;
const ALTERNATIVE_FAB_TAG = "alternative-fab";
const MAX_PHRASE_HITS = 3;

function score(candidate: KnowledgeSection, terms: readonly string[], phrase: string): number {
	const body = candidate.text.toLowerCase();
	const heading = `${candidate.title} ${candidate.id} ${candidate.tags.join(" ")}`.toLowerCase();
	let total = 0;
	for (const term of terms) {
		const inBody = Math.min(countOccurrences(body, term), MAX_TERM_HITS);
		const inHeading = heading.includes(term) ? 5 : 0;
		if (inBody === 0 && inHeading === 0) continue;
		total += inBody + inHeading;
	}
	if (terms.length > 1) total += 10 * Math.min(countOccurrences(body, phrase), MAX_PHRASE_HITS);
	// A fab profile other than the default matches the same words; rank it below the profile designs use.
	return candidate.tags.includes(ALTERNATIVE_FAB_TAG) ? total / 2 : total;
}

function excerpt(candidate: KnowledgeSection, terms: readonly string[], phrase: string): string {
	const ranked = candidate.text
		.split("\n")
		.map((line, index) => {
			const lower = line.toLowerCase();
			return { line: line.trim(), index, hits: terms.filter((term) => lower.includes(term)).length + (terms.length > 1 && lower.includes(phrase) ? terms.length : 0) };
		})
		.filter((entry) => entry.hits > 0 && entry.line !== "")
		.sort((a, b) => b.hits - a.hits || a.index - b.index)
		.slice(0, 3)
		.sort((a, b) => a.index - b.index);
	const text = ranked.map((entry) => entry.line).join(" … ");
	return text.length > 600 ? `${text.slice(0, 597)}…` : text;
}

/** Keyword search over the sections. Plain term counting with a bonus for the exact phrase; no embeddings. */
export function search(query: string, limit = 5): { section: KnowledgeSection; excerpt: string }[] {
	const terms = [...new Set(tokens(query))];
	if (terms.length === 0) return [];
	const phrase = terms.length > 1 ? query.trim().toLowerCase().replace(/\s+/g, " ") : "";
	return sections()
		.map((candidate) => ({ section: candidate, score: score(candidate, terms, phrase) }))
		.filter((entry) => entry.score > 0)
		.sort((a, b) => b.score - a.score || a.section.id.localeCompare(b.section.id))
		.slice(0, Math.max(0, Math.floor(limit)))
		.map((entry) => ({ section: entry.section, excerpt: excerpt(entry.section, terms, phrase) }));
}
