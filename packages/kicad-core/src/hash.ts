import { createHash } from "node:crypto";
import { encodeString } from "./parse.js";
import type { List, Node } from "./tree.js";
import { formatNumber } from "./values.js";

const UUID_TAGS = new Set(["uuid", "tstamp"]);
/**
 * Header tokens that describe the save (file-format version, saving program), not the content. Dropped at the root
 * only: a format migration that really changes tokens still changes the hash, a bare version bump does not.
 */
const WRITER_TAGS = new Set(["version", "generator", "generator_version"]);

function canonicalNumber(atom: { readonly value: number; readonly raw: string }): string {
	if (!Number.isFinite(atom.value)) {
		throw new RangeError(`canonicalHash: number token "${atom.raw}" is not finite and has no canonical form`);
	}
	return formatNumber(atom.value);
}

function canonicalText(node: Node, dropUuids: boolean, out: string[], isRoot = false): void {
	// Recursion is fine here: depth is the nesting depth of the file (under 20 in KiCad files), not its size.
	if (node.kind === "symbol") out.push(node.value);
	else if (node.kind === "string") out.push(`"${encodeString(node.value)}"`);
	else if (node.kind === "number") out.push(canonicalNumber(node));
	else {
		out.push("(", node.quotedTag ? `"${encodeString(node.tag)}"` : node.tag);
		for (const item of node.children) {
			if (dropUuids && item.kind === "list" && (UUID_TAGS.has(item.tag) || (isRoot && WRITER_TAGS.has(item.tag)))) continue;
			out.push(" ");
			canonicalText(item, dropUuids, out);
		}
		out.push(")");
	}
}

/**
 * SHA-256 (hex) over a canonical compact serialization: single spaces, numbers normalised with `formatNumber`
 * (so `1.0` and `1` hash alike), strings in KiCad's escaping.
 *
 * With `dropUuids` the hash identifies content rather than one saved copy of it: every `(uuid …)` / `(tstamp …)`
 * list is left out at any depth, and so are the root's `(version …)`, `(generator …)` and `(generator_version …)`,
 * which KiCad overwrites with its own on every save. The same tags deeper in the tree count. Child order still matters.
 */
export function canonicalHash(root: List, options?: { dropUuids?: boolean }): string {
	const out: string[] = [];
	canonicalText(root, options?.dropUuids === true, out, true);
	return createHash("sha256").update(out.join(""), "utf8").digest("hex");
}

/**
 * Content hash of one library item node: a `(symbol "NAME" …)` list (wherever it sits in a library) or a
 * `(footprint "NAME" …)` root. Equal to `canonicalHash(node, { dropUuids: true })`.
 */
export function itemNodeHash(node: List): string {
	return canonicalHash(node, { dropUuids: true });
}
