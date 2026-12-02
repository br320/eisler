import { useMemo, useState, type ReactNode } from "react";
import type { AnalysesResponse, DecisionsResponse, Feedback, GateResponse, ReviewsResponse, RunState, StatusReport } from "@eisler/contracts";
import { api } from "../api.js";
import { isAfter, lastSeen, markSeen, stageSummaries, type OpenFinding, type StageSummary } from "../attention.js";
import { gateCards } from "../gateCards.js";
import { routes } from "../links.js";
import { ROLE_LABELS } from "../live.js";
import { ROUND_CLASS, stallLook } from "../progress.js";
import { Link } from "../router.js";
import { useProjectLive } from "../store.js";
import { KIND_NAMES, usesLibrary } from "../unsettled.js";
import { Badge, Button, ErrorPanel, Icon, PageHeader, RUN_STATUS, STAGE_STATUS, StatusBadge, cx, formatAge, formatMoney, formatTime, useAsync, type AsyncState, type IconName, type Tone } from "../ui.js";
import { analysisVerdict } from "./Analyses.js";

/** A first visit counts the last day as "new", so the list is not empty and not the whole history either. */
const FIRST_VISIT_MS = 24 * 3600_000;
const SHOWN = 6;

interface QueueCardProps {
	readonly tone: Tone;
	readonly icon: IconName;
	readonly title: ReactNode;
	readonly meta?: ReactNode;
	readonly to?: string;
	readonly action?: string;
	readonly children?: ReactNode;
}

/** One thing in the queue: what it is, why it is here, and a link to exactly that place. */
function QueueCard({ tone, icon, title, meta, to, action, children }: QueueCardProps): ReactNode {
	return (
		<li className={cx("qcard", `qcard--${tone}`)}>
			<div className="qcard__head">
				<Icon name={icon} />
				<div className="qcard__text">
					<div className="qcard__title">{to ? <Link to={to}>{title}</Link> : title}</div>
					{meta ? <div className="ev-muted qcard__meta">{meta}</div> : null}
				</div>
				{to && action ? (
					<Link to={to} className="ev-button qcard__action">
						{action}
					</Link>
				) : null}
			</div>
			{children}
		</li>
	);
}

function QueueSection({ id, title, count, children, empty }: { id: string; title: string; count: number; children: ReactNode; empty?: string }): ReactNode {
	if (count === 0 && empty === undefined) return null;
	return (
		<section className="queue__section" aria-labelledby={id}>
			<h2 id={id} className="queue__title">
				{title} {count > 0 ? <span className="ev-count">{count}</span> : null}
			</h2>
			{count === 0 ? <p className="ev-muted">{empty}</p> : <ul className="plain-list queue__list">{children}</ul>}
		</section>
	);
}

function plural(count: number, word: string): string {
	return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/* ---------- Decide ---------- */

function GateEntry({ slug, run, gate }: { slug: string; run: RunState; gate: GateResponse }): ReactNode {
	const pkg = gate.package;
	if (!pkg) return null;
	const cards = gateCards(pkg.items);
	const decided = gate.decision && gate.decision.round === pkg.round ? gate.decision : null;
	if (run.status === "awaiting-gate" && !decided) {
		return (
			<QueueCard
				tone="warning"
				icon="gate"
				title={`The gate, round ${pkg.round}: ${plural(cards.length, "thing")} to decide`}
				meta={`${pkg.items.length} items in the package, folded so each decision appears once with its assumptions and risks · prepared ${formatAge(pkg.createdAt)}`}
				to={routes.gate(slug)}
				action="Open the gate"
			>
				<ol className="plain-list qcard__items">
					{cards.slice(0, SHOWN).map((card) => (
						<li key={card.lead.id}>
							<Link className="qcard__item" to={routes.gate(slug, card.lead.id)}>
								<span className="ev-ref">{card.lead.id}</span> {card.lead.title}
								{card.folded.length > 0 ? <span className="ev-count">+{card.folded.length}</span> : null}
							</Link>
						</li>
					))}
					{cards.length > SHOWN ? <li className="ev-muted">and {cards.length - SHOWN} more</li> : null}
				</ol>
			</QueueCard>
		);
	}
	return null;
}

function EscalationEntry({ slug, run }: { slug: string; run: RunState }): ReactNode {
	const escalations = [run.escalation, ...(run.escalationQueue ?? [])].filter((entry) => entry !== undefined);
	return escalations.map((escalation) => (
		<QueueCard key={escalation.id} tone="error" icon="alert" title={`The run cannot go on by itself: ${escalation.stageKey}`} meta={`${escalation.reason} · raised ${formatAge(escalation.raisedAt)}`} to={routes.run(slug)} action="Decide">
			<p className="prose qcard__body">{escalation.summary}</p>
		</QueueCard>
	));
}

/* ---------- Blocking ---------- */

function findingLink(slug: string, finding: OpenFinding): string {
	return `${routes.reviews(slug, finding.stageKey, finding.iteration)}#f-${finding.critic}-${finding.finding.id}`;
}

function BlockingEntry({ slug, summary }: { slug: string; summary: StageSummary }): ReactNode {
	const { stage, failingChecks, openFindings } = summary;
	const round = summary.rounds[0];
	const unanswered = openFindings.filter((finding) => !finding.answer).length;
	return (
		<QueueCard
			tone={failingChecks.length > 0 ? "error" : "warning"}
			icon={failingChecks.length > 0 ? "cross" : "review"}
			title={`${stage.title}${round !== undefined ? `, round ${round}` : ""}`}
			meta={[
				failingChecks.length > 0 ? `${plural(failingChecks.length, "check")} failing` : undefined,
				openFindings.length > 0 ? `${plural(openFindings.length, "blocking finding")} open, ${unanswered} not answered yet` : undefined,
			]
				.filter(Boolean)
				.join(" · ")}
			to={routes.reviews(slug, stage.key, round)}
			action="Open the round"
		>
			<ul className="plain-list qcard__items">
				{failingChecks.slice(0, SHOWN).map(({ iteration, result }) => (
					<li key={result.checkId}>
						<Link className="qcard__item" to={`${routes.reviews(slug, stage.key, iteration)}#c-${result.checkId}`}>
							<Badge tone="error" icon="cross">
								{result.status === "error" ? "could not run" : "fail"}
							</Badge>{" "}
							<span className="ev-ref">{result.checkId}</span> {result.summary}
						</Link>
					</li>
				))}
				{openFindings.slice(0, SHOWN).map((finding) => (
					<li key={`${finding.critic}-${finding.finding.id}`}>
						<Link className="qcard__item" to={findingLink(slug, finding)}>
							<Badge tone={finding.answer ? (finding.answer.action === "fixed" ? "ok" : "warning") : "neutral"} icon={finding.answer ? (finding.answer.action === "fixed" ? "check" : "alert") : "circle"}>
								{finding.answer ? (finding.answer.action === "fixed" ? "says fixed" : "deviation") : "no answer"}
							</Badge>{" "}
							<span className="ev-ref">
								{finding.critic} {finding.finding.id}
							</span>{" "}
							{finding.finding.title}
						</Link>
					</li>
				))}
				{openFindings.length > SHOWN ? <li className="ev-muted">and {openFindings.length - SHOWN} more findings</li> : null}
			</ul>
		</QueueCard>
	);
}

function StallEntry({ slug, summary }: { slug: string; summary: StageSummary }): ReactNode {
	const { stage } = summary;
	const progress = stage.progress;
	if (!progress) return null;
	const look = ROUND_CLASS[progress.class];
	const action = stallLook(progress.action);
	const generator = [...stage.conversations].reverse().find((entry) => entry.role === "generator");
	return (
		<QueueCard
			tone="warning"
			icon={look.icon}
			title={`${stage.title}: ${look.label} for ${plural(progress.flatRounds, "round")}`}
			meta={`${progress.defects} ${progress.kind === "checkpoint" ? "failing check items" : "open blocking issues"} (best ${progress.best} in round ${progress.bestIteration}) · round ${stage.iteration}`}
			to={routes.reviews(slug, stage.key)}
			action="See the rounds"
		>
			<p className="qcard__body">
				{action ? (
					<>
						<Badge tone="accent" icon={action.icon}>
							{action.label}
						</Badge>{" "}
						<span className="ev-muted">{action.detail}.</span>
					</>
				) : (
					<span className="ev-muted">{look.detail}.</span>
				)}{" "}
				{generator ? (
					<Link className="ev-link" to={routes.transcript(slug, generator.conversationId, { round: stage.iteration })}>
						Read the generator’s latest round
					</Link>
				) : null}
			</p>
		</QueueCard>
	);
}

/* ---------- Since you last looked ---------- */

interface Change {
	readonly at: string;
	readonly icon: IconName;
	readonly text: ReactNode;
	readonly to: string;
}

function changesSince(slug: string, since: string, run: RunState, decisions?: DecisionsResponse, reviews?: ReviewsResponse, analyses?: AnalysesResponse, feedback: readonly Feedback[] = []): Change[] {
	const changes: Change[] = [];
	for (const stage of run.stages) {
		if (stage.endedAt && isAfter(stage.endedAt, since)) changes.push({ at: stage.endedAt, icon: "check", text: `${stage.title} ended: ${stage.status}`, to: routes.reviews(slug, stage.key) });
		else if (stage.startedAt && isAfter(stage.startedAt, since)) changes.push({ at: stage.startedAt, icon: "play", text: `${stage.title} started`, to: routes.reviews(slug, stage.key) });
	}
	for (const review of reviews?.reviews ?? []) {
		if (!isAfter(review.createdAt, since)) continue;
		const blocking = review.findings.filter((finding) => finding.severity === "blocker" || finding.severity === "major").length;
		changes.push({
			at: review.createdAt,
			icon: "review",
			text: `${review.critic === "blind" ? "Blind" : "Design-review"} critic ${review.verdict === "accept" ? "accepted" : `asked for changes (${plural(blocking, "blocking finding")})`} — ${review.stageKey}, round ${review.iteration}`,
			to: routes.reviews(slug, review.stageKey, review.iteration),
		});
	}
	for (const entry of decisions?.decisions ?? []) {
		if (isAfter(entry.createdAt, since)) changes.push({ at: entry.createdAt, icon: "log", text: `${entry.id} ${entry.kind}: ${entry.title}`, to: routes.decisions(slug, entry.id) });
	}
	for (const summary of analyses?.analyses ?? []) {
		if (!isAfter(summary.latest?.startedAt, since)) continue;
		const verdict = analysisVerdict(summary);
		changes.push({ at: summary.latest?.startedAt ?? "", icon: "chart", text: `Analysis ${summary.definition.title || summary.definition.id} ran: ${verdict.label}`, to: routes.analyses(slug, summary.definition.id) });
	}
	for (const item of feedback) {
		if (item.resolution && isAfter(item.resolution.at, since)) changes.push({ at: item.resolution.at, icon: "comment", text: `${item.id} ${item.status}: ${item.resolution.note}`, to: routes.feedback(slug) });
	}
	return changes.sort((a, b) => b.at.localeCompare(a.at));
}

/** Groups the change list by kind of icon so a busy day reads as a few lines, each of which can be opened. */
function ChangeList({ changes }: { changes: readonly Change[] }): ReactNode {
	const [all, setAll] = useState(false);
	const shown = all ? changes : changes.slice(0, 12);
	return (
		<>
			<ol className="plain-list changes">
				{shown.map((change, index) => (
					<li key={index}>
						<Link className="changes__row" to={change.to}>
							<Icon name={change.icon} />
							<span className="changes__text">{change.text}</span>
							<span className="ev-muted changes__time">{formatAge(change.at)}</span>
						</Link>
					</li>
				))}
			</ol>
			{changes.length > shown.length ? <Button onClick={() => setAll(true)}>Show all {changes.length}</Button> : null}
		</>
	);
}

function loadErrors(states: readonly (readonly [string, AsyncState<unknown>])[]): ReactNode {
	return states.map(([what, state]) => (state.error ? <ErrorPanel key={what} compact title={`Could not load ${what}; the queue below may be missing items`} error={state.error} onRetry={state.reload} /> : null));
}

/**
 * The project's home: everything that needs the owner, each item linking to the exact place it is about. Decisions
 * first (gate, escalations), then what blocks the run (failing checks, open findings), what is stuck, what only a
 * person can check, and what changed since the owner last looked.
 */
export default function Home({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const run = live.run as RunState;
	const [since, setSince] = useState(() => lastSeen(slug) ?? new Date(Date.now() - FIRST_VISIT_MS).toISOString());
	const firstVisit = lastSeen(slug) === undefined;
	const gate = useAsync(() => api.gate(slug), [slug, live.versions.gate]);
	const records = useAsync(async () => {
		const [checks, reviews] = await Promise.all([api.checks(slug), api.reviews(slug)]);
		return { checks, reviews };
	}, [slug, live.versions.records]);
	const decisions = useAsync(() => api.decisions(slug), [slug, live.versions.decisions]);
	const analyses = useAsync(() => api.analyses(slug), [slug, live.versions.artifacts, live.versions.records]);
	const inUse = usesLibrary(run);
	const library = useAsync<StatusReport | undefined>(() => (inUse ? api.statusReport(slug) : Promise.resolve(undefined)), [slug, inUse, live.versions.records]);

	const summaries = useMemo(() => (records.data ? stageSummaries(run, records.data.checks, records.data.reviews) : []), [run, records.data]);
	const blocking = summaries.filter((summary) => summary.failingChecks.length > 0 || summary.openFindings.length > 0);
	const stalled = summaries.filter((summary) => summary.stalled);
	const unsettled = library.data?.unsettled ?? [];
	const openFeedback = live.feedback.filter((item) => item.status === "open" || item.status === "delivered");
	const changes = useMemo(() => changesSince(slug, since, run, decisions.data, records.data?.reviews, analyses.data, live.feedback), [slug, since, run, decisions.data, records.data, analyses.data, live.feedback]);
	const failingAnalyses = (analyses.data?.analyses ?? []).filter((summary) => ["fail", "could not run", "load error"].includes(analysisVerdict(summary).label));

	const gateDecided = gate.data?.package && gate.data.decision && gate.data.decision.round === gate.data.package.round ? gate.data.decision : null;
	const decide = (run.escalation ? 1 + (run.escalationQueue?.length ?? 0) : 0) + (run.status === "awaiting-gate" && gate.data?.package && !gateDecided ? 1 : 0);
	const working = run.live ?? [];

	return (
		<div className="page queue">
			<PageHeader
				title="What needs you"
				lead={
					<>
						<StatusBadge table={RUN_STATUS} status={run.status} /> {run.detail ? <span className="ev-muted">{run.detail}</span> : null}
						{run.currentStage ? <span className="ev-muted"> · at {run.stages.find((stage) => stage.key === run.currentStage)?.title ?? run.currentStage}</span> : null}
						<span className="ev-muted"> · cost so far {formatMoney(run.costUsd)}</span>
					</>
				}
				actions={
					<Button
						onClick={() => {
							const now = new Date().toISOString();
							markSeen(slug, now);
							setSince(now);
						}}
					>
						<Icon name="check" /> Mark all as seen
					</Button>
				}
			/>
			{loadErrors([
				["the gate", gate],
				["the checks and reviews", records],
				["the decision log", decisions],
				["the analyses", analyses],
				["the library status", library],
			])}
			<div className="queue__grid">
				<div className="queue__main">
					<QueueSection id="q-decide" title="Decide" count={decide} empty="Nothing waits for your decision. The run goes on by itself.">
						<EscalationEntry slug={slug} run={run} />
						{gate.data ? <GateEntry slug={slug} run={run} gate={gate.data} /> : null}
					</QueueSection>
					<QueueSection id="q-blocking" title="Blocking the run now" count={blocking.length} empty={records.loading ? "Loading…" : "No stage has failing checks or open blocking findings."}>
						{blocking.map((summary) => (
							<BlockingEntry key={summary.stage.key} slug={slug} summary={summary} />
						))}
					</QueueSection>
					<QueueSection id="q-stalled" title="Not making progress" count={stalled.length}>
						{stalled.map((summary) => (
							<StallEntry key={summary.stage.key} slug={slug} summary={summary} />
						))}
					</QueueSection>
					<QueueSection id="q-library" title="Only a person can check these" count={unsettled.length}>
						{unsettled.map((item) => (
							<QueueCard key={`${item.kind}/${item.name}`} tone="warning" icon="person" title={`${KIND_NAMES[item.kind]} ${item.name}`} meta="Draft: an independent verifier could not settle it from any stored document" to={routes.item(item.kind, item.name)} action="Open the item">
								<ul className="plain-list qcard__items">
									{item.checks.map((check) => (
										<li key={check.id}>
											<span className="ev-ref">{check.id}</span> {check.reason}
										</li>
									))}
								</ul>
							</QueueCard>
						))}
					</QueueSection>
					<QueueSection id="q-analyses" title="Analyses that fail or could not run" count={failingAnalyses.length}>
						{failingAnalyses.map((summary) => (
							<QueueCard key={summary.definition.id} tone="error" icon="chart" title={summary.definition.title || summary.definition.id} meta={summary.loadError ?? summary.latest?.error ?? analysisVerdict(summary).label} to={routes.analyses(slug, summary.definition.id)} action="Open" />
						))}
					</QueueSection>
					<section className="queue__section" aria-labelledby="q-changed">
						<h2 id="q-changed" className="queue__title">
							Since you last looked <span className="ev-count">{changes.length}</span>
						</h2>
						<p className="ev-muted">{firstVisit ? "First visit on this browser: the last 24 hours." : `Since ${formatTime(since)}.`} “Mark all as seen” starts the list again from now.</p>
						{changes.length === 0 ? <p className="ev-muted">Nothing new.</p> : <ChangeList changes={changes} />}
					</section>
				</div>
				<aside className="queue__side" aria-label="The run at a glance">
					<section className="queue__section">
						<h2 className="queue__title">Working now</h2>
						{working.length === 0 ? (
							<p className="ev-muted">No agent is working{live.lastActivityAt ? `; last activity ${formatAge(live.lastActivityAt)}` : ""}.</p>
						) : (
							<ul className="plain-list">
								{working.map((agent) => (
									<li key={agent.conversationId}>
										<Link className="ev-link" to={routes.transcript(slug, agent.conversationId)}>
											{ROLE_LABELS[agent.role] ?? agent.role} · {agent.stageKey}
										</Link>{" "}
										<span className="ev-muted">{agent.phase}</span>
									</li>
								))}
							</ul>
						)}
						<Link className="ev-link" to={routes.run(slug)}>
							The whole run timeline
						</Link>
					</section>
					<section className="queue__section">
						<h2 className="queue__title">Your feedback</h2>
						<p>
							{openFeedback.length === 0 ? <span className="ev-muted">None waiting for an agent.</span> : `${plural(openFeedback.length, "comment")} not yet addressed.`}{" "}
							<Link className="ev-link" to={routes.feedback(slug)}>
								All feedback
							</Link>
						</p>
						{gateDecided ? (
							<p>
								You {gateDecided.action === "approve" ? "approved" : "sent back"} gate round {gateDecided.round} {formatAge(gateDecided.decidedAt)}
								{gateDecided.items?.length ? ` with ${plural(gateDecided.items.length, "change")}` : ""}.{" "}
								<Link className="ev-link" to={routes.gate(slug)}>
									Open the gate
								</Link>
							</p>
						) : null}
					</section>
					<section className="queue__section">
						<h2 className="queue__title">Stages</h2>
						<ol className="plain-list stage-mini">
							{summaries.map((summary) => (
								<li key={summary.stage.key}>
									<Link to={routes.reviews(slug, summary.stage.key)} className="stage-mini__row">
										<StatusBadge table={STAGE_STATUS} status={summary.stage.status} />
										<span>{summary.stage.item ?? summary.stage.title}</span>
									</Link>
								</li>
							))}
						</ol>
						<p className="ev-muted">
							Press <kbd>Ctrl</kbd> <kbd>K</kbd> to jump to any stage, round, finding, decision or file.
						</p>
					</section>
				</aside>
			</div>
		</div>
	);
}
