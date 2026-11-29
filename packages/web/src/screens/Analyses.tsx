import { useMemo, type ReactNode } from "react";
import type { AnalysisSummary, ArtifactEntry, ViewDescriptor } from "@eisler/contracts";
import { api, urls } from "../api.js";
import { ArtifactPane } from "../components.js";
import { routes } from "../links.js";
import { Link } from "../router.js";
import { useProjectLive } from "../store.js";
import { Async, Badge, Empty, Icon, PageHeader, cx, formatTime, useAsync, type IconName, type Tone } from "../ui.js";

interface Verdict {
	readonly tone: Tone;
	readonly icon: IconName;
	readonly label: string;
}

/** One word for the state of an analysis; a load error and a stale result are never shown as a pass. */
export function analysisVerdict(summary: AnalysisSummary): Verdict {
	if (summary.loadError) return { tone: "error", icon: "alert", label: "load error" };
	if (!summary.latest) return { tone: "neutral", icon: "circle", label: "not run" };
	if (summary.stale) return { tone: "warning", icon: "alert", label: "stale" };
	if (summary.latest.status === "error") return { tone: "error", icon: "alert", label: "could not run" };
	const pass = summary.latest.status === "ok" && summary.latest.assertions.every((assertion) => assertion.pass);
	return pass ? { tone: "ok", icon: "check", label: "pass" } : { tone: "error", icon: "cross", label: "fail" };
}

function AnalysisList({ slug, analyses, selected }: { slug: string; analyses: readonly AnalysisSummary[]; selected: string | undefined }): ReactNode {
	return (
		<div className="table-scroll">
		<table className="ev-table table-cards">
			<thead>
				<tr>
					<th>Analysis</th>
					<th>Kind</th>
					<th>Result</th>
					<th className="ev-num">Runs</th>
					<th>Last run</th>
				</tr>
			</thead>
			<tbody>
				{analyses.map((summary) => {
					const verdict = analysisVerdict(summary);
					const id = summary.definition.id;
					return (
						<tr key={id} className={id === selected ? "ev-row--current" : undefined}>
							<td>
								<Link className="ev-link strong" to={routes.analyses(slug, id)} aria-current={id === selected ? "page" : undefined}>
									{summary.definition.title || id}
								</Link>
								<div className="ev-muted">{summary.loadError ?? summary.definition.purpose}</div>
							</td>
							<td data-label="Kind">{summary.definition.kind ?? "—"}</td>
							<td data-label="Result">
								<Badge tone={verdict.tone} icon={verdict.icon}>
									{verdict.label}
								</Badge>
							</td>
							<td className="ev-num" data-label="Runs">
								{summary.runCount}
							</td>
							<td data-label="Last run">{formatTime(summary.latest?.startedAt)}</td>
						</tr>
					);
				})}
			</tbody>
		</table>
		</div>
	);
}

export default function Analyses({ slug, id }: { slug: string; id: string | undefined }): ReactNode {
	const live = useProjectLive();
	const state = useAsync(() => api.analyses(slug), [slug, live.versions.artifacts, live.versions.records]);
	const selected = state.data?.analyses.find((summary) => summary.definition.id === id);
	const entry = useMemo<ArtifactEntry | undefined>(
		() => (id === undefined ? undefined : { path: `analysis/${id}`, kind: "analysis", title: selected?.definition.title ?? id, updatedAt: selected?.latest?.startedAt ?? "" }),
		[id, selected?.definition.title, selected?.latest?.startedAt],
	);
	const view = useMemo<ViewDescriptor | undefined>(() => (id === undefined ? undefined : { kind: "analysis", analysisId: id, filesUrl: urls.file(slug, `analysis/${id}`) }), [slug, id]);

	return (
		<div className="page page--fill">
			<PageHeader title="Analyses" lead="Calculations, simulations and thermal estimates: scripts with recorded inputs, tied to the design revision they ran against." />
			<Async state={state} what="the analyses">
				{(data) =>
					data.analyses.length === 0 ? (
						<Empty title="No analyses yet">The concept stage defines the first ones (ripple, losses, thermal estimates) while it selects parts.</Empty>
					) : (
						// Below 1024 px: the list, or the open analysis with a button back to the list (as on Artifacts).
						<div className={cx("analyses", entry !== undefined && "analyses--open")}>
							<section className="section section--flush analyses__list">
								<AnalysisList slug={slug} analyses={data.analyses} selected={id} />
							</section>
							<Link to={routes.analyses(slug)} className="ev-button artifacts__back analyses__back">
								<Icon name="chevron" className="icon--back" /> All analyses
							</Link>
							{entry && view ? (
								selected?.loadError ? (
									<Empty title="This analysis could not be loaded">{selected.loadError}</Empty>
								) : (
									<ArtifactPane slug={slug} entry={entry} view={view} version={`${selected?.latest?.runId ?? ""}|${selected?.runCount ?? 0}`} />
								)
							) : (
								<Empty title="Choose an analysis">Its inputs with their sources, the exact command, results, assertions and charts open here, with every earlier run to compare against.</Empty>
							)}
						</div>
					)
				}
			</Async>
		</div>
	);
}
