import { useMemo, useState, type ReactNode } from "react";
import type { AnalysisAssertion, AnalysisRun, AnalysisSummary, SourceRef } from "@eisler/contracts";
import { api, urls } from "../api.js";
import { sourceLink } from "../components.js";
import { splitTitle } from "../analysisList.js";
import { Breadcrumbs, Clamp, Fold, JumpBar, useProjectRecords } from "../concept.js";
import { routes } from "../links.js";
import { Link } from "../router.js";
import { stageName } from "../rounds.js";
import { useProjectLive } from "../store.js";
import { Async, Badge, Empty, cx, ErrorPanel, Loading, formatDuration, formatTime, useAsync } from "../ui.js";
import { analysisVerdict } from "../analysisList.js";

/**
 * An analysis as one page: what it asks, the verdict, failing assertions first, results, charts at full width, the
 * inputs with their sources, the script and the command, and the run history. The page is the only scroll area:
 * long lists are folded, tables become rows that wrap, code wraps instead of scrolling sideways.
 */

const PASSING_SHOWN = 6;

function display(value: unknown): string {
	if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(6)));
	return typeof value === "string" ? value : JSON.stringify(value);
}

function runFile(slug: string, run: AnalysisRun, relative: string): string {
	return urls.file(slug, `analysis/${run.analysisId}/runs/${run.runId}/${relative}`);
}

function AssertionRow({ assertion }: { assertion: AnalysisAssertion }): ReactNode {
	return (
		<li className="kv kv--assert">
			<Badge tone={assertion.pass ? "ok" : "error"} icon={assertion.pass ? "check" : "cross"}>
				{assertion.pass ? "pass" : "fail"}
			</Badge>
			<span className="kv__main">
				<span>{assertion.description}</span>
				<code className="ev-muted">{assertion.id}</code>
			</span>
			<span className="kv__value">
				{display(assertion.actual)} <span className="ev-muted">limit {assertion.limit}</span>
			</span>
		</li>
	);
}

function Assertions({ run }: { run: AnalysisRun }): ReactNode {
	const failing = run.assertions.filter((assertion) => !assertion.pass);
	const passing = run.assertions.filter((assertion) => assertion.pass);
	if (run.assertions.length === 0) return <p className="ev-muted">This analysis makes no pass/fail statements.</p>;
	return (
		<>
			{failing.length > 0 ? (
				<ul className="kvs">
					{failing.map((assertion) => (
						<AssertionRow key={assertion.id} assertion={assertion} />
					))}
				</ul>
			) : (
				<p>
					<Badge tone="ok" icon="check">
						all {passing.length} pass
					</Badge>
				</p>
			)}
			{passing.length > 0 ? (
				<>
					<ul className="kvs">
						{passing.slice(0, failing.length > 0 ? 0 : PASSING_SHOWN).map((assertion) => (
							<AssertionRow key={assertion.id} assertion={assertion} />
						))}
					</ul>
					{passing.length > (failing.length > 0 ? 0 : PASSING_SHOWN) ? (
						<Fold summary={`${failing.length > 0 ? `The ${passing.length} passing assertions` : `${passing.length - PASSING_SHOWN} more passing`}`}>
							<ul className="kvs">
								{passing.slice(failing.length > 0 ? 0 : PASSING_SHOWN).map((assertion) => (
									<AssertionRow key={assertion.id} assertion={assertion} />
								))}
							</ul>
						</Fold>
					) : null}
				</>
			) : null}
		</>
	);
}

const OUTPUTS_SHOWN = 12;

function Outputs({ run }: { run: AnalysisRun }): ReactNode {
	if (run.outputs.length === 0) return <p className="ev-muted">No outputs recorded.</p>;
	const rest = run.outputs.slice(OUTPUTS_SHOWN);
	return (
		<>
			<OutputRows outputs={run.outputs.slice(0, OUTPUTS_SHOWN)} />
			{rest.length > 0 ? (
				<Fold summary={`${rest.length} more results`}>
					<OutputRows outputs={rest} />
				</Fold>
			) : null}
		</>
	);
}

function OutputRows({ outputs }: { outputs: readonly AnalysisRun["outputs"][number][] }): ReactNode {
	return (
		<ul className="kvs">
			{outputs.map((output) => (
				<li key={output.name} className="kv">
					<span className="kv__main">
						<code>{output.name}</code>
						{output.description ? <span className="ev-muted">{output.description}</span> : null}
					</span>
					<span className="kv__value">
						{display(output.value)} {output.unit ?? ""}
					</span>
				</li>
			))}
		</ul>
	);
}

function Source({ slug, source }: { slug: string; source: SourceRef | string | undefined }): ReactNode {
	if (source === undefined) return <span className="unknown">source not stated</span>;
	if (typeof source === "string") return <span className="ev-muted">{source}</span>;
	const to = sourceLink(slug, source);
	const label = `${source.document}${source.page ? ` p. ${source.page}` : ""}${source.locator ? ` · ${source.locator}` : ""}`;
	return to ? (
		<Link className="ev-link ev-ref" to={to}>
			{label}
		</Link>
	) : (
		<span className="ev-ref">{label}</span>
	);
}

function Inputs({ slug, summary }: { slug: string; summary: AnalysisSummary }): ReactNode {
	const inputs = Object.entries(summary.definition.inputs ?? {});
	if (inputs.length === 0) return <p className="ev-muted">No named inputs.</p>;
	return (
		<ul className="kvs">
			{inputs.map(([name, input]) => (
				<li key={name} className="kv">
					<span className="kv__main">
						<code>{name}</code>
						<Source slug={slug} source={input.source} />
					</span>
					<span className="kv__value">
						{display(input.value)} {input.unit ?? ""}
					</span>
				</li>
			))}
		</ul>
	);
}

function Charts({ slug, run }: { slug: string; run: AnalysisRun }): ReactNode {
	if (run.series.length === 0) return <p className="ev-muted">This run drew no chart.</p>;
	return (
		<div className="charts">
			{run.series.map((series) => (
				<figure key={series.id} className="chart">
					{series.plot ? <img src={runFile(slug, run, series.plot)} alt={`${series.title}: ${series.y.label} against ${series.x.label}`} loading="lazy" /> : <p className="ev-muted">No chart rendered for this series.</p>}
					<figcaption>
						<strong>{series.title}</strong>{" "}
						<a className="ev-link" href={runFile(slug, run, series.data)} download>
							Data (CSV)
						</a>
					</figcaption>
				</figure>
			))}
		</div>
	);
}

/** A text file fetched only when its fold is opened. */
function LazyText({ url, what }: { url: string; what: string }): ReactNode {
	const [open, setOpen] = useState(false);
	const text = useAsync(() => (open ? api.text(url) : Promise.resolve(undefined)), [url, open]);
	return (
		<details className="fold2" onToggle={(event) => setOpen(event.currentTarget.open)}>
			<summary className="fold2__summary">
				<span className="fold2__text">{what}</span>
			</summary>
			<div className="fold2__body">
				{text.error ? <ErrorPanel compact title={`Could not load ${what.toLowerCase()}`} error={text.error} onRetry={text.reload} /> : text.data === undefined ? open ? <Loading what={what.toLowerCase()} /> : null : <pre className="convo__text">{text.data}</pre>}
			</div>
		</details>
	);
}

function History({ slug, id, runs, shown }: { slug: string; id: string; runs: readonly AnalysisRun[]; shown: string | undefined }): ReactNode {
	return (
		<ul className="list-rows">
			{runs.map((run) => (
				<li key={run.runId}>
					<Link className="list-rows__row" to={`${routes.analyses(slug, id)}?run=${encodeURIComponent(run.runId)}`} aria-current={run.runId === shown ? "page" : undefined}>
						<Badge tone={run.status === "ok" && run.assertions.every((assertion) => assertion.pass) ? "ok" : "error"}>{run.status === "ok" ? `${run.assertions.filter((assertion) => assertion.pass).length}/${run.assertions.length} pass` : run.status}</Badge>
						<span className="list-rows__main">
							<span>{formatTime(run.startedAt)}</span>
							<code className="ev-muted">{run.runId}</code>
						</span>
						<span className="ev-muted">{formatDuration(run.durationMs)}</span>
					</Link>
				</li>
			))}
		</ul>
	);
}

function ReaderBody({ slug, summary, search }: { slug: string; summary: AnalysisSummary; search: string }): ReactNode {
	const live = useProjectLive();
	const id = summary.definition.id;
	const runs = useAsync(() => api.analysisRuns(slug, id), [slug, id, summary.runCount, live.versions.artifacts]);
	const sorted = useMemo(() => [...(runs.data?.runs ?? [])].sort((a, b) => b.runId.localeCompare(a.runId)), [runs.data]);
	const wanted = new URLSearchParams(search).get("run");
	const run = sorted.find((candidate) => candidate.runId === wanted) ?? summary.latest;
	const definition = summary.definition;
	const failing = run?.assertions.filter((assertion) => !assertion.pass).length ?? 0;
	const jumps = [
		{ id: "an-assertions", label: "Assertions", count: run?.assertions.length },
		{ id: "an-results", label: "Results", count: run?.outputs.length },
		...(run && run.series.length > 0 ? [{ id: "an-charts", label: "Charts", count: run.series.length }] : []),
		{ id: "an-inputs", label: "Inputs", count: Object.keys(definition.inputs ?? {}).length },
		{ id: "an-script", label: "Script" },
		{ id: "an-history", label: "Runs", count: summary.runCount },
	];
	return (
		<>
			<div className="an__glance">
				<a className="stat" href="#an-assertions">
					<span className={failing > 0 ? "stat__value stat--bad" : "stat__value"}>{run ? `${run.assertions.length - failing}/${run.assertions.length}` : "—"}</span>
					<span className="stat__label">assertions pass</span>
				</a>
				<a className="stat" href="#an-results">
					<span className="stat__value">{run?.outputs.length ?? 0}</span>
					<span className="stat__label">results</span>
				</a>
				<a className="stat" href="#an-history">
					<span className="stat__value">{summary.runCount}</span>
					<span className="stat__label">runs</span>
				</a>
				<span className="stat">
					<span className="stat__value stat__value--small">{run ? formatTime(run.startedAt) : "never"}</span>
					<span className="stat__label">{run && run.runId !== summary.latest?.runId ? "this (older) run" : "latest run"}</span>
				</span>
			</div>
			<JumpBar items={jumps} />
			{run?.error ? <ErrorPanel compact title="This run ended with an error" error={run.error} /> : null}
			{!run ? <Empty title="Never run">This analysis is defined but has no result yet.</Empty> : null}
			{run ? (
				<>
					<section className="section" id="an-assertions" aria-labelledby="an-assertions-title">
						<h2 id="an-assertions-title" className="section__title">
							Assertions
						</h2>
						<Assertions run={run} />
					</section>
					<section className="section" id="an-results" aria-labelledby="an-results-title">
						<h2 id="an-results-title" className="section__title">
							Results
						</h2>
						<Outputs run={run} />
					</section>
					{run.series.length > 0 ? (
						<section className="section" id="an-charts" aria-labelledby="an-charts-title">
							<h2 id="an-charts-title" className="section__title">
								Charts
							</h2>
							<Charts slug={slug} run={run} />
						</section>
					) : null}
				</>
			) : null}
			<section className="section" id="an-inputs" aria-labelledby="an-inputs-title">
				<h2 id="an-inputs-title" className="section__title">
					Inputs
				</h2>
				<Inputs slug={slug} summary={summary} />
				{definition.supports && definition.supports.length > 0 ? <p className="ev-muted">Supports {definition.supports.join(", ")}</p> : null}
			</section>
			<section className="section" id="an-script" aria-labelledby="an-script-title">
				<h2 id="an-script-title" className="section__title">
					Script and command
				</h2>
				{run ? <pre className="convo__text">{run.command.join(" ")}</pre> : null}
				<p className="ev-muted">
					{definition.runtime} · entry <code>{definition.entry}</code>
					{run ? ` · ${formatDuration(run.durationMs)}${run.toolVersion ? ` · ${run.toolVersion}` : ""}` : ""}
				</p>
				<LazyText url={urls.file(slug, `analysis/${id}/${definition.entry}`)} what={`The script (${definition.entry})`} />
				{run?.log ? <LazyText url={runFile(slug, run, run.log)} what="The run log" /> : null}
			</section>
			<section className="section" id="an-history" aria-labelledby="an-history-title">
				<h2 id="an-history-title" className="section__title">
					Runs
				</h2>
				<Async state={runs} what="the runs">
					{() => <History slug={slug} id={id} runs={sorted} shown={run?.runId} />}
				</Async>
			</section>
		</>
	);
}

function AnalysisHeader({ crumbs, title, children }: { crumbs: ReactNode; title: string; children: ReactNode }): ReactNode {
	const { head, rest } = splitTitle(title);
	return (
		<header className="page-header">
			<div className="page-header__text">
				{crumbs}
				<h1 className={cx("page-header__title", head.length > 80 && "page-header__title--long")}>{head}</h1>
				{rest ? <p className="page-header__subtitle">{rest}</p> : null}
				{children}
			</div>
		</header>
	);
}

export default function AnalysisReader({ slug, id, search }: { slug: string; id: string; search: string }): ReactNode {
	const live = useProjectLive();
	const records = useProjectRecords(slug);
	return (
		<div className="page page--calm">
			<Async state={records} what="the analysis">
				{(data) => {
					const summary = data.analyses.find((entry) => entry.definition.id === id);
					const stage = live.run?.stages.find((entry) => entry.key === summary?.definition.stageKey);
					const name = stage ? stageName(stage, data.features) : undefined;
					const crumbs = [
						{ label: live.project?.name ?? slug, to: routes.overview(slug) },
						...(stage && name ? [{ label: name.item ?? name.title, to: routes.stage(slug, stage.key) }, { label: "Analyses", to: routes.stage(slug, stage.key, "analyses") }] : [{ label: "Analyses", to: routes.analyses(slug) }]),
						{ label: id },
					];
					if (!summary) return <Empty title={`There is no analysis “${id}”`}>It may have been renamed; the stage's Analyses tab lists the current ones.</Empty>;
					const verdict = analysisVerdict(summary);
					return (
						<>
							<AnalysisHeader crumbs={<Breadcrumbs items={crumbs} />} title={summary.definition.title || id}>
								<div className="page-header__meta">
									<Badge tone={verdict.tone} icon={verdict.icon}>
										{verdict.label}
									</Badge>
									<Badge>{summary.definition.kind}</Badge>
									<code className="ev-muted">{id}</code>
								</div>
								<Clamp text={summary.loadError ?? summary.definition.purpose} />
								{summary.stale ? <p className="ev-notice ev-notice--warning">The inputs or the files this analysis depends on changed after the latest run: its results describe an older design.</p> : null}
							</AnalysisHeader>
							{summary.loadError ? null : <ReaderBody slug={slug} summary={summary} search={search} />}
						</>
					);
				}}
			</Async>
		</div>
	);
}
