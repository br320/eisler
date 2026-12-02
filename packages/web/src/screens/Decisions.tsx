import { useMemo, useState, type ReactNode } from "react";
import type { DecisionEntry, DecisionKind } from "@eisler/contracts";
import { api } from "../api.js";
import { RefLink, sourceLink } from "../components.js";
import { Fold } from "../concept.js";
import { Link } from "../router.js";
import { useProjectLive } from "../store.js";
import { Async, Badge, Empty, PageHeader, formatTime, useAsync, type Tone } from "../ui.js";

const KINDS: readonly DecisionKind[] = ["decision", "assumption", "exclusion", "deviation", "human"];
const KIND_TONES: Readonly<Record<DecisionKind, Tone>> = { decision: "neutral", assumption: "warning", exclusion: "warning", deviation: "warning", human: "accent" };
const KIND_PLURAL: Readonly<Record<DecisionKind, string>> = { decision: "Decisions", assumption: "Assumptions", exclusion: "Exclusions", deviation: "Deviations", human: "Yours" };
/** Long logs open folded; this many rows show before "Show more". */
const PAGE = 60;

type Evidence = NonNullable<DecisionEntry["evidence"]>[number];

function EvidenceLink({ slug, item }: { slug: string; item: Evidence }): ReactNode {
	if (typeof item === "object" && item !== null && "document" in item) {
		const label = [item.document, item.page === undefined ? undefined : `p. ${item.page}`, item.locator].filter(Boolean).join(", ");
		const to = sourceLink(slug, item);
		if (/^https?:\/\//i.test(item.document))
			return (
				<a className="ev-link ev-ref" href={item.document} target="_blank" rel="noreferrer">
					{label}
				</a>
			);
		return to ? (
			<Link className="ev-link ev-ref" to={to}>
				{label}
			</Link>
		) : (
			<span className="ev-ref">{label}</span>
		);
	}
	return <RefLink slug={slug} at={item} />;
}

function Entry({ slug, entry, stageTitle, supersededBy }: { slug: string; entry: DecisionEntry; stageTitle: string; supersededBy: string | undefined }): ReactNode {
	return (
		<li id={`ev-decision-${entry.id}`} data-decision={entry.id}>
			<Fold
				className={supersededBy ? "card-fold dlog__entry dlog__entry--old" : "card-fold dlog__entry"}
				summary={
					<span className="dlog__summary">
						<span className="dlog__line">
							<code className="dlog__id">{entry.id}</code>
							<Badge tone={KIND_TONES[entry.kind]}>{entry.kind}</Badge>
							{supersededBy ? <Badge>superseded by {supersededBy}</Badge> : null}
						</span>
						<span className="dlog__title">{entry.title}</span>
						<span className="dlog__meta">
							{stageTitle} · {formatTime(entry.createdAt)}
						</span>
					</span>
				}
			>
				<p className="prose dlog__text">{entry.decision}</p>
				<div className="dlog__block">
					<span className="ev-label">Why</span>
					<p className="prose">{entry.rationale}</p>
				</div>
				{entry.alternatives && entry.alternatives.length > 0 ? (
					<div className="dlog__block">
						<span className="ev-label">Alternatives rejected</span>
						<ul className="dlog__alts">
							{entry.alternatives.map((alternative, index) => (
								<li key={index}>
									<strong>{alternative.option}</strong> — {alternative.rejectedBecause}
								</li>
							))}
						</ul>
					</div>
				) : null}
				{entry.evidence && entry.evidence.length > 0 ? (
					<div className="dlog__block">
						<span className="ev-label">Evidence</span>
						<div className="dlog__refs">
							{entry.evidence.map((item, index) => (
								<EvidenceLink key={index} slug={slug} item={item} />
							))}
						</div>
					</div>
				) : null}
				<p className="ev-muted dlog__foot">
					{entry.author.role}
					{entry.author.name ? ` ${entry.author.name}` : ""} · <span className="ev-ref">{entry.stageKey}</span>
					{entry.supersedes ? ` · supersedes ${entry.supersedes}` : ""}
				</p>
			</Fold>
		</li>
	);
}

function DecisionList({ slug, entries }: { slug: string; entries: readonly DecisionEntry[] }): ReactNode {
	const live = useProjectLive();
	const [stage, setStage] = useState("");
	const [kind, setKind] = useState<DecisionKind | "">("");
	const [text, setText] = useState("");
	const [shownCount, setShownCount] = useState(PAGE);
	const titles = useMemo(() => new Map((live.run?.stages ?? []).map((entry) => [entry.key, entry.title])), [live.run?.stages]);
	const stages = useMemo(() => [...new Set(entries.map((entry) => entry.stageKey))].sort(), [entries]);
	const supersededBy = useMemo(() => new Map(entries.filter((entry) => entry.supersedes).map((entry) => [entry.supersedes ?? "", entry.id])), [entries]);
	const needle = text.trim().toLowerCase();
	const inStage = entries.filter((entry) => stage === "" || entry.stageKey === stage);
	const shown = inStage
		.filter((entry) => (kind === "" || entry.kind === kind) && (needle === "" || `${entry.id} ${entry.title} ${entry.decision} ${entry.rationale}`.toLowerCase().includes(needle)))
		.sort((a, b) => b.id.localeCompare(a.id));
	const count = (value: DecisionKind): number => inStage.filter((entry) => entry.kind === value).length;

	return (
		<div className="dlog-wrap">
			<div className="dlog__filters" role="search">
				<nav className="chips" aria-label="Kind">
					<button type="button" className="chip" aria-current={kind === "" ? "true" : undefined} onClick={() => setKind("")}>
						All <span className="ev-count">{inStage.length}</span>
					</button>
					{KINDS.filter((value) => count(value) > 0).map((value) => (
						<button key={value} type="button" className="chip" aria-current={kind === value ? "true" : undefined} onClick={() => setKind(value)}>
							{KIND_PLURAL[value]} <span className="ev-count">{count(value)}</span>
						</button>
					))}
				</nav>
				<div className="dlog__fields">
					<label className="ev-field dlog__field dlog__field--kind">
						<span className="visually-hidden">Kind</span>
						<select className="ev-input" value={kind} onChange={(event) => setKind(event.target.value as DecisionKind | "")} aria-label="Kind">
							<option value="">All kinds ({inStage.length})</option>
							{KINDS.filter((value) => count(value) > 0).map((value) => (
								<option key={value} value={value}>
									{KIND_PLURAL[value]} ({count(value)})
								</option>
							))}
						</select>
					</label>
					<label className="ev-field dlog__field">
						<span className="visually-hidden">Stage</span>
						<select className="ev-input" value={stage} onChange={(event) => setStage(event.target.value)} aria-label="Stage">
							<option value="">All stages</option>
							{stages.map((key) => (
								<option key={key} value={key}>
									{titles.get(key) ?? key}
								</option>
							))}
						</select>
					</label>
					<label className="ev-field dlog__field dlog__field--search">
						<span className="visually-hidden">Search</span>
						<input className="ev-input" type="search" value={text} onChange={(event) => setText(event.target.value)} placeholder="Search titles and text" aria-label="Search the decision log" />
					</label>
				</div>
			</div>
			{shown.length === 0 ? (
				<Empty title="No entry matches" icon="log">
					Change the kind, the stage or the search above.
				</Empty>
			) : (
				<>
					<p className="ev-muted dlog__count">
						{shown.length === entries.length ? `${entries.length} entries, newest first` : `${shown.length} of ${entries.length} entries, newest first`}
					</p>
					<ul className="plain-list dlog">
						{shown.slice(0, shownCount).map((entry) => (
							<Entry key={entry.id} slug={slug} entry={entry} stageTitle={titles.get(entry.stageKey) ?? entry.stageKey} supersededBy={supersededBy.get(entry.id)} />
						))}
					</ul>
					{shown.length > shownCount ? (
						<button type="button" className="ev-button dlog__more" onClick={() => setShownCount((value) => value + PAGE)}>
							Show {Math.min(PAGE, shown.length - shownCount)} more of {shown.length - shownCount}
						</button>
					) : null}
				</>
			)}
		</div>
	);
}

export default function Decisions({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const state = useAsync(() => api.decisions(slug), [slug, live.versions.decisions]);
	return (
		<div className="page page--narrow">
			<PageHeader
				title="Decision log"
				lead="Every decision, assumption, exclusion and deviation, with its reasons and evidence. Entries are never edited: a later one supersedes an earlier one."
			/>
			<Async state={state} what="the decision log">
				{(data) =>
					data.decisions.length === 0 ? (
						<Empty title="No decisions logged yet" icon="log">
							The first entries are the assumptions Eisler makes while deriving the specification from your brief.
						</Empty>
					) : (
						<DecisionList slug={slug} entries={data.decisions} />
					)
				}
			</Async>
		</div>
	);
}
