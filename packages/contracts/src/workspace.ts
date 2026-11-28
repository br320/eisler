/**
 * On-disk layout. All paths are POSIX-style. Functions here only build strings; they never touch the filesystem,
 * so the browser can use them too. Everything else in Eisler takes these objects instead of concatenating paths.
 */

const join = (...parts: string[]): string => parts.join("/").replace(/\/{2,}/g, "/");

/** Project slug: lower-case letters, digits and dashes; also the KiCad project base name. */
export const PROJECT_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface WorkspacePaths {
	readonly root: string;
	/** The library git repository. */
	readonly library: string;
	/** Parent of every project git repository. */
	readonly projects: string;
	/** `eisler.config.json`: role → model, fab profile, limits. */
	readonly config: string;
}

export interface LibraryPaths {
	readonly root: string;
	/** `parts/<class>/<IPN>.json` part records. */
	readonly parts: string;
	/** `symbols/<Name>.kicad_sym`, one symbol per file. */
	readonly symbols: string;
	/** `footprints/eisler.pretty/<Name>.kicad_mod`. */
	readonly footprints: string;
	/** `models/<Name>.step`. */
	readonly models: string;
	/** `datasheets/<manufacturer>/<mpn>.pdf` with a `.meta.json` beside each. */
	readonly datasheets: string;
	/** `evidence/<id>.json` + stored response bodies: what was fetched from the web, when, with its hash. */
	readonly evidence: string;
	/** `verification/<kind>/<name>/<nnnn>.json` verification and attestation records. */
	readonly verification: string;
	/** `status/<kind>/<name>.json` current release status of each item. */
	readonly status: string;
	/** `usage/usage.jsonl`, append-only part usage history. */
	readonly usageLog: string;
	/** `changelog.jsonl`, one structured line per library change (mirrors the git log). */
	readonly changeLog: string;
	/** Generated SQLite parts database (git-ignored). */
	readonly database: string;
}

export interface ProjectPaths {
	readonly root: string;
	readonly slug: string;
	/** `project.json` — {@link import("./run.js").ProjectRecord}. */
	readonly record: string;
	/** `brief.md` — the owner's brief, verbatim. */
	readonly brief: string;
	/** `spec/` — derived spec, assumptions, questions, feature list. */
	readonly spec: string;
	/** `concept/` — per-feature proposals, block diagrams, BOM, budgets. */
	readonly concept: string;
	/** `gate/` — gate package and the owner's decision. */
	readonly gate: string;
	/** `kicad/` — the KiCad project (`<slug>.kicad_pro|sch|pcb`, lib tables, `lib/` snapshot). */
	readonly kicad: string;
	readonly kicadProject: string;
	readonly kicadSchematic: string;
	readonly kicadBoard: string;
	/** `kicad/lib/` — project-local snapshot of the library items this design uses. */
	readonly kicadLib: string;
	/** `kicad/lib/lock.json` — {@link import("./parts.js").LibraryLock}. */
	readonly kicadLibLock: string;
	/** `analysis/<id>/` — calculations, simulations, thermal estimates and their runs. */
	readonly analysis: string;
	/** `checks/<stageKey>/<iteration>/<checkId>.json`. */
	readonly checks: string;
	/** `reviews/<stageKey>/<iteration>/{package.md,blind.json,design-review.json}`. */
	readonly reviews: string;
	/** `decisions/log.jsonl`. */
	readonly decisionLog: string;
	/** `feedback/<id>.json`. */
	readonly feedback: string;
	/** `metrics/stages.jsonl`. */
	readonly metrics: string;
	/** `release/<revision>/` — manufacturing outputs. */
	readonly release: string;
	/** `report/` — `report.json`, `index.html`, assets. */
	readonly report: string;
	/** `sources/` — downloaded reference material that is not a library datasheet. */
	readonly sources: string;
	/** `artifacts.json` — {@link import("./artifacts.js").ArtifactManifest}. */
	readonly manifest: string;
	/** `.eisler/` — run state (pi durable SQLite), caches, derived views. Git-ignored. */
	readonly state: string;
	readonly runDatabase: string;
	/** `.eisler/views/` — derived renders served to the UI. */
	readonly viewCache: string;
	/** `.eisler/renders/` — images agents render to look at their work. */
	readonly renders: string;
}

export function workspacePaths(root: string): WorkspacePaths {
	return { root, library: join(root, "library"), projects: join(root, "projects"), config: join(root, "eisler.config.json") };
}

export function libraryPaths(workspace: WorkspacePaths): LibraryPaths {
	const root = workspace.library;
	return {
		root,
		parts: join(root, "parts"),
		symbols: join(root, "symbols"),
		footprints: join(root, "footprints", "eisler.pretty"),
		models: join(root, "models"),
		datasheets: join(root, "datasheets"),
		evidence: join(root, "evidence"),
		verification: join(root, "verification"),
		status: join(root, "status"),
		usageLog: join(root, "usage", "usage.jsonl"),
		changeLog: join(root, "changelog.jsonl"),
		database: join(root, "db", "parts.sqlite"),
	};
}

export function projectPaths(workspace: WorkspacePaths, slug: string): ProjectPaths {
	if (!PROJECT_SLUG_PATTERN.test(slug)) throw new Error(`Invalid project slug "${slug}"`);
	const root = join(workspace.projects, slug);
	const kicad = join(root, "kicad");
	const state = join(root, ".eisler");
	return {
		root,
		slug,
		record: join(root, "project.json"),
		brief: join(root, "brief.md"),
		spec: join(root, "spec"),
		concept: join(root, "concept"),
		gate: join(root, "gate"),
		kicad,
		kicadProject: join(kicad, `${slug}.kicad_pro`),
		kicadSchematic: join(kicad, `${slug}.kicad_sch`),
		kicadBoard: join(kicad, `${slug}.kicad_pcb`),
		kicadLib: join(kicad, "lib"),
		kicadLibLock: join(kicad, "lib", "lock.json"),
		analysis: join(root, "analysis"),
		checks: join(root, "checks"),
		reviews: join(root, "reviews"),
		decisionLog: join(root, "decisions", "log.jsonl"),
		feedback: join(root, "feedback"),
		metrics: join(root, "metrics", "stages.jsonl"),
		release: join(root, "release"),
		report: join(root, "report"),
		sources: join(root, "sources"),
		manifest: join(root, "artifacts.json"),
		state,
		runDatabase: join(state, "run.sqlite"),
		viewCache: join(state, "views"),
		renders: join(state, "renders"),
	};
}

/** `<base>/<stageKey>/<iteration>` with the iteration zero-padded so directories sort. */
export function iterationDir(base: string, stageKey: string, iteration: number): string {
	return join(base, stageKey.replace(/[^a-z0-9._-]+/gi, "_"), String(iteration).padStart(2, "0"));
}

/**
 * A point in a project's history. `commit` is the project repository HEAD when the record was made (null before
 * the first commit); `inputsHash` is the SHA-256 over the files the result actually depends on, so a result goes
 * stale only when those change.
 */
export interface DesignRevision {
	readonly commit: string | null;
	readonly dirty: boolean;
	readonly inputsHash: string;
}
