import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, relative as relativePath, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentIdentity, CommitInfo, DesignRevision, VersionStore } from "@eisler/contracts";
import { isMissing, isTempFileName, removeStaleTempFiles, sha256Tree, writeFileAtomic } from "./files.js";
import { isInside, resolveInside } from "./paths.js";

/** Kept for existing imports: `role` and `model` (the `Eisler-Role` / `Eisler-Model` trailers) are now on `CommitInfo`. */
export type StoreCommitInfo = CommitInfo;

export interface GitVersionStore extends VersionStore {
	log(options?: { readonly path?: string; readonly limit?: number }): Promise<readonly StoreCommitInfo[]>;
}

export interface VersionStoreOptions {
	/** Lines `init()` makes sure are present in the repository's `.gitignore`. */
	readonly gitignore?: readonly string[];
}

const IDENTITY = { name: "Eisler", email: "eisler@localhost" } as const;
const FIELD = "\x1f";
const RECORD = "\x1e";
const OWN_SOURCE = fileURLToPath(import.meta.url);

interface GitResult {
	readonly code: number;
	readonly stdout: string;
}

const REDIRECTING_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX"];
const INHERITED_CONFIG_VARIABLES = /^GIT_(AUTHOR_|COMMITTER_|CONFIG_|CONFIG$)/;

/**
 * Git must never discover a repository above `root`, be redirected by variables inherited from a hook, or behave
 * differently per user: the user's and the system's git configuration and any inherited identity are not used, so
 * a workspace repository is governed by its own `.git/config` and `.gitignore` alone.
 * GIT_OPTIONAL_LOCKS=0 keeps reads (`git status`) from taking `index.lock`, which made a concurrent commit fail.
 */
function gitEnvironment(root: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const name of Object.keys(env)) if (INHERITED_CONFIG_VARIABLES.test(name)) delete env[name];
	for (const name of REDIRECTING_VARIABLES) delete env[name];
	return {
		...env,
		GIT_CEILING_DIRECTORIES: dirname(root),
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_OPTIONAL_LOCKS: "0",
		GIT_TERMINAL_PROMPT: "0",
		LC_ALL: "C",
	};
}

function runGit(root: string, args: readonly string[], allowedExitCodes: readonly number[] = [0]): Promise<GitResult> {
	// core.excludesFile is set explicitly because, when unset, git still reads ~/.config/git/ignore.
	const fullArgs = ["-c", "core.quotePath=false", "-c", "core.excludesFile=/dev/null", ...args];
	return new Promise((resolvePromise, reject) => {
		execFile("git", fullArgs, { cwd: root, env: gitEnvironment(root), maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
			const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
			if (allowedExitCodes.includes(code)) return resolvePromise({ code, stdout });
			const detail = stderr.trim() || error?.message || "no output";
			reject(new Error(`git ${args.join(" ")} failed in ${root} (exit ${code}): ${detail}`, { cause: error }));
		});
	});
}

const queues = new Map<string, Promise<unknown>>();

/** Runs `task` after every earlier task queued for the same repository in this process. */
function serialised<T>(root: string, task: () => Promise<T>): Promise<T> {
	const previous = queues.get(root) ?? Promise.resolve();
	const next = previous.catch(() => undefined).then(task);
	queues.set(root, next);
	void next
		.catch(() => undefined)
		.finally(() => {
			if (queues.get(root) === next) queues.delete(root);
		});
	return next;
}

function commitMessage(message: string, author: AgentIdentity): string {
	const trailers = [`Eisler-Role: ${author.role}`];
	if (author.model) trailers.push(`Eisler-Model: ${author.model}`);
	return `${message.trim()}\n\n${trailers.join("\n")}\n`;
}

function authorArgument(author: AgentIdentity): string {
	const name = (author.name ?? author.role).replace(/[<>\n]/g, " ").trim() || author.role;
	return `${name} <${author.role}@eisler>`;
}

function parseLog(stdout: string): StoreCommitInfo[] {
	return stdout
		.split(RECORD)
		.filter((record) => record.trim() !== "")
		.map((record) => {
			const [commit = "", at = "", author = "", subject = "", role = "", model = "", files = ""] = record.split(FIELD);
			const paths = files.split("\n").filter((line) => line !== "");
			return {
				commit,
				at: new Date(at).toISOString(),
				author,
				subject,
				...(paths.length > 0 ? { paths } : {}),
				...(role.trim() ? { role: role.trim() } : {}),
				...(model.trim() ? { model: model.trim() } : {}),
			};
		});
}

const LOG_FORMAT = `--format=${RECORD}%H${FIELD}%aI${FIELD}%an${FIELD}%s${FIELD}%(trailers:key=Eisler-Role,valueonly)${FIELD}%(trailers:key=Eisler-Model,valueonly)${FIELD}`;

class GitStore implements GitVersionStore {
	readonly root: string;
	readonly #gitignore: readonly string[] | undefined;

	constructor(root: string, options: VersionStoreOptions) {
		this.root = resolve(root);
		this.#gitignore = options.gitignore;
		if (isInside(this.root, OWN_SOURCE)) {
			throw new Error(`Refusing to open a version store at ${this.root}: it contains the Eisler source tree`);
		}
	}

	/** The directory git runs in. Resolved through symlinks so GIT_CEILING_DIRECTORIES stops discovery right above it. */
	#workTree(): string {
		const real = realpathSync(this.root);
		if (isInside(real, OWN_SOURCE)) throw new Error(`Refusing to run git in ${real}: it contains the Eisler source tree`);
		return real;
	}

	#repository(): string {
		if (!existsSync(join(this.root, ".git"))) {
			throw new Error(`No git repository at ${this.root}; call init() first (the store never uses a repository above its root)`);
		}
		return this.#workTree();
	}

	init(): Promise<void> {
		return serialised(this.root, async () => {
			await mkdir(this.root, { recursive: true });
			const cwd = this.#workTree();
			if (!existsSync(join(cwd, ".git"))) await runGit(cwd, ["init", "-q", "-b", "main"]);
			// A write killed before its rename leaves a temp file; a repository without the `.*.tmp` ignore line would commit it.
			await removeStaleTempFiles(cwd);
			if (this.#gitignore) await this.#ensureIgnored(this.#gitignore);
			for (const key of ["name", "email"] as const) {
				const current = await runGit(cwd, ["config", "--local", "--get", `user.${key}`], [0, 1]);
				if (current.code === 1 || current.stdout.trim() === "") await runGit(cwd, ["config", "--local", `user.${key}`, IDENTITY[key]]);
			}
		});
	}

	async #ensureIgnored(lines: readonly string[]): Promise<void> {
		const path = join(this.root, ".gitignore");
		const existing = await readFile(path, "utf8").catch((error: unknown) => {
			if (isMissing(error)) return "";
			throw error;
		});
		const present = new Set(existing.split("\n").map((line) => line.trim()));
		const missing = lines.filter((line) => !present.has(line.trim()));
		if (missing.length === 0) return;
		const head = existing === "" || existing.endsWith("\n") ? existing : `${existing}\n`;
		await writeFileAtomic(path, `${head}${missing.join("\n")}\n`);
	}

	async head(): Promise<string | null> {
		const result = await runGit(this.#repository(), ["rev-parse", "--verify", "-q", "HEAD"], [0, 1]);
		return result.code === 0 ? result.stdout.trim() : null;
	}

	async isDirty(paths?: readonly string[]): Promise<boolean> {
		const cwd = this.#repository();
		const scope = paths ? this.#relative(paths) : [];
		if (paths && scope.length === 0) return false;
		const result = await runGit(cwd, ["status", "--porcelain", "--untracked-files=all", "--", ...(paths ? scope : ["."])]);
		return result.stdout.trim() !== "";
	}

	commit(input: { readonly message: string; readonly paths?: readonly string[]; readonly author: AgentIdentity }): Promise<string | null> {
		return serialised(this.root, async () => {
			const cwd = this.#repository();
			if (input.message.trim() === "") throw new Error(`Commit in ${this.root} needs a message`);
			const scope = input.paths ? await this.#stageable(cwd, this.#relative(input.paths)) : ["."];
			if (scope.length === 0) return null;
			await runGit(cwd, ["add", "-A", "--", ...scope]);
			const staged = await runGit(cwd, ["diff", "--cached", "--quiet"], [0, 1]);
			if (staged.code === 0) return null;
			await runGit(cwd, ["-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "--cleanup=verbatim", `--author=${authorArgument(input.author)}`, "-m", commitMessage(input.message, input.author)]);
			return (await runGit(cwd, ["rev-parse", "HEAD"])).stdout.trim();
		});
	}

	tag(name: string, commit?: string): Promise<void> {
		return serialised(this.root, async () => {
			const cwd = this.#repository();
			const target = (await runGit(cwd, ["rev-parse", "--verify", `${commit ?? "HEAD"}^{commit}`])).stdout.trim();
			const existing = await runGit(cwd, ["rev-parse", "--verify", "-q", `refs/tags/${name}^{commit}`], [0, 1]);
			if (existing.code === 0) {
				if (existing.stdout.trim() === target) return;
				throw new Error(`Tag "${name}" in ${this.root} already points at ${existing.stdout.trim()}, not ${target}; tags are never moved`);
			}
			await runGit(cwd, ["tag", name, target]);
		});
	}

	async log(options: { readonly path?: string; readonly limit?: number } = {}): Promise<readonly StoreCommitInfo[]> {
		const cwd = this.#repository();
		if ((await this.head()) === null) return [];
		const args = ["log", LOG_FORMAT, "--name-only"];
		if (options.limit !== undefined) args.push(`--max-count=${Math.max(0, Math.floor(options.limit))}`);
		if (options.path !== undefined) args.push("--", ...this.#relative([options.path]));
		return parseLog((await runGit(cwd, args)).stdout);
	}

	async revision(dependsOn: readonly string[]): Promise<DesignRevision> {
		const scope = this.#relative(dependsOn);
		const filesBelow = (directory: string): Promise<string[]> => this.#unignoredFiles(directory);
		const [commit, dirty, inputsHash] = await Promise.all([this.head(), this.isDirty(scope), sha256Tree(this.root, scope, { filesBelow })]);
		return { commit, dirty, inputsHash };
	}

	/**
	 * Tracked and untracked-but-not-ignored files below `directory`: the files a commit could hold. Ignored files
	 * (KiCad's `.kicad_prl`, `.eisler/` run state, crash temp files) are local state, not design inputs.
	 */
	async #unignoredFiles(directory: string): Promise<string[]> {
		const args = ["--literal-pathspecs", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", directory === "" ? "." : directory];
		const listed = (await runGit(this.#repository(), args)).stdout.split("\0").filter((path) => path !== "");
		return [...new Set(listed)].filter((path) => !isTempFileName(path.slice(path.lastIndexOf("/") + 1)));
	}

	/** Repository-relative POSIX paths; absolute paths inside the repository are accepted, anything outside throws. */
	#relative(paths: readonly string[]): string[] {
		return paths.map((path) => {
			const absolute = resolve(this.root, path);
			if (!isInside(this.root, absolute)) throw new Error(`Path "${path}" is outside the repository ${this.root}`);
			const relative = relativePath(this.root, absolute).split(sep).join("/");
			if (relative !== "") resolveInside(this.root, relative);
			return relative === "" ? "." : relative;
		});
	}

	/** `git add` fails on a path that neither exists nor is tracked; such paths have nothing to commit. */
	async #stageable(cwd: string, paths: readonly string[]): Promise<string[]> {
		const stageable: string[] = [];
		for (const path of paths) {
			if (existsSync(join(this.root, path))) stageable.push(path);
			else if ((await runGit(cwd, ["ls-files", "--", path])).stdout.trim() !== "") stageable.push(path);
		}
		return stageable;
	}
}

/**
 * Revision control for the repository rooted at `root` (the library or one project), on the `git` command line.
 * Git only ever sees this root: it never falls back to an enclosing repository and refuses the Eisler source tree.
 */
export function openVersionStore(root: string, options: VersionStoreOptions = {}): GitVersionStore {
	return new GitStore(root, options);
}
