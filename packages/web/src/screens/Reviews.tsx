import { Fragment, type ReactNode } from "react";
import type { ArtifactRef, CheckResult, CriticKind, FindingResponse, Review, ReviewsResponse } from "@eisler/contracts";
import { BLOCKING_SEVERITIES } from "@eisler/contracts";
import { CheckResultView, ReviewView } from "@eisler/viewers";
import { api } from "../api.js";
import { attentionStage, stageSummaries, type StageSummary } from "../attention.js";
import { artifactLink, routes } from "../links.js";
import { ROLE_LABELS } from "../live.js";
import { Link, navigate, useScrollToHash, useSearchParam } from "../router.js";
import { useProjectLive } from "../store.js";
import { InPersonChecks, usesLibrary, type UnsettledItem } from "../unsettled.js";
import { WaiverPanel } from "../waivers.js";
import { Async, Badge, CHECK_STATUS, Empty, ErrorPanel, PageHeader, STAGE_STATUS, StatusBadge, VERDICT_STATUS, cx, look, useAsync } from "../ui.js";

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
			<ReviewView review={review} onOpenFinding={onOpen} findingIdPrefix={`f-${review.critic}-`} />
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
							<span id={`c-${check.checkId}`} className="anchor" />
							<CheckResultView result={check} onOpenIssue={open} />
							{latest ? <WaiverPanel slug={slug} result={check} unsettled={unsettled} /> : null}
						</Fragment>
					))}
					{passing.map((check) => (
						<details key={check.checkId} className="check-fold" id={`c-${check.checkId}`}>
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

function StageIndex({ slug, summaries, selected }: { slug: string; summaries: readonly StageSummary[]; selected: string | undefined }): ReactNode {
	return (
		<nav className="stage-index" aria-label="Stages">
			<p className="ev-label">Stages</p>
			{/* Phones: the index is a picker, so the selected stage is on the first screen. */}
			<select className="ev-input stage-index__pick" aria-label="Stage" value={selected ?? ""} onChange={(event) => navigate(routes.reviews(slug, event.target.value))}>
				{summaries.map(({ stage, failingChecks, openFindings }) => (
					<option key={stage.key} value={stage.key}>
						{stage.item ?? stage.title} — {stage.status}
						{failingChecks.length > 0 ? `, ${failingChecks.length} checks failing` : ""}
						{openFindings.length > 0 ? `, ${openFindings.length} open` : ""}
					</option>
				))}
			</select>
			<ol className="plain-list stage-index__list">
				{summaries.map(({ stage, failingChecks, openFindings, rounds, stalled }) => (
					<li key={stage.key}>
						<Link className={cx("stage-index__row", stage.key === selected && "stage-index__row--current")} to={routes.reviews(slug, stage.key)} aria-current={stage.key === selected ? "page" : undefined}>
							<span className="stage-index__title">
								<StatusBadge table={STAGE_STATUS} status={stage.status} />
								<span>{stage.item ?? stage.title}</span>
							</span>
							<span className="stage-index__facts">
								{failingChecks.length > 0 ? (
									<Badge tone="error" icon="cross">
										{failingChecks.length} check{failingChecks.length === 1 ? "" : "s"}
									</Badge>
								) : null}
								{openFindings.length > 0 ? (
									<Badge tone="warning" icon="alert">
										{openFindings.length} open
									</Badge>
								) : null}
								{stalled ? (
									<Badge tone="warning" icon="equal">
										stalled
									</Badge>
								) : null}
								<span className="ev-muted">{rounds.length === 0 ? "no rounds" : `${rounds.length} round${rounds.length === 1 ? "" : "s"}`}</span>
							</span>
						</Link>
					</li>
				))}
			</ol>
		</nav>
	);
}

function RoundTabs({ slug, stageKey, rounds, selected }: { slug: string; stageKey: string; rounds: readonly Round[]; selected: number }): ReactNode {
	return (
		<nav className="chips round-tabs" aria-label="Rounds">
			<span className="ev-label">Round</span>
			{rounds.map((round) => {
				const failed = round.checks.some((check) => check.status !== "pass");
				const revise = round.reviews.some((review) => review.verdict === "revise");
				return (
					<Link
						key={round.iteration}
						className={cx("chip", round.iteration === selected && "chip--current")}
						to={routes.reviews(slug, stageKey, round.iteration)}
						aria-current={round.iteration === selected ? "page" : undefined}
						title={failed ? "Checks failing" : revise ? "A critic asked for changes" : round.reviews.length > 0 ? "Accepted" : "Checks pass"}
					>
						{round.iteration}
						{failed || revise ? <span className="chip__flag" aria-label={failed ? "checks failing" : "changes asked"} /> : null}
					</Link>
				);
			})}
		</nav>
	);
}

/**
 * Checks and reviews, one stage and one round at a time: a stage index (status, failing checks, open findings,
 * rounds) beside the selected stage. `?stage=` and `?round=` say what is open, so every place can be linked to.
 */
export default function Reviews({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const stageParam = useSearchParam("stage");
	const roundParam = Number.parseInt(useSearchParam("round") ?? "", 10);
	const state = useAsync(async () => {
		const [latest, checks, reviews] = await Promise.all([api.checks(slug), api.checks(slug, true), api.reviews(slug)]);
		return { latest, checks, reviews };
	}, [slug, live.versions.records]);
	// The design's library snapshot exists from the library stage on; before that the report has nothing to say.
	const inUse = usesLibrary(live.run);
	const report = useAsync(() => (inUse ? api.statusReport(slug) : Promise.resolve(undefined)), [slug, inUse, live.versions.records]);
	const unsettled = report.data?.unsettled ?? [];
	useScrollToHash(state.data !== undefined);

	return (
		<div className="page">
			<PageHeader title="Checks and reviews" lead="Pick a stage and a round: its deterministic checks first, then the blind critic and the design-review critic side by side." />
			{report.error ? <ErrorPanel compact title="Could not load the library status, so items that need an in-person check are not listed" error={report.error} onRetry={report.reload} /> : null}
			<InPersonChecks items={unsettled} />
			<Async state={state} what="the checks and reviews">
				{({ latest, checks, reviews }) => {
					const run = live.run;
					if (!run) return null;
					const summaries = stageSummaries(run, latest, reviews, checks);
					const grouped = new Map(groupRounds(checks.results, reviews.reviews).map((stage) => [stage.stageKey, stage.rounds]));
					if (grouped.size === 0) return <Empty title="No checks or reviews yet">Results appear here when the first stage finishes its first round of checks.</Empty>;
					const selected = stageParam !== undefined && summaries.some((summary) => summary.stage.key === stageParam) ? stageParam : attentionStage(summaries, run.currentStage);
					const stage = summaries.find((summary) => summary.stage.key === selected);
					const rounds = grouped.get(selected ?? "") ?? [];
					const round = rounds.find((candidate) => candidate.iteration === roundParam) ?? rounds[0];
					return (
						<div className="index-split">
							<StageIndex slug={slug} summaries={summaries} selected={selected} />
							<section className="section index-split__main" aria-label={`Stage ${selected ?? ""}`}>
								{stage ? (
									<header className="index-split__head">
										<h2 className="section__title">
											{stage.stage.title} <span className="ev-muted ev-ref">{stage.stage.key}</span>
										</h2>
										<StatusBadge table={STAGE_STATUS} status={stage.stage.status} />
										{stage.stage.conversations.length > 0 ? (
											<span className="chips">
												{stage.stage.conversations.slice(-4).map((entry) => (
													<Link key={entry.conversationId} className="chip" to={routes.transcript(slug, entry.conversationId, round ? { round: round.iteration } : undefined)}>
														{ROLE_LABELS[entry.role] ?? entry.role} #{entry.conversationId}
													</Link>
												))}
											</span>
										) : null}
									</header>
								) : null}
								{round ? (
									<>
										<RoundTabs slug={slug} stageKey={selected ?? ""} rounds={rounds} selected={round.iteration} />
										<div className="row round__title">{roundSummary(round)}</div>
										<RoundView slug={slug} round={round} responses={reviews.responses} latest={round === rounds[0]} unsettled={unsettled} />
									</>
								) : (
									<Empty title="No rounds yet">This stage has not finished a round of checks.</Empty>
								)}
							</section>
						</div>
					);
				}}
			</Async>
		</div>
	);
}
