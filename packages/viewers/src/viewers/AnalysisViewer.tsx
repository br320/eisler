import { useMemo, useState, type ReactNode } from "react";
import type { AnalysisQuantity, AnalysisRun, Anchor, SourceRef } from "@eisler/contracts";
import { formatDuration, formatTime, SourceCite } from "../shared/format.js";
import { useLoaded } from "../shared/load.js";
import { MarkerList, numberMarkers } from "../shared/markers.js";
import { Badge, Button, CommentOnArtifact, ErrorMessage, Frame, Loading, Notice, Spacer, ToolbarTitle, type Tone } from "../shared/ui.js";
import type { AnalysisBundle, ViewerProps, ViewOf } from "../types.js";

const RUN_TONES: Readonly<Record<AnalysisRun["status"], Tone>> = { ok: "ok", failed: "error", error: "error" };
const RUN_LABELS: Readonly<Record<AnalysisRun["status"], string>> = { ok: "Passed", failed: "Failed", error: "Did not run" };

function display(value: unknown): string {
	if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(6)));
	return typeof value === "string" ? value : JSON.stringify(value);
}

function shortHash(hash: string): string {
	return hash.slice(0, 8);
}

function revisionLabel(run: AnalysisRun): string {
	const commit = run.revision.commit ? shortHash(run.revision.commit) : "uncommitted";
	return `${commit}${run.revision.dirty ? " + local changes" : ""}`;
}

/** The contract's layout under an analysis descriptor's `filesUrl`: `<filesUrl>/runs/<runId>/<relative path>`. */
function runFileUrl(filesUrl: string): NonNullable<AnalysisBundle["fileUrl"]> {
	const base = filesUrl.replace(/\/+$/, "");
	return (runId, relativePath) => `${base}/runs/${encodeURIComponent(runId)}/${relativePath.split("/").map(encodeURIComponent).join("/")}`;
}

/** A calculation, simulation or thermal estimate: what it asks, what went in, what came out, and how to rerun it. */
export function AnalysisViewer(props: ViewerProps): ReactNode {
	const view = props.view as ViewOf<"analysis">;
	const loader = props.loaders?.analysis;
	const bundle = useLoaded(`${view.analysisId}|${loader ? "1" : "0"}|${view.filesUrl ?? ""}`, async () => {
		if (!loader) throw new Error("No analysis loader was supplied to the viewer (ViewerProps.loaders.analysis).");
		const loaded = await loader(view.analysisId);
		// The host's own loader wins; otherwise run files are fetched from where the descriptor says they are served.
		return loaded.fileUrl || !view.filesUrl ? loaded : { ...loaded, fileUrl: runFileUrl(view.filesUrl) };
	});
	const markers = useMemo(() => numberMarkers(props.markers), [props.markers]);

	const toolbar = (
		<>
			<ToolbarTitle title={props.entry.title} detail="Analysis" />
			<Spacer />
			<CommentOnArtifact onAnchor={props.onAnchor} label="Comment on analysis" />
		</>
	);

	return (
		<Frame kind="analysis" label={props.entry.title} toolbar={toolbar} side={markers.length > 0 ? <MarkerList items={markers} title="Comments and findings" /> : undefined}>
			{bundle.status === "loading" ? <Loading what="analysis" /> : null}
			{bundle.status === "error" ? <ErrorMessage title={`Analysis ${view.analysisId} could not be loaded`} error={bundle.error} /> : null}
			{bundle.status === "ready" ? <AnalysisBody bundle={bundle.value} onAnchor={props.onAnchor} onOpenSource={props.onOpenSource} /> : null}
		</Frame>
	);
}

interface BodyProps {
	bundle: AnalysisBundle;
	onAnchor?: (anchor: Anchor) => void;
	onOpenSource?: (source: SourceRef) => void;
}

function AnalysisBody({ bundle, onAnchor, onOpenSource }: BodyProps): ReactNode {
	const { summary } = bundle;
	const { definition } = summary;
	const runs = useMemo(() => [...bundle.runs].sort((a, b) => b.runId.localeCompare(a.runId)), [bundle.runs]);
	const latestId = summary.latest?.runId ?? runs[0]?.runId;
	const [selectedId, setSelectedId] = useState(latestId);
	const [comparedId, setComparedId] = useState("");
	const run = runs.find((candidate) => candidate.runId === selectedId) ?? summary.latest ?? runs[0];
	const compared = runs.find((candidate) => candidate.runId === comparedId);
	const comment = onAnchor ? (name: string) => onAnchor({ kind: "text", quote: name }) : undefined;

	return (
		<div className="ev-scroll ev-doc">
			<header className="ev-doc__header">
				<h2 className="ev-doc__title">{definition.title}</h2>
				<div className="ev-badges">
					<Badge>{definition.kind}</Badge>
					{run ? <Badge tone={RUN_TONES[run.status]}>{RUN_LABELS[run.status]}</Badge> : <Badge tone="warning">Never run</Badge>}
					{summary.stale ? <Badge tone="warning">Stale</Badge> : null}
					<span className="ev-muted">
						{summary.runCount} run{summary.runCount === 1 ? "" : "s"} · <code>{definition.id}</code>
					</span>
				</div>
				<p className="ev-doc__lead">{definition.purpose}</p>
				{summary.stale ? <Notice tone="warning">The inputs or the files this analysis depends on changed after the latest run. Its results describe an older design.</Notice> : null}
			</header>

			<Section title="Inputs">
				<table className="ev-table">
					<thead>
						<tr>
							<th>Name</th>
							<th className="ev-num">Value</th>
							<th>Unit</th>
							<th>Source</th>
						</tr>
					</thead>
					<tbody>
						{Object.entries(definition.inputs).map(([name, input]) => (
							<tr key={name}>
								<td>
									<code>{name}</code>
								</td>
								<td className="ev-num">{display(input.value)}</td>
								<td>{input.unit ?? ""}</td>
								<td>{input.source ? <SourceCite source={input.source} onOpen={onOpenSource} /> : <span className="ev-muted">not stated</span>}</td>
							</tr>
						))}
					</tbody>
				</table>
				{definition.supports && definition.supports.length > 0 ? <p className="ev-muted">Supports: {definition.supports.join(", ")}</p> : null}
			</Section>

			{run ? (
				<>
					{run.error ? <ErrorMessage title="This run ended with an error" error={run.error} /> : null}
					<Section title="Assertions" count={run.assertions.length}>
						{run.assertions.length === 0 ? (
							<p className="ev-muted">This analysis makes no pass/fail statements.</p>
						) : (
							<table className="ev-table" data-testid="assertions">
								<thead>
									<tr>
										<th>Result</th>
										<th>Assertion</th>
										<th className="ev-num">Actual</th>
										<th>Limit</th>
										{comment ? <th /> : null}
									</tr>
								</thead>
								<tbody>
									{run.assertions.map((assertion) => (
										<tr key={assertion.id}>
											<td>
												<Badge tone={assertion.pass ? "ok" : "error"}>{assertion.pass ? "Pass" : "Fail"}</Badge>
											</td>
											<td>
												<code>{assertion.id}</code>
												<div>{assertion.description}</div>
											</td>
											<td className="ev-num">{display(assertion.actual)}</td>
											<td>{assertion.limit}</td>
											{comment ? (
												<td>
													<Button variant="quiet" onClick={() => comment(assertion.id)}>
														Comment
													</Button>
												</td>
											) : null}
										</tr>
									))}
								</tbody>
							</table>
						)}
					</Section>

					<Section title="Outputs" count={run.outputs.length}>
						<table className="ev-table">
							<thead>
								<tr>
									<th>Name</th>
									<th className="ev-num">Value</th>
									<th>Unit</th>
									<th>Description</th>
									{comment ? <th /> : null}
								</tr>
							</thead>
							<tbody>
								{run.outputs.map((output) => (
									<tr key={output.name}>
										<td>
											<code>{output.name}</code>
										</td>
										<td className="ev-num">{display(output.value)}</td>
										<td>{output.unit ?? ""}</td>
										<td>{output.description ?? ""}</td>
										{comment ? (
											<td>
												<Button variant="quiet" onClick={() => comment(output.name)}>
													Comment
												</Button>
											</td>
										) : null}
									</tr>
								))}
							</tbody>
						</table>
					</Section>

					{run.series.length > 0 ? (
						<Section title="Charts" count={run.series.length}>
							<div className="ev-charts">
								{run.series.map((series) => (
									<Chart key={series.id} run={run} series={series} fileUrl={bundle.fileUrl} />
								))}
							</div>
						</Section>
					) : null}

					<Section title="How this result was produced">
						<pre className="ev-code ev-code--wrap" data-testid="command">
							{run.command.join(" ")}
						</pre>
						<p className="ev-muted">
							Run <code>{run.runId}</code> · {formatTime(run.startedAt)} · {formatDuration(run.durationMs)} · design revision {revisionLabel(run)} · inputs{" "}
							<code>{shortHash(run.revision.inputsHash)}</code>
							{run.toolVersion ? ` · ${run.toolVersion}` : ""}
						</p>
						{run.sources && run.sources.length > 0 ? (
							<ul className="ev-list">
								{run.sources.map((source, index) => (
									<li key={index}>
										<SourceCite source={source} onOpen={onOpenSource} />
									</li>
								))}
							</ul>
						) : null}
						{run.log ? (
							<details className="ev-details">
								<summary>Log</summary>
								<pre className="ev-code">{run.log}</pre>
							</details>
						) : null}
					</Section>
				</>
			) : (
				<Notice tone="warning">This analysis has been defined but never run, so there are no results to show.</Notice>
			)}

			<Section title="Run history" count={runs.length}>
				{runs.length === 0 ? (
					<p className="ev-muted">No runs recorded.</p>
				) : (
					<table className="ev-table" data-testid="run-history">
						<thead>
							<tr>
								<th>Run</th>
								<th>Started</th>
								<th>Result</th>
								<th>Design revision</th>
								<th>Inputs</th>
								<th>Show</th>
								<th>Compare</th>
							</tr>
						</thead>
						<tbody>
							{runs.map((candidate) => (
								<tr key={candidate.runId} className={candidate.runId === run?.runId ? "ev-row--current" : undefined}>
									<td>
										<code>{candidate.runId}</code>
									</td>
									<td>{formatTime(candidate.startedAt)}</td>
									<td>
										<Badge tone={RUN_TONES[candidate.status]}>{RUN_LABELS[candidate.status]}</Badge>{" "}
										{candidate.runId === latestId && summary.stale ? <Badge tone="warning">Stale</Badge> : null}
									</td>
									<td>{revisionLabel(candidate)}</td>
									<td>
										<code>{shortHash(candidate.revision.inputsHash)}</code>
									</td>
									<td>
										<label className="ev-hit">
											<input type="radio" className="ev-radio" name="ev-run-shown" aria-label={`Show run ${candidate.runId}`} checked={candidate.runId === run?.runId} onChange={() => setSelectedId(candidate.runId)} />
										</label>
									</td>
									<td>
										<label className="ev-hit">
											<input
												type="checkbox"
												className="ev-checkbox"
												aria-label={`Compare with run ${candidate.runId}`}
												disabled={candidate.runId === run?.runId}
												checked={candidate.runId === comparedId}
												onChange={(event) => setComparedId(event.currentTarget.checked ? candidate.runId : "")}
											/>
										</label>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</Section>

			{run && compared && compared.runId !== run.runId ? <RunDiff shown={run} other={compared} /> : null}
		</div>
	);
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }): ReactNode {
	return (
		<section className="ev-section">
			<h3 className="ev-section__title">
				{title}
				{count !== undefined ? <span className="ev-count">{count}</span> : null}
			</h3>
			{children}
		</section>
	);
}

function Chart({ run, series, fileUrl }: { run: AnalysisRun; series: AnalysisRun["series"][number]; fileUrl: AnalysisBundle["fileUrl"] }): ReactNode {
	const [failed, setFailed] = useState(false);
	const plotUrl = series.plot && fileUrl ? fileUrl(run.runId, series.plot) : undefined;
	const axes = `${series.y.label}${series.y.unit ? ` (${series.y.unit})` : ""} against ${series.x.label}${series.x.unit ? ` (${series.x.unit})` : ""}`;
	return (
		<figure className="ev-chart">
			{plotUrl && !failed ? (
				<img src={plotUrl} alt={`${series.title}: ${axes}`} loading="lazy" onError={() => setFailed(true)} />
			) : (
				<div className="ev-chart__missing">
					{failed && plotUrl ? `Could not load ${plotUrl}` : series.plot ? `Chart file ${series.plot} (the descriptor has no filesUrl and the host supplied no way to fetch run files)` : "No chart was rendered for this series"}
				</div>
			)}
			<figcaption>
				<strong>{series.title}</strong> <span className="ev-muted">{axes}</span>{" "}
				{fileUrl ? (
					<a className="ev-link" href={fileUrl(run.runId, series.data)} download>
						Data (CSV)
					</a>
				) : null}
			</figcaption>
		</figure>
	);
}

function byName(outputs: readonly AnalysisQuantity[]): Map<string, AnalysisQuantity> {
	return new Map(outputs.map((output) => [output.name, output]));
}

function delta(before: AnalysisQuantity | undefined, after: AnalysisQuantity | undefined): string {
	if (!before || !after) return before ? "removed" : "added";
	if (typeof before.value === "number" && typeof after.value === "number") {
		const change = after.value - before.value;
		if (change === 0) return "—";
		const relative = before.value !== 0 ? ` (${change > 0 ? "+" : ""}${((change / Math.abs(before.value)) * 100).toFixed(1)}%)` : "";
		return `${change > 0 ? "+" : ""}${display(change)}${relative}`;
	}
	return before.value === after.value ? "—" : "changed";
}

/** Outputs and assertion results of two runs side by side: the shown run against an earlier or later one. */
function RunDiff({ shown, other }: { shown: AnalysisRun; other: AnalysisRun }): ReactNode {
	const [before, after] = other.runId < shown.runId ? [other, shown] : [shown, other];
	const beforeOutputs = byName(before.outputs);
	const afterOutputs = byName(after.outputs);
	const names = [...new Set([...beforeOutputs.keys(), ...afterOutputs.keys()])];
	const beforePass = new Map(before.assertions.map((assertion) => [assertion.id, assertion.pass]));
	const flipped = after.assertions.filter((assertion) => beforePass.has(assertion.id) && beforePass.get(assertion.id) !== assertion.pass);

	return (
		<Section title="Comparison of two runs">
			<p className="ev-muted">
				From <code>{before.runId}</code> to <code>{after.runId}</code>
				{before.revision.inputsHash === after.revision.inputsHash ? " · same inputs" : " · inputs changed"}
			</p>
			<table className="ev-table" data-testid="run-diff">
				<thead>
					<tr>
						<th>Output</th>
						<th className="ev-num">Earlier</th>
						<th className="ev-num">Later</th>
						<th className="ev-num">Change</th>
						<th>Unit</th>
					</tr>
				</thead>
				<tbody>
					{names.map((name) => {
						const earlier = beforeOutputs.get(name);
						const later = afterOutputs.get(name);
						const change = delta(earlier, later);
						return (
							<tr key={name} className={change === "—" ? undefined : "ev-row--changed"}>
								<td>
									<code>{name}</code>
								</td>
								<td className="ev-num">{earlier ? display(earlier.value) : ""}</td>
								<td className="ev-num">{later ? display(later.value) : ""}</td>
								<td className="ev-num">{change}</td>
								<td>{later?.unit ?? earlier?.unit ?? ""}</td>
							</tr>
						);
					})}
				</tbody>
			</table>
			{flipped.length > 0 ? (
				<ul className="ev-list">
					{flipped.map((assertion) => (
						<li key={assertion.id}>
							<Badge tone={assertion.pass ? "ok" : "error"}>{assertion.pass ? "Now passes" : "Now fails"}</Badge> <code>{assertion.id}</code> {assertion.description}
						</li>
					))}
				</ul>
			) : (
				<p className="ev-muted">No assertion changed between pass and fail.</p>
			)}
		</Section>
	);
}
