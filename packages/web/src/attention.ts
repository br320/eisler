import type { CheckResult, ChecksResponse, CriticKind, Finding, FindingResponse, Review, ReviewsResponse, RunState, StageState } from "@eisler/contracts";
import { BLOCKING_SEVERITIES } from "@eisler/contracts";
import { readStored, writeStored } from "./ui.js";

/*
 * What the owner has to look at, derived from what the server already serves (run state, the latest checks, the
 * reviews). Shared by the review queue (home), the stage index of "Checks and reviews" and the command palette.
 */

/** Stage statuses after which a stage's findings are settled: nothing of it is open any more. */
const SETTLED: ReadonlySet<string> = new Set(["passed", "accepted", "skipped"]);

export interface OpenFinding {
	readonly stageKey: string;
	readonly critic: CriticKind;
	readonly iteration: number;
	readonly finding: Finding;
	/** The generator's latest answer to it, if any. */
	readonly answer?: FindingResponse;
}

export interface StageSummary {
	readonly stage: StageState;
	/** Latest check results of the stage that do not pass. */
	readonly failingChecks: readonly { readonly iteration: number; readonly result: CheckResult }[];
	/** Blocking findings of each critic's latest review, while the stage is not settled. */
	readonly openFindings: readonly OpenFinding[];
	/** Rounds with stored checks or reviews, newest first. */
	readonly rounds: readonly number[];
	/** The stage is not moving: its latest round did not improve and the harness took or will take a stall action. */
	readonly stalled: boolean;
}

/** Latest review per critic for a stage key. */
function latestReviews(reviews: readonly Review[], stageKey: string): Review[] {
	const latest = new Map<CriticKind, Review>();
	for (const review of reviews) {
		if (review.stageKey !== stageKey) continue;
		const known = latest.get(review.critic);
		if (!known || review.iteration > known.iteration) latest.set(review.critic, review);
	}
	return [...latest.values()];
}

function answerTo(responses: ReviewsResponse["responses"], stageKey: string, critic: CriticKind, iteration: number, findingId: string): FindingResponse | undefined {
	let answer: FindingResponse | undefined;
	for (const file of [...responses].filter((entry) => entry.stageKey === stageKey).sort((a, b) => a.iteration - b.iteration)) {
		for (const response of file.responses) if (response.critic === critic && response.iteration === iteration && response.findingId === findingId) answer = response;
	}
	return answer;
}

const STALL_CLASSES: ReadonlySet<string> = new Set(["frozen", "churning", "gave-up", "regressed", "slow"]);

export function isStalled(stage: StageState): boolean {
	const progress = stage.progress;
	if (!progress || SETTLED.has(stage.status)) return false;
	return STALL_CLASSES.has(progress.class) && (progress.flatRounds >= 2 || progress.action !== "continue");
}

/**
 * One summary per stage, in run order. `checks` is the latest-iteration answer of `GET …/checks`; `all` (every
 * iteration) adds the rounds that only have checks.
 */
export function stageSummaries(run: RunState, checks: ChecksResponse, reviews: ReviewsResponse, all?: ChecksResponse): StageSummary[] {
	return run.stages.map((stage) => {
		const settled = SETTLED.has(stage.status);
		const failingChecks = settled ? [] : checks.results.filter((entry) => entry.stageKey === stage.key && entry.result.status !== "pass").map(({ iteration, result }) => ({ iteration, result }));
		const openFindings: OpenFinding[] = settled
			? []
			: latestReviews(reviews.reviews, stage.key).flatMap((review) =>
					review.findings
						.filter((finding) => BLOCKING_SEVERITIES.includes(finding.severity))
						.map((finding) => {
							const answer = answerTo(reviews.responses, stage.key, review.critic, review.iteration, finding.id);
							return { stageKey: stage.key, critic: review.critic, iteration: review.iteration, finding, ...(answer ? { answer } : {}) };
						}),
				);
		const rounds = new Set<number>();
		for (const entry of (all ?? checks).results) if (entry.stageKey === stage.key) rounds.add(entry.iteration);
		for (const review of reviews.reviews) if (review.stageKey === stage.key) rounds.add(review.iteration);
		return { stage, failingChecks, openFindings, rounds: [...rounds].sort((a, b) => b - a), stalled: isStalled(stage) };
	});
}

/** The stage the checks screen opens at: the first that needs attention, else the current stage, else the first. */
export function attentionStage(summaries: readonly StageSummary[], current: string | undefined): string | undefined {
	const withData = summaries.filter((summary) => summary.rounds.length > 0);
	const needs = withData.find((summary) => summary.failingChecks.length > 0 || summary.openFindings.length > 0);
	return needs?.stage.key ?? withData.find((summary) => summary.stage.key === current)?.stage.key ?? withData.at(-1)?.stage.key ?? summaries[0]?.stage.key;
}

/* ---------- "Since you last looked" ---------- */

const SEEN_KEY = (slug: string): string => `eisler.seen.${slug}`;

/** When the owner last marked this project's review queue as seen; undefined on a first visit. */
export function lastSeen(slug: string): string | undefined {
	return readStored(SEEN_KEY(slug));
}

export function markSeen(slug: string, at: string = new Date().toISOString()): void {
	writeStored(SEEN_KEY(slug), at);
}

/** True when `at` is after `since` (ISO times compare as strings only when both are UTC `Z` times; parse to be safe). */
export function isAfter(at: string | undefined, since: string): boolean {
	if (at === undefined) return false;
	const time = Date.parse(at);
	return Number.isFinite(time) && time > Date.parse(since);
}
