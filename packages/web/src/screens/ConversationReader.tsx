import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { TranscriptItem } from "@eisler/contracts";
import { api } from "../api.js";
import { Fold } from "../concept.js";
import { navigate } from "../router.js";
import { Badge, Button, ErrorPanel, Loading, cx, formatTime } from "../ui.js";

/**
 * One agent conversation, condensed: every entry is one line that opens in place; harness messages split it into
 * rounds with jump links; a filter keeps only answers, tool calls, harness messages or errors. The page is the only
 * scroll area.
 */

const PAGE = 200;

export const ENTRY_KINDS = ["all", "answers", "tools", "harness", "errors"] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];
const KIND_LABELS: Readonly<Record<EntryKind, string>> = { all: "Everything", answers: "Answers", tools: "Tool calls", harness: "Harness", errors: "Errors" };

/** `[tool call write_file {"path":…}]` → `write_file`. */
function toolCallName(text: string): string | undefined {
	return /^\[tool call ([\w.-]+)/.exec(text)?.[1];
}

export function entryKind(item: TranscriptItem): Exclude<EntryKind, "all" | "errors"> {
	if (item.role === "user" || item.role === "system") return "harness";
	if (item.role === "tool" || toolCallName(item.text) !== undefined) return "tools";
	return "answers";
}

function isError(item: TranscriptItem): boolean {
	return item.tool?.isError === true || item.error !== undefined || item.interrupted === true;
}

function matches(item: TranscriptItem, kind: EntryKind): boolean {
	if (kind === "all") return true;
	if (kind === "errors") return isError(item);
	return entryKind(item) === kind;
}

/** The first line worth reading: a tool name, a heading, or the start of the text. */
function headline(item: TranscriptItem): string {
	const call = toolCallName(item.text);
	if (call) return item.text.slice(`[tool call ${call}`.length).trim().replace(/\]$/, "").slice(0, 140) || "(no arguments)";
	const line = item.text.split("\n").find((candidate) => candidate.trim() !== "")?.replace(/^#+\s*/, "") ?? "";
	if (line !== "") return line.slice(0, 160);
	if (item.thinking) return `Reasoning only (${item.thinking.length.toLocaleString()} characters)`;
	return item.error ? `Request failed: ${item.error}` : "(no text)";
}

const ROLE_NAMES: Readonly<Record<TranscriptItem["role"], string>> = { user: "Harness", assistant: "Agent", tool: "Tool", system: "System" };

function EntryLine({ item, round }: { item: TranscriptItem; round?: number }): ReactNode {
	const call = toolCallName(item.text);
	const kind = entryKind(item);
	return (
		<li className={cx("convo__entry", `convo__entry--${kind}`)} id={round === undefined ? `entry-${item.entryId}` : `round-${round}`}>
			<Fold
				summary={
					<>
						<span className="convo__who">{round === undefined ? ROLE_NAMES[item.role] : `Round ${round}`}</span>
						{call ?? item.tool?.name ? <code className="convo__tool">{call ?? item.tool?.name}</code> : null}
						{isError(item) ? (
							<Badge tone="error" icon="cross">
								{item.interrupted ? "interrupted" : "error"}
							</Badge>
						) : null}
						<span className="convo__line">{headline(item)}</span>
					</>
				}
			>
				<p className="ev-muted convo__meta">
					#{item.entryId}
					{item.at ? ` · ${formatTime(item.at)}` : ""} · {item.text.length.toLocaleString()} characters
				</p>
				{item.thinking ? (
					<Fold summary={`Reasoning (${item.thinking.length.toLocaleString()} characters)`}>
						<pre className="convo__text">{item.thinking}</pre>
					</Fold>
				) : null}
				{item.error ? <p className="transcript__note transcript__note--error">The model request failed: {item.error}</p> : null}
				{item.text !== "" ? <pre className="convo__text">{item.text}</pre> : null}
			</Fold>
		</li>
	);
}

/** Harness messages after the brief that name a round start that round ("… not accepted yet — round 3"). */
function roundOf(item: TranscriptItem, index: number): number | undefined {
	if (item.role !== "user") return undefined;
	const stated = /round (\d+)/i.exec(item.text.slice(0, 200))?.[1];
	return stated !== undefined && index > 0 ? Number(stated) : undefined;
}

export function ConversationReader({ slug, conversation, kind, kindLink }: { slug: string; conversation: number; kind: EntryKind; kindLink: (kind: EntryKind) => string }): ReactNode {
	const [items, setItems] = useState<readonly TranscriptItem[]>();
	const [exhausted, setExhausted] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();

	async function load(before: number | undefined): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			const page = [...(await api.transcript(slug, conversation, { before, limit: PAGE })).items].sort((a, b) => a.entryId - b.entryId);
			setItems((previous) => (before === undefined || !previous ? page : [...page, ...previous]));
			setExhausted(page.length < PAGE);
		} catch (failure) {
			setError(failure);
		}
		setBusy(false);
	}

	useEffect(() => {
		setItems(undefined);
		void load(undefined);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [slug, conversation]);

	const counts = useMemo(() => {
		const result: Record<EntryKind, number> = { all: 0, answers: 0, tools: 0, harness: 0, errors: 0 };
		for (const item of items ?? []) for (const candidate of ENTRY_KINDS) if (matches(item, candidate)) result[candidate] += 1;
		return result;
	}, [items]);
	const rounds = useMemo(() => (items ?? []).map((item, index) => ({ item, round: roundOf(item, index) })).filter((entry) => entry.round !== undefined), [items]);

	if (error && !items) return <ErrorPanel title="Could not load the conversation" error={error} onRetry={() => void load(undefined)} />;
	if (!items) return <Loading what="the conversation" />;
	const shown = items.filter((item) => matches(item, kind));
	return (
		<div className="convo">
			<div className="convo__tools">
				<nav className="chips" aria-label="Show">
					{ENTRY_KINDS.map((candidate) => (
						<a key={candidate} href={kindLink(candidate)} className="chip" aria-current={candidate === kind ? "true" : undefined} onClick={(event) => {
							event.preventDefault();
							navigate(kindLink(candidate), { replace: true });
						}}>
							{KIND_LABELS[candidate]} <span className="ev-count">{counts[candidate]}</span>
						</a>
					))}
				</nav>
				{rounds.length > 1 ? (
					<nav className="chips" aria-label="Jump to a round">
						<span className="ev-label">Jump to</span>
						{rounds.map(({ item, round }) => (
							<a key={item.entryId} className="chip" href={`#round-${round}`} onClick={(event) => {
								event.preventDefault();
								document.getElementById(`round-${round}`)?.scrollIntoView({ block: "start" });
							}}>
								Round {round}
							</a>
						))}
					</nav>
				) : null}
			</div>
			{exhausted ? (
				<p className="ev-muted">Start of the conversation · {items.length} entries</p>
			) : (
				<Button busy={busy} onClick={() => void load(items[0]?.entryId)}>
					Load earlier entries
				</Button>
			)}
			{shown.length === 0 ? <p className="ev-muted">No entry of this kind in what is loaded.</p> : null}
			<ol className="convo__list">
				{shown.map((item) => (
					<EntryLine key={item.entryId} item={item} round={roundOf(item, items.indexOf(item))} />
				))}
			</ol>
		</div>
	);
}
