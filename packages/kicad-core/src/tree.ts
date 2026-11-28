/** A leaf token. `raw` keeps the exact source text so unmodified atoms are written back verbatim. */
export type Atom =
	| { readonly kind: "symbol"; readonly value: string }
	/** `raw` (the text between the quotes) is only kept when it uses escapes our writer would not produce. */
	| { readonly kind: "string"; readonly value: string; readonly raw?: string }
	| { readonly kind: "number"; readonly value: number; readonly raw: string };

/**
 * `(tag child …)`. `tag` is the text of the first token and is not repeated in `children`.
 * An empty list `()` has tag `""`. `quotedTag` marks the rare list whose first token was a quoted string.
 */
export interface List {
	readonly kind: "list";
	readonly tag: string;
	children: Node[];
	readonly quotedTag?: boolean;
}

export type Node = Atom | List;

export class SexprError extends Error {
	readonly file?: string;
	readonly line: number;
	readonly column: number;

	constructor(message: string, line: number, column: number, file?: string) {
		super(`${file ?? "<sexpr>"}:${line}:${column}: ${message}`);
		this.name = "SexprError";
		this.line = line;
		this.column = column;
		if (file !== undefined) this.file = file;
	}
}

export function isList(node: Node | undefined): node is List {
	return node !== undefined && node.kind === "list";
}
