import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ArtifactEntry, ArtifactKind, ArtifactManifest, LibraryPaths, ProjectPaths } from "@eisler/contracts";
import { isMissing, isTempFileName, listFiles, sha256File, sha256Tree } from "./files.js";

/**
 * Classifies project files. `pattern` is a glob relative to the project root: `*` and `?` stay inside one path
 * segment, `**` crosses segments (`a/**` + `/x` also matches `a/x`; a `**` glued to other text, as in `checks/**.json`, matches at any depth). A pattern ending
 * in `/` matches a directory, which becomes one entry (a set) and is not descended into. The first matching rule wins.
 */
export interface ArtifactRule {
	pattern: string;
	kind: ArtifactKind;
	title?: string;
}

export const DEFAULT_ARTIFACT_RULES: readonly ArtifactRule[] = [
	{ pattern: "brief.md", kind: "brief", title: "Brief" },
	{ pattern: "spec/*", kind: "spec" },
	{ pattern: "**/block-diagram.mmd", kind: "block-diagram" },
	{ pattern: "concept/**/proposal.md", kind: "proposal" },
	{ pattern: "concept/bom.json", kind: "bom", title: "Concept BOM" },
	{ pattern: "concept/budgets.json", kind: "budget", title: "Budgets" },
	{ pattern: "gate/package.json", kind: "gate-package", title: "Gate package" },
	{ pattern: "kicad/*.kicad_sch", kind: "schematic" },
	{ pattern: "kicad/*.kicad_pcb", kind: "board" },
	{ pattern: "kicad/lib/eisler.kicad_sym", kind: "symbol", title: "Project symbol library" },
	{ pattern: "kicad/lib/eisler.pretty/*.kicad_mod", kind: "footprint" },
	{ pattern: "kicad/lib/3d/*.step", kind: "model3d" },
	{ pattern: "analysis/*/", kind: "analysis" },
	{ pattern: "checks/**.json", kind: "check-result" },
	{ pattern: "reviews/**/package.md", kind: "review-package" },
	{ pattern: "reviews/**.json", kind: "review" },
	{ pattern: "decisions/log.jsonl", kind: "decision-log", title: "Decision log" },
	{ pattern: "metrics/stages.jsonl", kind: "metrics", title: "Stage metrics" },
	{ pattern: "sources/**/*.pdf", kind: "datasheet" },
	{ pattern: "release/*/gerbers/", kind: "gerber-set", title: "Gerbers" },
	{ pattern: "release/*/drill/", kind: "drill", title: "Drill files" },
	{ pattern: "release/*/assembly/*.csv", kind: "position" },
	{ pattern: "release/*/drawings/*.pdf", kind: "drawing" },
	{ pattern: "release/*/assembly/*.pdf", kind: "drawing" },
	{ pattern: "release/*/3d/*.step", kind: "step" },
	{ pattern: "release/*/bom/*", kind: "bom" },
	{ pattern: "release/*/manifest.json", kind: "release-manifest", title: "Release manifest" },
	{ pattern: "release/*/status-report.json", kind: "other", title: "Library status report" },
	{ pattern: "report/", kind: "report", title: "Report" },
	// Anything else under the project's working directories is still an artifact the UI can open.
	...["spec", "concept", "gate", "kicad", "pcb", "analysis", "checks", "reviews", "decisions", "feedback", "metrics", "sources", "release"].map(
		(directory): ArtifactRule => ({ pattern: `${directory}/**`, kind: "other" }),
	),
];

/** Prefix of manifest paths that point into the library repository instead of the project. */
export const LIBRARY_PATH_PREFIX = "library:";

export interface BuildManifestOptions {
	readonly rules?: readonly ArtifactRule[];
	/** Stage key that produced a path (project-relative); the store does not know stages. */
	readonly stageOf?: (path: string) => string | undefined;
	/** When given, the library's datasheet PDFs are listed as `library:datasheets/...` entries of kind `datasheet`. */
	readonly library?: LibraryPaths;
}

const SKIPPED_NAMES = new Set([".git", ".eisler", "node_modules"]);
/** Run state, KiCad's local files (the ones `PROJECT_GITIGNORE` ignores) and crash debris are not artifacts. */
const isSkipped = (name: string): boolean =>
	SKIPPED_NAMES.has(name) ||
	name.endsWith("-backups") ||
	name.endsWith(".kicad_prl") ||
	name === "fp-info-cache" ||
	(name.startsWith("~") && name.endsWith(".lck")) ||
	isTempFileName(name);

export function globToRegExp(pattern: string): RegExp {
	let source = "";
	for (let index = 0; index < pattern.length; index++) {
		const char = pattern[index] as string;
		if (char === "*" && pattern[index + 1] === "*") {
			const wholeSegment = (index === 0 || pattern[index - 1] === "/") && pattern[index + 2] === "/";
			source += wholeSegment ? "(?:.*/)?" : ".*";
			index += wholeSegment ? 2 : 1;
		} else if (char === "*") source += "[^/]*";
		else if (char === "?") source += "[^/]";
		else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${source}$`);
}

interface CompiledRule {
	readonly rule: ArtifactRule;
	readonly matches: RegExp;
	readonly isSet: boolean;
}

function compileRules(rules: readonly ArtifactRule[]): CompiledRule[] {
	return rules.map((rule) => {
		const isSet = rule.pattern.endsWith("/");
		return { rule, isSet, matches: globToRegExp(isSet ? rule.pattern.slice(0, -1) : rule.pattern) };
	});
}

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

async function fileEntry(root: string, path: string, shownPath: string, rule: ArtifactRule, stage: string | undefined): Promise<ArtifactEntry> {
	const absolute = join(root, path);
	const info = await lstat(absolute);
	return {
		path: shownPath,
		kind: rule.kind,
		title: rule.title ?? baseName(path),
		...(stage !== undefined ? { stage } : {}),
		updatedAt: info.mtime.toISOString(),
		sha256: await sha256File(absolute),
		bytes: info.size,
	};
}

/** One entry for a whole directory: total size, newest mtime, tree hash. Undefined when it holds no files. */
async function setEntry(root: string, path: string, rule: ArtifactRule, stage: string | undefined): Promise<ArtifactEntry | undefined> {
	const files = await listFiles(root, path);
	if (files.length === 0) return undefined;
	let bytes = 0;
	let newest = 0;
	for (const file of files) {
		const info = await lstat(join(root, file));
		bytes += info.size;
		newest = Math.max(newest, info.mtimeMs);
	}
	return {
		path,
		kind: rule.kind,
		title: rule.title ?? baseName(path),
		...(stage !== undefined ? { stage } : {}),
		updatedAt: new Date(newest).toISOString(),
		sha256: await sha256Tree(root, [path]),
		bytes,
	};
}

async function libraryDatasheets(library: LibraryPaths): Promise<ArtifactEntry[]> {
	let files: string[];
	try {
		files = await listFiles(library.datasheets);
	} catch (error) {
		if (isMissing(error)) return [];
		throw error;
	}
	const rule: ArtifactRule = { pattern: "datasheets/**/*.pdf", kind: "datasheet" };
	const entries: ArtifactEntry[] = [];
	for (const file of files.filter((name) => name.toLowerCase().endsWith(".pdf"))) {
		entries.push(await fileEntry(library.datasheets, file, `${LIBRARY_PATH_PREFIX}datasheets/${file}`, rule, undefined));
	}
	return entries;
}

/**
 * Builds the artifact index from the project tree (it does not write `artifacts.json`; pass the result to
 * `writeJson(project.manifest, …)`). Skips `.git`, `.eisler`, KiCad's local files and backup directories, crash temp files and symlinks.
 */
export async function buildManifest(project: ProjectPaths, options: BuildManifestOptions = {}): Promise<ArtifactManifest> {
	const rules = compileRules(options.rules ?? DEFAULT_ARTIFACT_RULES);
	const entries: ArtifactEntry[] = [];

	const walk = async (directory: string): Promise<void> => {
		const children = await readdir(join(project.root, directory), { withFileTypes: true });
		for (const child of children) {
			if (isSkipped(child.name) || child.isSymbolicLink()) continue;
			const path = directory === "" ? child.name : `${directory}/${child.name}`;
			if (child.isDirectory()) {
				const set = rules.find((candidate) => candidate.isSet && candidate.matches.test(path));
				if (!set) await walk(path);
				else {
					const entry = await setEntry(project.root, path, set.rule, options.stageOf?.(path));
					if (entry) entries.push(entry);
				}
			} else if (child.isFile()) {
				const match = rules.find((candidate) => !candidate.isSet && candidate.matches.test(path));
				if (match) entries.push(await fileEntry(project.root, path, path, match.rule, options.stageOf?.(path)));
			}
		}
	};
	await walk("");
	if (options.library) entries.push(...(await libraryDatasheets(options.library)));

	entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return { schema: 1, project: project.slug, generatedAt: new Date().toISOString(), entries };
}
