import { useEffect, useState, type ReactNode } from "react";
import type { TranscriptItem } from "@eisler/contracts";
import { api } from "../api.js";
import { Breadcrumbs, useProjectRecords } from "../concept.js";
import { stageName } from "../rounds.js";
import { routes } from "../links.js";
import { AgentLiveCard, ROLE_LABELS, useNow } from "../live.js";
import { useProjectLive } from "../store.js";
import { Badge, Button, Empty, ErrorPanel, Loading, PageHeader, cx, formatTime } from "../ui.js";

const PAGE = 100;

const ROLE_NAMES: Readonly<Record<TranscriptItem["role"], string>> = { user: "Harness", assistant: "Agent", tool: "Tool", system: "System" };

function Entry({ item }: { item: TranscriptItem }): ReactNode {
	return (
		<li className={cx("transcript__item", `transcript__item--${item.role}`)}>
			<div className="transcript__meta">
				<span className="transcript__role">{ROLE_NAMES[item.role] ?? item.role}</span>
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
				<details className="transcript__thinking" open={item.text === "" && !item.interrupted}>
					<summary>Reasoning ({item.thinking.length.toLocaleString()} characters)</summary>
					<pre className="transcript__text">{item.thinking}</pre>
				</details>
			) : null}
			{item.error ? <p className="transcript__note transcript__note--error">The model request failed: {item.error}</p> : null}
			{item.text !== "" ? (
				<pre className="transcript__text">{item.text}</pre>
			) : item.thinking || item.error ? null : (
				<p className="transcript__note">{item.interrupted ? "Nothing had arrived when the answer was interrupted." : "(no text)"}</p>
			)}
			{item.interrupted ? <p className="transcript__note">This answer was cut off (a stop or a restart of the service); the request was sent again.</p> : null}
		</li>
	);
}

/** One conversation as plain text, newest page first loaded; earlier pages on request. */
export default function Transcript({ slug, conversation }: { slug: string; conversation: number }): ReactNode {
	const live = useProjectLive();
	const [items, setItems] = useState<readonly TranscriptItem[]>();
	const [exhausted, setExhausted] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const valid = Number.isInteger(conversation);

	async function load(before: number | undefined, replace: boolean): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			const page = (await api.transcript(slug, conversation, { before, limit: PAGE })).items;
			const sorted = [...page].sort((a, b) => a.entryId - b.entryId);
			setItems((previous) => (replace || !previous ? sorted : [...sorted, ...previous]));
			setExhausted(page.length < PAGE);
		} catch (failure) {
			setError(failure);
		}
		setBusy(false);
	}

	useEffect(() => {
		setItems(undefined);
		if (valid) void load(undefined, true);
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

	/** Adds what was committed since the last load, keeping earlier pages the reader has opened. */
	async function appendNewest(): Promise<void> {
		try {
			const page = [...(await api.transcript(slug, conversation, { limit: PAGE })).items].sort((a, b) => a.entryId - b.entryId);
			const first = page[0]?.entryId;
			if (first !== undefined) setItems((previous) => [...(previous ?? []).filter((item) => item.entryId < first), ...page]);
		} catch {
			// The Refresh button reports a failure; a missed background refresh is retried at the next change.
		}
	}

	const stage = live.run?.stages.find((candidate) => candidate.conversations.some((entry) => entry.conversationId === conversation));
	const role = stage?.conversations.find((entry) => entry.conversationId === conversation)?.role;
	const records = useProjectRecords(slug);
	const name = stage ? stageName(stage, records.data?.features) : undefined;

	if (!valid) return <Empty title="There is no such conversation">Open a conversation from a stage's Conversation tab or from Live activity.</Empty>;
	const who = role ? ROLE_LABELS[role] : "Conversation";
	return (
		<div className="page">
			<PageHeader
				crumbs={
					<Breadcrumbs
						items={[
							{ label: live.project?.name ?? slug, to: routes.overview(slug) },
							...(stage ? [{ label: name?.item ?? name?.title ?? stage.title, to: routes.stage(slug, stage.key, "conversation") }] : [{ label: "Live activity", to: routes.live(slug) }]),
							{ label: `${who} #${conversation}` },
						]}
					/>
				}
				title={`${who} #${conversation}`}
				lead={stage ? `The full transcript, as text: everything the model was told and everything it said in stage ${stage.key}.` : "The full transcript, as text: everything the model was told and everything it said."}
				actions={
					<Button busy={busy} onClick={() => void load(undefined, true)}>
						Refresh
					</Button>
				}
			/>
			{error ? <ErrorPanel title="Could not load the transcript" error={error} onRetry={() => void load(undefined, items === undefined)} /> : null}
			{items === undefined ? (
				error ? null : (
					<Loading what="the transcript" />
				)
			) : items.length === 0 && !agent ? (
				<Empty title="This conversation is empty">Entries appear once the agent has been given its task.</Empty>
			) : (
				<section className="section section--flush transcript-card">
					{exhausted ? (
						<p className="ev-muted transcript__start">Start of the conversation.</p>
					) : (
						<div className="transcript__more">
							<Button busy={busy} onClick={() => void load(items[0]?.entryId, false)}>
								Load earlier entries
							</Button>
						</div>
					)}
					<ol className="transcript">
						{items.map((item) => (
							<Entry key={item.entryId} item={item} />
						))}
					</ol>
					{agent ? (
						<div className="transcript__live">
							<p className="ev-label">Now — not part of the transcript until it is finished</p>
							<AgentLiveCard slug={slug} agent={agent} now={now} linked={false} />
						</div>
					) : null}
				</section>
			)}
		</div>
	);
}
