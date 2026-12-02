import { useState, type ReactNode } from "react";
import { STAGE_IDS } from "@eisler/contracts";
import type { Feedback, StageId } from "@eisler/contracts";
import { anchorLabel } from "@eisler/viewers";
import { api } from "../api.js";
import { RefLink } from "../components.js";
import { isRunActive, useProjectLive, useProjectStore } from "../store.js";
import { Button, Empty, ErrorPanel, FEEDBACK_STATUS, Icon, PageHeader, StatusBadge, formatTime } from "../ui.js";

const isStageId = (value: string | undefined): value is StageId => STAGE_IDS.includes(value as StageId);

function Rerun({ slug, stage }: { slug: string; stage: StageId }): ReactNode {
	const store = useProjectStore();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	async function start(): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			const response = await api.startRun(slug, { fromStage: stage });
			store.setProject(response.project, response.run);
		} catch (failure) {
			setError(failure);
		}
		setBusy(false);
	}
	return (
		<>
			<Button busy={busy} onClick={() => void start()}>
				Re-run from {stage}
			</Button>
			{error ? <ErrorPanel compact title="The run did not start" error={error} /> : null}
		</>
	);
}

function Item({ slug, item, canRerun, stageTitle }: { slug: string; item: Feedback; canRerun: boolean; stageTitle: (key: string) => string }): ReactNode {
	return (
		<li className="fb" data-feedback={item.id}>
			<div className="fb__head">
				<span className="fb__id">{item.id}</span>
				<span className="ev-muted">
					{formatTime(item.createdAt)}
					{item.author ? ` · ${item.author}` : ""}
				</span>
				<span className="ev-spacer" />
				<StatusBadge table={FEEDBACK_STATUS} status={item.status} />
			</div>
			<p className="fb__text">{item.text}</p>
			<div className="fb__target">
				<Icon name="files" />
				<RefLink slug={slug} at={item.target}>
					{item.target.path} · {anchorLabel(item.target.anchor ?? { kind: "artifact" })}
				</RefLink>
			</div>
			<div className="fb__route">
				<span>
					<span className="ev-label">Went to</span> {item.routedTo ? stageTitle(item.routedTo) : "—"}
				</span>
				<span className="ev-muted">{item.deliveredTo ? `delivered to ${item.deliveredTo}` : "not delivered yet"}</span>
			</div>
			{item.resolution ? (
				<div className="fb__answer">
					<span className="ev-label">The agent’s answer</span>
					<p>{item.resolution.note}</p>
					<span className="ev-muted fb__small">
						{formatTime(item.resolution.at)}
						{item.resolution.decisionId ? ` · decision ${item.resolution.decisionId}` : ""}
					</span>
				</div>
			) : canRerun && item.status === "open" && isStageId(item.routedTo) ? (
				<div className="fb__actions">
					<Rerun slug={slug} stage={item.routedTo} />
				</div>
			) : (
				<p className="ev-muted fb__small fb__waiting">{item.status === "open" ? "Waiting for an agent to take it." : "The agent has it."}</p>
			)}
		</li>
	);
}

export default function FeedbackScreen({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const active = isRunActive(live.run);
	const items = [...live.feedback].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	const titles = new Map((live.run?.stages ?? []).map((stage) => [stage.key, stage.title]));
	const open = items.filter((item) => item.status === "open" || item.status === "delivered").length;
	return (
		<div className="page page--narrow">
			<PageHeader
				title="Feedback"
				lead={
					active
						? "Your comments go to the agent working on the stage that owns the artifact, as soon as it can take them. Nothing needs clicking."
						: "No run is active: open comments wait. Re-run from the stage that owns the artifact to have them addressed."
				}
				meta={
					items.length > 0 ? (
						<>
							<span>
								<strong className="fb__figure">{items.length}</strong> comment{items.length === 1 ? "" : "s"}
							</span>
							<span>
								<strong className="fb__figure">{open}</strong> still open
							</span>
						</>
					) : undefined
				}
			/>
			{items.length === 0 ? (
				<Empty title="No feedback yet" icon="comment">
					Open any artifact and press “Comment” (or C) to point at something. Each comment is listed here with the stage it went to and the agent’s answer.
				</Empty>
			) : (
				<ul className="fb-list">
					{items.map((item) => (
						<Item key={item.id} slug={slug} item={item} canRerun={!active} stageTitle={(key) => titles.get(key) ?? key} />
					))}
				</ul>
			)}
		</div>
	);
}
