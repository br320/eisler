import { useState, type ReactNode } from "react";
import { STAGE_IDS } from "@eisler/contracts";
import type { Feedback, StageId } from "@eisler/contracts";
import { anchorLabel } from "@eisler/viewers";
import { api } from "../api.js";
import { RefLink } from "../components.js";
import { isRunActive, useProjectLive, useProjectStore } from "../store.js";
import { Button, Empty, ErrorPanel, FEEDBACK_STATUS, PageHeader, StatusBadge, formatTime } from "../ui.js";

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

function Row({ slug, item, canRerun }: { slug: string; item: Feedback; canRerun: boolean }): ReactNode {
	return (
		<tr data-feedback={item.id}>
			<td>
				<span className="ev-ref">{item.id}</span>
				<div className="ev-muted">{formatTime(item.createdAt)}</div>
				{item.author ? <div className="ev-muted">{item.author}</div> : null}
			</td>
			<td data-label="Status">
				<StatusBadge table={FEEDBACK_STATUS} status={item.status} />
			</td>
			<td className="feedback__text" data-label="Comment">
				<p>{item.text}</p>
				<RefLink slug={slug} at={item.target}>
					{item.target.path} · {anchorLabel(item.target.anchor ?? { kind: "artifact" })}
				</RefLink>
			</td>
			<td data-label="Stage">
				<div>{item.routedTo ?? "—"}</div>
				{item.deliveredTo ? <div className="ev-muted">delivered to {item.deliveredTo}</div> : <div className="ev-muted">not delivered yet</div>}
			</td>
			<td className="feedback__text" data-label="Resolution">
				{item.resolution ? (
					<>
						<p>{item.resolution.note}</p>
						<div className="ev-muted">
							{formatTime(item.resolution.at)}
							{item.resolution.decisionId ? ` · decision ${item.resolution.decisionId}` : ""}
						</div>
					</>
				) : canRerun && item.status === "open" && isStageId(item.routedTo) ? (
					<Rerun slug={slug} stage={item.routedTo} />
				) : (
					<span className="ev-muted">{item.status === "open" ? "Waiting for an agent" : "The agent has it"}</span>
				)}
			</td>
		</tr>
	);
}

export default function FeedbackScreen({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const active = isRunActive(live.run);
	const items = [...live.feedback].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	return (
		<div className="page">
			<PageHeader
				title="Feedback"
				lead={
					active
						? "Your comments go to the agent working on the current stage as soon as it can take them. Nothing needs clicking."
						: "No run is active: open items wait. Re-run from the stage that owns the artifact to have them addressed."
				}
			/>
			{items.length === 0 ? (
				<Empty title="No feedback yet">Open any artifact and press “Comment” (or C) to point at something. Each comment is listed here with the stage it went to and the agent’s answer.</Empty>
			) : (
				<section className="section section--flush">
					<div className="table-scroll">
						<table className="ev-table table-cards">
							<thead>
								<tr>
									<th>Item</th>
									<th>Status</th>
									<th>Comment</th>
									<th>Owning stage</th>
									<th>Agent’s resolution</th>
								</tr>
							</thead>
							<tbody>
								{items.map((item) => (
									<Row key={item.id} slug={slug} item={item} canRerun={!active} />
								))}
							</tbody>
						</table>
					</div>
				</section>
			)}
		</div>
	);
}
