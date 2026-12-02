import { useCallback, useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import type { TranscriptItem } from "@eisler/contracts";
import { api } from "../api.js";
import { routes } from "../links.js";
import { AgentLiveCard, useNow } from "../live.js";
import { Link } from "../router.js";
import { useProjectLive } from "../store.js";
import { Badge, Button, Empty, ErrorPanel, Loading, cx, formatTime } from "../ui.js";
import { ROLE_NAMES, conversationsOf, nodeId } from "./model.js";
import { Panes, Related, Title, reveal } from "./layout.js";

const PAGE = 200;

/** What the filter chips separate. An assistant entry whose text is only tool calls counts as a tool call. */
export type EntryKind = "harness" | "answer" | "tool" | "error";

const KIND_LABELS: Readonly<Record<EntryKind, string>> = { harness: "Harness messages", answer: "Answers", tool: "Tool calls", error: "Errors" };
const KINDS: readonly EntryKind[] = ["harness", "answer", "tool", "error"];

const TOOL_CALL = /^\[tool call (\S+) ([\s\S]*)\]$/;

export function entryKinds(item: TranscriptItem): EntryKind[] {
	const kinds = new Set<EntryKind>();
	if (item.error || item.tool?.isError) kinds.add("error");
	if (item.role === "user" || item.role === "system") kinds.add("harness");
	else if (item.role === "tool") kinds.add("tool");
	else {
		const lines = item.text.split("\n").filter((line) => line.trim() !== "");
		if (lines.some((line) => TOOL_CALL.test(line))) kinds.add("tool");
		if (lines.some((line) => !TOOL_CALL.test(line)) || (lines.length === 0 && item.thinking)) kinds.add("answer");
	}
	return [...kinds];
}

/** Tool names an entry calls or answers for. */
export function toolNames(item: TranscriptItem): string[] {
	if (item.tool) return [item.tool.name];
	return item.text.split("\n").flatMap((line) => {
		const match = TOOL_CALL.exec(line);
		return match?.[1] ? [match[1]] : [];
	});
}

function firstLine(text: string, length = 90): string {
	const line = text.split("\n").find((entry) => entry.trim() !== "")?.trim() ?? "";
	return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

/** Assistant text with each `[tool call name {json}]` line folded to its name. */
function AssistantText({ text }: { text: string }): ReactNode {
	const blocks: { kind: "text" | "call"; text: string; name?: string }[] = [];
	for (const line of text.split("\n")) {
		const match = TOOL_CALL.exec(line);
		if (match) blocks.push({ kind: "call", name: match[1], text: match[2] ?? "" });
		else if (blocks.at(-1)?.kind === "text") blocks[blocks.length - 1] = { kind: "text", text: `${blocks.at(-1)?.text ?? ""}\n${line}` };
		else blocks.push({ kind: "text", text: line });
	}
	return (
		<>
			{blocks.map((block, index) =>
				block.kind === "call" ? (
					<details key={index} className="tcall">
						<summary>
							<code>{block.name}</code> <span className="ev-muted">{firstLine(block.text, 110)}</span>
						</summary>
						<pre className="transcript__text">{block.text}</pre>
					</details>
				) : block.text.trim() === "" ? null : (
					<pre key={index} className="transcript__text">
						{block.text.trim()}
					</pre>
				),
			)}
		</>
	);
}

function Entry({ item, focused }: { item: TranscriptItem; focused: boolean }): ReactNode {
	const long = item.text.length > 1200;
	return (
		<li id={`entry-${item.entryId}`} className={cx("transcript__item", `transcript__item--${item.role}`, focused && "transcript__item--focus")}>
			<div className="transcript__meta">
				<span className="transcript__role">{item.role === "user" ? "Harness" : item.role === "assistant" ? "Agent" : item.role === "tool" ? "Tool result" : "System"}</span>
				{item.tool ? <code>{item.tool.name}</code> : null}
				{item.interrupted ? (
					<Badge tone="warning" icon="alert">
						interrupted
					</Badge>
				) : null}
				{item.tool?.isError ? (
					<Badge tone="error" icon="cross">
						error
					</Badge>
				) : null}
				<span className="ev-muted">
					#{item.entryId}
					{item.at ? ` · ${formatTime(item.at)}` : ""}
				</span>
			</div>
			{item.thinking ? (
				<details className="transcript__thinking">
					<summary>Reasoning ({item.thinking.length.toLocaleString()} characters)</summary>
					<pre className="transcript__text">{item.thinking}</pre>
				</details>
			) : null}
			{item.error ? <p className="transcript__note transcript__note--error">The model request failed: {item.error}</p> : null}
			{item.role === "assistant" ? (
				<AssistantText text={item.text} />
			) : item.role === "tool" || long ? (
				<details className="tcall" open={focused}>
					<summary>
						<span className="ev-muted">{firstLine(item.text, 120) || "(no text)"}</span> <span className="ev-muted">· {item.text.length.toLocaleString()} characters</span>
					</summary>
					<pre className="transcript__text">{item.text}</pre>
				</details>
			) : item.text !== "" ? (
				<pre className="transcript__text">{item.text}</pre>
			) : null}
		</li>
	);
}

interface Loaded {
	readonly items: readonly TranscriptItem[];
	readonly exhausted: boolean;
}

/** Pages of a conversation, oldest first, with "load earlier" and "load all". */
function useTranscript(slug: string, conversationId: number, refreshKey: string) {
	const [loaded, setLoaded] = useState<Loaded>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();

	const fetchPage = useCallback(async (before: number | undefined): Promise<TranscriptItem[]> => [...(await api.transcript(slug, conversationId, { before, limit: PAGE })).items].sort((a, b) => a.entryId - b.entryId), [slug, conversationId]);

	const loadEarlier = useCallback(
		async (all: boolean) => {
			setBusy(true);
			setError(undefined);
			try {
				let current = loaded;
				do {
					const page = await fetchPage(current?.items[0]?.entryId);
					current = { items: [...page, ...(current?.items ?? [])], exhausted: page.length < PAGE };
					setLoaded(current);
				} while (all && !current.exhausted);
			} catch (failure) {
				setError(failure);
			}
			setBusy(false);
		},
		[loaded, fetchPage],
	);

	useEffect(() => {
		let current = true;
		setLoaded(undefined);
		fetchPage(undefined).then(
			(page) => current && setLoaded({ items: page, exhausted: page.length < PAGE }),
			(failure: unknown) => current && setError(failure),
		);
		return () => {
			current = false;
		};
	}, [fetchPage]);

	// New entries are committed when an answer or a tool call ends: add them, keeping the pages already open.
	useEffect(() => {
		if (!loaded) return;
		fetchPage(undefined).then(
			(page) => {
				const first = page[0]?.entryId;
				if (first !== undefined) setLoaded((previous) => ({ items: [...(previous?.items ?? []).filter((item) => item.entryId < first), ...page], exhausted: previous?.exhausted ?? false }));
			},
			() => undefined,
		);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [refreshKey]);

	return { loaded, busy, error, loadEarlier };
}

/**
 * One agent conversation. The middle pane is the transcript, filtered by kind (or by one tool); the right pane is
 * its outline: every harness message (the start of a round or a nudge) and every tool used, each a jump link.
 */
export function ConversationView({ slug, conversationId, search, crumbs, contentRef }: { slug: string; conversationId: number; search: string; crumbs: ReactNode; contentRef: RefObject<HTMLDivElement | null> }): ReactNode {
	const live = useProjectLive();
	const agent = live.agents.find((entry) => entry.conversationId === conversationId);
	const now = useNow(agent !== undefined);
	const { loaded, busy, error, loadEarlier } = useTranscript(slug, conversationId, agent ? `${agent.phase}@${agent.since}` : "idle");
	const params = new URLSearchParams(search);
	const focus = Number(params.get("entry") ?? Number.NaN);
	const [kinds, setKinds] = useState<ReadonlySet<EntryKind>>(new Set(KINDS));
	const [tool, setTool] = useState<string>();

	const stage = live.run?.stages.find((candidate) => candidate.conversations.some((entry) => entry.conversationId === conversationId));
	const ref = stage ? conversationsOf(stage, []).find((entry) => entry.conversationId === conversationId) : undefined;
	const items = loaded?.items ?? [];
	const shown = useMemo(() => items.filter((item) => (tool ? toolNames(item).includes(tool) : entryKinds(item).some((kind) => kinds.has(kind))) || item.entryId === focus), [items, kinds, tool, focus]);
	const harness = useMemo(() => items.filter((item) => item.role === "user"), [items]);
	const tools = useMemo(() => {
		const counts = new Map<string, number>();
		for (const item of items) if (item.role === "assistant") for (const name of toolNames(item)) counts.set(name, (counts.get(name) ?? 0) + 1);
		return [...counts.entries()].sort((a, b) => b[1] - a[1]);
	}, [items]);
	const errors = useMemo(() => items.filter((item) => entryKinds(item).includes("error")), [items]);

	useEffect(() => {
		if (!Number.isFinite(focus) || !loaded) return;
		reveal(document.getElementById(`entry-${focus}`));
	}, [focus, loaded]);

	const entryLink = (entryId: number): string => `${routes.review(slug, nodeId.conversation(conversationId))}?entry=${entryId}`;
	const toggle = (kind: EntryKind): void => {
		setTool(undefined);
		setKinds((previous) => {
			const next = new Set(previous);
			if (next.has(kind)) next.delete(kind);
			else next.add(kind);
			return next;
		});
	};

	const content = (
		<>
			<Title meta={<span className="ev-muted">{stage ? `${stage.title} · ` : ""}#{conversationId}</span>}>{ref ? ROLE_NAMES[ref.role] : `Conversation #${conversationId}`}</Title>
			<div className="filters" role="group" aria-label="Show">
				{KINDS.map((kind) => (
					<button key={kind} type="button" className={cx("chip", kinds.has(kind) && !tool && "chip--on")} aria-pressed={kinds.has(kind) && !tool} onClick={() => toggle(kind)}>
						{KIND_LABELS[kind]}
					</button>
				))}
				{tool ? (
					<button type="button" className="chip chip--on" aria-pressed onClick={() => setTool(undefined)}>
						Only <code>{tool}</code> ×
					</button>
				) : null}
			</div>
			{error ? <ErrorPanel title="Could not load the transcript" error={error} onRetry={() => void loadEarlier(false)} /> : null}
			{!loaded ? (
				error ? null : (
					<Loading what="the transcript" />
				)
			) : items.length === 0 && !agent ? (
				<Empty title="This conversation is empty">Entries appear once the agent has been given its task.</Empty>
			) : (
				<>
					{loaded.exhausted ? (
						<p className="ev-muted transcript__start">Start of the conversation.</p>
					) : (
						<div className="transcript__more">
							<span className="ev-muted">Showing the latest {items.length} entries.</span>
							<Button busy={busy} onClick={() => void loadEarlier(false)}>
								Load earlier entries
							</Button>
							<Button busy={busy} onClick={() => void loadEarlier(true)}>
								Load the whole conversation
							</Button>
						</div>
					)}
					<ol className="transcript">
						{shown.map((item) => (
							<Entry key={item.entryId} item={item} focused={item.entryId === focus} />
						))}
					</ol>
					{shown.length === 0 ? <p className="ev-muted">No entry of the loaded ones matches the filter.</p> : null}
					{agent ? (
						<div className="transcript__live">
							<p className="ev-label">Now — not part of the transcript until it is finished</p>
							<AgentLiveCard slug={slug} agent={agent} now={now} linked={false} />
						</div>
					) : null}
				</>
			)}
		</>
	);

	const related = (
		<>
			{stage ? (
				<Related title="Stage">
					<Link className="ev-link" to={routes.review(slug, nodeId.stage(stage.key))}>
						{stage.title}
					</Link>
				</Related>
			) : null}
			<Related title="Harness messages" count={harness.length}>
				<p className="ev-muted">The task, each round's results and every nudge: where the conversation turns.</p>
				<ol className="outline">
					{harness.map((item) => (
						<li key={item.entryId} className={cx(item.entryId === focus && "outline--current")}>
							<Link className="ev-link" to={entryLink(item.entryId)}>
								<span className="ev-ref">#{item.entryId}</span> {firstLine(item.text, 70) || "(no text)"}
							</Link>
						</li>
					))}
				</ol>
			</Related>
			{errors.length > 0 ? (
				<Related title="Errors" count={errors.length}>
					<ol className="outline">
						{errors.slice(-20).map((item) => (
							<li key={item.entryId}>
								<Link className="ev-link" to={entryLink(item.entryId)}>
									<span className="ev-ref">#{item.entryId}</span> {item.tool?.name ?? "model request"}: {firstLine(item.error ?? item.text, 60)}
								</Link>
							</li>
						))}
					</ol>
				</Related>
			) : null}
			<Related title="Tools used" count={tools.length}>
				<ul className="tool-counts">
					{tools.map(([name, count]) => (
						<li key={name}>
							<button type="button" className={cx("chip", tool === name && "chip--on")} aria-pressed={tool === name} onClick={() => setTool(tool === name ? undefined : name)}>
								<code>{name}</code> <span className="ev-count">{count}</span>
							</button>
						</li>
					))}
				</ul>
			</Related>
			{loaded && !loaded.exhausted ? <p className="ev-muted">The outline covers the entries loaded so far.</p> : null}
		</>
	);
	return <Panes crumbs={crumbs} contentRef={contentRef} content={content} context={related} />;
}
