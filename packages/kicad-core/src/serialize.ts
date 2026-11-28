import { decodeString, encodeString } from "./parse.js";
import type { Atom, List } from "./tree.js";
import { formatNumber } from "./values.js";

function atomText(atom: Atom): string {
	switch (atom.kind) {
		case "symbol":
			return atom.value;
		case "string":
			// A stale raw (value changed by a copy) must never win over the value.
			return atom.raw !== undefined && decodeString(atom.raw) === atom.value
				? `"${atom.raw}"`
				: `"${encodeString(atom.value)}"`;
		case "number":
			return atom.raw !== "" && Number(atom.raw) === atom.value ? atom.raw : formatNumber(atom.value);
	}
}

/** One line, single spaces between tokens, no trailing newline. This is the input form of `prettify`. */
export function serializeCompact(root: List): string {
	const parts: string[] = [];
	// Explicit stack: zone polygons and deep hierarchies must not depend on the JS call stack.
	const stack: (List | Atom | ")")[] = [root];
	let needSpace = false;
	while (stack.length > 0) {
		const item = stack.pop() as List | Atom | ")";
		if (item === ")") {
			parts.push(")");
			needSpace = true;
			continue;
		}
		if (needSpace) parts.push(" ");
		if (item.kind !== "list") {
			parts.push(atomText(item));
			needSpace = true;
			continue;
		}
		parts.push("(", item.quotedTag ? `"${encodeString(item.tag)}"` : item.tag);
		needSpace = item.tag !== "" || item.quotedTag === true;
		stack.push(")");
		for (let i = item.children.length - 1; i >= 0; i--) stack.push(item.children[i] as List | Atom);
	}
	return parts.join("");
}

type PrettifyMode = "normal" | "libraryTable";

const XY_COLUMN_LIMIT = 99;
const TOKEN_WRAP_COLUMN = 72;

/**
 * Port of KiCad's `KICAD_FORMAT::Prettify` (common/io/kicad/kicad_io_utils.cpp), the single formatter every
 * KiCad 9/10 S-expression writer pipes its output through. Rules: every list starts a new tab-indented line,
 * except consecutive `(xy …)` lists, which share a line until column 99; atoms follow their list's tag on the
 * same line and wrap once the column reaches 72; in library tables a `(lib …)` row stays on one line.
 * Columns are counted in UTF-8 bytes (KiCad works on a std::string) and a tab counts as one column.
 */
export function prettify(compact: string, mode: PrettifyMode = "normal"): string {
	const out: string[] = [];
	const length = compact.length;
	let depth = 0;
	let column = 0;
	let inXY = false;
	let inLibRow = false;
	let libRowDepth = 0;
	let inMultiLineList = false;
	let lastWasClose = false;
	let pendingSpace = false;
	let i = 0;

	const newline = (): void => {
		out.push("\n", "\t".repeat(depth));
		column = depth;
	};

	while (i < length) {
		const c = compact[i] as string;
		if (c === " " || c === "\t" || c === "\n" || c === "\r") {
			pendingSpace = true;
			i++;
			continue;
		}

		if (c === "(") {
			const isXY = compact.startsWith("(xy ", i);
			if (out.length === 0) {
				out.push("(");
				column = 1;
			} else if ((inXY && isXY && column < XY_COLUMN_LIMIT) || inLibRow) {
				out.push(" (");
				column += 2;
			} else {
				newline();
				out.push("(");
				column++;
			}
			inXY = isXY;
			if (mode === "libraryTable" && !inLibRow && compact.startsWith("(lib ", i)) {
				inLibRow = true;
				libRowDepth = depth;
			}
			depth++;
			lastWasClose = false;
			pendingSpace = false;
			i++;
			continue;
		}

		if (c === ")") {
			if (depth > 0) depth--;
			if (!inLibRow && (lastWasClose || inMultiLineList)) {
				newline();
				inMultiLineList = false;
			}
			out.push(")");
			column++;
			if (inLibRow && libRowDepth === depth) inLibRow = false;
			lastWasClose = true;
			pendingSpace = false;
			i++;
			continue;
		}

		// An atom: copy it whole. Quoted strings may contain anything, including parentheses.
		let end = i;
		if (c === '"') {
			end++;
			while (end < length && compact[end] !== '"') end += compact[end] === "\\" ? 2 : 1;
			end++;
		} else {
			while (end < length && !" \t\n\r()".includes(compact[end] as string)) end++;
		}
		if (pendingSpace && out.length > 0) {
			if (inXY || inLibRow || column < TOKEN_WRAP_COLUMN) {
				out.push(" ");
				column++;
			} else {
				newline();
				inMultiLineList = true;
			}
		}
		const token = compact.slice(i, end);
		out.push(token);
		column += Buffer.byteLength(token, "utf8");
		lastWasClose = false;
		pendingSpace = false;
		i = end;
	}
	out.push("\n");
	return out.join("");
}

const LIBRARY_TABLE_TAGS = new Set(["sym_lib_table", "fp_lib_table", "design_block_lib_table"]);

/**
 * Writes a tree as text. `"kicad"` (default) reproduces KiCad 10's own formatting, including the final newline;
 * `"compact"` is a single line without a trailing newline.
 */
export function serialize(root: List, options?: { style?: "kicad" | "compact" }): string {
	const compact = serializeCompact(root);
	if (options?.style === "compact") return compact;
	return prettify(compact, LIBRARY_TABLE_TAGS.has(root.tag) ? "libraryTable" : "normal");
}
