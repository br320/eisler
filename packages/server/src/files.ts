import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { extname, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { constants, createBrotliCompress, createGzip } from "node:zlib";
import { resolveInside } from "@eisler/store";
import { HttpError, badRequest, notFound } from "./errors.js";

const TEXT = "text/plain; charset=utf-8";
const CONTENT_TYPES: Readonly<Record<string, string>> = {
	".svg": "image/svg+xml",
	".pdf": "application/pdf",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".json": "application/json; charset=utf-8",
	".jsonl": "application/x-ndjson; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".csv": "text/csv; charset=utf-8",
	".md": "text/markdown; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".step": "model/step",
	".stp": "model/step",
	".glb": "model/gltf-binary",
	".wasm": "application/wasm",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".ttf": "font/ttf",
	".zip": "application/zip",
};
/** Plain-text files a browser should show rather than download. */
const TEXT_EXTENSIONS = new Set([
	".txt", ".log", ".mmd", ".cir", ".net", ".lib", ".mod", ".sp", ".py", ".ts", ".yaml", ".yml", ".xml", ".d356", ".drl", ".gbr", ".gbrjob", ".pos", ".rpt", ".wks",
]);
const TEXT_NAMES = new Set(["sym-lib-table", "fp-lib-table", ".gitignore"]);
/** KiCad's Protel gerber extensions: `.gtl`, `.gbl`, `.gts`, `.gm1`, `.g2`, ... */
const GERBER_EXTENSION = /^\.g(?:[tbmp][lsopk0-9]|[0-9]+|ko|bl|tl)$/i;

export function contentTypeOf(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const extension = extname(name).toLowerCase();
	if (extension.startsWith(".kicad_")) return TEXT;
	const known = CONTENT_TYPES[extension];
	if (known) return known;
	if (TEXT_EXTENSIONS.has(extension) || TEXT_NAMES.has(name) || GERBER_EXTENSION.test(extension)) return TEXT;
	return "application/octet-stream";
}

export const isTextType = (contentType: string): boolean =>
	/^(?:text\/|application\/(?:json|x-ndjson|javascript)|image\/svg\+xml|model\/step)/.test(contentType);

/**
 * Decodes the `*path` part of a request URL. Refuses what can never name a file below a root: malformed escapes,
 * NUL, backslashes, an absolute path, an empty path.
 */
export function decodeWildcard(raw: string): string {
	let decoded: string;
	try {
		decoded = decodeURIComponent(raw);
	} catch {
		throw badRequest("The path is not valid percent-encoding");
	}
	const path = decoded.replace(/\/+$/, "");
	if (path === "" || path.includes("\0") || path.includes("\\") || path.startsWith("/")) throw badRequest("The path must be a relative POSIX path");
	return path;
}

export interface SafePath {
	/** Absolute path, inside the root, symlinks checked. */
	readonly absolute: string;
	/** Normalised POSIX path relative to the root. */
	readonly relative: string;
}

/** Top-level names never served from a project or library root: the run database and the repository itself. */
const isPrivate = (relativePath: string): boolean => /^\.eisler\/run\.sqlite/.test(relativePath) || /^\.git(?:\/|$)/.test(relativePath);

/**
 * Resolves a request path below `root`. A path that leaves the root (lexically or through a symlink) is a 400; the
 * run database and `.git` are a 404, also when reached through a symlink inside the root.
 */
export async function safePath(root: string, requested: string): Promise<SafePath> {
	let absolute: string;
	try {
		absolute = resolveInside(root, requested);
	} catch {
		throw badRequest(`"${requested}" is not a path inside this root`);
	}
	const relativePath = relative(resolve(root), absolute).split(sep).join("/");
	if (isPrivate(relativePath)) throw notFound(`No file "${requested}"`);
	const [realRoot, realTarget] = await Promise.all([realpath(root).catch(() => undefined), realpath(absolute).catch(() => undefined)]);
	if (realRoot && realTarget && isPrivate(relative(realRoot, realTarget).split(sep).join("/"))) throw notFound(`No file "${requested}"`);
	return { absolute, relative: relativePath };
}

export interface FileResponseOptions {
	readonly cacheControl?: string;
	readonly contentType?: string;
}

/** Text below this size is sent as is: compressing it costs more than it saves. */
const MIN_COMPRESS_BYTES = 1024;

type Range = { readonly start: number; readonly end: number };

function parseRange(header: string, size: number): Range | "invalid" | undefined {
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!match) return undefined; // several ranges or another unit: answer with the whole file, as RFC 9110 allows
	const [first, last] = [match[1] ?? "", match[2] ?? ""];
	if (first === "" && last === "") return "invalid";
	if (first === "") {
		const suffix = Number(last);
		return suffix === 0 || size === 0 ? "invalid" : { start: Math.max(0, size - suffix), end: size - 1 };
	}
	const start = Number(first);
	const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
	return start >= size || start > end ? "invalid" : { start, end };
}

function pickEncoding(request: Request): "br" | "gzip" | undefined {
	const accepted = (request.headers.get("accept-encoding") ?? "").toLowerCase();
	if (/\bbr\b(?!\s*;\s*q=0(?:\.0*)?(?:,|$))/.test(accepted)) return "br";
	if (/\bgzip\b(?!\s*;\s*q=0(?:\.0*)?(?:,|$))/.test(accepted)) return "gzip";
	return undefined;
}

const compressor = (encoding: "br" | "gzip") =>
	encoding === "br" ? createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }) : createGzip({ level: 6 });

const webStream = (stream: Readable): ReadableStream<Uint8Array> => Readable.toWeb(stream) as ReadableStream<Uint8Array>;

/** True when a client's entity tag names this file, whichever content encoding it was sent with. */
const sameEntity = (tag: string, etag: string): boolean =>
	tag.trim().replace(/^W\//, "").replace(/-(?:br|gzip)"$/, '"') === etag;

/**
 * Streams a file: content type from its name, `ETag` from mtime and size, `304` on a matching `If-None-Match`,
 * single byte ranges, and brotli/gzip for text when the client accepts it and asked for no range.
 */
export async function fileResponse(request: Request, absolute: string, options: FileResponseOptions = {}): Promise<Response> {
	const info = await stat(absolute).catch(() => undefined);
	if (!info?.isFile()) throw notFound("No such file");
	const contentType = options.contentType ?? contentTypeOf(absolute);
	const etag = `"${Math.round(info.mtimeMs).toString(36)}-${info.size.toString(36)}"`;
	const headers = new Headers({
		"Content-Type": contentType,
		ETag: etag,
		"Last-Modified": info.mtime.toUTCString(),
		"Cache-Control": options.cacheControl ?? "no-cache",
		"Accept-Ranges": "bytes",
		"X-Content-Type-Options": "nosniff",
	});
	const noneMatch = request.headers.get("if-none-match");
	if (noneMatch && noneMatch.split(",").some((tag) => sameEntity(tag, etag))) return new Response(null, { status: 304, headers });
	const head = request.method === "HEAD";

	const rangeHeader = request.headers.get("range");
	const range = rangeHeader ? parseRange(rangeHeader, info.size) : undefined;
	if (range === "invalid") throw new HttpError("range_not_satisfiable", "The requested range is outside the file", { "Content-Range": `bytes */${info.size}` });
	if (range) {
		headers.set("Content-Range", `bytes ${range.start}-${range.end}/${info.size}`);
		headers.set("Content-Length", String(range.end - range.start + 1));
		return new Response(head ? null : webStream(createReadStream(absolute, range)), { status: 206, headers });
	}

	const encoding = isTextType(contentType) && info.size >= MIN_COMPRESS_BYTES && !rangeHeader ? pickEncoding(request) : undefined;
	if (isTextType(contentType)) headers.set("Vary", "Accept-Encoding");
	if (!encoding) {
		headers.set("Content-Length", String(info.size));
		return new Response(head || info.size === 0 ? null : webStream(createReadStream(absolute)), { status: 200, headers });
	}
	headers.set("Content-Encoding", encoding);
	headers.set("ETag", `"${etag.slice(1, -1)}-${encoding}"`);
	if (head) return new Response(null, { status: 200, headers });
	const source = createReadStream(absolute);
	const compressed = source.pipe(compressor(encoding));
	source.on("error", (error) => compressed.destroy(error));
	return new Response(webStream(compressed), { status: 200, headers });
}

/** JSON response, compressed when it is large and the client accepts it. */
export function jsonResponse(request: Request, value: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
	const body = Buffer.from(JSON.stringify(value));
	const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extraHeaders });
	const encoding = body.byteLength >= MIN_COMPRESS_BYTES ? pickEncoding(request) : undefined;
	if (!encoding) return new Response(body, { status, headers });
	headers.set("Content-Encoding", encoding);
	headers.set("Vary", "Accept-Encoding");
	const compressed = Readable.from([body]).pipe(compressor(encoding));
	return new Response(webStream(compressed), { status, headers });
}
