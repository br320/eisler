import type { Atom, List, Node } from "./tree.js";
import { formatNumber } from "./values.js";

/** Bare token: `yes`, `signal`, `F.Cu` in old files, hex masks. */
export function sym(value: string): Atom {
	if (value === "" || /[\s()"]/.test(value)) {
		throw new RangeError(`sym: ${JSON.stringify(value)} cannot be written as a bare token; use str()`);
	}
	return { kind: "symbol", value };
}

/** Quoted string. */
export function str(value: string): Atom {
	return { kind: "string", value };
}

/** Number written with `formatNumber`. */
export function num(value: number): Atom {
	const raw = formatNumber(value);
	return { kind: "number", value: Number(raw), raw };
}

export function yesNo(value: boolean): Atom {
	return { kind: "symbol", value: value ? "yes" : "no" };
}

/**
 * Builds `(tag child …)`. Plain numbers become number atoms and plain strings become quoted strings (use `sym()`
 * for bare tokens); `undefined` children are skipped so optional parts can be written inline.
 */
export function list(tag: string, ...children: (Node | string | number | undefined)[]): List {
	if (/[\s()"]/.test(tag)) throw new RangeError(`list: invalid tag ${JSON.stringify(tag)}`);
	const nodes: Node[] = [];
	for (const item of children) {
		if (item === undefined) continue;
		nodes.push(typeof item === "string" ? str(item) : typeof item === "number" ? num(item) : item);
	}
	return { kind: "list", tag, children: nodes };
}
