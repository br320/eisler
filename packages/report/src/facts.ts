import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type {
	AnalysisSummary,
	Budgets,
	CheckResult,
	ConceptComponent,
	DecisionEntry,
	FeatureEntry,
	Feedback,
	FindingResponse,
	GateDecision,
	GatePackage,
	IntakeQuestion,
	ProjectBom,
	ProjectPaths,
	ProjectRecord,
	ReleaseManifest,
	Review,
	SpecAssumption,
	StageMetrics,
	StatusReport,
} from "@eisler/contracts";
import { readJson, readJsonl } from "@eisler/store";
import { REPORT_ASSETS } from "./types.js";
import type { ReportDeps } from "./types.js";

export interface StoredCheck {
	readonly result: CheckResult;
	/** Project-relative path of the result file. */
	readonly path: string;
}

export interface StageReviews {
	readonly stageKey: string;
	/** Project-relative directory `reviews/<stage>`. */
	readonly dir: string;
	readonly iterations: number;
	readonly reviews: readonly { readonly review: Review; readonly path: string }[];
	readonly responses: readonly FindingResponse[];
	readonly responsesPath?: string;
}

export interface ReleaseFacts {
	readonly revision: string;
	/** Project-relative `release/<revision>`. */
	readonly dir: string;
	readonly manifestPath: string;
	readonly manifest: ReleaseManifest;
}

/** Everything the skeleton reads, loaded once. Paths are project-relative (POSIX). */
export interface Facts {
	readonly project: ProjectPaths;
	readonly deps: ReportDeps;
	readonly record?: ProjectRecord;
	readonly brief?: string;
	readonly assumptions: readonly SpecAssumption[];
	readonly questions: readonly IntakeQuestion[];
	readonly features: readonly FeatureEntry[];
	readonly gatePackage?: GatePackage;
	readonly gateDecision?: GateDecision;
	readonly components: ReadonlyMap<string, readonly ConceptComponent[]>;
	readonly bom?: { readonly bom: ProjectBom; readonly path: string };
	readonly budgets?: Budgets;
	readonly analyses: readonly AnalysisSummary[];
	/** Newest stored result per check id. */
	readonly checks: ReadonlyMap<string, StoredCheck>;
	readonly decisions: readonly DecisionEntry[];
	readonly reviews: readonly StageReviews[];
	readonly release?: ReleaseFacts;
	/** Stage results: the newest line per stage key that is not a stopped attempt, in first-seen order. */
	readonly metrics: readonly StageMetrics[];
	/** Attempts the owner stopped (`outcome: "stopped"`), in file order. Their cost counts; they are not stage results. */
	readonly stoppedAttempts: readonly StageMetrics[];
	readonly feedback: readonly { readonly feedback: Feedback; readonly path: string }[];
	readonly status?: StatusReport;
	readonly statusError?: string;
	/** Images found under `report/assets/`, sorted. */
	readonly images: readonly string[];
	exists(projectRelative: string): boolean;
	text(projectRelative: string): Promise<string | undefined>;
}

export const FILES = {
	brief: "brief.md",
	spec: "spec/spec.md",
	assumptions: "spec/assumptions.json",
	questions: "spec/questions.json",
	features: "spec/features.json",
	gatePackage: "gate/package.json",
	gateDecision: "gate/decision.json",
	conceptBom: "concept/bom.json",
	budgets: "concept/budgets.json",
	blockDiagram: "concept/block-diagram.mmd",
	decisions: "decisions/log.jsonl",
	metrics: "metrics/stages.jsonl",
	libraryLock: "kicad/lib/lock.json",
	plan: "pcb/plan.md",
	placement: "pcb/placement.md",
} as const;

const IMAGE = /\.(png|svg|jpe?g|webp)$/i;
/**
 * The stage that writes the report. Its own check results and reviews are not facts about the design, and they
 * change while (and after) the report is written: reading them would make `report.valid` invalidate the slides it
 * has just accepted, and would freeze a superseded failure or "revise" verdict into the delivered report.
 */
export const REPORT_STAGE = "report";

export function toRelative(project: ProjectPaths, absolute: string): string {
	return relative(project.root, absolute).split(sep).join("/");
}

async function directories(path: string): Promise<string[]> {
	try {
		return (await readdir(path, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

async function files(path: string): Promise<string[]> {
	try {
		return (await readdir(path, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

async function readArray<T>(path: string): Promise<T[]> {
	const value = await readJson<unknown>(path);
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new Error(`${path} must hold a JSON array`);
	return value as T[];
}

async function latestChecks(project: ProjectPaths): Promise<Map<string, StoredCheck>> {
	const latest = new Map<string, StoredCheck>();
	for (const stage of (await directories(project.checks)).filter((name) => name !== REPORT_STAGE)) {
		for (const iteration of await directories(join(project.checks, stage))) {
			const dir = join(project.checks, stage, iteration);
			for (const name of (await files(dir)).filter((file) => file.endsWith(".json"))) {
				const result = await readJson<Partial<CheckResult>>(join(dir, name));
				// Raw KiCad reports are kept beside the results; only files shaped like a CheckResult count.
				if (result === undefined || typeof result.checkId !== "string" || typeof result.status !== "string" || result.counts === undefined) continue;
				if (result.stageKey === REPORT_STAGE) continue;
				const previous = latest.get(result.checkId);
				if (previous === undefined || String(result.startedAt) >= String(previous.result.startedAt)) {
					latest.set(result.checkId, { result: result as CheckResult, path: toRelative(project, join(dir, name)) });
				}
			}
		}
	}
	return latest;
}

async function stageReviews(project: ProjectPaths): Promise<StageReviews[]> {
	const stages: StageReviews[] = [];
	for (const stage of (await directories(project.reviews)).filter((name) => name !== REPORT_STAGE)) {
		const stageDir = join(project.reviews, stage);
		const reviews: { review: Review; path: string }[] = [];
		let responses: FindingResponse[] = [];
		let responsesPath: string | undefined;
		const iterations = await directories(stageDir);
		for (const iteration of iterations) {
			for (const critic of ["blind", "design-review"]) {
				const path = join(stageDir, iteration, `${critic}.json`);
				const review = await readJson<Review>(path);
				if (review !== undefined && review.stageKey !== REPORT_STAGE) reviews.push({ review, path: toRelative(project, path) });
			}
			const frozen = join(stageDir, iteration, "responses.json");
			if (existsSync(frozen)) {
				responses = await readArray<FindingResponse>(frozen);
				responsesPath = toRelative(project, frozen);
			}
		}
		const working = join(stageDir, "responses.json");
		if (existsSync(working)) {
			responses = await readArray<FindingResponse>(working);
			responsesPath = toRelative(project, working);
		}
		if (reviews.length === 0) continue;
		stages.push({ stageKey: reviews[0]?.review.stageKey ?? stage, dir: toRelative(project, stageDir), iterations: iterations.length, reviews, responses, ...(responsesPath === undefined ? {} : { responsesPath }) });
	}
	return stages;
}

async function latestRelease(project: ProjectPaths): Promise<ReleaseFacts | undefined> {
	let latest: ReleaseFacts | undefined;
	for (const revision of await directories(project.release)) {
		const path = join(project.release, revision, "manifest.json");
		const manifest = await readJson<ReleaseManifest>(path);
		if (manifest === undefined) continue;
		if (latest === undefined || manifest.createdAt >= latest.manifest.createdAt) {
			latest = { revision, dir: toRelative(project, join(project.release, revision)), manifestPath: toRelative(project, path), manifest };
		}
	}
	return latest;
}

export interface StageMetricLines {
	/** The newest line per stage key that is a stage result, in first-seen order. */
	readonly stages: StageMetrics[];
	/** Every attempt the owner stopped. Its cost and time were spent, so it counts in totals; it is no stage result. */
	readonly stopped: StageMetrics[];
}

/** Reads `metrics/stages.jsonl`. Shared with the value check so both see the same data. */
export async function readStageMetrics(project: ProjectPaths): Promise<StageMetricLines> {
	const byStage = new Map<string, StageMetrics>();
	const stopped: StageMetrics[] = [];
	for (const line of await readJsonl<StageMetrics>(project.metrics)) {
		if (line.outcome === "stopped") stopped.push(line);
		else byStage.set(line.stageKey, line);
	}
	return { stages: [...byStage.values()], stopped };
}

/** The lines a total over the whole run sums: every stage result plus every stopped attempt. */
export function countedMetrics(lines: StageMetricLines): StageMetrics[] {
	return [...lines.stages, ...lines.stopped];
}

const ACCEPTED_AS_IS = /accepted as is\s*$/i;

/**
 * The owner's decision that accepted a stage as it is after an escalation, if that is how the stage ended.
 * The harness keeps `outcome: "escalated"` on the metrics line and logs the resolution as a human decision with
 * key `escalation:<task>:<id>` and a title ending in "retry" or "accepted as is"; the newest one for the stage counts.
 * Returns `"unrecorded"` when the metrics line itself says `accepted` and the log holds no such decision.
 */
export function acceptedAfterEscalation(stageKey: string, metrics: readonly StageMetrics[], decisions: readonly DecisionEntry[]): DecisionEntry | "unrecorded" | undefined {
	const outcome = metrics.find((line) => line.stageKey === stageKey)?.outcome;
	const resolution = decisions.filter((entry) => entry.kind === "human" && entry.stageKey === stageKey && entry.key.startsWith("escalation:")).at(-1);
	const accepted = resolution !== undefined && ACCEPTED_AS_IS.test(resolution.title) ? resolution : undefined;
	if (outcome === "accepted") return accepted ?? "unrecorded";
	return outcome === "escalated" || outcome === undefined ? accepted : undefined;
}

export async function loadFacts(project: ProjectPaths, deps: ReportDeps): Promise<Facts> {
	const at = (path: string): string => join(project.root, path);
	const text = async (path: string): Promise<string | undefined> => {
		try {
			return await readFile(at(path), "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw error;
		}
	};
	const features = await readArray<FeatureEntry>(at(FILES.features));
	const components = new Map<string, readonly ConceptComponent[]>();
	for (const feature of features) components.set(feature.id, await readArray<ConceptComponent>(join(project.concept, feature.id, "components.json")));

	const release = await latestRelease(project);
	const releaseBom = release === undefined ? undefined : `${release.dir}/bom/bom.json`;
	const bomPath = releaseBom !== undefined && existsSync(at(releaseBom)) ? releaseBom : FILES.conceptBom;
	const bom = await readJson<ProjectBom>(at(bomPath));

	let status: StatusReport | undefined;
	let statusError: string | undefined;
	try {
		status = await deps.library.statusReport(project);
	} catch (error) {
		statusError = error instanceof Error ? error.message : String(error);
	}

	const feedback: { feedback: Feedback; path: string }[] = [];
	for (const name of (await files(project.feedback)).filter((file) => file.endsWith(".json"))) {
		const item = await readJson<Feedback>(join(project.feedback, name));
		if (item !== undefined) feedback.push({ feedback: item, path: toRelative(project, join(project.feedback, name)) });
	}

	const record = await readJson<ProjectRecord>(project.record);
	const brief = await text(FILES.brief);
	const gatePackage = await readJson<GatePackage>(at(FILES.gatePackage));
	const gateDecision = await readJson<GateDecision>(at(FILES.gateDecision));
	const budgets = await readJson<Budgets>(at(FILES.budgets));
	const metricLines = await readStageMetrics(project);
	const images = (await files(at(REPORT_ASSETS))).filter((name) => IMAGE.test(name)).map((name) => `${REPORT_ASSETS}/${name}`);

	return {
		project,
		deps,
		...(record === undefined ? {} : { record }),
		...(brief === undefined ? {} : { brief }),
		assumptions: await readArray<SpecAssumption>(at(FILES.assumptions)),
		questions: await readArray<IntakeQuestion>(at(FILES.questions)),
		features,
		...(gatePackage === undefined ? {} : { gatePackage }),
		...(gateDecision === undefined ? {} : { gateDecision }),
		components,
		...(bom === undefined ? {} : { bom: { bom, path: bomPath } }),
		...(budgets === undefined ? {} : { budgets }),
		analyses: [...(await deps.analyses.list(project))].sort((a, b) => a.definition.id.localeCompare(b.definition.id)),
		checks: await latestChecks(project),
		decisions: await readJsonl<DecisionEntry>(project.decisionLog),
		reviews: await stageReviews(project),
		...(release === undefined ? {} : { release }),
		metrics: metricLines.stages,
		stoppedAttempts: metricLines.stopped,
		feedback,
		...(status === undefined ? {} : { status }),
		...(statusError === undefined ? {} : { statusError }),
		images,
		exists: (path) => existsSync(at(path)),
		text,
	};
}
