import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { STAGE_IDS } from "@eisler/contracts";
import type { AgentLive, AgentRole, ArtifactEntry, FeatureEntry, ArtifactRef, Escalation, EscalationResolution, RunState, StageId, StageRequirement, StageState, UpstreamChange } from "@eisler/contracts";
import { api } from "../api.js";
import { FeedbackDialog, LimitWaitBanner, RefLink } from "../components.js";
import { routes } from "../links.js";
import { LiveAgents, ROLE_LABELS, agentStatus } from "../live.js";
import { ROUND_CLASS, StageProgressLine, figureLabel, inSentence, stallLook } from "../progress.js";
import { Link } from "../router.js";
import { stageName } from "../rounds.js";
import { isRunActive, useProjectLive, useProjectStore, type FeedItem, type HarnessItem } from "../store.js";
import { Async, Badge, Button, Empty, ErrorPanel, Field, Icon, Modal, PageHeader, RUN_STATUS, STAGE_STATUS, StatusBadge, cx, formatMoney, formatTime, useAsync, useOwnerName, type IconName } from "../ui.js";

/* ---------- Review despite failing checks ---------- */

const FINISHED: readonly StageState["status"][] = ["passed", "accepted", "skipped", "failed"];

/**
 * A stage the owner may let the critics review past failing checks: one that has started, is reviewed and is not
 * finished. A stage with the override on always shows it, so it can be turned off.
 */
function canReviewDespiteChecks(state: StageState): boolean {
	if (state.reviewDespiteChecks !== undefined) return true;
	return state.stage !== "gate" && state.stage !== "intake" && state.iteration > 0 && !FINISHED.includes(state.status);
}

function overrideTitle(state: StageState): string {
	const on = state.reviewDespiteChecks;
	if (!on) return "";
	return `Turned on${on.decidedBy ? ` by ${on.decidedBy}` : ""} ${formatTime(on.since)}: ${on.reason}`;
}

/** Turns a stage's "review even when checks fail" override on (with a reason) or off. */
function ReviewOverrideDialog({ slug, state, onClose }: { slug: string; state: StageState; onClose: () => void }): ReactNode {
	const on = state.reviewDespiteChecks !== undefined;
	const [reason, setReason] = useState("");
	const [decidedBy, setDecidedBy] = useOwnerName();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const ready = on || reason.trim() !== "";

	async function submit(): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			await api.setReviewDespiteChecks(slug, {
				stageKey: state.key,
				enabled: !on,
				...(reason.trim() ? { reason: reason.trim() } : {}),
				...(decidedBy.trim() ? { decidedBy: decidedBy.trim() } : {}),
			});
			onClose();
		} catch (failure) {
			setError(failure);
			setBusy(false);
		}
	}

	return (
		<Modal
			title={on ? `Stop critic review despite failing checks for “${state.key}”` : `Review “${state.key}” even when checks fail`}
			onClose={onClose}
			footer={
				<>
					<Button disabled={busy} onClick={onClose}>
						Cancel
					</Button>
					<Button variant="primary" busy={busy} disabled={!ready} onClick={() => void submit()}>
						{on ? "Turn off" : "Turn on"}
					</Button>
				</>
			}
		>
			<div className="stack">
				<p className="prose">
					{on
						? "From the next round the critics review this stage only once every check passes again."
						: "From the next round, when checks fail the critics still review the stage and are told which checks fail, so they can suggest fixes. A check that could not run still stops the round. The stage passes only once every check passes. It stays on for retries until you turn it off."}
				</p>
				{on ? <p className="ev-muted">{overrideTitle(state)}</p> : null}
				<Field label={on ? "Why (optional)" : "Why"} hint="Recorded in the decision log as your decision.">
					<textarea className="ev-input textarea" rows={3} value={reason} data-autofocus onChange={(event) => setReason(event.target.value)} placeholder={on ? "" : "Routing is stuck at 40 unconnected items; get the critics' view"} />
				</Field>
				<Field label="Your name">
					<input className="ev-input" value={decidedBy} onChange={(event) => setDecidedBy(event.target.value)} />
				</Field>
				{error ? <ErrorPanel compact title="The change was not recorded" error={error} /> : null}
			</div>
		</Modal>
	);
}

/** The override's state on a stage row, and the button that changes it. */
function ReviewOverride({ slug, state }: { slug: string; state: StageState }): ReactNode {
	const [open, setOpen] = useState(false);
	const on = state.reviewDespiteChecks !== undefined;
	return (
		<div className="stage__override">
			{on ? (
				<Badge tone="warning" icon="alert" title={overrideTitle(state)}>
					Critics review despite failing checks
				</Badge>
			) : null}
			<Button variant="quiet" className="stage__override-button" onClick={() => setOpen(true)}>
				{on ? "Turn off" : "Review even when checks fail…"}
			</Button>
			{open ? <ReviewOverrideDialog slug={slug} state={state} onClose={() => setOpen(false)} /> : null}
		</div>
	);
}

/* ---------- Timeline ---------- */

/** Names a stage key (`concept:power-stage`) or a stage id (`placement`) by the title the run or the stage list gives it. */
function stageTitles(run: RunState, requirements: readonly StageRequirement[]): (keyOrId: string) => string {
	return (keyOrId) => run.stages.find((stage) => stage.key === keyOrId)?.title ?? requirements.find((entry) => entry.stage === keyOrId)?.title ?? keyOrId;
}

/** What a stage row needs to know about the rest of the run. */
interface RowContext {
	readonly titleOf: (keyOrId: string) => string;
	/** Upstream changes seen while the page was open, oldest first. */
	readonly upstream: readonly UpstreamChange[];
	/** Title of the stage the run is working on. */
	readonly current?: string;
	/** A per-feature stage's feature title ("Power input and protection" for `power-input`). */
	readonly itemTitle: (state: StageState) => string;
}

const DONE: readonly StageState["status"][] = ["passed", "accepted", "skipped"];

/** "round 12" while the stage works, "12 rounds" once it has finished, "paused at round 12" when it waits again. */
function roundLabel(state: StageState): string | undefined {
	if (state.iteration <= 0) return undefined;
	if (state.status === "pending") return `paused at round ${state.iteration}`;
	if (FINISHED.includes(state.status)) return `${state.iteration} round${state.iteration === 1 ? "" : "s"}`;
	return `round ${state.iteration}`;
}

/**
 * Why a stage is back at work or waiting again because of an upstream change: the reopened stage names the request
 * while it works on it; a stage that went back to pending says what it waits for.
 */
function reopenNote(state: StageState, context: RowContext): string | undefined {
	if (state.status === "pending" && state.iteration > 0) {
		const asked = context.upstream.findLast((change) => change.from === state.key);
		if (asked) return `Waiting: it asked for ${inSentence(context.titleOf(asked.to))} to change, and resumes after it.`;
		return `Waiting: the run went back to an earlier stage${context.current ? ` (${context.current})` : ""}; this stage resumes after it.`;
	}
	if (FINISHED.includes(state.status)) return undefined;
	const reopened = context.upstream.findLast((change) => change.to === state.stage);
	return reopened ? `Reopened by ${inSentence(context.titleOf(reopened.from))}: ${reopened.items.map((item) => item.what).join("; ")}` : undefined;
}

/** Failing checks and blocking findings of the stage's latest round, in a few words; undefined when there are none. */
function openSummary(state: StageState): string | undefined {
	const failing = state.checks.filter((check) => check.status === "fail" || check.status === "error").length;
	const blocking = state.reviews.reduce((sum, review) => sum + (review.verdict === "pending" ? 0 : review.blocking), 0);
	const parts = [failing > 0 ? `${failing} check${failing === 1 ? "" : "s"} failing` : undefined, blocking > 0 ? `${blocking} blocking finding${blocking === 1 ? "" : "s"}` : undefined].filter((part) => part !== undefined);
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

/**
 * One stage, about what is happening now: status, round, progress, why it waits, and the agents working on it.
 * Checks, reviews and past conversations are on the stage's own page, which the title opens.
 */
function StageRow({ slug, state, requirement, context, nested, agents }: { slug: string; state: StageState; requirement?: StageRequirement; context: RowContext; nested?: boolean; agents: readonly AgentLive[] }): ReactNode {
	const working = state.status === "generating" || state.status === "checking" || state.status === "reviewing";
	const rounds = roundLabel(state);
	// A finished stage shows its progress only when there is a history to tell.
	const progress = state.progress !== undefined && (state.progress.history.length > 1 || !DONE.includes(state.status)) ? state.progress : undefined;
	const asked = context.upstream.findLast((change) => change.from === state.key)?.to ?? (requirement?.upstream?.length === 1 ? requirement.upstream[0] : undefined);
	const note = reopenNote(state, context);
	const open = openSummary(state);
	const busy = state.conversations.flatMap((conversation) => {
		const agent = agents.find((entry) => entry.conversationId === conversation.conversationId);
		return agent ? [{ conversation, label: agentStatus(agent, Date.now()).label }] : [];
	});
	return (
		<li className={cx("stage", nested && "stage--nested", working && "stage--current")} data-stage={state.key} data-status={state.status}>
			<div className="stage__head">
				<Link className="stage__title" to={routes.stage(slug, state.key)}>
					{nested ? context.itemTitle(state) : state.title}
				</Link>
				{rounds ? <span className="stage__iteration">{rounds}</span> : null}
			</div>
			<div className="stage__status">
				<StatusBadge table={STAGE_STATUS} status={state.status} />
				{progress ? <StageProgressLine progress={progress} iteration={state.iteration} reopened={asked === undefined ? undefined : inSentence(context.titleOf(asked))} /> : null}
			</div>
			{open && !DONE.includes(state.status) ? (
				<p className="stage__open">
					<Icon name="alert" /> <span>{open}</span>
				</p>
			) : null}
			{note ? (
				<p className="stage__note">
					<Icon name="back" /> <span>{note}</span>
				</p>
			) : null}
			{busy.length > 0 ? (
				<ul className="stage__agents">
					{busy.map(({ conversation, label }) => (
						<li key={conversation.conversationId}>
							<Link className="stage__agent" to={routes.transcript(slug, conversation.conversationId)}>
								<span className="ev-spinner live__spinner" aria-hidden="true" />
								<strong>{ROLE_LABELS[conversation.role]}</strong> <span className="ev-muted">{label.toLowerCase()}</span>
							</Link>
						</li>
					))}
				</ul>
			) : null}
			{canReviewDespiteChecks(state) ? <ReviewOverride slug={slug} state={state} /> : null}
		</li>
	);
}

function PendingRow({ requirement }: { requirement: StageRequirement }): ReactNode {
	return (
		<li className="stage stage--later" data-stage={requirement.stage} data-status="pending">
			<div className="stage__head">
				<StatusBadge table={STAGE_STATUS} status="pending" />
				<span className="stage__title">{requirement.title}</span>
				{requirement.perFeature ? <span className="stage__iteration">once per feature</span> : null}
			</div>
		</li>
	);
}

function Timeline({ slug, run, requirements, agents, upstream, features }: { slug: string; run: RunState; requirements: readonly StageRequirement[]; agents: readonly AgentLive[]; upstream: readonly UpstreamChange[]; features: readonly FeatureEntry[] }): ReactNode {
	const known = new Set<string>(requirements.map((requirement) => requirement.stage));
	const orphans = run.stages.filter((state) => !known.has(state.stage));
	const titleOf = stageTitles(run, requirements);
	const itemTitle = (state: StageState): string => stageName(state, features).item ?? state.title;
	const context: RowContext = { titleOf, upstream, itemTitle, ...(run.currentStage === undefined ? {} : { current: titleOf(run.currentStage) }) };
	return (
		<ol className="timeline" aria-label="Stages">
			{requirements.map((requirement) => {
				const states = run.stages.filter((state) => state.stage === requirement.stage);
				if (states.length === 0) return <PendingRow key={requirement.stage} requirement={requirement} />;
				if (!requirement.perFeature) return states.map((state) => <StageRow key={state.key} slug={slug} state={state} requirement={requirement} context={context} agents={agents} />);
				return (
					<li key={requirement.stage} className="stage stage--group">
						<div className="stage__grouphead">
							<span className="stage__grouptitle">{requirement.title}</span>
							<span className="ev-muted">
								{states.length} feature{states.length === 1 ? "" : "s"}
							</span>
						</div>
						<ol className="timeline timeline--nested">
							{states.map((state) => (
								<StageRow key={state.key} slug={slug} state={state} requirement={requirement} context={context} agents={agents} nested />
							))}
						</ol>
					</li>
				);
			})}
			{orphans.map((state) => (
				<StageRow key={state.key} slug={slug} state={state} context={context} agents={agents} />
			))}
		</ol>
	);
}

/* ---------- Activity feed ---------- */

type FeedRow =
	| { readonly kind: "head"; readonly key: string; readonly conversationId: number; readonly role: AgentRole; readonly stageKey: string }
	| { readonly kind: "text"; readonly key: string; readonly role: AgentRole; readonly at: string; readonly text: string }
	| { readonly kind: "tool"; readonly key: string; readonly role: AgentRole; readonly at: string; readonly name: string; readonly summary?: string; readonly state: "running" | "done" | "error" }
	/** Something the harness did by itself: reopened an earlier stage, or answered a stall. */
	| { readonly kind: "harness"; readonly key: string; readonly at: string; readonly item: HarnessItem };

/** Steps shown at first and added per "earlier steps" press: the page is the only scroll area, so the log is capped. */
const FEED_PAGE = 40;

const isHarness = (item: FeedItem): item is HarnessItem => item.kind === "upstream" || item.kind === "stall";

/** An issue key "blind:3:B1" (critic, round it was raised, finding id) in words; any other key as it is. */
function issueName(issue: string): string {
	const match = /^(blind|design-review):(\d+):(.+)$/.exec(issue);
	return match ? `${match[1]} critic's ${match[3]} (round ${match[2]})` : issue;
}

/** One line for what the harness did; `full` adds the reasons and evidence (the detail a tap opens). */
function harnessText(item: HarnessItem, titleOf: (keyOrId: string) => string, full = false): string {
	if (item.kind === "upstream") {
		const { change } = item;
		const items = change.items.map((entry) => (full ? `${entry.what} (${entry.why})` : entry.what)).join("; ");
		const more = full ? `${change.evidence.length > 0 ? ` Evidence: ${change.evidence.join(", ")}.` : ""} Decision ${change.decisionId}.` : "";
		return `${titleOf(change.from)} reopened ${inSentence(titleOf(change.to))}: ${items}${more}`;
	}
	const { record } = item;
	const action = stallLook(record.action)?.label ?? record.action;
	const roundClass = ROUND_CLASS[record.class]?.label ?? record.class;
	const recurring = record.recurring.length > 0 ? `; open for two rounds or more: ${record.recurring.map((entry) => `${issueName(entry.issue)}, ${entry.rounds} rounds`).join("; ")}` : "";
	return `${titleOf(record.stageKey)}, round ${record.iteration}: ${figureLabel(record.kind, record.defects)}, ${roundClass} → ${action}${recurring}`;
}

function harnessIcon(item: HarnessItem): IconName {
	return item.kind === "upstream" ? "back" : (stallLook(item.record.action)?.icon ?? "alert");
}

/**
 * One row per text block and per tool call (start and end folded together), with a heading where the speaker changes,
 * and one per harness action (shown with every conversation only). Activity carries no call id, so an end is paired
 * with the oldest open call of the same tool in the same conversation: right for sequential calls and for parallel
 * calls that finish in the order they started.
 */
export function feedRows(activity: readonly FeedItem[], conversation: number | undefined): FeedRow[] {
	const rows: FeedRow[] = [];
	const openTools = new Map<string, number[]>();
	let speaker: number | undefined;
	for (const item of activity) {
		if (isHarness(item)) {
			if (conversation !== undefined) continue;
			rows.push({ kind: "harness", key: `e${item.seq}`, at: item.at, item });
			speaker = undefined;
			continue;
		}
		if (conversation !== undefined && item.conversationId !== conversation) continue;
		if (item.kind === "idle") continue;
		if (item.kind === "tool-end" && item.tool) {
			const toolKey = `${item.conversationId}:${item.tool.name}`;
			const index = openTools.get(toolKey)?.shift();
			const started = index === undefined ? undefined : rows[index];
			if (index !== undefined && started?.kind === "tool") {
				rows[index] = { ...started, state: item.tool.isError ? "error" : "done", summary: item.tool.summary ?? started.summary };
				continue;
			}
		}
		if (item.conversationId !== speaker) {
			speaker = item.conversationId;
			rows.push({ kind: "head", key: `h${item.seq}`, conversationId: item.conversationId, role: item.role, stageKey: item.stageKey });
		}
		if (item.tool) {
			if (item.kind === "tool-start") {
				const toolKey = `${item.conversationId}:${item.tool.name}`;
				openTools.set(toolKey, [...(openTools.get(toolKey) ?? []), rows.length]);
			}
			rows.push({ kind: "tool", key: `t${item.seq}`, role: item.role, at: item.at, name: item.tool.name, summary: item.tool.summary, state: item.kind === "tool-start" ? "running" : item.tool.isError ? "error" : "done" });
		} else if (item.text) {
			rows.push({ kind: "text", key: `x${item.seq}`, role: item.role, at: item.at, text: item.text.replace(/\s+/g, " ").trim() });
		}
	}
	return rows;
}

function clock(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** The full text of a feed row, for its tooltip and for the detail line a tap opens. */
function feedRowText(row: Exclude<FeedRow, { kind: "head" }>, titleOf: (keyOrId: string) => string): string {
	if (row.kind === "text") return row.text;
	if (row.kind === "harness") return harnessText(row.item, titleOf, true);
	const state = { running: "running…", done: "done", error: "failed" }[row.state];
	return `${row.name}${row.summary ? ` — ${row.summary}` : ""} (${state})`;
}

function FeedLine({ slug, row, selected, onSelect, titleOf }: { slug: string; row: FeedRow; selected: boolean; onSelect: (key: string) => void; titleOf: (keyOrId: string) => string }): ReactNode {
	if (row.kind === "harness") {
		return (
			<button type="button" className={cx("feed__row", "feed__row--harness", selected && "feed__row--selected")} title={feedRowText(row, titleOf)} aria-pressed={selected} onClick={() => onSelect(row.key)}>
				<span className="feed__time">{clock(row.at)}</span>
				<Icon name={harnessIcon(row.item)} />
				<span className="feed__text">{harnessText(row.item, titleOf)}</span>
			</button>
		);
	}
	const side = row.role === "generator" ? "generator" : "critic";
	if (row.kind === "head") {
		return (
			<div className={cx("feed__row", "feed__row--head", `feed__row--${side}`)}>
				<span className={cx("feed__role", `feed__role--${side}`)}>{ROLE_LABELS[row.role]}</span>
				<span className="ev-muted">{row.stageKey}</span>
				<Link className="ev-link feed__transcript" to={routes.transcript(slug, row.conversationId)}>
					conversation #{row.conversationId}
				</Link>
			</div>
		);
	}
	// A row is one line; a tap (or click, or Enter) shows its whole text below the list, so it never needs a hover.
	const className = cx("feed__row", `feed__row--${side}`, row.kind === "tool" && row.state === "error" && "feed__row--error", selected && "feed__row--selected");
	return (
		<button type="button" className={className} title={feedRowText(row, titleOf)} aria-pressed={selected} onClick={() => onSelect(row.key)}>
			<span className="feed__time">{clock(row.at)}</span>
			{row.kind === "tool" ? (
				<>
					<Icon name={row.state === "error" ? "cross" : row.state === "done" ? "check" : "wrench"} />
					<code className="feed__tool">{row.name}</code>
					<span className="feed__text">
						{row.summary ?? ""}
						{row.state === "error" ? " — failed" : row.state === "running" ? " …" : ""}
					</span>
				</>
			) : (
				<span className="feed__text">{row.text}</span>
			)}
		</button>
	);
}

function FeedDetail({ row, onClose, titleOf }: { row: Exclude<FeedRow, { kind: "head" }>; onClose: () => void; titleOf: (keyOrId: string) => string }): ReactNode {
	const box = useRef<HTMLDivElement>(null);
	// On a phone the list fills the screen, so the text below it would open out of sight.
	useEffect(() => {
		box.current?.scrollIntoView?.({ block: "nearest" });
	}, [row.key]);
	return (
		<div ref={box} className="feed__detail" role="status" aria-label="Full text of the selected step">
			<p className="feed__detail-text">
				<span className="feed__time">{clock(row.at)}</span> <span className="ev-muted">{row.kind === "harness" ? "Harness" : ROLE_LABELS[row.role]}</span> {feedRowText(row, titleOf)}
			</p>
			<Button variant="quiet" aria-label="Close the full text" onClick={onClose}>
				<Icon name="cross" />
			</Button>
		</div>
	);
}

function ActivityFeed({ slug, activity, running, titleOf }: { slug: string; activity: readonly FeedItem[]; running: boolean; titleOf: (keyOrId: string) => string }): ReactNode {
	const [conversation, setConversation] = useState<number>();
	const [selectedKey, setSelectedKey] = useState<string>();
	const speakers = useMemo(() => {
		const seen = new Map<number, AgentRole>();
		for (const item of activity) if (!isHarness(item)) seen.set(item.conversationId, item.role);
		return [...seen.entries()];
	}, [activity]);
	const rows = useMemo(() => feedRows(activity, conversation), [activity, conversation]);
	const [shown, setShown] = useState(FEED_PAGE);
	const hidden = Math.max(0, rows.length - shown);
	const visible = hidden > 0 ? rows.slice(hidden) : rows;
	const selected = rows.find((row): row is Exclude<FeedRow, { kind: "head" }> => row.key === selectedKey && row.kind !== "head");
	const select = (key: string): void => setSelectedKey((current) => (current === key ? undefined : key));
	return (
		<section className="section feed" aria-labelledby="activity">
			<div className="section__head">
				<h2 id="activity" className="section__title">
					Activity <span className="ev-muted lv-count">{rows.length > 0 ? `${rows.length} step${rows.length === 1 ? "" : "s"}` : ""}</span>
				</h2>
			</div>
			{speakers.length > 0 ? (
				<div className="lv-filter" role="tablist" aria-label="Conversation">
					<button type="button" role="tab" className="lv-filter__chip" aria-selected={conversation === undefined} onClick={() => setConversation(undefined)}>
						All
					</button>
					{speakers.map(([id, role]) => (
						<button key={id} type="button" role="tab" className="lv-filter__chip" aria-selected={conversation === id} onClick={() => setConversation(id)}>
							{ROLE_LABELS[role]} #{id}
						</button>
					))}
				</div>
			) : null}
			{rows.length === 0 && !running ? (
				<p className="lv-quiet ev-muted">Steps appear here while the run is working. Past conversations are on each stage's Conversation tab, from the overview.</p>
			) : rows.length === 0 ? (
				<Empty title="No finished step yet">
					{running ? "Each answer an agent finishes, every tool it calls and what the harness does about a stall are listed here. What the agents are doing right now is shown above." : "Steps appear here while a run is working. Past conversations are on each stage's Conversation tab."}
				</Empty>
			) : (
				<>
					{hidden > 0 ? (
						<Button variant="quiet" className="feed__earlier" onClick={() => setShown((count) => count + FEED_PAGE)}>
							Show {Math.min(FEED_PAGE, hidden)} earlier step{Math.min(FEED_PAGE, hidden) === 1 ? "" : "s"} <span className="ev-muted">({hidden} not shown)</span>
						</Button>
					) : null}
					<div className="feed__list" role="log" aria-label="Agent activity">
						{visible.map((row) => (
							<FeedLine key={row.key} slug={slug} row={row} selected={row.key === selectedKey} onSelect={select} titleOf={titleOf} />
						))}
					</div>
				</>
			)}
			{selected ? <FeedDetail row={selected} onClose={() => setSelectedKey(undefined)} titleOf={titleOf} /> : null}
		</section>
	);
}

/* ---------- Escalation ---------- */

/**
 * A run comes back to the owner only when it cannot go on by itself. `iteration-limit` is raised by runs recorded
 * before rounds became unlimited (2026-11-30); it is still shown as it was meant then.
 */
const ESCALATION_REASONS: Readonly<Record<Escalation["reason"], string>> = {
	"iteration-limit": "The stage used every review round an older run allowed, without passing",
	"check-error": "A check could not be run",
	"agent-failure": "An agent failed and could not continue",
	budget: "The stage reached the cost limit set for it",
};

type EscalationChoice = EscalationResolution["action"] | "retry-review";

export function EscalationModal({ slug, escalation, stage, onClose }: { slug: string; escalation: Escalation; stage?: StageState; onClose: () => void }): ReactNode {
	const [note, setNote] = useState("");
	const [decidedBy] = useOwnerName();
	const [busy, setBusy] = useState<EscalationChoice>();
	const [error, setError] = useState<unknown>();
	const overrideOn = stage?.reviewDespiteChecks !== undefined;
	// A check that could not run is not reviewed past, so the choice is offered for the other reasons only.
	const offerReview = !overrideOn && escalation.reason !== "check-error" && (stage === undefined || canReviewDespiteChecks(stage));

	async function resolve(choice: EscalationChoice): Promise<void> {
		setBusy(choice);
		setError(undefined);
		try {
			const guidance = note.trim();
			const action = choice === "retry-review" ? "retry" : choice;
			const answer = await api.resolveEscalation(slug, {
				escalationId: escalation.id,
				action,
				...(guidance ? { note: guidance } : {}),
				...(choice === "retry-review" ? { reviewDespiteChecks: true, ...(decidedBy.trim() ? { decidedBy: decidedBy.trim() } : {}) } : {}),
			});
			if (!answer.accepted) throw new Error(answer.reason ?? "The server did not accept the answer");
			onClose();
		} catch (failure) {
			setError(failure);
			setBusy(undefined);
		}
	}

	return (
		<Modal
			wide
			title={`Stage “${escalation.stageKey}” needs your decision`}
			onClose={onClose}
			footer={
				<>
					<Button busy={busy === "stop"} disabled={busy !== undefined} onClick={() => void resolve("stop")}>
						Stop the run
					</Button>
					<Button busy={busy === "accept-as-is"} disabled={busy !== undefined} onClick={() => void resolve("accept-as-is")}>
						Accept as is
					</Button>
					{offerReview ? (
						<Button busy={busy === "retry-review"} disabled={busy !== undefined} onClick={() => void resolve("retry-review")}>
							Retry and let the critics review despite failing checks
						</Button>
					) : null}
					<Button variant="primary" busy={busy === "retry"} disabled={busy !== undefined} onClick={() => void resolve("retry")}>
						Retry with guidance
					</Button>
				</>
			}
		>
			<div className="stack">
				<p>
					<Badge tone="warning" icon="alert">
						{escalation.reason}
					</Badge>{" "}
					<strong>{ESCALATION_REASONS[escalation.reason] ?? escalation.reason}.</strong>
				</p>
				<p className="prose">{escalation.summary}</p>
				{escalation.open.length > 0 ? (
					<div>
						<h3 className="ev-label">Still open</h3>
						<ul className="plain-list">
							{escalation.open.map((ref, index) => (
								<li key={index}>
									<RefLink slug={slug} at={ref} />
								</li>
							))}
						</ul>
					</div>
				) : null}
				<Field label="Guidance for the generator" hint="Used when you retry; recorded as your decision either way.">
					<textarea className="ev-input textarea" rows={4} value={note} data-autofocus onChange={(event) => setNote(event.target.value)} />
				</Field>
				{overrideOn ? (
					<p>
						<Badge tone="warning" icon="alert" title={stage ? overrideTitle(stage) : undefined}>
							Critics review despite failing checks
						</Badge>{" "}
						is on for this stage: a retry goes to the critics even while checks fail. Turn it off on the stage in the Stages list.
					</p>
				) : null}
				<p className="ev-muted">
					{offerReview ? "Retry and let the critics review also turns on “review even when checks fail” for this stage, so the critics see the work and suggest fixes while checks still fail; the stage still passes only once every check passes. " : ""}
					Retry continues the stage with your guidance. Accept as is lets the run continue with the open items recorded. Closing this window decides nothing: the run keeps
					waiting.
				</p>
				{error ? <ErrorPanel compact title="Your answer was not accepted" error={error} /> : null}
			</div>
		</Modal>
	);
}

/* ---------- Screen ---------- */

const GATE_PACKAGE = "gate/package.json";

/** True when `path` matches a required-artifact pattern in which `*` stands for one path segment (or part of one). */
function matchesPattern(pattern: string, path: string): boolean {
	const source = pattern
		.split("*")
		.map((literal) => literal.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
		.join("[^/]*");
	return new RegExp(`^${source}$`).test(path);
}

/** True when the current stage's main artifact can only be named by looking at the files that exist. */
export function needsListing(requirements: readonly StageRequirement[], run: RunState): boolean {
	const state = run.stages.find((stage) => stage.key === run.currentStage);
	const requirement = requirements.find((entry) => entry.stage === state?.stage);
	return requirement !== undefined && requirement.stage !== "gate" && requirement.artifacts.length > 0 && requirement.artifacts.every((artifact) => artifact.pattern.includes("*"));
}

/**
 * The artifact a whole-stage comment is attached to. In order: the first required artifact of a specific kind that
 * names one file (the schematic, not the `.kicad_pro` listed before it), then any required artifact that names one
 * file, then the newest existing file that matches a required pattern (`release/<revision>/manifest.json`).
 * At the gate it is the package the owner is deciding on; the decision file does not exist until they have decided.
 */
export function mainArtifact(requirements: readonly StageRequirement[], run: RunState, slug: string, existing: readonly ArtifactEntry[] = []): ArtifactRef | undefined {
	const state = run.stages.find((stage) => stage.key === run.currentStage);
	const requirement = requirements.find((entry) => entry.stage === state?.stage);
	if (!state || !requirement) return undefined;
	const at = (path: string): ArtifactRef => ({ path, anchor: { kind: "artifact" } });
	if (requirement.stage === "gate") return at(GATE_PACKAGE);
	const required = requirement.artifacts.map((artifact) => ({ kind: artifact.kind, path: artifact.pattern.replaceAll("{slug}", slug).replaceAll("{item}", state.item ?? "") }));
	const exact = required.filter((artifact) => !artifact.path.includes("*"));
	const named = exact.find((artifact) => artifact.kind !== "other") ?? exact[0];
	if (named) return at(named.path);
	for (const artifact of required) {
		const matches = existing.filter((entry) => matchesPattern(artifact.path, entry.path));
		const newest = matches.reduce<ArtifactEntry | undefined>((best, entry) => (best === undefined || entry.updatedAt > best.updatedAt ? entry : best), undefined);
		if (newest) return at(newest.path);
	}
	return undefined;
}

/** A revision run starts after the gate unless the owner picks an earlier or later stage. */
const FIRST_AFTER_GATE: StageId = STAGE_IDS[STAGE_IDS.indexOf("gate") + 1] ?? STAGE_IDS[0];

function RunControls({ slug, run }: { slug: string; run: RunState }): ReactNode {
	const store = useProjectStore();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const [fromStage, setFromStage] = useState<StageId>(FIRST_AFTER_GATE);
	const active = isRunActive(run);

	async function act(action: () => Promise<{ project: Parameters<typeof store.setProject>[0]; run: RunState }>): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			const response = await action();
			store.setProject(response.project, response.run);
		} catch (failure) {
			setError(failure);
		}
		setBusy(false);
	}

	return (
		<div className="run-controls">
			{error ? <ErrorPanel compact title={active ? "The run was not stopped" : "The run did not start"} error={error} /> : null}
			{active ? (
				<Button busy={busy} onClick={() => void act(() => api.stopRun(slug))}>
					<Icon name="stop" /> Stop
				</Button>
			) : run.status === "completed" ? (
				<>
					<label className="ev-field">
						Re-run from
						<select className="ev-input" value={fromStage} onChange={(event) => setFromStage(event.target.value as StageId)}>
							{STAGE_IDS.filter((stage) => stage !== "gate").map((stage) => (
								<option key={stage} value={stage}>
									{stage}
								</option>
							))}
						</select>
					</label>
					<Button busy={busy} onClick={() => void act(() => api.startRun(slug, { fromStage }))}>
						<Icon name="play" /> Start revision run
					</Button>
				</>
			) : (
				<Button variant="primary" busy={busy} onClick={() => void act(() => api.startRun(slug))}>
					<Icon name="play" /> {run.status === "idle" ? "Start" : "Start again"}
				</Button>
			)}
		</div>
	);
}

/** What the "Now" card says while no agent can be at work. */
function quietText(run: RunState): string {
	const detail = run.detail ? ` ${run.detail}.` : "";
	switch (run.status) {
		case "idle":
			return "Nothing is running yet. Start the run to begin with the intake.";
		case "awaiting-gate":
			return "The run waits at the gate for your decision; no agent is working.";
		case "awaiting-human":
			return "The run waits for you; no agent is working.";
		case "completed":
			return `The run is complete.${detail}`;
		case "failed":
			return `The run failed.${detail}`;
		default:
			return `The run is stopped, so no agent is working.${detail}`;
	}
}

/** How often a running project asks whether a model request is waiting for a provider limit. */
const LIMIT_POLL_MS = 20_000;

export default function Run({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const store = useProjectStore();
	const stages = useAsync(() => api.stages(), []);
	// Feature titles name the per-feature stages; a project without the file names them by their keys.
	const features = useAsync(() => api.projectFile<readonly FeatureEntry[]>(slug, "spec/features.json").then((list) => (Array.isArray(list) ? list : []), () => []), [slug]);
	const run = live.run;
	// With features designed in parallel, one feature's escalation waits while the others keep working.
	const escalation = run !== undefined && isRunActive(run) ? run.escalation : undefined;
	const queued = escalation === undefined ? [] : (run?.escalationQueue ?? []);
	const [dismissed, setDismissed] = useState<string>();
	const [commentOn, setCommentOn] = useState<ArtifactRef>();

	// A new escalation always opens its window, even if an earlier one was closed without an answer.
	useEffect(() => {
		if (escalation === undefined) setDismissed(undefined);
	}, [escalation]);

	const listing = run !== undefined && stages.data !== undefined && needsListing(stages.data.stages, run);
	// Only a stage whose required artifacts are all patterns (release) needs the list of files to name its main one.
	const existing = useAsync(() => (listing ? api.artifacts(slug) : Promise.resolve(undefined)), [slug, listing, listing ? live.versions.artifacts : 0]);

	// A request held back by a provider limit is known to the server's model settings, not to the run's events.
	const running = run?.status === "running" || (run?.status === "awaiting-human" && (run.live?.length ?? 0) > 0);
	const [limitTick, setLimitTick] = useState(0);
	useEffect(() => {
		if (!running) return undefined;
		const timer = setInterval(() => setLimitTick((value) => value + 1), LIMIT_POLL_MS);
		return () => clearInterval(timer);
	}, [running]);
	const models = useAsync(() => (running ? api.models().catch(() => undefined) : Promise.resolve(undefined)), [running, limitTick]);

	if (!run) return null;
	const target = stages.data ? mainArtifact(stages.data.stages, run, slug, listing ? existing.data?.entries : undefined) : undefined;
	const commentBlocked = listing ? "Available once this stage has written its first file" : "Available while a stage with a main artifact is current";

	const titleOf = stageTitles(run, stages.data?.stages ?? []);
	const current = run.stages.find((stage) => stage.key === run.currentStage);

	return (
		<div className="page lv">
			<PageHeader
				title="Live activity"
				lead={run.status === "idle" ? "The run has not been started." : "What the run is doing now: the agents at work, each step they finish, and where every stage stands."}
				meta={
					<>
						<StatusBadge table={RUN_STATUS} status={run.status} />
						{current ? (
							<span>
								at{" "}
								<Link className="ev-link" to={routes.stage(slug, current.key)}>
									{stageName(current, features.data ?? []).item ?? current.title}
								</Link>
							</span>
						) : null}
						<span>
							updated {formatTime(run.updatedAt)} · cost <strong className="lv-money">{formatMoney(run.costUsd)}</strong>
						</span>
					</>
				}
				actions={<RunControls slug={slug} run={run} />}
			/>
			{escalation ? (
				<div className="banner banner--warning lv-banner" role="alert">
					<Icon name="alert" />
					<span>
						<strong>Stage “{escalation.stageKey}” cannot go on by itself and waits for you.</strong> {ESCALATION_REASONS[escalation.reason] ?? escalation.reason}.
						{queued.length > 0 ? ` Then ${queued.length} more: ${queued.map((entry) => `“${entry.stageKey}”`).join(", ")}.` : ""}
					</span>
					<Button variant="primary" onClick={() => setDismissed(undefined)}>
						Decide
					</Button>
				</div>
			) : null}
			{running && models.data ? <LimitWaitBanner waits={models.data.waiting} /> : null}
			<div className="lv__grid">
				<div className="lv__main">
					<section className="section lv-now" aria-labelledby="now">
						<h2 id="now" className="section__title">
							Now
						</h2>
						{running ? (
							<LiveAgents slug={slug} run={run} agents={live.agents} lastActivityAt={live.lastActivityAt} waits={models.data?.waiting} />
						) : (
							<p className="lv-now__quiet">
								<Icon name={run.status === "failed" ? "alert" : run.status === "completed" ? "check" : run.status === "awaiting-gate" ? "person" : "stop"} />
								<span>{quietText(run)}</span>
							</p>
						)}
						<div className="lv-now__comment">
							<Button disabled={!target} onClick={() => target && setCommentOn(target)} title={target ? `Comment on ${target.path}` : commentBlocked}>
								<Icon name="comment" /> Comment on the current stage
							</Button>
							<span className="lv-now__target ev-muted">{target ? <>goes to <span className="ev-ref">{target.path}</span></> : `${commentBlocked}.`}</span>
						</div>
					</section>
					<ActivityFeed slug={slug} activity={live.activity} titleOf={titleOf} running={running} />
				</div>
				<section className="section lv-stages" aria-labelledby="stages">
					<div className="section__head">
						<h2 id="stages" className="section__title">
							Stages
						</h2>
						<Link className="ev-link" to={routes.overview(slug)}>
							Overview
						</Link>
					</div>
					<Async state={stages} what="the stage list">
						{(data) => <Timeline slug={slug} run={run} requirements={data.stages} agents={live.agents} upstream={live.upstream} features={features.data ?? []} />}
					</Async>
				</section>
			</div>
			{escalation && dismissed !== escalation.id ? <EscalationModal slug={slug} escalation={escalation} stage={run.stages.find((entry) => entry.key === escalation.stageKey)} onClose={() => setDismissed(escalation.id)} /> : null}
			{commentOn ? <FeedbackDialog slug={slug} target={commentOn} onClose={() => setCommentOn(undefined)} onPosted={(item) => store.addFeedback(item)} /> : null}
		</div>
	);
}
