import { mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PROJECT_SLUG_PATTERN, libraryPaths } from "@eisler/contracts";
import type { LibraryChange, LibraryPaths, ProjectPaths, ProjectRecord, WorkspacePaths } from "@eisler/contracts";
import { TEMP_FILE_GITIGNORE, appendJsonl, isMissing, readJson, readJsonl, writeFileAtomic, writeJson } from "./files.js";
import { openVersionStore } from "./git.js";

export const LIBRARY_GITIGNORE: readonly string[] = ["db/", ".cache/", TEMP_FILE_GITIGNORE];
export const PROJECT_GITIGNORE: readonly string[] = [".eisler/", "*.kicad_prl", "*-backups/", "fp-info-cache", "~*.lck", TEMP_FILE_GITIGNORE];

async function makeDirectories(directories: readonly string[]): Promise<void> {
	for (const directory of directories) await mkdir(directory, { recursive: true });
}

/** The changelog line that belongs to the first library commit; skipped when a line is already there. */
async function recordLibraryCreation(library: LibraryPaths): Promise<void> {
	if ((await readJsonl<LibraryChange>(library.changeLog)).length > 0) return;
	const created: LibraryChange = {
		at: new Date().toISOString(),
		commit: null,
		action: "create",
		subject: "library",
		summary: "library created",
		by: { role: "harness" },
	};
	await appendJsonl(library.changeLog, created);
}

/**
 * Creates the workspace directories and the library repository (`db/` and `.cache/` ignored). The first library
 * commit holds the first `changelog.jsonl` line. Idempotent.
 */
export async function initWorkspace(paths: WorkspacePaths): Promise<void> {
	const library = libraryPaths(paths);
	await makeDirectories([
		paths.root,
		paths.projects,
		library.parts,
		library.symbols,
		library.footprints,
		library.models,
		library.datasheets,
		library.evidence,
		library.verification,
		library.status,
		dirname(library.usageLog),
	]);
	const store = openVersionStore(library.root, { gitignore: LIBRARY_GITIGNORE });
	await store.init();
	if ((await store.head()) !== null) return;
	await recordLibraryCreation(library);
	await store.commit({ message: "library: create", author: { role: "harness" } });
}

async function readText(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if (isMissing(error)) return undefined;
		throw error;
	}
}

/**
 * Creates the project skeleton (PLAN §4), `project.json`, `brief.md` (verbatim), the `.gitignore` and the first
 * commit. Calling it again with the same record changes nothing; a different name or brief for an existing
 * project throws instead of overwriting the owner's words.
 */
export async function initProject(paths: ProjectPaths, record: { name: string; brief: string }): Promise<void> {
	await makeDirectories([
		paths.spec,
		paths.concept,
		paths.gate,
		paths.kicadLib,
		join(paths.root, "pcb"),
		paths.analysis,
		paths.checks,
		paths.reviews,
		dirname(paths.decisionLog),
		paths.feedback,
		dirname(paths.metrics),
		paths.release,
		paths.report,
		paths.sources,
		paths.viewCache,
		paths.renders,
	]);

	const existingRecord = await readJson<ProjectRecord>(paths.record);
	if (existingRecord && existingRecord.name !== record.name) {
		throw new Error(`Project "${paths.slug}" already exists with name "${existingRecord.name}" (asked for "${record.name}")`);
	}
	const existingBrief = await readText(paths.brief);
	if (existingBrief !== undefined && existingBrief !== record.brief) {
		throw new Error(`Project "${paths.slug}" already has a different brief at ${paths.brief}; it is not overwritten`);
	}
	if (!existingRecord) {
		const created: ProjectRecord = { schema: 1, slug: paths.slug, name: record.name, createdAt: new Date().toISOString() };
		await writeJson(paths.record, created);
	}
	if (existingBrief === undefined) await writeFileAtomic(paths.brief, record.brief);

	const store = openVersionStore(paths.root, { gitignore: PROJECT_GITIGNORE });
	await store.init();
	if ((await store.head()) === null) await store.commit({ message: `project: create ${paths.slug}`, author: { role: "harness" } });
}

/** Slugs of the projects in the workspace (directories holding a `project.json`), sorted. */
export async function listProjects(workspace: WorkspacePaths): Promise<string[]> {
	let entries;
	try {
		entries = await readdir(workspace.projects, { withFileTypes: true });
	} catch (error) {
		if (isMissing(error)) return [];
		throw error;
	}
	const slugs: string[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory() || !PROJECT_SLUG_PATTERN.test(entry.name)) continue;
		if ((await readText(join(workspace.projects, entry.name, "project.json"))) !== undefined) slugs.push(entry.name);
	}
	return slugs.sort();
}
