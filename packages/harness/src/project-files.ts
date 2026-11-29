import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { dirname } from "node:path";
import { isBlocking } from "@eisler/contracts";
import type {
	AgentIdentity,
	CheckResult,
	CriticKind,
	DecisionEntry,
	DecisionKind,
	Feedback,
	Finding,
	FindingResponse,
	GateDecision,
	ProjectPaths,
	Review,
} from "@eisler/contracts";
import { appendJsonl, readJson, readJsonl, writeJson } from "@eisler/store";
import { iterationName, stageDirName } from "./stages.js";

/** Serialises load-modify-save sequences on one key within this process. */
export class KeyedQueue {
	readonly #tails = new Map<string, Promise<unknown>>();

	run<T>(key: string, work: () => Promise<T>): Promise<T> {
		const next = (this.#tails.get(key) ?? Promise.resolve()).then(work, work);
		this.#tails.set(key, next.catch(() => undefined));
		return next;
	}
}

const queue = new KeyedQueue();

export async function readText(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "EISDIR") return undefined;
		throw error;
	}
}

export async function copyIfPresent(from: string, to: string): Promise<boolean> {
	try {
		await mkdir(dirname(to), { recursive: true });
		await copyFile(from, to);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

// ---- reviews and checks --------------------------------------------------------------------------------------

export function reviewsDir(project: ProjectPaths, stageKey: string): string {
	return `${project.reviews}/${stageDirName(stageKey)}`;
}

export function reviewsRel(stageKey: string, ...rest: string[]): string {
	return ["reviews", stageDirName(stageKey), ...rest].join("/");
}

export function checksRel(stageKey: string, iteration: number, ...rest: string[]): string {
	return ["checks", stageDirName(stageKey), iterationName(iteration), ...rest].join("/");
}

export function reviewPath(project: ProjectPaths, stageKey: string, iteration: number, critic: CriticKind): string {
	return `${reviewsDir(project, stageKey)}/${iterationName(iteration)}/${critic}.json`;
}

const CRITICS: readonly CriticKind[] = ["blind", "design-review"];
const SEVERITIES = ["blocker", "major", "minor", "note"];

/** Returns the review when the file exists and has the shape `submit_review` writes; undefined otherwise. */
export async function readReview(project: ProjectPaths, stageKey: string, iteration: number, critic: CriticKind): Promise<Review | undefined> {
	let review: Review | undefined;
	try {
		review = await readJson<Review>(reviewPath(project, stageKey, iteration, critic));
	} catch {
		return undefined;
	}
	if (review === undefined || typeof review !== "object") return undefined;
	const valid =
		review.critic === critic &&
		review.iteration === iteration &&
		(review.verdict === "accept" || review.verdict === "revise") &&
		Array.isArray(review.findings) &&
		review.findings.every((f) => typeof f?.id === "string" && SEVERITIES.includes(f.severity));
	return valid ? review : undefined;
}

/** Iteration numbers that have a directory under `reviews/<stageKey>/`, ascending. */
export async function reviewIterations(project: ProjectPaths, stageKey: string): Promise<number[]> {
	let names: string[];
	try {
		names = await readdir(reviewsDir(project, stageKey));
	} catch {
		return [];
	}
	return names
		.filter((name) => /^\d+$/.test(name))
		.map(Number)
		.sort((a, b) => a - b);
}

export interface RaisedFinding {
	readonly critic: CriticKind;
	readonly iteration: number;
	readonly finding: Finding;
}

/** Blocking findings of the newest reviewed iteration before `beforeIteration`. */
export async function previousBlockingFindings(project: ProjectPaths, stageKey: string, beforeIteration: number): Promise<RaisedFinding[]> {
	const iterations = (await reviewIterations(project, stageKey)).filter((n) => n < beforeIteration).reverse();
	for (const iteration of iterations) {
		const raised: RaisedFinding[] = [];
		let reviewed = false;
		for (const critic of CRITICS) {
			const review = await readReview(project, stageKey, iteration, critic);
			if (review === undefined) continue;
			reviewed = true;
			for (const finding of review.findings) if (isBlocking(finding)) raised.push({ critic, iteration, finding });
		}
		if (reviewed) return raised;
	}
	return [];
}

/** Every blocking finding one critic raised in iterations before `beforeIteration`, oldest first. */
export async function ownBlockingFindings(project: ProjectPaths, stageKey: string, critic: CriticKind, beforeIteration: number): Promise<RaisedFinding[]> {
	const raised: RaisedFinding[] = [];
	for (const iteration of (await reviewIterations(project, stageKey)).filter((n) => n < beforeIteration)) {
		const review = await readReview(project, stageKey, iteration, critic);
		for (const finding of review?.findings ?? []) if (isBlocking(finding)) raised.push({ critic, iteration, finding });
	}
	return raised;
}

export async function readResponses(path: string): Promise<FindingResponse[] | undefined> {
	try {
		const value = await readJson<FindingResponse[]>(path);
		return Array.isArray(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

export function responseTo(responses: readonly FindingResponse[], raised: RaisedFinding): FindingResponse | undefined {
	return responses.find((r) => r.critic === raised.critic && r.iteration === raised.iteration && r.findingId === raised.finding.id);
}

export async function writeCheckResult(project: ProjectPaths, result: CheckResult): Promise<string> {
	const rel = checksRel(result.stageKey ?? "unknown", result.iteration ?? 0, `${result.checkId}.json`);
	await writeJson(`${project.root}/${rel}`, result);
	return rel;
}

// ---- decision log --------------------------------------------------------------------------------------------

export async function readDecisions(project: ProjectPaths): Promise<DecisionEntry[]> {
	return readJsonl<DecisionEntry>(project.decisionLog);
}

export interface NewDecision {
	readonly key: string;
	readonly kind: DecisionKind;
	readonly stageKey: string;
	readonly title: string;
	readonly decision: string;
	readonly rationale: string;
	readonly alternatives?: DecisionEntry["alternatives"];
	readonly evidence?: DecisionEntry["evidence"];
	readonly supersedes?: string;
	readonly waives?: DecisionEntry["waives"];
	readonly author: AgentIdentity;
}

/**
 * Appends a decision with the next `D-nnnn` id. The same `key` twice returns the first entry (`created: false`).
 * Safe because the harness is the only writer and appends are serialised per project.
 */
export function logDecision(project: ProjectPaths, decision: NewDecision, at: string): Promise<{ entry: DecisionEntry; created: boolean }> {
	return queue.run(`decisions:${project.root}`, async () => {
		const entries = await readDecisions(project);
		const existing = entries.find((entry) => entry.key === decision.key);
		if (existing !== undefined) return { entry: existing, created: false };
		const last = entries.at(-1);
		const lastNumber = last === undefined ? 0 : Number(/^D-(\d+)$/.exec(last.id)?.[1] ?? entries.length);
		const entry: DecisionEntry = { id: `D-${String(lastNumber + 1).padStart(4, "0")}`, ...decision, createdAt: at };
		await appendJsonl(project.decisionLog, entry);
		return { entry, created: true };
	});
}

// ---- feedback ------------------------------------------------------------------------------------------------

export function feedbackPath(project: ProjectPaths, id: string): string {
	return `${project.feedback}/${id}.json`;
}

export async function listFeedback(project: ProjectPaths): Promise<Feedback[]> {
	let names: string[];
	try {
		names = await readdir(project.feedback);
	} catch {
		return [];
	}
	const items: Feedback[] = [];
	for (const name of names.filter((n) => /^F-\d+\.json$/.test(n)).sort()) {
		const item = await readJson<Feedback>(`${project.feedback}/${name}`);
		if (item !== undefined) items.push(item);
	}
	return items;
}

/** Allocates the next `F-nnnn` id and writes the item; serialised per project so ids never collide. */
export function createFeedback(project: ProjectPaths, build: (id: string) => Feedback): Promise<Feedback> {
	return queue.run(`feedback:${project.root}`, async () => {
		const numbers = (await listFeedback(project)).map((item) => Number(item.id.slice(2)));
		const id = `F-${String(Math.max(0, ...numbers) + 1).padStart(4, "0")}`;
		const item = build(id);
		await writeJson(feedbackPath(project, id), item);
		return item;
	});
}

/** Load-modify-save of one feedback item. Returns the stored item, or undefined when the id does not exist. */
export function updateFeedback(project: ProjectPaths, id: string, change: (item: Feedback) => Feedback): Promise<Feedback | undefined> {
	return queue.run(`feedback:${project.root}`, async () => {
		const item = await readJson<Feedback>(feedbackPath(project, id));
		if (item === undefined) return undefined;
		const next = change(item);
		if (JSON.stringify(next) !== JSON.stringify(item)) await writeJson(feedbackPath(project, id), next);
		return next;
	});
}

export function describeFeedback(item: Feedback): string {
	const anchor = item.target.anchor === undefined || item.target.anchor.kind === "artifact" ? "" : ` at ${JSON.stringify(item.target.anchor)}`;
	const owner = item.routedTo === undefined ? "" : ` (artifact owned by stage "${item.routedTo}")`;
	return `${item.id} on ${item.target.path}${anchor}${owner}: ${item.text}`;
}

// ---- gate ----------------------------------------------------------------------------------------------------

export async function readGateDecision(project: ProjectPaths): Promise<GateDecision | undefined> {
	try {
		return await readJson<GateDecision>(`${project.gate}/decision.json`);
	} catch {
		return undefined;
	}
}
