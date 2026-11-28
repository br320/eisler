import { useMemo, useState, type ReactNode } from "react";
import type { DecisionKind } from "@eisler/contracts";
import { DecisionLogView } from "@eisler/viewers";
import { api } from "../api.js";
import { useProjectLive } from "../store.js";
import { Async, Empty, PageHeader, useAsync } from "../ui.js";

const KINDS: readonly DecisionKind[] = ["decision", "assumption", "exclusion", "deviation", "human"];

export default function Decisions({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const state = useAsync(() => api.decisions(slug), [slug, live.versions.decisions]);
	const [stage, setStage] = useState("");
	const [kind, setKind] = useState("");
	const stages = useMemo(() => [...new Set((state.data?.decisions ?? []).map((entry) => entry.stageKey))].sort(), [state.data]);

	return (
		<div className="page">
			<PageHeader
				title="Decision log"
				lead="Every design decision, assumption, exclusion and deviation, with its rationale and evidence. Entries are never edited; a later one supersedes an earlier one."
				actions={
					<>
						<label className="ev-field">
							Stage
							<select className="ev-input" value={stage} onChange={(event) => setStage(event.target.value)}>
								<option value="">All stages</option>
								{stages.map((key) => (
									<option key={key} value={key}>
										{key}
									</option>
								))}
							</select>
						</label>
						<label className="ev-field">
							Kind
							<select className="ev-input" value={kind} onChange={(event) => setKind(event.target.value)}>
								<option value="">All kinds</option>
								{KINDS.map((value) => (
									<option key={value} value={value}>
										{value}
									</option>
								))}
							</select>
						</label>
					</>
				}
			/>
			<Async state={state} what="the decision log">
				{(data) => {
					const shown = data.decisions.filter((entry) => (stage === "" || entry.stageKey === stage) && (kind === "" || entry.kind === kind));
					if (data.decisions.length === 0) return <Empty title="No decisions logged yet">The first entries are the assumptions Eisler makes while deriving the specification from your brief.</Empty>;
					if (shown.length === 0) return <Empty title="No entry matches the filters">Change the stage or the kind above.</Empty>;
					return (
						<section className="section section--flush">
							<DecisionLogView entries={[...shown]} />
						</section>
					);
				}}
			</Async>
		</div>
	);
}
