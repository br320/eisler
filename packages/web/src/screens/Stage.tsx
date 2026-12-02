import { useMemo, type ReactNode } from "react";
import type { ArtifactRef, CheckResult, CriticKind, Finding, FindingResponse, ReviewsResponse, Review, StageState } from "@eisler/contracts";
import { BLOCKING_SEVERITIES } from "@eisler/contracts";
import { CheckResultView } from "@eisler/viewers";
import { api } from "../api.js";
import { RefLink } from "../components.js";
import { Breadcrumbs, Fold, LinkTabs, RoundPicker, StatLink, useProjectRecords, type ProjectRecords, type TabLink } from "../concept.js";
import { artifactLink, routes, STAGE_TABS, type StageTab } from "../links.js";
import { ROLE_LABELS } from "../live.js";
import { Link, navigate } from "../router.js";
import { analysisNeedsLook, belongsToStage, conversationRounds, costByStage, openNow, responsesTo, roundsByStage, stageName, type RoundSummary } from "../rounds.js";
import { useProjectLive } from "../store.js";
import { Async, Badge, CHECK_STATUS, Empty, ErrorPanel, PageHeader, STAGE_STATUS, StatusBadge, VERDICT_STATUS, formatMoney, formatTime, look, useAsync, type Tone } from "../ui.js";
import { InPersonChecks, usesLibrary, type UnsettledItem } from "../unsettled.js";
import { WaiverPanel } from "../waivers.js";
import { AnalysisList, analysisVerdict } from "../analysisList.js";
import { ConversationReader, ENTRY_KINDS, type EntryKind } from "./ConversationReader.js";

/**
 * One stage (or one feature's concept) on its own page: a summary first, then one tab each for checks, reviews,
 * the agents' conversations, artifacts and analyses. Tabs and rounds are addresses, so every view can be linked.
 */

const TAB_LABELS: Readonly<Record<StageTab, string>> = { summary: "Summary", checks: "Checks", reviews: "Reviews", conversation: "Conversation", artifacts: "Artifacts", analyses: "Analyses" };
const CRITIC_TITLES: Readonly<Record<CriticKind, string>> = { blind: "Blind critic", "design-review": "Design-review critic" };
const SEVERITY_TONE: Readonly<Record<Finding["severity"], Tone>> = { blocker: "error", major: "error", minor: "warning", note: "neutral" };

interface Context {
	readonly slug: string;
	readonly state: StageState;
	readonly records: ProjectRecords;
	readonly rounds: readonly RoundSummary[];
	readonly search: URLSearchParams;
}

export function parseStageRest(rest: string): { key: string; tab: StageTab } {
	const [rawKey = "", rawTab = "summary"] = rest.split("/");
	const tab = (STAGE_TABS as readonly string[]).includes(rawTab) ? (rawTab as StageTab) : "summary";
	return { key: rawKey, tab };
}

/** The round a tab shows: `?round=` when it exists, else the latest. */
function pickRound(rounds: readonly RoundSummary[], search: URLSearchParams): RoundSummary | undefined {
	const wanted = Number.parseInt(search.get("round") ?? "", 10);
	return rounds.find((round) => round.iteration === wanted) ?? rounds.at(-1);
}

/* ---------- Summary ---------- */

function RoundTable({ slug, state, rounds }: { slug: string; state: StageState; rounds: readonly RoundSummary[] }): ReactNode {
	if (rounds.length === 0) return <p className="ev-muted">No round has finished yet.</p>;
	return (
		<ol className="rt" aria-label="Rounds, newest first">
			{[...rounds].reverse().map((round) => (
				<li key={round.iteration} className="rt__row">
					<span className="rt__round">Round {round.iteration}</span>
					<Link className="rt__cell" to={routes.stage(slug, state.key, "checks", round.iteration)}>
						<Badge tone={round.failingChecks.length > 0 ? "error" : "ok"} icon={round.failingChecks.length > 0 ? "cross" : "check"}>
							{round.failingChecks.length > 0 ? `${round.failingChecks.length} of ${round.checks.length} checks fail` : `${round.checks.length} checks pass`}
						</Badge>
					</Link>
					<Link className="rt__cell" to={routes.stage(slug, state.key, "reviews", round.iteration)}>
						{(["blind", "design-review"] as const).map((critic) => {
							const verdict = round.verdicts[critic];
							return verdict ? (
								<Badge key={critic} tone={look(VERDICT_STATUS, verdict).tone} icon={look(VERDICT_STATUS, verdict).icon}>
									{critic === "blind" ? "blind" : "design review"}: {verdict}
								</Badge>
							) : null;
						})}
						{round.reviews.length === 0 ? <span className="ev-muted">not reviewed</span> : null}
					</Link>
					<Link className="rt__cell rt__num" to={routes.stage(slug, state.key, "reviews", round.iteration)}>
						{round.blocking} blocking · {round.findings} findings
					</Link>
				</li>
			))}
		</ol>
	);
}

function SummaryTab({ slug, state, records, rounds }: Context): ReactNode {
	const latest = rounds.at(-1);
	const feature = records.features.find((entry) => entry.id === state.item);
	const toLook = records.analyses.filter((summary) => summary.definition.stageKey === state.key && analysisNeedsLook(summary));
	return (
		<>
			{feature ? (
				<section className="section">
					<h2 className="section__title">What this feature is</h2>
					<p className="prose">{feature.summary}</p>
				</section>
			) : null}
			<section className="section">
				<h2 className="section__title">Rounds</h2>
				<RoundTable slug={slug} state={state} rounds={rounds} />
			</section>
			{latest && latest.reviews.length > 0 ? (
				<section className="section">
					<h2 className="section__title">What the critics said last (round {latest.iteration})</h2>
					{latest.reviews.map((review) => (
						<Fold
							key={review.critic}
							summary={
								<>
									<strong>{CRITIC_TITLES[review.critic]}</strong> <StatusBadge table={VERDICT_STATUS} status={review.verdict} /> <span className="ev-muted">{review.findings.length} findings</span>
								</>
							}
						>
							<p className="prose">{review.summary}</p>
							<Link className="ev-link" to={routes.stage(slug, state.key, "reviews", latest.iteration)}>
								Open the findings
							</Link>
						</Fold>
					))}
				</section>
			) : null}
			{toLook.length > 0 ? (
				<section className="section">
					<h2 className="section__title">Analyses to look at</h2>
					<AnalysisList slug={slug} analyses={toLook} />
				</section>
			) : null}
		</>
	);
}

/* ---------- Checks ---------- */

/** Library items of the design that only an in-person check can settle (from the library stage on). */
function useUnsettled(slug: string): { items: readonly UnsettledItem[]; error: unknown; reload: () => void } {
	const live = useProjectLive();
	const inUse = usesLibrary(live.run);
	const report = useAsync(() => (inUse ? api.statusReport(slug) : Promise.resolve(undefined)), [slug, inUse, live.versions.records]);
	return { items: report.data?.unsettled ?? [], error: report.error, reload: report.reload };
}

function ChecksTab({ slug, state, rounds, search }: Context): ReactNode {
	const round = pickRound(rounds, search);
	const unsettled = useUnsettled(slug);
	if (!round) return <Empty title="No checks yet" icon="review">Checks run when the generator finishes its first round.</Empty>;
	const latest = round.iteration === rounds.at(-1)?.iteration;
	const open = (at: ArtifactRef): void => navigate(artifactLink(slug, at));
	const failing = round.checks.filter((check) => check.status !== "pass");
	const passing = round.checks.filter((check) => check.status === "pass");
	return (
		<>
			<RoundPicker rounds={rounds.map((entry) => entry.iteration)} current={round.iteration} to={(iteration) => routes.stage(slug, state.key, "checks", iteration)} marks={new Set(rounds.filter((entry) => entry.failingChecks.length > 0).map((entry) => entry.iteration))} />
			<p className="ev-muted">
				Round {round.iteration}: {failing.length > 0 ? `${failing.length} of ${round.checks.length} checks fail` : `all ${round.checks.length} checks pass`}. Deterministic checks run before any critic.
			</p>
			<ul className="plain-list">
				{failing.map((check) => (
					<li key={check.checkId} className="stack">
						<CheckFold check={check} open={true} onOpen={open} />
						{latest ? <WaiverPanel slug={slug} result={check} unsettled={unsettled.items} /> : null}
					</li>
				))}
				{passing.map((check) => (
					<li key={check.checkId}>
						<CheckFold check={check} open={false} onOpen={open} />
					</li>
				))}
			</ul>
			{unsettled.error ? <ErrorPanel compact title="Could not load the library status, so items that need an in-person check are not listed" error={unsettled.error} onRetry={unsettled.reload} /> : null}
			{latest && failing.some((check) => check.checkId === "verification.status") ? <InPersonChecks items={unsettled.items} /> : null}
		</>
	);
}

function CheckFold({ check, open, onOpen }: { check: CheckResult; open: boolean; onOpen: (at: ArtifactRef) => void }): ReactNode {
	return (
		<Fold
			className="card-fold"
			open={open}
			summary={
				<>
					<StatusBadge table={CHECK_STATUS} status={check.status} /> <span className="ev-ref">{check.checkId}</span> <span className="ev-muted">{check.summary}</span>
				</>
			}
		>
			<CheckResultView result={check} onOpenIssue={onOpen} />
		</Fold>
	);
}

/* ---------- Reviews ---------- */

function FindingFold({ slug, finding, answer }: { slug: string; finding: Finding; answer: FindingResponse | undefined }): ReactNode {
	const blocking = BLOCKING_SEVERITIES.includes(finding.severity);
	return (
		<Fold
			className="card-fold"
			summary={
				<>
					<Badge tone={SEVERITY_TONE[finding.severity]}>{finding.severity}</Badge> <span className="ev-ref">{finding.id}</span> <span>{finding.title}</span>
					{blocking ? answer ? <Badge tone={answer.action === "fixed" ? "ok" : "warning"} icon={answer.action === "fixed" ? "check" : "alert"}>{answer.action === "fixed" ? "fixed" : "deviation"}</Badge> : <Badge icon="circle">no answer yet</Badge> : null}
				</>
			}
		>
			<p className="prose">{finding.detail}</p>
			{finding.recommendation ? <p className="prose ev-muted">Recommendation: {finding.recommendation}</p> : null}
			{finding.at && finding.at.length > 0 ? (
				<p className="row">
					<span className="ev-label">At</span>
					{finding.at.map((at, index) => (
						<RefLink key={index} slug={slug} at={at} />
					))}
				</p>
			) : null}
			{finding.relatesTo && finding.relatesTo.length > 0 ? <p className="ev-muted">Relates to {finding.relatesTo.join(", ")}</p> : null}
			{finding.restates ? <p className="ev-muted">Restates {finding.restates.findingId} of round {finding.restates.iteration}</p> : null}
			{answer ? (
				<div className="answer">
					<span className="ev-label">Generator’s answer</span>
					<p className="prose">
						{answer.note}
						{answer.decisionId ? <span className="ev-muted"> (decision {answer.decisionId})</span> : null}
					</p>
				</div>
			) : null}
		</Fold>
	);
}

function CriticBlock({ slug, review, responses }: { slug: string; review: Review; responses: ReviewsResponse["responses"] }): ReactNode {
	const answers = responsesTo(review, responses);
	const order = (finding: Finding): number => ["blocker", "major", "minor", "note"].indexOf(finding.severity);
	const findings = [...review.findings].sort((a, b) => order(a) - order(b));
	return (
		<section className="section" aria-label={CRITIC_TITLES[review.critic]}>
			<div className="section__head">
				<h2 className="section__title">
					{CRITIC_TITLES[review.critic]} <StatusBadge table={VERDICT_STATUS} status={review.verdict} />
				</h2>
				<span className="ev-muted">
					{findings.length} findings · {formatTime(review.createdAt)}
				</span>
			</div>
			<Fold summary="The critic's summary">
				<p className="prose">{review.summary}</p>
			</Fold>
			<ul className="plain-list">
				{findings.map((finding) => (
					<li key={finding.id}>
						<FindingFold slug={slug} finding={finding} answer={answers.find((answer) => answer.findingId === finding.id)} />
					</li>
				))}
			</ul>
		</section>
	);
}

function ReviewsTab({ slug, state, rounds, records, search }: Context): ReactNode {
	const reviewed = rounds.filter((round) => round.reviews.length > 0);
	const round = pickRound(reviewed, search);
	if (!round) return <Empty title="No review yet" icon="review">The critics review a round once its checks pass.</Empty>;
	return (
		<>
			<RoundPicker rounds={reviewed.map((entry) => entry.iteration)} current={round.iteration} to={(iteration) => routes.stage(slug, state.key, "reviews", iteration)} marks={new Set(reviewed.filter((entry) => entry.blocking > 0).map((entry) => entry.iteration))} />
			{(["blind", "design-review"] as const).map((critic) => {
				const review = round.reviews.find((candidate) => candidate.critic === critic);
				return review ? <CriticBlock key={critic} slug={slug} review={review} responses={records.reviews.responses} /> : null;
			})}
		</>
	);
}

/* ---------- Conversation ---------- */

type StageConversation = StageState["conversations"][number];

/** The generator's conversations first, then the critics' grouped by the review round they belong to. */
function conversationGroups(conversations: readonly StageConversation[], roundOf: ReadonlyMap<number, number | undefined>): { label: string; entries: StageConversation[] }[] {
	const groups = new Map<string, StageConversation[]>();
	for (const entry of conversations) {
		const round = roundOf.get(entry.conversationId);
		const label = entry.role === "generator" ? "Generator" : round === undefined ? "Critics" : `Round ${round}`;
		groups.set(label, [...(groups.get(label) ?? []), entry]);
	}
	return [...groups].map(([label, entries]) => ({ label, entries }));
}

function ConversationTab({ slug, state, rounds, search }: Context): ReactNode {
	const reviewRounds = rounds.filter((round) => round.reviews.length > 0).map((round) => round.iteration);
	const roundOf = conversationRounds(state.conversations, reviewRounds);
	const generator = state.conversations.findLast((entry) => entry.role === "generator");
	const wanted = Number.parseInt(search.get("c") ?? "", 10);
	const selected = state.conversations.find((entry) => entry.conversationId === wanted) ?? generator ?? state.conversations[0];
	const rawKind = search.get("kind") ?? "all";
	const kind: EntryKind = (ENTRY_KINDS as readonly string[]).includes(rawKind) ? (rawKind as EntryKind) : "all";
	const link = (conversation: number, entryKind: EntryKind = "all"): string => `${routes.stage(slug, state.key, "conversation")}?c=${conversation}${entryKind === "all" ? "" : `&kind=${entryKind}`}`;
	if (!selected) return <Empty title="No conversation yet" icon="comment">An agent conversation starts when the stage begins.</Empty>;
	return (
		<>
			<label className="convo__pick">
				<span className="ev-label">Conversation</span>
				<select className="ev-input" value={selected.conversationId} onChange={(event) => navigate(link(Number(event.target.value)), { replace: true })}>
					{state.conversations.map((entry) => {
						const round = roundOf.get(entry.conversationId);
						return (
							<option key={entry.conversationId} value={entry.conversationId}>
								{ROLE_LABELS[entry.role]}
								{round !== undefined ? ` · round ${round}` : ""} #{entry.conversationId}
								{entry.active ? " (working)" : ""}
							</option>
						);
					})}
				</select>
			</label>
			<nav className="convo__chips" aria-label="Conversations">
				{conversationGroups(state.conversations, roundOf).map((group) => (
					<div key={group.label} className="convo__group">
						<span className="convo__grouplabel">{group.label}</span>
						<span className="chips">
							{group.entries.map((entry) => (
								<Link key={entry.conversationId} to={link(entry.conversationId)} className="chip" aria-current={entry.conversationId === selected.conversationId ? "page" : undefined}>
									{group.label === "Generator" ? "Generator" : ROLE_LABELS[entry.role]}
									<span className="ev-muted"> #{entry.conversationId}</span>
									{entry.active ? <span className="ev-spinner live__spinner" aria-label="working now" /> : null}
								</Link>
							))}
						</span>
					</div>
				))}
			</nav>
			<p className="ev-muted">
				{ROLE_LABELS[selected.role]} #{selected.conversationId}. Each line opens in place.{" "}
				<Link className="ev-link" to={routes.transcript(slug, selected.conversationId)}>
					Full transcript page
				</Link>
			</p>
			<ConversationReader key={selected.conversationId} slug={slug} conversation={selected.conversationId} kind={kind} kindLink={(next) => link(selected.conversationId, next)} />
		</>
	);
}

/* ---------- Artifacts and analyses ---------- */

function ArtifactsTab({ slug, state, records }: Context): ReactNode {
	const live = useProjectLive();
	const manifest = useAsync(() => api.artifacts(slug), [slug, live.versions.artifacts]);
	const requirement = records.requirements.find((entry) => entry.stage === state.stage);
	return (
		<Async state={manifest} what="the artifacts">
			{(data) => {
				const own = data.entries.filter((entry) => !entry.path.startsWith("analysis/") && (entry.stage === state.key || belongsToStage(entry.path, requirement, slug, state.item)));
				if (own.length === 0) return <Empty title="No artifacts yet" icon="files">What this stage writes is listed here.</Empty>;
				return (
					<ul className="list-rows">
						{own.map((entry) => (
							<li key={entry.path}>
								<Link className="list-rows__row" to={artifactLink(slug, { path: entry.path })}>
									<span className="list-rows__main">
										<strong>{entry.title}</strong>
										<span className="ev-ref ev-muted">{entry.path}</span>
									</span>
									<span className="ev-muted">{entry.kind}</span>
									<span className="ev-muted">{formatTime(entry.updatedAt)}</span>
								</Link>
							</li>
						))}
					</ul>
				);
			}}
		</Async>
	);
}

function AnalysesTab({ slug, state, records }: Context): ReactNode {
	const own = records.analyses.filter((summary) => summary.definition.stageKey === state.key);
	if (own.length === 0) return <Empty title="No analyses" icon="chart">This stage has defined no calculation or simulation.</Empty>;
	return <AnalysisList slug={slug} analyses={own} />;
}

/* ---------- Page ---------- */

const TABS: Readonly<Record<StageTab, (context: Context) => ReactNode>> = {
	summary: SummaryTab,
	checks: ChecksTab,
	reviews: ReviewsTab,
	conversation: ConversationTab,
	artifacts: ArtifactsTab,
	analyses: AnalysesTab,
};

function tabLinks(slug: string, state: StageState, records: ProjectRecords, rounds: readonly RoundSummary[]): TabLink[] {
	const now = openNow(state);
	const analyses = records.analyses.filter((summary) => summary.definition.stageKey === state.key);
	const counts: Partial<Record<StageTab, { count: number; alert: boolean }>> = {
		checks: { count: now.failingChecks, alert: now.failingChecks > 0 },
		reviews: { count: now.blocking, alert: now.blocking > 0 },
		conversation: { count: state.conversations.length, alert: false },
		analyses: { count: analyses.length, alert: analyses.some((summary) => analysisVerdict(summary).tone === "error") },
	};
	return STAGE_TABS.map((tab) => ({
		id: tab,
		label: TAB_LABELS[tab],
		to: routes.stage(slug, state.key, tab),
		...(counts[tab] && (tab !== "checks" || rounds.length > 0) ? counts[tab] : {}),
	}));
}

export default function Stage({ slug, rest, search }: { slug: string; rest: string; search: string }): ReactNode {
	const live = useProjectLive();
	const records = useProjectRecords(slug);
	const { key, tab } = parseStageRest(rest);
	const state = live.run?.stages.find((stage) => stage.key === key);
	const params = useMemo(() => new URLSearchParams(search), [search]);
	if (!state) return <Empty title={`There is no stage “${key}” in this run`}>Pick a stage on the overview.</Empty>;
	return (
		<div className="page page--calm">
			<Async state={records} what="the stage's records">
				{(data) => {
					const rounds = roundsByStage(data.checks, data.reviews.reviews).get(state.key) ?? [];
					const name = stageName(state, data.features);
					const cost = costByStage(data.metrics).get(state.key);
					const Tab = TABS[tab];
					return (
						<>
							<PageHeader
								crumbs={<Breadcrumbs items={[{ label: live.project?.name ?? slug, to: routes.overview(slug) }, ...(name.item ? [{ label: name.title, to: routes.overview(slug) }] : []), { label: name.item ?? name.title }]} />}
								title={name.item ?? name.title}
								meta={
									<>
										{name.item ? <span className="stagehead__kind">{name.title}</span> : null}
										<StatusBadge table={STAGE_STATUS} status={state.status} />
										<StatLink to={routes.stage(slug, state.key, "checks")} value={state.iteration} label={state.iteration === 1 ? "round" : "rounds"} />
										<StatLink to={routes.metrics(slug)} value={cost === undefined ? "—" : formatMoney(cost)} label="cost" />
										{state.endedAt ? <span>finished {formatTime(state.endedAt)}</span> : state.startedAt ? <span>started {formatTime(state.startedAt)}</span> : null}
									</>
								}
							/>
							<LinkTabs label="Stage sections" current={tab} tabs={tabLinks(slug, state, data, rounds)} />
							<Tab slug={slug} state={state} records={data} rounds={rounds} search={params} />
						</>
					);
				}}
			</Async>
		</div>
	);
}
