import { KICAD_FORMAT } from "@eisler/contracts";
import { list } from "./build.js";
import { itemNodeHash } from "./hash.js";
import { parse } from "./parse.js";
import { children, stringValue } from "./query.js";
import { serialize } from "./serialize.js";
import type { List } from "./tree.js";

const SYMBOL_LIBRARY = "kicad_symbol_lib";

/** The top-level `(symbol …)` nodes of a `.kicad_sym` text, in file order. */
export function symbolNodes(libraryText: string): List[] {
	const root = parse(libraryText);
	if (root.tag !== SYMBOL_LIBRARY) {
		throw new Error(`symbolNodes: expected a (${SYMBOL_LIBRARY} …) file, found (${root.tag} …)`);
	}
	return children(root, "symbol");
}

function symbolName(node: List): string {
	const name = node.tag === "symbol" ? stringValue(node) : undefined;
	if (name === undefined || name === "") {
		throw new Error(`composeSymbolLibrary: expected a (symbol "NAME" …) list, found (${node.tag} …) without a symbol name`);
	}
	return name;
}

/**
 * One `.kicad_sym` text with the KiCad 10 header (`KICAD_FORMAT.symbolLib`, generator "eisler") and the symbols
 * sorted by name in code-unit order, which is the order KiCad saves a library in. The input is not modified.
 * @throws Error on a node that is not a named symbol, or when two symbols share a name.
 */
export function composeSymbolLibrary(symbols: readonly List[]): string {
	const byName = new Map<string, List>();
	for (const node of symbols) {
		const name = symbolName(node);
		if (byName.has(name)) throw new Error(`composeSymbolLibrary: duplicate symbol name "${name}"`);
		byName.set(name, node);
	}
	const sorted = [...byName.keys()].sort().map((name) => byName.get(name) as List);
	return serialize(
		list(
			SYMBOL_LIBRARY,
			list("version", KICAD_FORMAT.symbolLib),
			list("generator", KICAD_FORMAT.generator),
			list("generator_version", KICAD_FORMAT.generatorVersion),
			...sorted,
		),
	);
}

/**
 * The library content hash (PLAN §5.4). `"symbol"`: the text is a symbol library holding exactly one top-level
 * `(symbol …)`, and the hash is `itemNodeHash` of that node. `"footprint"`: `itemNodeHash` of the `(footprint …)` root.
 * @throws Error when a symbol library does not hold exactly one symbol, or the text is not a footprint.
 */
export function libraryItemHash(kind: "symbol" | "footprint", fileText: string): string {
	if (kind === "footprint") {
		const root = parse(fileText);
		if (root.tag !== "footprint") throw new Error(`libraryItemHash: expected a (footprint …) file, found (${root.tag} …)`);
		return itemNodeHash(root);
	}
	const symbols = symbolNodes(fileText);
	if (symbols.length !== 1) {
		throw new Error(`libraryItemHash: a symbol file must hold exactly one top-level (symbol …), found ${symbols.length}`);
	}
	return itemNodeHash(symbols[0] as List);
}
