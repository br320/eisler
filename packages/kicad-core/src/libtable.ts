import { KICAD_FORMAT } from "@eisler/contracts";
import { list, num } from "./build.js";
import { parse } from "./parse.js";
import { child, children, numberValue, removeChildren, stringValue } from "./query.js";
import { serialize } from "./serialize.js";
import type { List } from "./tree.js";

export interface LibTableEntry {
	name: string;
	type: string;
	uri: string;
	options: string;
	descr: string;
}

type LibTableKind = "sym" | "fp";

const ROOT_TAG: Readonly<Record<LibTableKind, string>> = { sym: "sym_lib_table", fp: "fp_lib_table" };

/**
 * Reads a `sym-lib-table` / `fp-lib-table`. Rows flagged `(disabled)` or `(hidden)` are returned like any other.
 * `options.file` names the table in syntax errors.
 */
export function readLibTable(text: string, options?: { file?: string }): { kind: LibTableKind; version: number; libs: LibTableEntry[] } {
	const root = parse(text, options);
	const kind = (Object.keys(ROOT_TAG) as LibTableKind[]).find((k) => ROOT_TAG[k] === root.tag);
	if (kind === undefined) {
		throw new Error(`readLibTable: expected (sym_lib_table …) or (fp_lib_table …), found (${root.tag} …)`);
	}
	const libs = children(root, "lib").map((row) => ({
		name: stringValue(child(row, "name")) ?? "",
		type: stringValue(child(row, "type")) ?? "",
		uri: stringValue(child(row, "uri")) ?? "",
		options: stringValue(child(row, "options")) ?? "",
		descr: stringValue(child(row, "descr")) ?? "",
	}));
	// Tables written before KiCad 9 have no version token.
	return { kind, version: numberValue(child(root, "version")) ?? 0, libs };
}

/** Writes a version 7 table in the form KiCad 10 saves: tab-indented, one `(lib …)` row per line. */
export function writeLibTable(kind: LibTableKind, libs: LibTableEntry[]): string {
	return serialize(list(ROOT_TAG[kind], list("version", num(KICAD_FORMAT.libTable)), ...libs.map(libRow)));
}

function libRow(lib: LibTableEntry): List {
	return list(
		"lib",
		list("name", lib.name),
		list("type", lib.type),
		list("uri", lib.uri),
		list("options", lib.options),
		list("descr", lib.descr),
	);
}

const ENTRY_TAGS = new Set(["name", "type", "uri", "options", "descr"]);

/**
 * Adds the entry, or replaces the row with the same name in place. The replaced row keeps anything that is not one
 * of the five entry fields (the `(disabled)` / `(hidden)` flags), and other rows are left as they are. `text` is the
 * current table (undefined when the file does not exist); `options.file` names it in syntax errors. The result is
 * in KiCad's canonical form with version 7, and applying the same entry twice gives the same text.
 */
export function upsertLibTableEntry(
	text: string | undefined,
	kind: LibTableKind,
	entry: LibTableEntry,
	options?: { file?: string },
): string {
	if (text === undefined) return writeLibTable(kind, [entry]);
	const root = parse(text, options);
	if (root.tag !== ROOT_TAG[kind]) {
		throw new Error(`upsertLibTableEntry: ${options?.file ?? "table"}: expected (${ROOT_TAG[kind]} …), found (${root.tag} …)`);
	}
	removeChildren(root, "version");
	root.children.unshift(list("version", num(KICAD_FORMAT.libTable)));
	const row = libRow(entry);
	const index = root.children.findIndex(
		(item) => item.kind === "list" && item.tag === "lib" && stringValue(child(item, "name")) === entry.name,
	);
	if (index === -1) {
		root.children.push(row);
	} else {
		const existing = root.children[index] as List;
		row.children.push(...existing.children.filter((item) => !(item.kind === "list" && ENTRY_TAGS.has(item.tag))));
		root.children[index] = row;
	}
	return serialize(root);
}
