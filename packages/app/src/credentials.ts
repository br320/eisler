import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";

/** `$EISLER_CREDENTIALS`, else `~/.config/eisler/credentials.json`. Outside the workspace, so never in git. */
export function credentialsPath(): string {
	const override = process.env.EISLER_CREDENTIALS;
	return resolve(override === undefined || override === "" ? join(homedir(), ".config", "eisler", "credentials.json") : override);
}

export interface FileCredentialStoreOptions {
	/** How long `modify` waits for another process's lock. Default 30 s. */
	lockTimeoutMs?: number;
	/** A lock file older than this whose owner cannot be shown to be alive is taken over. Default 60 s. */
	staleLockMs?: number;
	/**
	 * Make the file's directory mode 700 when it exists with wider permissions. Default: true for a directory
	 * named `eisler` (Eisler's own configuration directory), false for any other directory, which is the owner's.
	 */
	tightenDirectory?: boolean;
}

type Stored = Record<string, Credential>;

const LOCK_POLL_MS = 50;

function isMissing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function processIsAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM: it exists and belongs to someone else.
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * One JSON file holding one credential per provider (API keys entered interactively, subscription tokens).
 *
 * - The file is mode 600; a directory this store creates is mode 700.
 * - Every write goes to a temporary file in the same directory, is flushed, and replaces the file by rename, so a
 *   reader or a crash never sees half a file.
 * - `modify` and `delete` are the only writers. They run one at a time in this process, and hold `<file>.lock`
 *   (created exclusively) against other processes — pi-ai refreshes a subscription token inside `modify`, and a
 *   rotated refresh token must not be used twice.
 *
 * Error messages name the file and never a value from it.
 */
export class FileCredentialStore implements CredentialStore {
	readonly path: string;
	readonly #lockPath: string;
	readonly #lockTimeoutMs: number;
	readonly #staleLockMs: number;
	readonly #tightenDirectory: boolean;
	#directoryReady = false;
	#queue: Promise<unknown> = Promise.resolve();

	constructor(path: string = credentialsPath(), options: FileCredentialStoreOptions = {}) {
		this.path = resolve(path);
		this.#lockPath = `${this.path}.lock`;
		this.#lockTimeoutMs = options.lockTimeoutMs ?? 30_000;
		this.#staleLockMs = options.staleLockMs ?? 60_000;
		this.#tightenDirectory = options.tightenDirectory ?? basename(dirname(this.path)) === "eisler";
	}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		return (await this.#load())[providerId];
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		options?.signal?.throwIfAborted();
		return Object.entries(await this.#load()).map(([providerId, credential]) => ({ providerId, type: credential.type }));
	}

	modify(providerId: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>, options?: AuthOperationOptions): Promise<Credential | undefined> {
		return this.#exclusive(options?.signal, async () => {
			const stored = await this.#load();
			const next = await fn(stored[providerId]);
			if (next === undefined) return stored[providerId];
			await this.#save({ ...stored, [providerId]: next });
			return next;
		});
	}

	delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
		return this.#exclusive(options?.signal, async () => {
			const stored = await this.#load();
			if (!(providerId in stored)) return;
			const { [providerId]: _removed, ...rest } = stored;
			await this.#save(rest);
		});
	}

	/** Runs `work` after every earlier write of this process, holding the lock file against other processes. */
	#exclusive<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
		const run = this.#queue.then(async () => {
			signal?.throwIfAborted();
			const release = await this.#lock(signal);
			try {
				return await work();
			} finally {
				await release();
			}
		});
		this.#queue = run.catch(() => undefined);
		return run;
	}

	async #lock(signal: AbortSignal | undefined): Promise<() => Promise<void>> {
		await this.#ensureDirectory();
		const deadline = Date.now() + this.#lockTimeoutMs;
		const owner = `${process.pid} ${randomBytes(8).toString("hex")}`;
		for (;;) {
			signal?.throwIfAborted();
			try {
				const handle = await open(this.#lockPath, "wx", 0o600);
				await handle.writeFile(owner);
				await handle.close();
				return async () => {
					// Only our own lock is removed: a lock taken over as stale belongs to its new owner.
					const current = await readFile(this.#lockPath, "utf8").catch(() => undefined);
					if (current === owner) await rm(this.#lockPath, { force: true });
				};
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new Error(`The credential file lock ${this.#lockPath} cannot be created: ${(error as Error).message}`);
			}
			if (await this.#lockIsStale()) {
				await rm(this.#lockPath, { force: true });
				continue;
			}
			if (Date.now() >= deadline) throw new Error(`The credential file ${this.path} is locked by another process (${this.#lockPath}); waited ${Math.round(this.#lockTimeoutMs / 1000)} s`);
			await new Promise((wake) => setTimeout(wake, LOCK_POLL_MS));
		}
	}

	/** The owner is gone (its pid does not exist), or the lock has been held longer than any write can take. */
	async #lockIsStale(): Promise<boolean> {
		try {
			const [text, info] = await Promise.all([readFile(this.#lockPath, "utf8"), stat(this.#lockPath)]);
			const pid = Number(text.split(" ")[0]);
			if (Number.isInteger(pid) && pid > 0 && !processIsAlive(pid)) return true;
			return Date.now() - info.mtimeMs > this.#staleLockMs;
		} catch (error) {
			// Released between our attempt and this look: not stale, simply free.
			if (isMissing(error)) return false;
			throw error;
		}
	}

	async #ensureDirectory(): Promise<void> {
		if (this.#directoryReady) return;
		const directory = dirname(this.path);
		// `mode` applies only to a directory this call creates.
		await mkdir(directory, { recursive: true, mode: 0o700 });
		if (this.#tightenDirectory && ((await stat(directory)).mode & 0o077) !== 0) await chmod(directory, 0o700);
		this.#directoryReady = true;
	}

	async #load(): Promise<Stored> {
		let text: string;
		try {
			text = await readFile(this.path, "utf8");
		} catch (error) {
			if (isMissing(error)) return {};
			throw new Error(`The credential file ${this.path} cannot be read: ${(error as NodeJS.ErrnoException).code ?? "unknown error"}`);
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			// The parser's message can quote the text; the file holds secrets.
			throw new Error(`The credential file ${this.path} is not valid JSON. Move it away and sign in again.`);
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error(`The credential file ${this.path} does not hold a JSON object. Move it away and sign in again.`);
		const stored: Stored = {};
		for (const [providerId, value] of Object.entries(parsed)) {
			const type = (value as { type?: unknown } | null)?.type;
			if (type === "oauth" || type === "api_key") stored[providerId] = value as Credential;
		}
		return stored;
	}

	async #save(stored: Stored): Promise<void> {
		await this.#ensureDirectory();
		const temporary = join(dirname(this.path), `.${process.pid}.${randomBytes(6).toString("hex")}.credentials.tmp`);
		try {
			const handle = await open(temporary, "wx", 0o600);
			try {
				await handle.writeFile(`${JSON.stringify(stored, null, 2)}\n`);
				await handle.sync();
			} finally {
				await handle.close();
			}
			await rename(temporary, this.path);
			// A file that existed with wider permissions is replaced by the 600 one; this covers a umask oddity.
			await chmod(this.path, 0o600);
		} catch (error) {
			await rm(temporary, { force: true });
			throw new Error(`The credential file ${this.path} cannot be written: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`);
		}
	}
}
