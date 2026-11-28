import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Walks up from this package until a directory holding `bin/kicad-cli` is found. */
export function findRepoRoot(): string {
	let dir = dirname(fileURLToPath(import.meta.url));
	for (;;) {
		if (existsSync(join(dir, "bin", "kicad-cli"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) throw new Error("bin/kicad-cli not found above @eisler/kicad-runner; pass { repoRoot } or { cli }");
		dir = parent;
	}
}

/** Resolves symlinks for the part of `path` that exists, so a path to a file not yet written can still be checked. */
export function realpathOfDeepestExisting(path: string): string {
	const absolute = resolve(path);
	const missing: string[] = [];
	let dir = absolute;
	while (!existsSync(dir)) {
		const parent = dirname(dir);
		if (parent === dir) break;
		missing.unshift(basename(dir));
		dir = parent;
	}
	return join(realpathSync(dir), ...missing);
}

export function isInside(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * The directory KiCad can see. The Flatpak build is confined to `$HOME`; a native KiCad is not, so a deployment
 * may widen this with the `sandboxRoot` option.
 */
export function defaultSandboxRoot(): string {
	return realpathSync(homedir());
}

/** Returns the absolute, symlink-free form of `path`, or throws when KiCad could not see it. */
export function sandboxPath(path: string, sandboxRoot: string | null): string {
	const real = realpathOfDeepestExisting(path);
	if (sandboxRoot !== null && !isInside(sandboxRoot, real)) {
		throw new Error(`path outside the KiCad sandbox: ${path} (resolved to ${real}; KiCad only sees ${sandboxRoot})`);
	}
	return real;
}

/** POSIX-style path of `file` relative to `root`, or the absolute path when it is not inside `root`. */
export function relativeTo(root: string | undefined, file: string): string {
	if (!root) return file;
	const realRoot = realpathOfDeepestExisting(root);
	return isInside(realRoot, file) ? relative(realRoot, file).split("\\").join("/") : file;
}
