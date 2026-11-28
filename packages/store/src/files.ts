import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, lstat, mkdir, open, readFile, readdir, readlink, rename, rm, stat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export interface WriteFileAtomicOptions {
	/** Test seam: runs after the temp file is complete and before it replaces the target. A throw aborts the write. */
	readonly beforeRename?: (tempPath: string) => void | Promise<void>;
}

export function isMissing(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	return code === "ENOENT" || code === "ENOTDIR";
}

const TEMP_FILE_NAME = /^\..+\.(\d+)\.[0-9a-f]{12}\.tmp$/;
const STALE_TEMP_FILE_AGE_MS = 60_000;

/** Gitignore pattern covering the temp files `writeFileAtomic` creates (a crash can leave one behind). */
export const TEMP_FILE_GITIGNORE = ".*.tmp";

/** True for the name of a `writeFileAtomic` temp file. One that outlives its write is debris, never content. */
export function isTempFileName(name: string): boolean {
	return TEMP_FILE_NAME.test(name);
}

/** False only when the operating system says no such process exists (EPERM means it exists under another user). */
function isRunningProcess(pid: number): boolean {
	if (!Number.isSafeInteger(pid) || pid <= 0) return true;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

async function isStaleTempFile(path: string, name: string, now: number): Promise<boolean> {
	const pid = TEMP_FILE_NAME.exec(name)?.[1];
	if (pid === undefined || isRunningProcess(Number(pid))) return false;
	const info = await lstat(path).catch((error: unknown) => {
		if (isMissing(error)) return undefined;
		throw error;
	});
	return info !== undefined && info.isFile() && now - info.mtimeMs > STALE_TEMP_FILE_AGE_MS;
}

/**
 * Deletes `writeFileAtomic` temp files below `root` that a killed process left behind: the writing process no
 * longer exists and the file is older than a minute (so a recycled pid or a write in progress is never touched).
 * Skips `.git` and does not follow symlinks. Returns how many files were removed.
 */
export async function removeStaleTempFiles(root: string, now: number = Date.now()): Promise<number> {
	const entries = await readdir(root, { withFileTypes: true }).catch((error: unknown) => {
		if (isMissing(error)) return [];
		throw error;
	});
	let removed = 0;
	for (const entry of entries) {
		const path = join(root, entry.name);
		if (entry.isDirectory()) {
			if (entry.name !== ".git") removed += await removeStaleTempFiles(path, now);
		} else if (entry.isFile() && (await isStaleTempFile(path, entry.name, now))) {
			await rm(path, { force: true });
			removed += 1;
		}
	}
	return removed;
}

async function syncDirectory(dir: string): Promise<void> {
	// Makes the rename itself durable. Some filesystems refuse fsync on a directory; that is not a failed write.
	let handle;
	try {
		handle = await open(dir, "r");
		await handle.sync();
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "EINVAL" && code !== "EISDIR" && code !== "EPERM" && code !== "EACCES") throw error;
	} finally {
		await handle?.close();
	}
}

/**
 * Replaces `path` with `data` so that a crash at any point leaves either the old file or the new one.
 * Creates parent directories. The temp file lives in the target directory so the rename never crosses filesystems.
 */
export async function writeFileAtomic(path: string, data: string | Uint8Array, options: WriteFileAtomicOptions = {}): Promise<void> {
	const target = resolve(path);
	const dir = dirname(target);
	await mkdir(dir, { recursive: true });
	const temp = join(dir, `.${basename(target)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
	try {
		const handle = await open(temp, "wx", 0o644);
		try {
			await handle.writeFile(data);
			await handle.sync();
		} finally {
			await handle.close();
		}
		const existing = await stat(target).catch((error: unknown) => {
			if (isMissing(error)) return undefined;
			throw error;
		});
		if (existing) await chmod(temp, existing.mode & 0o777);
		await options.beforeRename?.(temp);
		await rename(temp, target);
	} catch (error) {
		await rm(temp, { force: true });
		throw error;
	}
	await syncDirectory(dir);
}

function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (value === null || typeof value !== "object") return value;
	const withToJson = value as { toJSON?: () => unknown };
	if (typeof withToJson.toJSON === "function") return sortKeys(withToJson.toJSON());
	const source = value as Record<string, unknown>;
	// No prototype: a "__proto__" key is then an ordinary property instead of being swallowed by the setter.
	const sorted = Object.create(null) as Record<string, unknown>;
	for (const key of Object.keys(source).sort()) sorted[key] = sortKeys(source[key]);
	return sorted;
}

/** JSON text with object keys sorted recursively, so records diff cleanly. `indent` 2 gives the on-disk record form. */
export function stableStringify(value: unknown, indent?: number): string {
	const text = JSON.stringify(sortKeys(value), null, indent);
	if (text === undefined) throw new Error("Value is not JSON-serialisable (undefined, function or symbol at the top level)");
	return text;
}

/** Stable JSON record: two-space indent, sorted keys, trailing newline. Atomic. */
export async function writeJson(path: string, value: unknown): Promise<void> {
	await writeFileAtomic(path, `${stableStringify(value, 2)}\n`);
}

/** Resolves undefined when the file does not exist; throws (naming the file) when it is not valid JSON. */
export async function readJson<T>(path: string): Promise<T | undefined> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		if (isMissing(error)) return undefined;
		throw error;
	}
	try {
		return JSON.parse(text) as T;
	} catch (error) {
		throw new Error(`Invalid JSON in ${path}: ${(error as Error).message}`, { cause: error });
	}
}

const appendQueues = new Map<string, Promise<void>>();

/**
 * Appended to a line whose write was cut short (crash, power loss) when the next record is appended after it.
 * `readJsonl` skips an unparsable line carrying this mark; any other unparsable line is still an error.
 */
const TORN_LINE_MARK = " #eisler-torn-append";

/** Appends one JSON line. Calls for the same path run one after another within this process. */
export function appendJsonl(path: string, value: unknown): Promise<void> {
	const target = resolve(path);
	const previous = appendQueues.get(target) ?? Promise.resolve();
	const next = previous
		.catch(() => undefined)
		.then(() => appendLine(target, `${stableStringify(value)}\n`));
	appendQueues.set(target, next);
	void next
		.catch(() => undefined)
		.finally(() => {
			if (appendQueues.get(target) === next) appendQueues.delete(target);
		});
	return next;
}

async function appendLine(target: string, line: string): Promise<void> {
	await mkdir(dirname(target), { recursive: true });
	const handle = await open(target, "a+", 0o644);
	try {
		await handle.writeFile(`${await tailTerminator(handle)}${line}`);
		await handle.datasync();
	} finally {
		await handle.close();
	}
}

/** Text of the last line when the file does not end in a newline (undefined when it does, or is empty). */
async function unterminatedTail(handle: FileHandle): Promise<string | undefined> {
	const chunkSize = 64 * 1024;
	const chunks: Buffer[] = [];
	let end = (await handle.stat()).size;
	while (end > 0) {
		const length = Math.min(chunkSize, end);
		const chunk = Buffer.alloc(length);
		await handle.read(chunk, 0, length, end - length);
		const newline = chunk.lastIndexOf(0x0a);
		if (newline === length - 1 && chunks.length === 0) return undefined;
		chunks.unshift(newline === -1 ? chunk : chunk.subarray(newline + 1));
		if (newline !== -1) break;
		end -= length;
	}
	return chunks.length === 0 ? undefined : Buffer.concat(chunks).toString("utf8");
}

/**
 * What must precede the next record so it starts on its own line. Nothing is ever removed from the log: a complete
 * record that merely lacks its newline gets one, a torn record is closed with the mark that lets readers skip it.
 */
async function tailTerminator(handle: FileHandle): Promise<string> {
	const tail = await unterminatedTail(handle);
	if (tail === undefined || tail.trim() === "") return tail === undefined ? "" : "\n";
	try {
		JSON.parse(tail);
		return "\n";
	} catch {
		return `${TORN_LINE_MARK}\n`;
	}
}

/**
 * Reads a JSON-lines file. Resolves [] when missing. A last line without a terminating newline that does not parse
 * is a torn append and is ignored, and so is a torn line that a later `appendJsonl` closed with its mark; any
 * other unparsable line throws with the file and line number.
 */
export async function readJsonl<T>(path: string): Promise<T[]> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		if (isMissing(error)) return [];
		throw error;
	}
	const lines = text.split("\n");
	const tail = lines.pop() ?? "";
	const records: T[] = [];
	lines.forEach((line, index) => {
		if (line.trim() === "") return;
		try {
			records.push(JSON.parse(line) as T);
		} catch (error) {
			if (line.endsWith(TORN_LINE_MARK)) return;
			throw new Error(`Invalid JSON on line ${index + 1} of ${path}: ${(error as Error).message}`, { cause: error });
		}
	});
	if (tail.trim() !== "") {
		try {
			records.push(JSON.parse(tail) as T);
		} catch {
			// torn last line: the append that wrote it did not finish
		}
	}
	return records;
}

export function sha256File(path: string): Promise<string> {
	return new Promise((resolvePromise, reject) => {
		const hash = createHash("sha256");
		createReadStream(path)
			.on("data", (chunk) => hash.update(chunk))
			.on("error", reject)
			.on("end", () => resolvePromise(hash.digest("hex")));
	});
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Every file below `dir` (not following symlinks; skipping `.git` and leftover `writeFileAtomic` temp files), as
 * POSIX paths relative to `root`, sorted.
 */
export async function listFiles(root: string, dir = ""): Promise<string[]> {
	const entries = await readdir(join(root, dir), { withFileTypes: true });
	const files: string[] = [];
	for (const entry of entries) {
		if (entry.name === ".git" || isTempFileName(entry.name)) continue;
		const relative = dir === "" ? entry.name : `${dir}/${entry.name}`;
		if (entry.isDirectory()) files.push(...(await listFiles(root, relative)));
		else files.push(relative);
	}
	return files.sort(byCodeUnit);
}

/** POSIX form of a path below `root`; throws for an absolute path or one whose `..` segments climb out of `root`. */
function normaliseRelative(root: string, relative: string): string {
	if (isAbsolute(relative)) throw new Error(`Path "${relative}" must be relative to ${root}`);
	const parts: string[] = [];
	for (const part of relative.split(/[\\/]+/)) {
		if (part === "" || part === ".") continue;
		if (part !== "..") parts.push(part);
		else if (parts.pop() === undefined) throw new Error(`Path "${relative}" escapes ${root}`);
	}
	return parts.join("/");
}

/** Undefined when the file is gone (a listing can name a file deleted since, e.g. tracked but removed). */
async function contentToken(absolute: string): Promise<string | undefined> {
	const info = await lstat(absolute).catch((error: unknown) => {
		if (isMissing(error)) return undefined;
		throw error;
	});
	if (!info) return undefined;
	if (info.isSymbolicLink()) return `link:${await readlink(absolute)}`;
	return sha256File(absolute);
}

export interface Sha256TreeOptions {
	/**
	 * Lists the files (POSIX paths relative to `root`) below a requested directory ("" is `root` itself). Defaults
	 * to every file on disk; the version store passes git's view so ignored files do not count.
	 */
	readonly filesBelow?: (directory: string) => Promise<readonly string[]>;
}

/**
 * One hash over a set of files and directories below `root`: each file contributes its relative path and content
 * hash, in sorted path order. A path that does not exist (or a directory with no files) contributes a stable
 * "absent" marker instead of throwing, so the hash changes when it appears. Paths must stay below `root`.
 */
export async function sha256Tree(root: string, relativePaths: readonly string[], options: Sha256TreeOptions = {}): Promise<string> {
	const filesBelow = options.filesBelow ?? ((directory: string) => listFiles(root, directory));
	const tokens = new Map<string, string>();
	const requestedPaths = new Set(relativePaths.map((path) => normaliseRelative(root, path)));
	for (const requested of [...requestedPaths].sort(byCodeUnit)) {
		const absolute = join(root, requested);
		const info = await lstat(absolute).catch((error: unknown) => {
			if (isMissing(error)) return undefined;
			throw error;
		});
		if (!info?.isDirectory()) {
			tokens.set(requested, (info && (await contentToken(absolute))) ?? "absent");
			continue;
		}
		let found = 0;
		for (const file of await filesBelow(requested)) {
			const token = await contentToken(join(root, file));
			if (token === undefined) continue;
			tokens.set(file, token);
			found++;
		}
		if (found === 0) tokens.set(requested, "absent");
	}
	const hash = createHash("sha256");
	for (const path of [...tokens.keys()].sort(byCodeUnit)) hash.update(`${path}\0${tokens.get(path)}\n`);
	return hash.digest("hex");
}

/**
 * Next free id of the form `<prefix>-NNNN`, from the `<prefix>-NNNN.json` files already in `dir` (missing dir
 * counts as empty). Not a reservation: two concurrent callers get the same id, so allocate from one place.
 */
export async function nextId(dir: string, prefix: string, width = 4): Promise<string> {
	let names: string[];
	try {
		names = await readdir(dir);
	} catch (error) {
		if (!isMissing(error)) throw error;
		names = [];
	}
	let highest = 0;
	for (const name of names) {
		if (!name.startsWith(`${prefix}-`) || !name.endsWith(".json")) continue;
		const digits = name.slice(prefix.length + 1, -".json".length);
		if (/^\d+$/.test(digits)) highest = Math.max(highest, Number(digits));
	}
	return `${prefix}-${String(highest + 1).padStart(width, "0")}`;
}
