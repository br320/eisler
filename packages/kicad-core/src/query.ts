import type { Atom, List } from "./tree.js";

/** First child list with the given tag. */
export function child(node: List, tag: string): List | undefined {
	for (const item of node.children) if (item.kind === "list" && item.tag === tag) return item;
	return undefined;
}

/** All child lists with the given tag, in file order. */
export function children(node: List, tag: string): List[] {
	return node.children.filter((item): item is List => item.kind === "list" && item.tag === tag);
}

/** The nth atom child (default the first), skipping child lists. */
export function value(node: List, index = 0): Atom | undefined {
	let seen = 0;
	for (const item of node.children) {
		if (item.kind === "list") continue;
		if (seen++ === index) return item;
	}
	return undefined;
}

/** Text of the nth atom whatever its kind (a number gives its source text); undefined when absent. */
export function stringValue(node: List | undefined, index = 0): string | undefined {
	if (node === undefined) return undefined;
	const atom = value(node, index);
	if (atom === undefined) return undefined;
	return atom.kind === "number" ? atom.raw : atom.value;
}

/** Numeric value of the nth atom; undefined when absent or not a number. */
export function numberValue(node: List | undefined, index = 0): number | undefined {
	if (node === undefined) return undefined;
	const atom = value(node, index);
	return atom?.kind === "number" ? atom.value : undefined;
}

/**
 * Replaces the first child with the replacement's tag, or inserts it when absent: after the last child whose tag
 * is in `after` if any exists, otherwise at the end. Calling it twice with the same replacement changes nothing.
 */
export function setChild(node: List, replacement: List, options?: { after?: string[] }): void {
	const existing = node.children.findIndex((item) => item.kind === "list" && item.tag === replacement.tag);
	if (existing !== -1) {
		node.children[existing] = replacement;
		return;
	}
	const after = options?.after ?? [];
	const anchor = node.children.findLastIndex((item) => item.kind === "list" && after.includes(item.tag));
	if (anchor === -1) node.children.push(replacement);
	else node.children.splice(anchor + 1, 0, replacement);
}

/** Removes every direct child list with the tag; returns how many were removed. */
export function removeChildren(node: List, tag: string): number {
	const kept = node.children.filter((item) => !(item.kind === "list" && item.tag === tag));
	const removed = node.children.length - kept.length;
	if (removed > 0) node.children = kept;
	return removed;
}

/** Visits `node` and every list below it, parents first. `parents` runs from the root to the direct parent. */
export function walk(node: List, visit: (node: List, parents: readonly List[]) => void): void {
	const parents: List[] = [];
	const stack: (List | undefined)[] = [node];
	while (stack.length > 0) {
		const item = stack.pop();
		if (item === undefined) {
			parents.pop();
			continue;
		}
		visit(item, parents);
		parents.push(item);
		stack.push(undefined);
		for (let i = item.children.length - 1; i >= 0; i--) {
			const next = item.children[i];
			if (next !== undefined && next.kind === "list") stack.push(next);
		}
	}
}
