import { useMemo, type ReactNode } from "react";
import type { AnalysisSummary, ArtifactEntry, ViewDescriptor } from "@eisler/contracts";
import { api, urls } from "../api.js";
import { ArtifactPane } from "../components.js";
import { routes } from "../links.js";
import { Link, navigate } from "../router.js";
import { useProjectLive } from "../store.js";
import { Async, Badge, Empty, Icon, PageHeader, formatTime, useAsync, type IconName, type Tone } from "../ui.js";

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
	);
}

/** Previous and next analysis in list order, and a picker for any other: moving on without going back to the list. */
function AnalysisNav({ slug, analyses, id }: { slug: string; analyses: readonly AnalysisSummary[]; id: string }): ReactNode {
	const index = analyses.findIndex((summary) => summary.definition.id === id);
	const previous = analyses[index - 1];
	const next = analyses[index + 1];
	return (
		<nav className="row doc-nav" aria-label="Analyses">
			<Link to={routes.analyses(slug)} className="ev-button">
				<Icon name="back" /> All analyses
			</Link>
			<select className="ev-input doc-nav__pick" aria-label="Open another analysis" value={id} onChange={(event) => navigate(routes.analyses(slug, event.target.value))}>
				{analyses.map((summary) => (
					<option key={summary.definition.id} value={summary.definition.id}>
						{summary.definition.title || summary.definition.id} — {analysisVerdict(summary).label}
					</option>
				))}
			</select>
			<span className="ev-spacer" />
			{previous ? (
				<Link to={routes.analyses(slug, previous.definition.id)} className="ev-button" title={previous.definition.title}>
					<Icon name="chevron" className="icon--back" /> Previous
				</Link>
			) : null}
			{next ? (
				<Link to={routes.analyses(slug, next.definition.id)} className="ev-button" title={next.definition.title}>
					Next <Icon name="chevron" />
				</Link>
			) : null}
			<span className="ev-muted">
				{index + 1} of {analyses.length}
			</span>
		</nav>
	);
}

/**
 * The list of analyses, or one analysis as a document. The page is the only scroll area: the list is not a box inside
 * it, and the open analysis grows to its full height instead of scrolling inside a frame.
 */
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
		<div className="page">
			{id === undefined ? <PageHeader title="Analyses" lead="Calculations, simulations and thermal estimates: scripts with recorded inputs, tied to the design revision they ran against." /> : null}
			<Async state={state} what="the analyses">
				{(data) =>
					data.analyses.length === 0 ? (
						<Empty title="No analyses yet">The concept stage defines the first ones (ripple, losses, thermal estimates) while it selects parts.</Empty>
					) : entry && view && id !== undefined ? (
						<>
							<AnalysisNav slug={slug} analyses={data.analyses} id={id} />
							{selected === undefined ? (
								<Empty title={`There is no analysis "${id}"`}>Pick one from the list above.</Empty>
							) : selected.loadError ? (
								<Empty title="This analysis could not be loaded">{selected.loadError}</Empty>
							) : (
								<ArtifactPane slug={slug} entry={entry} view={view} version={`${selected.latest?.runId ?? ""}|${selected.runCount}`} flow />
							)}
						</>
					) : (
						<section className="section section--flush">
							<AnalysisList slug={slug} analyses={data.analyses} selected={id} />
						</section>
					)
				}
			</Async>
		</div>
	);
}
