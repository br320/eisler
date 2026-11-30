import { defineEislerTool } from "@eisler/contracts";
import type { JsonValue, LibraryItemKind, ToolPackage, ToolResult } from "@eisler/contracts";
import { checklist, DEFAULT_FAB_PROFILE, fabProfile, fabProfileIds, styleRules } from "./content.js";
import { describeFabProfile } from "./fab.js";
import { describeReference, findReferences, referenceCategories, schematicReferences, viewReference } from "./references.js";
import type { Polarity } from "./references.js";
import { describeChecklist, describeStyleRules, search, section, sections } from "./sections.js";
import { ITEM_CLASSES, LIBRARY_ITEM_KINDS } from "./types.js";
import type { ItemClass, StyleRule } from "./types.js";

const READ_CHUNK = 24_000;
const STYLE_KINDS: readonly StyleRule["appliesTo"][] = [...LIBRARY_ITEM_KINDS, "naming"];

function asJson(value: unknown): JsonValue {
	return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function failure(text: string): ToolResult {
	return { text, isError: true };
}

const kbSearch = defineEislerTool<{ query: string; limit?: number }>({
	name: "kb_search",
	description: "Search Eisler's design-rules reference (fab rules, library style, IEC conventions, design guidance, checklists) by keywords. Returns section ids with excerpts; read a section with kb_read.",
	parameters: { type: "object", properties: { query: { type: "string", description: "Keywords, e.g. 'annular ring' or 'decoupling'." }, limit: { type: "integer", minimum: 1, maximum: 20, description: "Maximum results (default 5)." } }, required: ["query"], additionalProperties: false },
	effect: "read",
	async execute(args) {
		if (typeof args.query !== "string" || args.query.trim() === "") return failure(`kb_search needs a non-empty "query" string, e.g. { "query": "annular ring" }.`);
		const limit = args.limit ?? 5;
		if (!Number.isInteger(limit) || limit < 1 || limit > 20) return failure(`kb_search "limit" must be an integer from 1 to 20; got ${JSON.stringify(args.limit)}.`);
		const results = search(args.query, limit);
		if (results.length === 0) return { text: `No section matches "${args.query}". Sections: ${sections().map((entry) => entry.id).join(", ")}`, data: [] };
		return { text: results.map((result) => `${result.section.id} — ${result.section.title}\n  ${result.excerpt}`).join("\n"), data: results.map((result) => ({ id: result.section.id, title: result.section.title, excerpt: result.excerpt })) };
	},
});

const kbRead = defineEislerTool<{ id: string; offset?: number }>({
	name: "kb_read",
	description: "Read one section of the design-rules reference by id (e.g. design.decoupling, fab.advancedpcb-standard, style.symbol, iec.conventions). Long sections come in parts; pass the offset the result names to continue.",
	parameters: { type: "object", properties: { id: { type: "string" }, offset: { type: "integer", minimum: 0, description: "Character offset to continue from (default 0)." } }, required: ["id"], additionalProperties: false },
	effect: "read",
	async execute(args) {
		const found = section(args.id);
		if (found === undefined) return failure(`No section "${args.id}". Sections: ${sections().map((entry) => entry.id).join(", ")}`);
		const offset = args.offset ?? 0;
		if (!Number.isInteger(offset) || offset < 0 || offset > found.text.length) return failure(`kb_read "offset" must be an integer from 0 to ${found.text.length} for section "${found.id}"; got ${JSON.stringify(args.offset)}.`);
		const part = found.text.slice(offset, offset + READ_CHUNK);
		const end = offset + part.length;
		const more = end < found.text.length ? `\n\n[${found.text.length - end} more characters: call kb_read with offset ${end}]` : "";
		return { text: `${part}${more}`, data: { id: found.id, title: found.title, path: found.path, offset, end, length: found.text.length } };
	},
});

const kbFabRules = defineEislerTool<{ profile?: string }>({
	name: "kb_fab_rules",
	description: "The fab house's manufacturing rules (minimum track, clearance, drill, annular ring, edge, mask, silkscreen) with the KiCad constraint values in mm, each rule's source and provenance, and the open questions.",
	parameters: { type: "object", properties: { profile: { type: "string", description: `Fab profile id (default ${DEFAULT_FAB_PROFILE}).` } }, additionalProperties: false },
	effect: "read",
	async execute(args) {
		const id = args.profile ?? DEFAULT_FAB_PROFILE;
		if (!fabProfileIds().includes(id)) return failure(`No fab profile "${id}". Profiles: ${fabProfileIds().join(", ")}`);
		const profile = fabProfile(id);
		return { text: describeFabProfile(profile), data: asJson(profile) };
	},
});

const kbChecklist = defineEislerTool<{ kind: LibraryItemKind; itemClass?: ItemClass }>({
	name: "kb_checklist",
	description: "The verification checklist for one kind of library item (symbol, footprint, model3d): every item a verifier must complete, how to check it, and whether it needs the datasheet. Pass itemClass for an item of a special class (a power symbol has no datasheet: its checklist has no datasheet items).",
	parameters: { type: "object", properties: { kind: { type: "string", enum: [...LIBRARY_ITEM_KINDS] }, itemClass: { type: "string", enum: [...ITEM_CLASSES], description: "Class of the item being verified, when it has one (default: an ordinary item)." } }, required: ["kind"], additionalProperties: false },
	effect: "read",
	async execute(args) {
		if (!LIBRARY_ITEM_KINDS.includes(args.kind)) return failure(`Unknown kind "${String(args.kind)}". Kinds: ${LIBRARY_ITEM_KINDS.join(", ")}`);
		if (args.itemClass !== undefined && !ITEM_CLASSES.includes(args.itemClass)) return failure(`Unknown itemClass "${String(args.itemClass)}". Item classes: ${ITEM_CLASSES.join(", ")}`);
		const items = checklist(args.kind, args.itemClass === undefined ? [] : [args.itemClass]);
		return { text: describeChecklist(items), data: asJson(items) };
	},
});

const kbStyleRules = defineEislerTool<{ kind: StyleRule["appliesTo"] }>({
	name: "kb_style_rules",
	description: "Library style rules for symbols, footprints, 3D models or naming. This is the authoritative house style: every rule binds. Each rule says whether library lint enforces it or review judges it, and which items it does not apply to.",
	parameters: { type: "object", properties: { kind: { type: "string", enum: [...STYLE_KINDS] } }, required: ["kind"], additionalProperties: false },
	effect: "read",
	async execute(args) {
		if (!STYLE_KINDS.includes(args.kind)) return failure(`Unknown kind "${String(args.kind)}". Kinds: ${STYLE_KINDS.join(", ")}`);
		return { text: describeStyleRules(args.kind), data: asJson(styleRules({ appliesTo: args.kind })) };
	},
});

const kbSchematicReferences = defineEislerTool<{ category?: string; polarity?: Polarity; query?: string; lessons?: boolean }>({
	name: "kb_schematic_references",
	description:
		"List the reference schematics: real designs judged for drafting quality, good (positive) and bad (negative), each with the concrete lessons it teaches. Filter by category, polarity or circuit words (e.g. \"buck-boost bootstrap\", \"STM32\", \"USB-C\"). Look at one with kb_schematic_reference. Use them to judge a sheet against how good designs draw the same kind of circuit, and against the faults the bad ones show.",
	parameters: {
		type: "object",
		properties: {
			category: { type: "string", description: "converter, usb-pd, mcu-simple, mcu-complex, analog, battery, motor, hierarchy, style-guide" },
			polarity: { type: "string", enum: ["positive", "negative"] },
			query: { type: "string", description: "Circuit or part words to match" },
			lessons: { type: "boolean", description: "Include each reference's lessons (default true)" },
		},
		additionalProperties: false,
	},
	effect: "read",
	async execute(args) {
		const categories = referenceCategories();
		if (args.category !== undefined && !categories.includes(args.category)) return failure(`Unknown category "${args.category}". Categories: ${categories.join(", ")}.`);
		const found = findReferences(args);
		if (found.length === 0) return { text: `No reference matches. Categories: ${categories.join(", ")}.`, data: [] };
		return { text: found.map((reference) => describeReference(reference, args.lessons ?? true)).join("\n"), data: asJson(found.map(({ id, title, polarity, categories: tags }) => ({ id, title, polarity, categories: tags }))) };
	},
});

const kbSchematicReference = defineEislerTool<{ id: string; page?: number }>({
	name: "kb_schematic_reference",
	description: "Look at one reference schematic: its lessons and an image of the sheet (fetched on first use and cached; the listed page or the interesting crop of it). Give page to see another page of a PDF. A style guide comes back as text.",
	parameters: { type: "object", properties: { id: { type: "string" }, page: { type: "integer", minimum: 1 } }, required: ["id"], additionalProperties: false },
	effect: "read",
	async execute(args, context) {
		const reference = schematicReferences().find((entry) => entry.id === args.id);
		if (!reference) return failure(`No reference "${args.id}". List them with kb_schematic_references.`);
		const header = [`${reference.title} (${reference.polarity === "positive" ? "a good example" : "a bad example"}; ${reference.author}; licence ${reference.license})`, `Source: ${reference.source.page_url ?? reference.source.url}`, "Lessons:", ...reference.lessons.map((lesson) => `- ${lesson}`)].join("\n");
		try {
			const view = await viewReference(reference, context.library.root, { ...(args.page === undefined ? {} : { page: args.page }), signal: context.signal });
			return { text: view.text ? `${header}\n\nText of the page:\n${view.text}` : header, images: view.images };
		} catch (error) {
			return { text: `${header}\n\nThe document could not be shown: ${error instanceof Error ? error.message : String(error)}`, isError: true };
		}
	},
});

/** The knowledge-base tools. All read-only, offered to every role. */
export const toolPackage: ToolPackage = { name: "knowledge", tools: [kbSearch, kbRead, kbFabRules, kbChecklist, kbStyleRules, kbSchematicReferences, kbSchematicReference] };
