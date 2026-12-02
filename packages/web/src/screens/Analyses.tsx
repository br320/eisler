import type { ReactNode } from "react";
import { AnalysisList } from "../analysisList.js";
import { Breadcrumbs, useProjectRecords } from "../concept.js";
import { routes } from "../links.js";
import { Link } from "../router.js";
import { analysesByStage, analysisNeedsLook, stageName } from "../rounds.js";
import { useProjectLive } from "../store.js";
import { Async, Empty, PageHeader } from "../ui.js";

export { analysisVerdict } from "../analysisList.js";

/** Every analysis of the project, grouped by the stage that defined it, failing and stale ones first. One open analysis is a page of its own (AnalysisReader). */
export default function Analyses({ slug }: { slug: string; id?: string }): ReactNode {
	const live = useProjectLive();
	const records = useProjectRecords(slug);
	return (
		<div className="page page--calm">
			<PageHeader
				crumbs={<Breadcrumbs items={[{ label: live.project?.name ?? slug, to: routes.overview(slug) }, { label: "Analyses" }]} />}
				title="Analyses"
				lead="Every calculation and simulation of the run, by the stage that defined it. Failing, stale and unrun ones come first."
			/>
			<Async state={records} what="the analyses">
				{(data) => {
					if (data.analyses.length === 0) return <Empty title="No analyses yet" icon="chart">The concept stage defines the first ones (ripple, losses, thermal estimates) while it selects parts.</Empty>;
					const groups = [...analysesByStage(data.analyses).entries()];
					return groups.map(([stageKey, analyses]) => {
						const stage = live.run?.stages.find((entry) => entry.key === stageKey);
						const name = stage ? stageName(stage, data.features) : { title: stageKey || "No stage" };
						return (
							<section key={stageKey} className="section" aria-label={name.item ?? name.title}>
								<div className="section__head">
									<h2 className="section__title">
										{stage ? (
											<Link className="ev-link" to={routes.stage(slug, stageKey, "analyses")}>
												{name.item ?? name.title}
											</Link>
										) : (
											name.title
										)}
										<span className="ev-count">{analyses.length}</span>
									</h2>
									<span className="ev-muted">{analyses.filter(analysisNeedsLook).length} to look at</span>
								</div>
								<AnalysisList slug={slug} analyses={analyses} />
							</section>
						);
					});
				}}
			</Async>
		</div>
	);
}
