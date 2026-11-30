import { Fragment, useMemo, type ReactNode } from "react";
import type { ArtifactRef, CheckResult, CriticKind, FindingResponse, Review, ReviewsResponse } from "@eisler/contracts";
import { BLOCKING_SEVERITIES } from "@eisler/contracts";
import { CheckResultView, ReviewView } from "@eisler/viewers";
import { api } from "../api.js";
import { artifactLink } from "../links.js";
import { navigate } from "../router.js";
import { useProjectLive } from "../store.js";
import { InPersonChecks, usesLibrary, type UnsettledItem } from "../unsettled.js";
import { WaiverPanel } from "../waivers.js";
import { Async, Badge, CHECK_STATUS, Empty, ErrorPanel, PageHeader, StatusBadge, VERDICT_STATUS, look, useAsync } from "../ui.js";

interface Round {
	readonly iteration: number;
	readonly checks: CheckResult[];
	readonly reviews: Review[];
}

interface StageRounds {
	readonly stageKey: string;
	/** Newest first. */
	readonly rounds: Round[];
}

/** Checks and reviews gathered per stage key and iteration. */
export function groupRounds(checks: readonly { stageKey: string; iteration: number; result: CheckResult }[], reviews: readonly Review[]): StageRounds[] {
	const stages = new Map<string, Map<number, Round>>();
	const round = (stageKey: string, iteration: number): Round => {
		const rounds = stages.get(stageKey) ?? new Map<number, Round>();
		stages.set(stageKey, rounds);
		const existing = rounds.get(iteration) ?? { iteration, checks: [], reviews: [] };
		rounds.set(iteration, existing);
		return existing;
	};
	for (const entry of checks) round(entry.stageKey, entry.iteration).checks.push(entry.result);
	for (const review of reviews) round(review.stageKey, review.iteration).reviews.push(review);
	return [...stages.entries()].map(([stageKey, rounds]) => ({ stageKey, rounds: [...rounds.values()].sort((a, b) => b.iteration - a.iteration) }));
}

/** The generator's answers to the blocking findings of one review (the latest answer per finding). */
export function responsesTo(review: Review, all: ReviewsResponse["responses"]): FindingResponse[] {
	const latest = new Map<string, FindingResponse>();
	for (const file of [...all].filter((entry) => entry.stageKey === review.stageKey).sort((a, b) => a.iteration - b.iteration)) {
		for (const response of file.responses) {
			if (response.critic === review.critic && response.iteration === review.iteration) latest.set(response.findingId, response);
		}
	}
	return [...latest.values()];
}

const CRITIC_TITLES: Readonly<Record<CriticKind, string>> = { blind: "Blind critic", "design-review": "Design-review critic" };

function ReviewColumn({ review, responses, onOpen }: { review: Review | undefined; critic: CriticKind; responses: ReviewsResponse["responses"]; onOpen: (at: ArtifactRef) => void }): ReactNode {
	if (!review) return <p className="ev-muted review-column__none">This critic has not reported in this round.</p>;
	const answers = responsesTo(review, responses);
	const blocking = review.findings.filter((finding) => BLOCKING_SEVERITIES.includes(finding.severity));
	return (
		<>
			<ReviewView review={review} onOpenFinding={onOpen} />
			{blocking.length > 0 ? (
				<div className="responses">
					<h4 className="ev-label">Generator’s answers to the blocking findings</h4>
					<ul className="plain-list">
						{blocking.map((finding) => {
							const answer = answers.find((candidate) => candidate.findingId === finding.id);
							return (
								<li key={finding.id} className="response">
									<div className="row">
										<span className="ev-ref">{finding.id}</span>
										{answer ? <Badge tone={answer.action === "fixed" ? "ok" : "warning"} icon={answer.action === "fixed" ? "check" : "alert"}>{answer.action === "fixed" ? "fixed" : "deviation"}</Badge> : <Badge icon="circle">no answer yet</Badge>}
										<span className="response__title">{finding.title}</span>
									</div>
									{answer ? (
										<p>
											{answer.note}
											{answer.decisionId ? <span className="ev-muted"> (decision {answer.decisionId})</span> : null}
										</p>
									) : null}
								</li>
							);
						})}
					</ul>
				</div>
			) : null}
		</>
	);
}

function RoundView({ slug, round, responses, latest, unsettled }: { slug: string; round: Round; responses: ReviewsResponse["responses"]; latest: boolean; unsettled: readonly UnsettledItem[] }): ReactNode {
	const open = (at: ArtifactRef): void => navigate(artifactLink(slug, at));
	const failing = round.checks.filter((check) => check.status !== "pass");
	const passing = round.checks.filter((check) => check.status === "pass");
	return (
		<div className="round">
			{round.checks.length > 0 ? (
				<div className="round__checks">
					<h4 className="ev-label">Deterministic checks (run before any critic)</h4>
					{failing.map((check) => (
						<Fragment key={check.checkId}>
							<CheckResultView result={check} onOpenIssue={open} />
							{latest ? <WaiverPanel slug={slug} result={check} unsettled={unsettled} /> : null}
						</Fragment>
					))}
					{passing.map((check) => (
						<details key={check.checkId} className="check-fold">
							<summary>
								<StatusBadge table={CHECK_STATUS} status={check.status} /> <span className="ev-ref">{check.checkId}</span> {check.title} <span className="ev-muted">— {check.summary}</span>
							</summary>
							<CheckResultView result={check} onOpenIssue={open} />
						</details>
					))}
				</div>
			) : null}
			{round.reviews.length > 0 ? (
				<div className="round__reviews">
					{(["blind", "design-review"] as const).map((critic) => (
						<div key={critic} className="review-column">
							<h4 className="ev-label">{CRITIC_TITLES[critic]}</h4>
							<ReviewColumn critic={critic} review={round.reviews.find((review) => review.critic === critic)} responses={responses} onOpen={open} />
						</div>
					))}
				</div>
			) : (
				<p className="ev-muted">No critic has reviewed this round{failing.length > 0 ? ": the checks must pass first" : " yet"}.</p>
			)}
		</div>
	);
}

function roundSummary(round: Round): ReactNode {
	const failed = round.checks.filter((check) => check.status !== "pass").length;
	return (
		<>
			<strong>Round {round.iteration}</strong>
			{round.checks.length > 0 ? (
				<Badge tone={failed > 0 ? "error" : "ok"} icon={failed > 0 ? "cross" : "check"}>
					{failed > 0 ? `${failed} of ${round.checks.length} checks failing` : round.checks.length === 1 ? "1 check passes" : `${round.checks.length} checks pass`}
				</Badge>
			) : null}
			{round.reviews.map((review) => (
				<Badge key={review.critic} tone={look(VERDICT_STATUS, review.verdict).tone} icon={look(VERDICT_STATUS, review.verdict).icon}>
					{review.critic}: {review.verdict}
				</Badge>
			))}
		</>
	);
}

export default function Reviews({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const state = useAsync(async () => {
		const [checks, reviews] = await Promise.all([api.checks(slug, true), api.reviews(slug)]);
		return { checks, reviews };
	}, [slug, live.versions.records]);
	// The design's library snapshot exists from the library stage on; before that the report has nothing to say.
	const inUse = usesLibrary(live.run);
	const report = useAsync(() => (inUse ? api.statusReport(slug) : Promise.resolve(undefined)), [slug, inUse, live.versions.records]);
	const unsettled = report.data?.unsettled ?? [];
	const order = useMemo(() => new Map((live.run?.stages ?? []).map((stage, index) => [stage.key, index])), [live.run?.stages]);

	return (
		<div className="page">
			<PageHeader title="Checks and reviews" lead="Every round of every stage: the deterministic checks first, then the blind critic and the design-review critic side by side." />
			{report.error ? <ErrorPanel compact title="Could not load the library status, so items that need an in-person check are not listed" error={report.error} onRetry={report.reload} /> : null}
			<InPersonChecks items={unsettled} />
			<Async state={state} what="the checks and reviews">
				{({ checks, reviews }) => {
					const stages = groupRounds(checks.results, reviews.reviews).sort((a, b) => (order.get(a.stageKey) ?? 999) - (order.get(b.stageKey) ?? 999) || a.stageKey.localeCompare(b.stageKey));
					if (stages.length === 0) return <Empty title="No checks or reviews yet">Results appear here when the first stage finishes its first round of checks.</Empty>;
					return stages.map((stage) => (
						<section key={stage.stageKey} className="section" aria-label={`Stage ${stage.stageKey}`}>
							<h2 className="section__title">{live.run?.stages.find((candidate) => candidate.key === stage.stageKey)?.title ?? stage.stageKey} <span className="ev-muted ev-ref">{stage.stageKey}</span></h2>
							{stage.rounds.map((round, index) => (
								<details key={round.iteration} className="fold" open={index === 0}>
									<summary className="fold__summary">{roundSummary(round)}</summary>
									<RoundView slug={slug} round={round} responses={reviews.responses} latest={index === 0} unsettled={unsettled} />
								</details>
							))}
						</section>
					));
				}}
			</Async>
		</div>
	);
}
