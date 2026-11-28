import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative as relativePath, resolve, sep } from "node:path";
import type { ProjectPaths } from "@eisler/contracts";
import { isMissing } from "./files.js";

/** True when `candidate` is `root` or below it (lexically; both must be absolute and normalised). */
export function isInside(root: string, candidate: string): boolean {
	const offset = relativePath(root, candidate);
	return offset === "" || (!offset.startsWith(`..${sep}`) && offset !== ".." && !isAbsolute(offset));
}

/** Real path of the deepest part of `path` that exists; throws on a dangling symlink. */
function realpathOfExistingPart(path: string): string {
	let current = path;
	for (;;) {
		try {
			return realpathSync(current);
		} catch (error) {
			if (!isMissing(error)) throw error;
		}
		if (lstatSync(current, { throwIfNoEntry: false })) throw new Error(`"${current}" is a symlink to a missing target`);
		const parent = dirname(current);
		if (parent === current) return current;
		current = parent;
	}
}

/**
 * Absolute path of `relative` below `root`. Throws when the result would leave `root`: an absolute path, `..`
 * segments that climb out, or an existing symlink on the way that points outside.
 */
export function resolveInside(root: string, relative: string): string {
	if (isAbsolute(relative)) throw new Error(`Path "${relative}" must be relative to ${root}`);
	const absoluteRoot = resolve(root);
	const candidate = resolve(absoluteRoot, relative);
	if (!isInside(absoluteRoot, candidate)) throw new Error(`Path "${relative}" escapes ${root}`);
	const realRoot = realpathOfExistingPart(absoluteRoot);
	if (!isInside(realRoot, realpathOfExistingPart(candidate))) throw new Error(`Path "${relative}" leaves ${root} through a symlink`);
	return candidate;
}

/** POSIX path of `absolute` relative to the project root. Throws when it is outside the project. */
export function toProjectRelative(project: ProjectPaths, absolute: string): string {
	const root = resolve(project.root);
	const target = resolve(absolute);
	if (!isInside(root, target)) throw new Error(`"${absolute}" is not inside project "${project.slug}" (${project.root})`);
	return relativePath(root, target).split(sep).join("/");
}
