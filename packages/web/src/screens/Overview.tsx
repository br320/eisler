import { useMemo, type ReactNode } from "react";
import type { AnalysisSummary, RunState, StageRequirement, StageState } from "@eisler/contracts";
import { api } from "../api.js";
import { Breadcrumbs, StatLink, useProjectRecords, type ProjectRecords } from "../concept.js";
import { routes } from "../links.js";
import { Sparkline } from "../progress.js";
import { Link } from "../router.js";
import { analysesByStage, analysisNeedsLook, costByStage, openNow, roundsByStage, stageName, type RoundSummary } from "../rounds.js";
import { useProjectLive } from "../store.js";
import { Async, ErrorPanel, Icon, PageHeader, RUN_STATUS, STAGE_STATUS, StatusBadge, cx, formatMoney, formatTime, useAsync } from "../ui.js";
import { InPersonChecks, usesLibrary } from "../unsettled.js";

/** What one row of the overview says about a stage. Every number is a link into the stage page. */
interface StageRow {
	readonly state: StageState;
	readonly name: { title: string; item?: string };
	readonly rounds: readonly RoundSummary[];
	readonly failingChecks: number;
	readonly blocking: number;
	readonly analyses: readonly AnalysisSummary[];
	readonly analysesToLook: number;
	readonly cost: number | undefined;
}

export function stageRows(run: RunState, records: ProjectRecords): StageRow[] {
	const rounds = roundsByStage(records.checks, records.reviews.reviews);
	const cost = costByStage(records.metrics);
	const analyses = analysesByStage(records.analyses);
	return run.stages.map((state) => {
		const own = analyses.get(state.key) ?? [];
		const now = openNow(state);
		return {
			state,
			name: stageName(state, records.features),
			rounds: rounds.get(state.key) ?? [],
			failingChecks: now.failingChecks,
			blocking: now.blocking,
			analyses: own,
			analysesToLook: own.filter(analysisNeedsLook).length,
			cost: cost.get(state.key),
		};
	});
}

/** Failing checks plus blocking findings per round: the figure a stage drives to zero. */
function roundFigure(round: RoundSummary): number {
	return round.failingChecks.length + round.blocking;
}

function ProgressCell({ row }: { row: StageRow }): ReactNode {
	if (row.rounds.length === 0) return <span className="ev-muted">—</span>;
	const values = row.rounds.map(roundFigure);
	return (
		<Sparkline
			values={values}
			className="ov__spark"
			label={`Failing checks plus blocking findings per round, oldest first: ${values.join(", ")}`}
			pointLabel={(value, index) => `Round ${row.rounds[index]?.iteration ?? index + 1}: ${value} failing or blocking`}
		/>
	);
}

/** The links of one row; on a phone they wrap under the title as small figures. */
function RowStats({ slug, row }: { slug: string; row: StageRow }): ReactNode {
	const key = row.state.key;
	const toLook = row.analysesToLook;
	return (
		<>
			<StatLink to={routes.stage(slug, key, "checks")} value={row.state.iteration} label={row.state.iteration === 1 ? "round" : "rounds"} title="Generator → checks → critics rounds; opens the checks of each round" />
			<StatLink
				to={routes.stage(slug, key, "checks")}
				value={row.failingChecks}
				label="checks failing"
				tone={row.failingChecks > 0 ? "bad" : undefined}
				title={row.state.checks.filter((check) => check.status !== "pass").map((check) => check.checkId).join(", ") || "Every check of the latest round passes"}
			/>
			<StatLink to={routes.stage(slug, key, "reviews")} value={row.blocking} label="blocking" tone={row.blocking > 0 ? "bad" : undefined} title="Blocker and major findings of the latest review round" />
			<StatLink
				to={routes.stage(slug, key, "analyses")}
				value={row.analyses.length}
				label="analyses"
				note={toLook > 0 ? `${toLook} to look at` : undefined}
				tone={toLook > 0 ? "warn" : undefined}
				title="Calculations and simulations this stage defined; failed, stale or not run ones are counted as to look at"
			/>
			<StatLink to={routes.metrics(slug)} value={row.cost === undefined ? "—" : formatMoney(row.cost)} label="cost" title="Model cost of this stage over every attempt" />
		</>
	);
}

function StageLine({ slug, row, nested }: { slug: string; row: StageRow; nested: boolean }): ReactNode {
	const isGate = row.state.stage === "gate";
	const to = isGate ? routes.gate(slug) : routes.stage(slug, row.state.key);
	const working = ["generating", "checking", "reviewing"].includes(row.state.status);
	return (
		<li className={cx("ov__row", nested && "ov__row--nested", working && "ov__row--current")} data-stage={row.state.key}>
			<Link to={to} className="ov__name">
				<span className="ov__title">{nested ? row.name.item : row.name.title}</span>
				{nested ? null : row.name.item ? <span className="ev-muted"> {row.name.item}</span> : null}
				<Icon name="chevron" className="ov__go" />
			</Link>
			<span className="ov__status">
				<Link to={to} className="ov__statuslink">
					<StatusBadge table={STAGE_STATUS} status={row.state.status} />
				</Link>
			</span>
			<span className="ov__progress">
				<Link to={routes.stage(slug, row.state.key)} aria-label={`Progress of ${row.name.item ?? row.name.title} per round`}>
					<ProgressCell row={row} />
				</Link>
			</span>
			{isGate ? (
				<span className="ov__stats ov__stats--gate">
					<Link to={routes.gate(slug)} className="ev-link">
						Open the gate
					</Link>
				</span>
			) : (
				<span className="ov__stats">
					<RowStats slug={slug} row={row} />
				</span>
			)}
		</li>
	);
}

/** Concept rows of one run share a group heading: one row per feature under it. */
function groupRows(rows: readonly StageRow[]): { head?: string; rows: StageRow[] }[] {
	const groups: { head?: string; rows: StageRow[] }[] = [];
	for (const row of rows) {
		const last = groups.at(-1);
		if (row.state.item !== undefined && last?.head === row.state.stage) last.rows.push(row);
		else if (row.state.item !== undefined) groups.push({ head: row.state.stage, rows: [row] });
		else groups.push({ rows: [row] });
	}
	return groups;
}

function Attention({ slug, run }: { slug: string; run: RunState }): ReactNode {
	const items: ReactNode[] = [];
	if (run.status === "awaiting-gate") {
		items.push(
			<Link key="gate" to={routes.gate(slug)} className="attention attention--accent">
				<Icon name="gate" />
				<span>
					<strong>The concept waits at the gate for your decision.</strong> Open the decisions
				</span>
				<Icon name="chevron" />
			</Link>,
		);
	}
	if (run.escalation) {
		items.push(
			<Link key="escalation" to={routes.live(slug)} className="attention attention--warning">
				<Icon name="alert" />
				<span>
					<strong>{run.escalation.stageKey} cannot go on by itself.</strong> {run.escalation.summary}
				</span>
				<Icon name="chevron" />
			</Link>,
		);
	}
	if ((run.status === "stopped" || run.status === "failed") && run.detail) {
		items.push(
			<p key="detail" className="attention attention--quiet">
				<Icon name={run.status === "failed" ? "alert" : "stop"} />
				<span>{run.detail}</span>
			</p>,
		);
	}
	return items.length > 0 ? <div className="stack">{items}</div> : null;
}

function Totals({ slug, run, rows, records }: { slug: string; run: RunState; rows: readonly StageRow[]; records: ProjectRecords }): ReactNode {
	const failing = rows.reduce((sum, row) => sum + row.failingChecks, 0);
	const blocking = rows.reduce((sum, row) => sum + row.blocking, 0);
	const toLook = records.analyses.filter(analysisNeedsLook).length;
	const rounds = rows.reduce((sum, row) => sum + row.state.iteration, 0);
	return (
		<div className="ov__totals">
			<div className="ov__figures">
				<StatLink to={routes.metrics(slug)} value={rounds} label="rounds in all" />
				<StatLink to={firstWith(rows, (row) => row.failingChecks > 0, slug, "checks")} value={failing} label="failing checks" tone={failing > 0 ? "bad" : undefined} />
				<StatLink to={firstWith(rows, (row) => row.blocking > 0, slug, "reviews")} value={blocking} label="blocking findings" tone={blocking > 0 ? "bad" : undefined} />
				<StatLink to={routes.analyses(slug)} value={records.analyses.length} label="analyses" note={toLook > 0 ? `${toLook} to look at` : undefined} tone={toLook > 0 ? "warn" : undefined} />
				<StatLink to={routes.metrics(slug)} value={formatMoney(run.costUsd)} label="model cost" />
			</div>
		</div>
	);
}

/** The first stage with something open, so a total opens where the problem is. */
function firstWith(rows: readonly StageRow[], test: (row: StageRow) => boolean, slug: string, tab: "checks" | "reviews"): string {
	const row = rows.find(test);
	return row ? routes.stage(slug, row.state.key, tab) : routes.overview(slug);
}

/** Where the run is: its status, the stage it is at (a link) and when it last moved. */
function RunWhere({ slug, run, rows }: { slug: string; run: RunState; rows: readonly StageRow[] | undefined }): ReactNode {
	const current = rows?.find((row) => row.state.key === run.currentStage);
	return (
		<>
			<StatusBadge table={RUN_STATUS} status={run.status} />
			{current ? (
				<span>
					at{" "}
					<Link className="ev-link" to={routes.stage(slug, current.state.key)}>
						{current.name.title}
						{current.name.item ? ` · ${current.name.item}` : ""}
					</Link>
				</span>
			) : null}
			<span>updated {formatTime(run.updatedAt)}</span>
		</>
	);
}

/** Library items the design uses that only an in-person check can settle; listed once the library stage ran. */
function InPersonList({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const inUse = usesLibrary(live.run);
	const report = useAsync(() => (inUse ? api.statusReport(slug) : Promise.resolve(undefined)), [slug, inUse, live.versions.records]);
	if (report.error) return <ErrorPanel compact title="Could not load the library status, so items that need an in-person check are not listed" error={report.error} onRetry={report.reload} />;
	return <InPersonChecks items={report.data?.unsettled ?? []} />;
}

function Later({ run, requirements }: { run: RunState; requirements: readonly StageRequirement[] }): ReactNode {
	const known = new Set(run.stages.map((stage) => stage.stage));
	const later = requirements.filter((requirement) => !known.has(requirement.stage));
	if (later.length === 0) return null;
	return (
		<p className="ev-muted ov__later">
			Then: {later.map((requirement) => requirement.title).join(" · ")}
		</p>
	);
}

export default function Overview({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const records = useProjectRecords(slug);
	const run = live.run;
	const rows = useMemo(() => (run && records.data ? stageRows(run, records.data) : undefined), [run, records.data]);
	if (!run) return null;
	return (
		<div className="page page--calm">
			<PageHeader
				crumbs={<Breadcrumbs items={[{ label: "Projects", to: routes.projects() }, { label: live.project?.name ?? slug }]} />}
				title="Overview"
				meta={<RunWhere slug={slug} run={run} rows={rows} />}
				actions={
					run.status === "awaiting-gate" ? (
						<Link to={routes.gate(slug)} className="ev-button ev-button--primary">
							<Icon name="gate" /> Open the gate
						</Link>
					) : (
						<Link to={routes.live(slug)} className="ev-button hide-phone">
							<Icon name="run" /> Live activity
						</Link>
					)
				}
			/>
			<Attention slug={slug} run={run} />
			<InPersonList slug={slug} />
			<Async state={records} what="the checks, reviews and analyses">
				{(data) =>
					rows ? (
						<>
							<Totals slug={slug} run={run} rows={rows} records={data} />
							<section className="section section--flush ov-section" aria-labelledby="ov-stages">
								<div className="ov__head" aria-hidden="true">
									<span>Stage</span>
									<span>Status</span>
									<span>Progress</span>
									<span className="ev-num">Rounds</span>
									<span className="ev-num">Failing checks</span>
									<span className="ev-num">Blocking findings</span>
									<span className="ev-num">Analyses</span>
									<span className="ev-num">Cost</span>
								</div>
								<h2 id="ov-stages" className="visually-hidden">
									Stages
								</h2>
								<ol className="ov" aria-label="Stages">
									{groupRows(rows).map((group, index) =>
										group.head ? (
											<li key={`${group.head}-${index}`} className="ov__group">
												<span className="ov__grouptitle">
													{group.rows[0]?.name.title} <span className="ev-muted">· {group.rows.length} features</span>
												</span>
												<ol className="ov">
													{group.rows.map((row) => (
														<StageLine key={row.state.key} slug={slug} row={row} nested />
													))}
												</ol>
											</li>
										) : (
											group.rows.map((row) => <StageLine key={row.state.key} slug={slug} row={row} nested={false} />)
										),
									)}
								</ol>
							</section>
							<Later run={run} requirements={data.requirements} />
						</>
					) : null
				}
			</Async>
		</div>
	);
}
