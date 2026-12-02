import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TranscriptItem } from "@eisler/contracts";
import { api } from "../api.js";
import { routes } from "../links.js";
import { AgentLiveCard, ROLE_LABELS, useNow } from "../live.js";
import { Link, navigate, scrollToElement, useLocation, useScrollToHash, useSearchParam } from "../router.js";
import { useProjectLive } from "../store.js";
import { argsSummary, callFailed, isCheckTool, readerRounds, roundCounts, stepFailed, type ReaderFilter, type ReaderRound, type ReaderStep, type ToolCall } from "../transcriptModel.js";
import { Badge, Button, Empty, ErrorPanel, Icon, Loading, PageHeader, cx, formatTime } from "../ui.js";

/** Entries per request. The reader loads the whole conversation so rounds and filters cover all of it. */
const PAGE = 500;

const FILTERS: readonly { readonly id: ReaderFilter; readonly label: string }[] = [
	{ id: "all", label: "Everything" },
	{ id: "answers", label: "Answers" },
	{ id: "tools", label: "Tool calls" },
	{ id: "checks", label: "Check results" },
	{ id: "errors", label: "Errors" },
];

function isFilter(value: string | undefined): value is ReaderFilter {
	return FILTERS.some((filter) => filter.id === value);
}

/** Replaces one query parameter of the current address without a new history entry. */
function setParam(name: string, value: string | undefined): void {
	const params = new URLSearchParams(window.location.search);
	if (value === undefined) params.delete(name);
	else params.set(name, value);
	const text = params.toString();
	navigate(`${window.location.pathname}${text === "" ? "" : `?${text}`}`, { replace: true });
}

function Reasoning({ item }: { item: TranscriptItem }): ReactNode {
	if (!item.thinking) return null;
	return (
		<details className="reader__reasoning">
			<summary>Reasoning ({item.thinking.length.toLocaleString()} characters)</summary>
			<pre className="transcript__text">{item.thinking}</pre>
		</details>
	);
}

/** One tool call: a single line (name, what it was called on, outcome); the result opens below it. */
function CallLine({ call, open }: { call: ToolCall; open: boolean }): ReactNode {
	const failed = callFailed(call);
	const summary = argsSummary(call.args);
	return (
		<details className={cx("reader__call", failed && "reader__call--error")} open={open} id={call.result ? `e-${call.result.entryId}` : undefined}>
			<summary className="reader__call-line">
				<Icon name={failed ? "cross" : call.result ? "check" : "clock"} />
				<code className="reader__call-name">{call.name}</code>
				<span className="reader__call-args">{summary}</span>
				<span className="ev-muted reader__call-size">{call.result ? `${call.result.text.length.toLocaleString()} chars` : "no result yet"}</span>
			</summary>
			{call.args !== "" && call.args !== "{}" ? <pre className="reader__args">{call.args}</pre> : null}
			{call.result ? <pre className="transcript__text reader__result">{call.result.text}</pre> : null}
		</details>
	);
}

function stepVisible(step: ReaderStep, filter: ReaderFilter): boolean {
	if (filter === "all") return true;
	if (step.kind === "compaction" || step.kind === "system") return false;
	if (filter === "errors") return stepFailed(step);
	if (step.kind === "orphan") return filter === "tools" || (filter === "checks" && isCheckTool(step.item.tool?.name ?? ""));
	if (filter === "answers") return step.prose !== "" || step.item.error !== undefined;
	if (filter === "tools") return step.calls.length > 0;
	return step.calls.some((call) => isCheckTool(call.name));
}

function Step({ step, filter }: { step: ReaderStep; filter: ReaderFilter }): ReactNode {
	if (step.kind === "compaction") {
		return (
			<details className="reader__marker" id={`e-${step.item.entryId}`}>
				<summary>
					<Icon name="cycle" /> The history was compacted here — the agent works from this summary on
				</summary>
				<pre className="transcript__text">{step.item.text}</pre>
			</details>
		);
	}
	if (step.kind === "system") return null;
	if (step.kind === "orphan") return <CallLine call={{ name: step.item.tool?.name ?? "tool", args: "", result: step.item }} open={filter === "errors"} />;
	const { item } = step;
	const calls = filter === "checks" ? step.calls.filter((call) => isCheckTool(call.name)) : filter === "errors" ? step.calls.filter(callFailed) : step.calls;
	const showProse = filter !== "tools" && filter !== "checks";
	return (
		<div className="reader__step" id={`e-${item.entryId}`}>
			{showProse && step.prose !== "" ? (
				<div className="reader__answer">
					<pre className="transcript__text">{step.prose}</pre>
				</div>
			) : null}
			{showProse ? <Reasoning item={item} /> : null}
			{item.error ? <p className="transcript__note transcript__note--error">The model request failed: {item.error}</p> : null}
			{item.interrupted ? (
				<p className="transcript__note">
					<Badge tone="warning" icon="alert">
						interrupted
					</Badge>{" "}
					This answer was cut off (a stop or a restart of the service); the request was sent again.
				</p>
			) : null}
			{filter !== "answers" && calls.length > 0 ? (
				<div className="reader__calls">
					{calls.map((call, index) => (
						<CallLine key={index} call={call} open={filter === "checks" || (filter === "errors" && callFailed(call))} />
					))}
				</div>
			) : null}
		</div>
	);
}

function RoundSection({ round, filter }: { round: ReaderRound; filter: ReaderFilter }): ReactNode {
	const steps = round.steps.filter((step) => stepVisible(step, filter));
	const opening = round.opening;
	const showOpening = opening !== undefined && (filter === "all" || filter === "checks" || (filter === "answers" && round.kind === "brief"));
	return (
		<section className="reader__round" id={`round-${round.index}`} aria-labelledby={`round-${round.index}-title`}>
			<header className="reader__round-head">
				<h2 id={`round-${round.index}-title`} className="reader__round-title">
					{round.title}
				</h2>
				<span className="ev-muted">{round.at ? formatTime(round.at) : ""}</span>
			</header>
			{showOpening ? (
				<details className="reader__opening" open={round.kind === "feedback" && filter === "checks"} id={`e-${opening.entryId}`}>
					<summary>
						<Icon name="person" /> {round.kind === "brief" ? "The stage brief the harness gave" : round.kind === "feedback" ? "What the harness sent back: checks, progress and blocking findings" : "Message from the harness"}{" "}
						<span className="ev-muted">({opening.text.length.toLocaleString()} characters)</span>
					</summary>
					<pre className="transcript__text">{opening.text}</pre>
				</details>
			) : null}
			{steps.length === 0 && !showOpening ? <p className="ev-muted">Nothing of this kind in this round.</p> : steps.map((step, index) => <Step key={`${step.item.entryId}-${index}`} step={step} filter={filter} />)}
		</section>
	);
}

/** Loads every page of a conversation, oldest first. */
async function loadAll(slug: string, conversation: number, onProgress: (count: number) => void): Promise<TranscriptItem[]> {
	const all: TranscriptItem[] = [];
	let before: number | undefined;
	for (;;) {
		const page = (await api.transcript(slug, conversation, { before, limit: PAGE })).items;
		all.push(...page);
		onProgress(all.length);
		if (page.length < PAGE) break;
		before = Math.min(...page.map((item) => item.entryId));
	}
	return [...new Map(all.map((item) => [item.entryId, item])).values()].sort((a, b) => a.entryId - b.entryId);
}

/**
 * One conversation read like a document: each round a section, a sticky bar to jump between rounds and to filter by
 * kind, every tool call one line that opens to its arguments and result. One scroll area: the page's.
 */
export default function Transcript({ slug, conversation }: { slug: string; conversation: number }): ReactNode {
	const live = useProjectLive();
	const { count } = useLocation();
	const [items, setItems] = useState<readonly TranscriptItem[]>();
	const [loaded, setLoaded] = useState(0);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const valid = Number.isInteger(conversation);
	const filterParam = useSearchParam("show");
	const filter: ReaderFilter = isFilter(filterParam) ? filterParam : "all";
	const roundParam = Number.parseInt(useSearchParam("round") ?? "", 10);

	async function load(): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			setItems(await loadAll(slug, conversation, setLoaded));
		} catch (failure) {
			setError(failure);
		}
		setBusy(false);
	}

	useEffect(() => {
		setItems(undefined);
		if (valid) void load();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [slug, conversation]);

	// Entries are committed when an answer or a tool call ends, which is when the agent's phase changes.
	const agent = live.agents.find((entry) => entry.conversationId === conversation);
	const phase = agent ? `${agent.phase}@${agent.since}` : "idle";
	const now = useNow(agent !== undefined);
	useEffect(() => {
		if (valid && items !== undefined) void appendNewest();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [phase]);

	async function appendNewest(): Promise<void> {
		try {
			const page = (await api.transcript(slug, conversation, { limit: PAGE })).items;
			const first = Math.min(...page.map((item) => item.entryId));
			setItems((previous) => [...(previous ?? []).filter((item) => item.entryId < first), ...[...page].sort((a, b) => a.entryId - b.entryId)]);
		} catch {
			// Refresh reports a failure; a missed background refresh is retried at the next change.
		}
	}

	const rounds = useMemo(() => readerRounds(items ?? []), [items]);
	const counts = useMemo(() => rounds.map(roundCounts), [rounds]);
	const totals = useMemo(() => counts.reduce((sum, value) => ({ answers: sum.answers + value.answers, tools: sum.tools + value.tools, checks: sum.checks + value.checks, errors: sum.errors + value.errors }), { answers: 0, tools: 0, checks: 0, errors: 0 }), [counts]);

	// `?round=N` (a gate round, as the harness numbers them) opens at that round's section.
	const jumped = useRef<string>("");
	useEffect(() => {
		if (items === undefined || !Number.isInteger(roundParam)) return;
		const key = `${roundParam}|${count}`;
		if (jumped.current === key) return;
		jumped.current = key;
		const target = rounds.find((round) => round.gateRound === roundParam) ?? rounds.find((round) => round.index === roundParam);
		if (!target) return;
		// Again once the sections above have been laid out at their real height (they start as estimates).
		const jump = (): void => {
			const section = document.getElementById(`round-${target.index}`);
			if (section) scrollToElement(section);
		};
		jump();
		const timers = [250, 800].map((delay) => window.setTimeout(jump, delay));
		return () => timers.forEach((timer) => window.clearTimeout(timer));
	}, [items, rounds, roundParam, count]);
	useScrollToHash(items !== undefined);

	const stage = live.run?.stages.find((candidate) => candidate.conversations.some((entry) => entry.conversationId === conversation));
	const role = stage?.conversations.find((entry) => entry.conversationId === conversation)?.role;
	const siblings = stage?.conversations ?? [];

	if (!valid) return <Empty title="There is no such conversation">Open a transcript from a stage on the Run screen.</Empty>;
	return (
		<div className="page reader">
			<PageHeader
				title={role ? `${ROLE_LABELS[role] ?? role} · ${stage?.title ?? ""}` : `Conversation #${conversation}`}
				lead={
					<>
						Conversation #{conversation}
						{stage ? (
							<>
								{" "}
								of stage <Link className="ev-link" to={routes.reviews(slug, stage.key)}>{stage.key}</Link>
							</>
						) : null}
						. Every round as a section; every tool call one line that opens to what it was given and what it answered.
					</>
				}
				actions={
					<Button busy={busy} onClick={() => void load()}>
						Refresh
					</Button>
				}
			/>
			{siblings.length > 1 ? (
				<nav className="chips reader__siblings" aria-label="Other conversations of this stage">
					<span className="ev-muted">Same stage:</span>
					{siblings.map((entry) => (
						<Link key={entry.conversationId} className={cx("chip", entry.conversationId === conversation && "chip--current")} to={routes.transcript(slug, entry.conversationId)} aria-current={entry.conversationId === conversation ? "page" : undefined}>
							{ROLE_LABELS[entry.role] ?? entry.role} #{entry.conversationId}
						</Link>
					))}
				</nav>
			) : null}
			{error ? <ErrorPanel title="Could not load the transcript" error={error} onRetry={() => void load()} /> : null}
			{items === undefined ? (
				error ? null : (
					<Loading what="the conversation" detail={loaded > 0 ? `${loaded.toLocaleString()} entries so far` : undefined} />
				)
			) : items.length === 0 && !agent ? (
				<Empty title="This conversation is empty">Entries appear once the agent has been given its task.</Empty>
			) : (
				<>
					<div className="reader__bar" role="toolbar" aria-label="Rounds and filters">
						<div className="reader__rounds">
							<span className="ev-label">Rounds</span>
							{rounds.map((round, index) => (
								<a
									key={round.index}
									className="chip"
									href={`#round-${round.index}`}
									title={`${round.title} — ${counts[index]?.tools ?? 0} tool calls, ${counts[index]?.errors ?? 0} errors`}
									onClick={(event) => {
										event.preventDefault();
										const section = document.getElementById(`round-${round.index}`);
										if (section) scrollToElement(section);
									}}
								>
									{round.kind === "brief" ? "Task" : round.gateRound !== undefined ? `R${round.gateRound}` : `#${round.index}`}
									{(counts[index]?.errors ?? 0) > 0 ? <span className="chip__flag" aria-label="has errors" /> : null}
								</a>
							))}
						</div>
						<div className="segmented" role="radiogroup" aria-label="Show">
							{FILTERS.map((option) => (
								<button
									key={option.id}
									type="button"
									role="radio"
									aria-checked={filter === option.id}
									className={cx("segmented__item", filter === option.id && "segmented__item--on")}
									onClick={() => setParam("show", option.id === "all" ? undefined : option.id)}
								>
									{option.label}
									{option.id === "all" ? null : <span className="ev-count">{totals[option.id]}</span>}
								</button>
							))}
						</div>
					</div>
					<div className="reader__doc">
						{rounds.map((round) => (
							<RoundSection key={round.index} round={round} filter={filter} />
						))}
					</div>
					{agent ? (
						<div className="transcript__live">
							<p className="ev-label">Now — not part of the transcript until it is finished</p>
							<AgentLiveCard slug={slug} agent={agent} now={now} linked={false} />
						</div>
					) : null}
				</>
			)}
		</div>
	);
}
