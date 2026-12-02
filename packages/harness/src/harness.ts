import { PROJECT_SLUG_PATTERN, projectPaths } from "@eisler/contracts";
import type { GatePackage, ProjectPaths, ProjectRecord, ProjectSummary, RunEvent, RunState, StageMetrics } from "@eisler/contracts";
import { initProject, initWorkspace, listProjects, readJson, readJsonl } from "@eisler/store";
import { listFeedback } from "./project-files.js";
import { ProjectRuntime, RUN_STATE_FILE } from "./project.js";
import { DEFAULT_STAGES } from "./stages.js";
import type { EislerHarness, HarnessOptions } from "./types.js";

const ACTIVE_RUN: readonly RunState["status"][] = ["running", "awaiting-gate", "awaiting-human"];

function slugify(name: string): string {
	const slug = name
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48)
		.replace(/-+$/, "");
	return slug === "" ? "project" : slug;
}

/**
 * Creates the design-run harness: one pi durable harness per project, opened on first use. Implements the
 * contract `RunController`; `close()` closes every opened project.
 */
export async function createHarness(options: HarnessOptions): Promise<EislerHarness> {
	const stages = options.stages ?? DEFAULT_STAGES;
	const opened = new Map<string, Promise<ProjectRuntime>>();
	const listeners = new Map<string, Set<(event: RunEvent) => void>>();
	let closed = false;

	const listenersOf = (slug: string): Set<(event: RunEvent) => void> => {
		let set = listeners.get(slug);
		if (set === undefined) {
			set = new Set();
			listeners.set(slug, set);
		}
		return set;
	};

	async function requireProject(slug: string): Promise<ProjectPaths> {
		const paths = projectPaths(options.workspace, slug);
		if ((await readJson<ProjectRecord>(paths.record)) === undefined) throw new Error(`Project "${slug}" does not exist in ${options.workspace.projects}`);
		return paths;
	}

	function open(slug: string): Promise<ProjectRuntime> {
		if (closed) return Promise.reject(new Error("The harness is closed"));
		let runtime = opened.get(slug);
		if (runtime === undefined) {
			runtime = requireProject(slug).then((paths) => ProjectRuntime.open(options, paths, listenersOf(slug)));
			opened.set(slug, runtime);
			runtime.catch(() => opened.delete(slug));
		}
		return runtime;
	}

	async function summary(slug: string): Promise<ProjectSummary | undefined> {
		const paths = projectPaths(options.workspace, slug);
		const record = await readJson<ProjectRecord>(paths.record);
		if (record === undefined) return undefined;
		const runtime = opened.get(slug);
		const state = runtime !== undefined ? (await runtime).state : await readJson<RunState>(`${paths.state}/${RUN_STATE_FILE}`).catch(() => undefined);
		return {
			...record,
			status: state?.status ?? "idle",
			...(state?.currentStage === undefined ? {} : { currentStage: state.currentStage }),
			updatedAt: state?.updatedAt ?? record.createdAt,
		};
	}

	/** Opens the projects whose last snapshot shows a run in progress, so a restarted process continues them unasked. */
	async function resumeRunning(): Promise<void> {
		for (const slug of await listProjects(options.workspace)) {
			const state = await readJson<RunState>(`${projectPaths(options.workspace, slug).state}/${RUN_STATE_FILE}`).catch(() => undefined);
			if (state?.status !== "running" || closed) continue;
			// One project that cannot be opened must not keep the others from resuming.
			await open(slug).catch((error: Error) => options.onReport?.({ kind: "resume-failed", message: `${slug}: ${error.message}` }));
		}
	}
	if (options.storage !== "memory") {
		resumeRunning().catch((error: Error) => options.onReport?.({ kind: "resume-failed", message: error.message }));
	}

	return {
		async listProjects() {
			const summaries: ProjectSummary[] = [];
			for (const slug of await listProjects(options.workspace)) {
				const item = await summary(slug);
				if (item !== undefined) summaries.push(item);
			}
			return summaries;
		},

		async createProject(input) {
			const slug = input.slug ?? slugify(input.name);
			if (!PROJECT_SLUG_PATTERN.test(slug)) throw new Error(`Invalid project slug "${slug}": use lower-case letters, digits and dashes`);
			await initWorkspace(options.workspace);
			await initProject(projectPaths(options.workspace, slug), { name: input.name, brief: input.brief });
			const created = await summary(slug);
			if (created === undefined) throw new Error(`Project "${slug}" was not created`);
			return created;
		},

		async getRun(project) {
			return (await open(project)).state;
		},

		async startRun(project, startOptions) {
			return (await open(project)).start(startOptions ?? {});
		},

		async stopRun(project) {
			return (await open(project)).stop();
		},

		async getGate(project) {
			const paths = await requireProject(project);
			const gatePackage = await readJson<GatePackage>(`${paths.gate}/package.json`);
			if (gatePackage === undefined) return undefined;
			// Open feedback is added on the way out; `gate/package.json` stays what the generator wrote. The round is the
			// run's, not the generator's: a package that numbered its own review rounds (round 2 at gate round 1) made every
			// decision the page sent bounce as "wrong-round" (2026-12-01).
			const round = (await open(project)).state.gate?.round;
			return { ...gatePackage, ...(round === undefined ? {} : { round }), feedback: (await listFeedback(paths)).filter((item) => item.status === "open") };
		},

		async decideGate(project, decision) {
			return (await open(project)).decideGate(decision);
		},

		async resolveEscalation(project, resolution) {
			return (await open(project)).resolveEscalation(resolution);
		},

		async submitFeedback(project, feedback) {
			return (await open(project)).submitFeedback(feedback);
		},

		async waiveLibraryItem(project, waiver) {
			return (await open(project)).waiveLibraryItem(waiver);
		},

		async setReviewDespiteChecks(project, change) {
			return (await open(project)).setReviewDespiteChecks(change);
		},

		async listStageMetrics(project) {
			return readJsonl<StageMetrics>((await requireProject(project)).metrics);
		},

		stageRequirements() {
			return stages;
		},

		async transcript(project, conversationId, transcriptOptions) {
			return (await open(project)).transcript(conversationId, transcriptOptions ?? {});
		},

		subscribe(project, listener) {
			const set = listenersOf(project);
			set.add(listener);
			// Opening is what makes events flow; a project that cannot be opened is reported, not thrown here.
			open(project).catch((error: Error) => options.onReport?.({ kind: "open-failed", message: `${project}: ${error.message}` }));
			return () => {
				set.delete(listener);
			};
		},

		async rolesChanged(changes) {
			const at = new Date((options.now ?? Date.now)()).toISOString();
			for (const slug of await listProjects(options.workspace)) {
				const runtime = opened.get(slug);
				// A project not open is opened only when its run is active: its conversations and decision log need the change.
				if (runtime === undefined) {
					const state = await readJson<RunState>(`${projectPaths(options.workspace, slug).state}/${RUN_STATE_FILE}`).catch(() => undefined);
					if (state === undefined || !ACTIVE_RUN.includes(state.status)) continue;
				}
				try {
					await (await open(slug)).followRoles(changes, at);
				} catch (error) {
					options.onReport?.({ kind: "roles-follow-failed", message: `${slug}: ${(error as Error).message}` });
				}
			}
		},

		async close() {
			closed = true;
			const runtimes = await Promise.allSettled(opened.values());
			opened.clear();
			for (const runtime of runtimes) if (runtime.status === "fulfilled") await runtime.value.close();
		},
	};
}
