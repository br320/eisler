import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { STAGE_IDS } from "@eisler/contracts";
import type { AgentLive, AgentRole, ArtifactEntry, ArtifactRef, Escalation, EscalationResolution, RunState, StageId, StageRequirement, StageState } from "@eisler/contracts";
import { api } from "../api.js";
import { FeedbackDialog, LimitWaitBanner, RefLink } from "../components.js";
import { routes } from "../links.js";
import { LiveAgents, ROLE_LABELS, agentStatus } from "../live.js";
import { Link } from "../router.js";
import { isRunActive, useProjectLive, useProjectStore, type ActivityItem } from "../store.js";
import { Async, Badge, Button, CHECK_STATUS, Empty, ErrorPanel, Field, Icon, Modal, PageHeader, STAGE_STATUS, StatusBadge, VERDICT_STATUS, VirtualList, cx, formatTime, look, useAsync, useOwnerName } from "../ui.js";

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
			<Button variant="quiet" className="stage__override-button" onClick={() => setOpen(true)} title={on ? overrideTitle(state) : "Let the critics review this stage although checks fail"}>
				{on ? "Turn off" : "Review even when checks fail…"}
			</Button>
			{open ? <ReviewOverrideDialog slug={slug} state={state} onClose={() => setOpen(false)} /> : null}
		</div>
	);
}

/* ---------- Timeline ---------- */

/**
 * Centres `row` in the stage list when the list scrolls by itself (desktop). Below 1024 px the list scrolls with the
 * page, and `scrollIntoView` would scroll the whole page past its header, run controls and banners, so nothing moves.
 */
function revealInStageList(row: HTMLElement): void {
	const list = row.closest<HTMLElement>(".run__stages");
	if (!list || list.scrollHeight <= list.clientHeight || getComputedStyle(list).overflowY === "visible") return;
	const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
	list.scrollTop += offset - (list.clientHeight - row.offsetHeight) / 2;
}

function StageRow({ slug, state, nested, agents }: { slug: string; state: StageState; nested?: boolean; agents: readonly AgentLive[] }): ReactNode {
	const working = state.status === "generating" || state.status === "checking" || state.status === "reviewing";
	const row = useRef<HTMLLIElement>(null);
	// The stage being worked on is what the owner came to see: bring it into view when the screen opens.
	useEffect(() => {
		if (working && row.current) revealInStageList(row.current);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	return (
		<li ref={row} className={cx("stage", nested && "stage--nested", working && "stage--current")} data-stage={state.key} data-status={state.status}>
			<div className="stage__head">
				<StatusBadge table={STAGE_STATUS} status={state.status} />
				<span className="stage__title">{nested ? (state.item ?? state.title) : state.title}</span>
				{state.iteration > 0 ? (
					<span className="stage__iteration" title="Generator → checks → critics rounds; the limit moves when you retry or redirect">
						iteration {state.iteration} / {state.maxIterations}
					</span>
				) : null}
			</div>
			{state.checks.length + state.reviews.length + state.conversations.length > 0 ? (
				<div className="stage__chips">
					{state.checks.map((check) => (
						<Badge key={check.checkId} tone={look(CHECK_STATUS, check.status).tone} icon={look(CHECK_STATUS, check.status).icon} title={check.summary ?? `${check.checkId}: ${look(CHECK_STATUS, check.status).label}`}>
							{check.checkId} {look(CHECK_STATUS, check.status).label}
						</Badge>
					))}
					{state.reviews.map((review) => (
						<Badge key={review.critic} tone={look(VERDICT_STATUS, review.verdict).tone} icon={look(VERDICT_STATUS, review.verdict).icon} title={`${review.total} finding${review.total === 1 ? "" : "s"}, ${review.blocking} blocking`}>
							{review.critic} critic: {look(VERDICT_STATUS, review.verdict).label}
							{review.verdict !== "pending" && review.blocking > 0 ? ` · ${review.blocking} blocking` : ""}
						</Badge>
					))}
					{state.conversations.length > 0 ? (
						<span className="stage__agents">
							{state.conversations.map((conversation) => {
								const agent = agents.find((entry) => entry.conversationId === conversation.conversationId);
								const doing = agent ? agentStatus(agent, Date.now()).label.toLowerCase() : conversation.active ? "active" : undefined;
								return (
									<Link key={conversation.conversationId} className="ev-link stage__agent" to={routes.transcript(slug, conversation.conversationId)} title={`Transcript of the ${ROLE_LABELS[conversation.role].toLowerCase()}${doing ? ` (${doing} now)` : ""}`}>
										{agent ? <span className="ev-spinner live__spinner" aria-hidden="true" /> : null}
										{ROLE_LABELS[conversation.role]} #{conversation.conversationId}
									</Link>
								);
							})}
						</span>
					) : null}
				</div>
			) : null}
			{canReviewDespiteChecks(state) ? <ReviewOverride slug={slug} state={state} /> : null}
		</li>
	);
}

function PendingRow({ requirement }: { requirement: StageRequirement }): ReactNode {
	return (
		<li className="stage" data-stage={requirement.stage} data-status="pending">
			<div className="stage__head">
				<StatusBadge table={STAGE_STATUS} status="pending" />
				<span className="stage__title">{requirement.title}</span>
				{requirement.perFeature ? <span className="ev-muted">once per feature</span> : null}
			</div>
		</li>
	);
}

function Timeline({ slug, run, requirements, agents }: { slug: string; run: RunState; requirements: readonly StageRequirement[]; agents: readonly AgentLive[] }): ReactNode {
	const known = new Set<string>(requirements.map((requirement) => requirement.stage));
	const orphans = run.stages.filter((state) => !known.has(state.stage));
	return (
		<ol className="timeline" aria-label="Stages">
			{requirements.map((requirement) => {
				const states = run.stages.filter((state) => state.stage === requirement.stage);
				if (states.length === 0) return <PendingRow key={requirement.stage} requirement={requirement} />;
				if (!requirement.perFeature) return states.map((state) => <StageRow key={state.key} slug={slug} state={state} agents={agents} />);
				return (
					<li key={requirement.stage} className="stage stage--group">
						<div className="stage__head">
							<span className="stage__title">{requirement.title}</span>
							<span className="ev-muted">
								{states.length} feature{states.length === 1 ? "" : "s"}
							</span>
						</div>
						<ol className="timeline timeline--nested">
							{states.map((state) => (
								<StageRow key={state.key} slug={slug} state={state} agents={agents} nested />
							))}
						</ol>
					</li>
				);
			})}
			{orphans.map((state) => (
				<StageRow key={state.key} slug={slug} state={state} agents={agents} />
			))}
		</ol>
	);
}

/* ---------- Activity feed ---------- */

type FeedRow =
	| { readonly kind: "head"; readonly key: string; readonly conversationId: number; readonly role: AgentRole; readonly stageKey: string }
	| { readonly kind: "text"; readonly key: string; readonly role: AgentRole; readonly at: string; readonly text: string }
	| { readonly kind: "tool"; readonly key: string; readonly role: AgentRole; readonly at: string; readonly name: string; readonly summary?: string; readonly state: "running" | "done" | "error" };

const FEED_ROW_HEIGHT = 26;

/**
 * One row per text block and per tool call (start and end folded together), with a heading where the speaker changes.
 * Activity carries no call id, so an end is paired with the oldest open call of the same tool in the same
 * conversation: right for sequential calls and for parallel calls that finish in the order they started.
 */
export function feedRows(activity: readonly ActivityItem[], conversation: number | undefined): FeedRow[] {
	const rows: FeedRow[] = [];
	const openTools = new Map<string, number[]>();
	let speaker: number | undefined;
	for (const item of activity) {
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
function feedRowText(row: Exclude<FeedRow, { kind: "head" }>): string {
	if (row.kind === "text") return row.text;
	const state = { running: "running…", done: "done", error: "failed" }[row.state];
	return `${row.name}${row.summary ? ` — ${row.summary}` : ""} (${state})`;
}

function FeedLine({ slug, row, selected, onSelect }: { slug: string; row: FeedRow; selected: boolean; onSelect: (key: string) => void }): ReactNode {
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
		<button type="button" className={className} title={feedRowText(row)} aria-pressed={selected} onClick={() => onSelect(row.key)}>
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

function FeedDetail({ row, onClose }: { row: Exclude<FeedRow, { kind: "head" }>; onClose: () => void }): ReactNode {
	const box = useRef<HTMLDivElement>(null);
	// On a phone the list fills the screen, so the text below it would open out of sight.
	useEffect(() => {
		box.current?.scrollIntoView?.({ block: "nearest" });
	}, [row.key]);
	return (
		<div ref={box} className="feed__detail" role="status" aria-label="Full text of the selected step">
			<p className="feed__detail-text">
				<span className="feed__time">{clock(row.at)}</span> <span className="ev-muted">{ROLE_LABELS[row.role]}</span> {feedRowText(row)}
			</p>
			<Button variant="quiet" aria-label="Close the full text" onClick={onClose}>
				<Icon name="cross" />
			</Button>
		</div>
	);
}

function ActivityFeed({ slug, activity, running, now }: { slug: string; activity: readonly ActivityItem[]; running: boolean; now: ReactNode }): ReactNode {
	const [conversation, setConversation] = useState<number>();
	const [selectedKey, setSelectedKey] = useState<string>();
	const speakers = useMemo(() => {
		const seen = new Map<number, AgentRole>();
		for (const item of activity) seen.set(item.conversationId, item.role);
		return [...seen.entries()];
	}, [activity]);
	const rows = useMemo(() => feedRows(activity, conversation), [activity, conversation]);
	const selected = rows.find((row): row is Exclude<FeedRow, { kind: "head" }> => row.key === selectedKey && row.kind !== "head");
	const select = (key: string): void => setSelectedKey((current) => (current === key ? undefined : key));
	return (
		<section className="section feed" aria-labelledby="activity">
			<div className="section__head">
				<h2 id="activity" className="section__title">
					Activity
				</h2>
				<div className="ev-tabs" role="tablist" aria-label="Conversation">
					<button type="button" role="tab" className="ev-tab" aria-selected={conversation === undefined} onClick={() => setConversation(undefined)}>
						All
					</button>
					{speakers.map(([id, role]) => (
						<button key={id} type="button" role="tab" className="ev-tab" aria-selected={conversation === id} onClick={() => setConversation(id)}>
							{ROLE_LABELS[role]} #{id}
						</button>
					))}
				</div>
			</div>
			{now}
			{rows.length === 0 ? (
				<Empty title={running ? "No finished step yet" : "Nothing yet"}>{running ? "Each answer an agent finishes and every tool it calls is listed here. What it is doing right now is shown above." : "Activity appears here while a run is working. Past conversations are linked from each stage."}</Empty>
			) : (
				<VirtualList className="feed__list" label="Agent activity" items={rows} rowHeight={FEED_ROW_HEIGHT} stickToEnd render={(row) => <FeedLine key={row.key} slug={slug} row={row} selected={row.key === selectedKey} onSelect={select} />} />
			)}
			{selected ? <FeedDetail row={selected} onClose={() => setSelectedKey(undefined)} /> : null}
		</section>
	);
}

/* ---------- Escalation ---------- */

const ESCALATION_REASONS: Readonly<Record<Escalation["reason"], string>> = {
	"iteration-limit": "The stage used all its review rounds without passing",
	"check-error": "A check could not be run",
	"agent-failure": "An agent failed and could not continue",
	budget: "The stage reached its cost limit",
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
					Retry gives the stage more rounds with your guidance. Accept as is lets the run continue with the open items recorded. Closing this window decides nothing: the run
					keeps waiting.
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

function RunControls({ slug, run }: { slug: string; run: RunState }): ReactNode {
	const store = useProjectStore();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const [fromStage, setFromStage] = useState<StageId>("schematic");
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

/** How often a running project asks whether a model request is waiting for a provider limit. */
const LIMIT_POLL_MS = 20_000;

export default function Run({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const store = useProjectStore();
	const stages = useAsync(() => api.stages(), []);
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

	return (
		<div className="page page--fill">
			<PageHeader
				title="Run"
				lead={run.detail ?? (run.status === "idle" ? "The run has not been started." : undefined)}
				actions={<RunControls slug={slug} run={run} />}
			/>
			{escalation ? (
				<div className="banner banner--warning" role="alert">
					<Icon name="alert" />
					<span>
						<strong>Stage “{escalation.stageKey}” could not converge and waits for you.</strong> {ESCALATION_REASONS[escalation.reason] ?? escalation.reason}.
						{queued.length > 0 ? ` Then ${queued.length} more: ${queued.map((entry) => `“${entry.stageKey}”`).join(", ")}.` : ""}
					</span>
					<Button variant="primary" onClick={() => setDismissed(undefined)}>
						Decide
					</Button>
				</div>
			) : null}
			{running && models.data ? <LimitWaitBanner waits={models.data.waiting} /> : null}
			<div className="run">
				<section className="section run__stages" aria-labelledby="stages">
					<h2 id="stages" className="section__title">
						Stages
					</h2>
					<Async state={stages} what="the stage list">
						{(data) => <Timeline slug={slug} run={run} requirements={data.stages} agents={live.agents} />}
					</Async>
					<div className="row run__comment">
						<Button disabled={!target} onClick={() => target && setCommentOn(target)} title={target ? `Comment on ${target.path}` : commentBlocked}>
							<Icon name="comment" /> Comment on the current stage
						</Button>
						{target ? (
							<span className="ev-muted">
								goes to <span className="ev-ref">{target.path}</span>
							</span>
						) : (
							<span className="ev-muted touch-reason">{commentBlocked}.</span>
						)}
					</div>
				</section>
				<ActivityFeed
					slug={slug}
					activity={live.activity}
					running={running}
					now={<LiveAgents slug={slug} run={run} agents={live.agents} lastActivityAt={live.lastActivityAt} waits={models.data?.waiting} />}
				/>
			</div>
			{escalation && dismissed !== escalation.id ? <EscalationModal slug={slug} escalation={escalation} stage={run.stages.find((entry) => entry.key === escalation.stageKey)} onClose={() => setDismissed(escalation.id)} /> : null}
			{commentOn ? <FeedbackDialog slug={slug} target={commentOn} onClose={() => setCommentOn(undefined)} onPosted={(item) => store.addFeedback(item)} /> : null}
		</div>
	);
}
