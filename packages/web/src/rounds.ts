import { BLOCKING_SEVERITIES } from "@eisler/contracts";
import type { AnalysisSummary, CheckResult, CriticKind, FeatureEntry, FindingResponse, MetricsResponse, Review, ReviewsResponse, ReviewVerdict, StageRequirement, StageState } from "@eisler/contracts";

/**
 * Per-stage figures for the overview and the stage pages, folded from what the server returns (run state, checks of
 * every round, reviews, metrics, analyses). Pure functions: no fetching, no React.
 */

/** One gate round of one stage: how many checks failed and what the critics said. */
export interface RoundSummary {
	readonly iteration: number;
	readonly checks: readonly CheckResult[];
	readonly failingChecks: readonly CheckResult[];
	readonly reviews: readonly Review[];
	/** Blocker and major findings over both critics. */
	readonly blocking: number;
	readonly findings: number;
	readonly verdicts: Partial<Record<CriticKind, ReviewVerdict>>;
}

type CheckRow = { readonly stageKey: string; readonly iteration: number; readonly result: CheckResult };

/** Rounds per stage key, oldest first. */
export function roundsByStage(checks: readonly CheckRow[], reviews: readonly Review[]): Map<string, RoundSummary[]> {
	const raw = new Map<string, Map<number, { checks: CheckResult[]; reviews: Review[] }>>();
	const slot = (stageKey: string, iteration: number): { checks: CheckResult[]; reviews: Review[] } => {
		const rounds = raw.get(stageKey) ?? new Map<number, { checks: CheckResult[]; reviews: Review[] }>();
		raw.set(stageKey, rounds);
		const round = rounds.get(iteration) ?? { checks: [], reviews: [] };
		rounds.set(iteration, round);
		return round;
	};
	for (const row of checks) slot(row.stageKey, row.iteration).checks.push(row.result);
	for (const review of reviews) slot(review.stageKey, review.iteration).reviews.push(review);
	const result = new Map<string, RoundSummary[]>();
	for (const [stageKey, rounds] of raw) {
		result.set(
			stageKey,
			[...rounds.entries()].sort(([a], [b]) => a - b).map(([iteration, round]) => summarise(iteration, round.checks, round.reviews)),
		);
	}
	return result;
}

function summarise(iteration: number, checks: readonly CheckResult[], reviews: readonly Review[]): RoundSummary {
	const blocking = reviews.reduce((sum, review) => sum + review.findings.filter((finding) => BLOCKING_SEVERITIES.includes(finding.severity)).length, 0);
	const verdicts: Partial<Record<CriticKind, ReviewVerdict>> = {};
	for (const review of reviews) verdicts[review.critic] = review.verdict;
	return {
		iteration,
		checks,
		failingChecks: checks.filter((check) => check.status !== "pass"),
		reviews,
		blocking,
		findings: reviews.reduce((sum, review) => sum + review.findings.length, 0),
		verdicts,
	};
}

/** Model cost per stage key over every attempt. */
export function costByStage(metrics: MetricsResponse | undefined): Map<string, number> {
	const cost = new Map<string, number>();
	for (const stage of metrics?.stages ?? []) cost.set(stage.stageKey, (cost.get(stage.stageKey) ?? 0) + stage.costUsd);
	return cost;
}

/** Analyses grouped by the stage that defined them; analyses without a stage are under "". */
export function analysesByStage(analyses: readonly AnalysisSummary[]): Map<string, AnalysisSummary[]> {
	const byStage = new Map<string, AnalysisSummary[]>();
	for (const summary of analyses) {
		const key = summary.definition.stageKey ?? "";
		byStage.set(key, [...(byStage.get(key) ?? []), summary]);
	}
	return byStage;
}

/** True when the analysis is not a clean, current pass (failed, could not run, stale, not run, load error). */
export function analysisNeedsLook(summary: AnalysisSummary): boolean {
	if (summary.loadError || !summary.latest || summary.stale) return true;
	return summary.latest.status !== "ok" || summary.latest.assertions.some((assertion) => !assertion.pass);
}

/** Checks failing and blocking findings open now, from the stage state (the latest round). */
export function openNow(stage: StageState): { failingChecks: number; blocking: number } {
	return {
		failingChecks: stage.checks.filter((check) => check.status === "fail" || check.status === "error").length,
		blocking: stage.reviews.reduce((sum, review) => sum + (review.verdict === "pending" ? 0 : review.blocking), 0),
	};
}

/** "Concept · Power input and protection" for `concept:power-input`; the stage title alone otherwise. */
export function stageName(stage: Pick<StageState, "title" | "item">, features: readonly FeatureEntry[] = []): { title: string; item?: string } {
	if (stage.item === undefined) return { title: stage.title };
	// The run titles a per-feature stage "Concept: <item>"; the feature's own title says the rest.
	const title = stage.title.endsWith(`: ${stage.item}`) ? stage.title.slice(0, -stage.item.length - 2) : stage.title;
	return { title, item: features.find((feature) => feature.id === stage.item)?.title ?? stage.item };
}

/** `concept/{item}/proposal.md` → a regular expression over project paths. `*` matches inside one segment. */
function patternRegex(pattern: string, slug: string, item: string | undefined): RegExp {
	const filled = pattern.replaceAll("{slug}", slug).replaceAll("{item}", item ?? "*");
	const source = filled
		.split("*")
		.map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
		.join("[^/]*");
	return new RegExp(`^${source}$`);
}

/**
 * Whether a project path belongs to a stage: it matches one of the stage's required artifact patterns, or lies in
 * the feature's own directory (`concept/<item>/`). Check and review files are shown on their own tabs, not here.
 */
export function belongsToStage(path: string, requirement: StageRequirement | undefined, slug: string, item: string | undefined): boolean {
	if (path.startsWith("checks/") || path.startsWith("reviews/")) return false;
	if (item !== undefined && path.startsWith(`${requirement?.stage ?? "concept"}/${item}/`)) return true;
	return (requirement?.artifacts ?? []).some((artifact) => patternRegex(artifact.pattern, slug, item).test(path));
}

/**
 * Which round each critic conversation of a stage belongs to. Critics are started once per review round, in
 * order, so the n-th conversation of a critic role is round n's — unless the stage was reopened or retried, in which
 * case the number is a best guess and the caller says so.
 */
export function conversationRounds(conversations: StageState["conversations"], reviewRounds: readonly number[]): Map<number, number | undefined> {
	const seen = new Map<string, number>();
	const rounds = new Map<number, number | undefined>();
	for (const conversation of conversations) {
		if (conversation.role === "generator") {
			rounds.set(conversation.conversationId, undefined);
			continue;
		}
		const index = seen.get(conversation.role) ?? 0;
		seen.set(conversation.role, index + 1);
		rounds.set(conversation.conversationId, reviewRounds[index]);
	}
	return rounds;
}

/** The generator's latest answer to each finding of one review (a later responses file replaces an earlier one). */
export function responsesTo(review: Review, all: ReviewsResponse["responses"]): FindingResponse[] {
	const latest = new Map<string, FindingResponse>();
	for (const file of [...all].filter((entry) => entry.stageKey === review.stageKey).sort((a, b) => a.iteration - b.iteration)) {
		for (const response of file.responses) {
			if (response.critic === review.critic && response.iteration === review.iteration) latest.set(response.findingId, response);
		}
	}
	return [...latest.values()];
}
