import type { ReactNode } from "react";
import type { DecisionEntry, DecisionKind } from "@eisler/contracts";
import { formatTime, isSourceRef, refLabel, SourceCite } from "../shared/format.js";
import { Badge, type Tone } from "../shared/ui.js";

const KIND_TONES: Readonly<Record<DecisionKind, Tone>> = { decision: "neutral", assumption: "warning", exclusion: "warning", deviation: "warning", human: "accent" };

function Entry({ entry, supersededBy }: { entry: DecisionEntry; supersededBy: string | undefined }): ReactNode {
	return (
		<li className={supersededBy ? "ev-decision ev-decision--superseded" : "ev-decision"} id={`ev-decision-${entry.id}`} data-decision={entry.id}>
			<div className="ev-issue__head">
				<code>{entry.id}</code>
				<Badge tone={KIND_TONES[entry.kind]}>{entry.kind}</Badge>
				<strong>{entry.title}</strong>
				{supersededBy ? <Badge>Superseded by {supersededBy}</Badge> : null}
			</div>
			<p className="ev-decision__text">{entry.decision}</p>
			<p className="ev-decision__why">
				<span className="ev-label">Why</span> {entry.rationale}
			</p>
			{entry.alternatives && entry.alternatives.length > 0 ? (
				<div>
					<span className="ev-label">Alternatives rejected</span>
					<ul className="ev-list">
						{entry.alternatives.map((alternative, index) => (
							<li key={index}>
								<strong>{alternative.option}</strong> — {alternative.rejectedBecause}
							</li>
						))}
					</ul>
				</div>
			) : null}
			{entry.evidence && entry.evidence.length > 0 ? (
				<div className="ev-issue__refs">
					<span className="ev-label">Evidence</span>
					{entry.evidence.map((item, index) =>
						isSourceRef(item) ? (
							<SourceCite key={index} source={item} />
						) : (
							<span key={index} className="ev-ref">
								{refLabel(item)}
							</span>
						),
					)}
				</div>
			) : null}
			<p className="ev-muted">
				{formatTime(entry.createdAt)} · stage {entry.stageKey} · {entry.author.role}
				{entry.author.name ? ` ${entry.author.name}` : ""}
				{entry.supersedes ? ` · supersedes ${entry.supersedes}` : ""}
			</p>
		</li>
	);
}

/** The decision log, newest first. Entries replaced by a later one stay visible, marked as superseded. */
export function DecisionLogView({ entries }: { entries: DecisionEntry[] }): ReactNode {
	const supersededBy = new Map<string, string>();
	for (const entry of entries) if (entry.supersedes) supersededBy.set(entry.supersedes, entry.id);
	const newestFirst = [...entries].sort((a, b) => b.id.localeCompare(a.id));
	return (
		<article className="ev-root ev-card" data-view="decision-log" aria-label="Decision log">
			<header className="ev-card__header">
				<h2 className="ev-card__title">Decision log</h2>
				<p className="ev-muted">
					{entries.length} entr{entries.length === 1 ? "y" : "ies"}
				</p>
			</header>
			{entries.length === 0 ? <p className="ev-muted">No decisions have been recorded yet.</p> : null}
			<ol className="ev-decisions">
				{newestFirst.map((entry) => (
					<Entry key={entry.id} entry={entry} supersededBy={supersededBy.get(entry.id)} />
				))}
			</ol>
		</article>
	);
}
