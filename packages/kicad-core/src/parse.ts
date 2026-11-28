import { SexprError, type Atom, type List, type Node } from "./tree.js";

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
	n: "\n",
	r: "\r",
	t: "\t",
	a: "\x07",
	b: "\b",
	f: "\f",
	v: "\v",
	"\\": "\\",
	'"': '"',
};

/** Text between quotes → string value, following KiCad's DSN lexer (C escapes, `\xHH`, octal). */
export function decodeString(raw: string): string {
	if (!raw.includes("\\")) return raw;
	return raw.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|[\s\S])/g, (_match, body: string) => {
		const simple = SIMPLE_ESCAPES[body];
		if (simple !== undefined) return simple;
		if (body[0] === "x" && body.length > 1) return String.fromCharCode(Number.parseInt(body.slice(1), 16));
		if (/^[0-7]+$/.test(body)) return String.fromCharCode(Number.parseInt(body, 8));
		return body;
	});
}

/** String value → text between quotes, as KiCad 10 writes it. */
export function encodeString(value: string): string {
	return /["\\\n\r]/.test(value)
		? value.replace(/["\\\n\r]/g, (c) => (c === "\n" ? "\\n" : c === "\r" ? "\\r" : `\\${c}`))
		: value;
}

function stringAtom(raw: string): Atom {
	const value = decodeString(raw);
	return encodeString(value) === raw ? { kind: "string", value } : { kind: "string", value, raw };
}

function bareAtom(token: string): Atom {
	const c = token.charCodeAt(0);
	const mayBeNumber = (c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46;
	if (mayBeNumber && NUMBER.test(token)) return { kind: "number", value: Number(token), raw: token };
	return { kind: "symbol", value: token };
}

function locate(text: string, offset: number): { line: number; column: number } {
	let line = 1;
	let lineStart = 0;
	for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) {
		line++;
		lineStart = i + 1;
	}
	return { line, column: offset - lineStart + 1 };
}

const OPEN = 40;
const CLOSE = 41;
const QUOTE = 34;
const BACKSLASH = 92;

function isSpace(c: number): boolean {
	return c === 32 || c === 9 || c === 10 || c === 13;
}

interface Frame {
	tag: string | undefined;
	quotedTag: boolean;
	children: Node[];
	offset: number;
}

function closeFrame(frame: Frame): List {
	const node: List = { kind: "list", tag: frame.tag ?? "", children: frame.children };
	return frame.quotedTag ? { ...node, quotedTag: true } : node;
}

/**
 * Parses one KiCad S-expression file. Iterative, so nesting depth is bounded only by memory.
 * @throws SexprError with 1-based line and column.
 */
export function parse(text: string, options?: { file?: string }): List {
	const fail = (message: string, offset: number): never => {
		const { line, column } = locate(text, offset);
		throw new SexprError(message, line, column, options?.file);
	};

	const stack: Frame[] = [];
	let root: List | undefined;
	const length = text.length;
	let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

	const addAtom = (atom: Atom, raw: string, offset: number): void => {
		const frame = stack[stack.length - 1];
		if (frame === undefined) return fail(`unexpected token ${JSON.stringify(raw)} outside a list`, offset);
		if (frame.tag === undefined) {
			frame.tag = atom.kind === "string" ? atom.value : raw;
			frame.quotedTag = atom.kind === "string";
		} else {
			frame.children.push(atom);
		}
	};

	while (i < length) {
		const c = text.charCodeAt(i);
		if (isSpace(c)) {
			i++;
		} else if (c === OPEN) {
			if (root !== undefined) fail("unexpected second top-level list", i);
			const parent = stack[stack.length - 1];
			if (parent !== undefined && parent.tag === undefined) parent.tag = "";
			stack.push({ tag: undefined, quotedTag: false, children: [], offset: i });
			i++;
		} else if (c === CLOSE) {
			const frame = stack.pop();
			if (frame === undefined) return fail("unbalanced ')'", i);
			const node = closeFrame(frame);
			const parent = stack[stack.length - 1];
			if (parent === undefined) root = node;
			else parent.children.push(node);
			i++;
		} else if (c === QUOTE) {
			const start = i++;
			while (i < length) {
				const q = text.charCodeAt(i);
				if (q === BACKSLASH) i += 2;
				else if (q === QUOTE) break;
				else i++;
			}
			if (i >= length) fail("unterminated string", start);
			addAtom(stringAtom(text.slice(start + 1, i)), text.slice(start, i + 1), start);
			i++;
		} else {
			const start = i;
			while (i < length) {
				const b = text.charCodeAt(i);
				if (isSpace(b) || b === OPEN || b === CLOSE || b === QUOTE) break;
				i++;
			}
			const token = text.slice(start, i);
			addAtom(bareAtom(token), token, start);
		}
	}

	const open = stack[stack.length - 1];
	if (open !== undefined) fail("list opened here is never closed", open.offset);
	if (root === undefined) return fail("no list found", 0);
	return root;
}
