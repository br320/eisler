import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { AnalysesResponse, AnalysisAssertion, AnalysisRun, AnalysisSeries, AnalysisSummary, ArtifactEntry, Budgets, FetchEvidence, ProjectBom, ViewDescriptor } from "@eisler/contracts";
import { ArtifactViewer, type ViewerLoaders } from "@eisler/viewers";
import { api, ApiError, urls } from "../api.js";
import { RefLink, sourceLink } from "../components.js";
import { groupEvidence, type CitedAnalysis, type ItemEvidence } from "../evidence.js";
import { artifactLink, routes } from "../links.js";
import { Link, navigate, scrollToElement } from "../router.js";
import { Badge, Button, ErrorPanel, Icon, cx, formatMoney, formatTime, useAsync, type AsyncState, type IconName, type Tone } from "../ui.js";
import { analysisVerdict } from "./Analyses.js";

/* ---------- Data the whole gate page shares ---------- */

export interface GateData {
	readonly slug: string;
	readonly analyses: AsyncState<AnalysesResponse>;
	readonly budgets: AsyncState<Budgets>;
	readonly bom: AsyncState<ProjectBom>;
	/** Feature keys of the package's items, to attribute BOM lines to a feature. */
	readonly features: readonly string[];
}

export const GateDataContext = createContext<GateData | undefined>(undefined);

function useGateData(): GateData {
	const data = useContext(GateDataContext);
	if (!data) throw new Error("Gate evidence rendered outside GateDataContext");
	return data;
}

/* ---------- Small helpers ---------- */

interface Verdict {
	readonly tone: Tone;
	readonly icon: IconName;
	readonly label: string;
}

function display(value: unknown): string {
	if (typeof value === "number") return Number.isInteger(value) ? value.toLocaleString() : String(Number(value.toPrecision(4)));
	if (typeof value === "string") return value;
	return JSON.stringify(value);
}

/** The verdict of one run: a run that did not complete or failed a limit is never shown as a pass. */
function runVerdict(run: AnalysisRun, stale: boolean): Verdict {
	if (run.status === "error") return { tone: "error", icon: "alert", label: "could not run" };
	if (run.status === "failed" || run.assertions.some((assertion) => !assertion.pass)) return { tone: "error", icon: "cross", label: "fail" };
	if (stale) return { tone: "warning", icon: "alert", label: "pass, stale" };
	return { tone: "ok", icon: "check", label: "pass" };
}

function VerdictBadge({ verdict }: { verdict: Verdict }): ReactNode {
	return (
		<Badge tone={verdict.tone} icon={verdict.icon}>
			{verdict.label}
		</Badge>
	);
}

/** A link to another section of the gate page; scrolls instead of changing the address. */
export function JumpLink({ to, className, children }: { to: string; className?: string; children: ReactNode }): ReactNode {
	return (
		<a
			className={className ?? "ev-link"}
			href={`#${to}`}
			onClick={(event) => {
				event.preventDefault();
				const target = document.getElementById(to);
				if (target) scrollToElement(target, { smooth: true });
			}}
		>
			{children}
		</a>
	);
}

/* ---------- One gate item's evidence ---------- */

function verdictCounts(cited: readonly CitedAnalysis[], summaries: readonly AnalysisSummary[] | undefined): string {
	if (!summaries) return "";
	const labels = cited.map((entry) => {
		const summary = summaries.find((candidate) => candidate.definition.id === entry.id);
		return summary ? analysisVerdict(summary).label : "missing";
	});
	const counts = new Map<string, number>();
	for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
	return [...counts].map(([label, count]) => `${count} ${label}`).join(", ");
}

function evidenceSummary(evidence: ItemEvidence, summaries: readonly AnalysisSummary[] | undefined): ReactNode {
	const parts: ReactNode[] = [];
	if (evidence.analyses.length > 0) {
		const counts = verdictCounts(evidence.analyses, summaries);
		const failing = summaries ? evidence.analyses.some((entry) => analysisVerdict(summaries.find((summary) => summary.definition.id === entry.id) ?? missingSummary(entry.id)).tone !== "ok") : false;
		parts.push(
			<Badge key="analyses" tone={summaries ? (failing ? "warning" : "ok") : "neutral"} icon={summaries ? (failing ? "alert" : "check") : undefined}>
				{evidence.analyses.length} analys{evidence.analyses.length === 1 ? "is" : "es"}
				{counts ? `: ${counts}` : ""}
			</Badge>,
		);
	}
	if (evidence.budgets) parts.push(<Badge key="budgets">budgets</Badge>);
	if (evidence.bom) parts.push(<Badge key="bom">BOM cost</Badge>);
	if (evidence.library.length > 0) parts.push(<Badge key="library">{evidence.library.length} stored page{evidence.library.length === 1 ? "" : "s"}</Badge>);
	const others = evidence.files.length + evidence.texts.length;
	if (others > 0) parts.push(<Badge key="other">{others} other</Badge>);
	return parts;
}

function missingSummary(id: string): AnalysisSummary {
	return { definition: { id } as AnalysisSummary["definition"], loadError: "missing", stale: false, runCount: 0 };
}

/** Items citing more analyses than this start folded, so the page stays scannable and the decision reachable. */
const OPEN_UP_TO = 2;

/** Every piece of evidence an item cites, drawn inline: analysis cards, budget meters, BOM cost, stored pages. */
export function ItemEvidenceView({ entries }: { entries: readonly unknown[] | undefined }): ReactNode {
	const { slug, analyses } = useGateData();
	const evidence = useMemo(() => groupEvidence(entries), [entries]);
	const [open, setOpen] = useState(evidence.analyses.length <= OPEN_UP_TO && evidence.library.length <= 3);
	const summaries = analyses.data?.analyses;
	if (!entries || entries.length === 0) return null;
	return (
		<details className="gate-evidence" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
			<summary className="gate-evidence__summary">
				<span className="ev-label">Evidence</span>
				{evidenceSummary(evidence, summaries)}
			</summary>
			{open ? (
				<div className="gate-evidence__body">
					{evidence.analyses.map((cited) => (
						<AnalysisCard key={cited.id} cited={cited} />
					))}
					{evidence.budgets ? <BudgetsEvidence /> : null}
					{evidence.bom ? <BomEvidence /> : null}
					{evidence.library.length > 0 ? (
						<ul className="plain-list stored-pages">
							{evidence.library.map((id) => (
								<StoredPage key={id} id={id} />
							))}
						</ul>
					) : null}
					{evidence.files.length + evidence.texts.length > 0 ? (
						<div className="gate-item__evidence">
							{evidence.files.map((ref) => (
								<RefLink key={JSON.stringify(ref)} slug={slug} at={ref} />
							))}
							{evidence.texts.map((text) => (
								<RefLink key={text} slug={slug} at={text} />
							))}
						</div>
					) : null}
				</div>
			) : null}
		</details>
	);
}

/* ---------- Analysis card ---------- */

/** Run results fetched by id, shared by every item that cites the same run. */
const runCache = new Map<string, Promise<AnalysisRun>>();

function fetchRun(slug: string, id: string, runId: string): Promise<AnalysisRun> {
	const key = `${slug}|${id}|${runId}`;
	let pending = runCache.get(key);
	if (!pending) {
		pending = api.projectFile<AnalysisRun>(slug, `analysis/${id}/runs/${runId}/result.json`);
		pending.catch(() => runCache.delete(key));
		runCache.set(key, pending);
	}
	return pending;
}

interface ShownRun {
	readonly run: AnalysisRun | undefined;
	readonly isLatest: boolean;
	readonly note?: string;
}

/** The run the item cites; the latest when it cites none or the cited one is gone (and then it says so). */
async function resolveRun(slug: string, cited: CitedAnalysis, summary: AnalysisSummary): Promise<ShownRun> {
	const latest = summary.latest;
	const wanted = cited.runIds[0];
	if (wanted === undefined || latest?.runId === wanted) return { run: latest, isLatest: true };
	try {
		const run = await fetchRun(slug, cited.id, wanted);
		const newer = latest && latest.runId > run.runId ? `A newer run exists (${formatTime(latest.startedAt)}, ${runVerdict(latest, summary.stale).label}); this item cites the older one shown here.` : undefined;
		return { run, isLatest: false, ...(newer ? { note: newer } : {}) };
	} catch (failure) {
		if (!(failure instanceof ApiError && failure.code === "not_found")) throw failure;
		return { run: latest, isLatest: true, note: `The item cites run ${wanted}, which does not exist; showing the latest run${latest ? ` (${latest.runId})` : ""} instead.` };
	}
}

function AnalysisCard({ cited }: { cited: CitedAnalysis }): ReactNode {
	const { slug, analyses } = useGateData();
	const summary = analyses.data?.analyses.find((candidate) => candidate.definition.id === cited.id);
	const shown = useAsync(async () => (summary ? resolveRun(slug, cited, summary) : undefined), [slug, cited.id, cited.runIds.join(","), summary?.latest?.runId]);
	const [full, setFull] = useState(false);
	const title = summary?.definition.title || cited.id;
	const run = shown.data?.run;
	const stale = Boolean(shown.data?.isLatest && summary?.stale);

	let body: ReactNode;
	if (!summary) body = analyses.data ? <p className="ev-notice">The project has no analysis “{cited.id}”.</p> : <p className="ev-muted">Loading…</p>;
	else if (summary.loadError) body = <p className="ev-notice">This analysis could not be loaded: {summary.loadError}</p>;
	else if (shown.error) body = <ErrorPanel compact title={`Could not load the cited run of ${title}`} error={shown.error} onRetry={shown.reload} />;
	else if (!shown.data) body = <p className="ev-muted">Loading the run…</p>;
	else if (!run) body = <p className="ev-notice">This analysis has never been run.</p>;
	else
		body = (
			<div className="analysis-card__body">
				<KeyNumbers run={run} />
				<RunChart id={cited.id} run={run} />
			</div>
		);

	const passed = run?.assertions.filter((assertion) => assertion.pass).length ?? 0;
	return (
		<article className="analysis-card">
			<header className="analysis-card__head">
				{run ? <VerdictBadge verdict={runVerdict(run, stale)} /> : summary ? <VerdictBadge verdict={analysisVerdict(summary)} /> : null}
				<Link className="ev-link strong analysis-card__title" to={routes.analyses(slug, cited.id)} title={title}>
					{title}
				</Link>
				{run ? (
					<span className="ev-muted analysis-card__meta">
						{run.assertions.length > 0 ? `${passed} of ${run.assertions.length} limits met · ` : ""}
						run {formatTime(run.startedAt)}
					</span>
				) : null}
			</header>
			{stale ? <p className="ev-notice">Stale: the inputs changed after this run, so its results describe an older design.</p> : null}
			{shown.data?.note ? <p className="ev-notice">{shown.data.note}</p> : null}
			{cited.runIds.length > 1 ? <p className="ev-muted">The item also cites run{cited.runIds.length > 2 ? "s" : ""} {cited.runIds.slice(1).join(", ")}; the newest is shown.</p> : null}
			{body}
			{run && summary ? (
				<>
					<div className="row analysis-card__actions">
						<Button onClick={() => setFull(!full)} aria-expanded={full}>
							<Icon name="chevron" className={cx("analysis-card__chevron", full && "analysis-card__chevron--open")} /> {full ? "Hide full result" : "Full result"}
						</Button>
						<Link className="ev-link" to={routes.analyses(slug, cited.id)}>
							Open the analysis
						</Link>
					</div>
					{full ? <FullResult summary={summary} run={run} /> : null}
				</>
			) : null}
		</article>
	);
}

/** How many limits a card lists before "n more": every failed one is always listed. */
const KEY_LIMITS = 3;

function KeyNumbers({ run }: { run: AnalysisRun }): ReactNode {
	const failed = run.assertions.filter((assertion) => !assertion.pass);
	const shown: AnalysisAssertion[] = [...failed, ...run.assertions.filter((assertion) => assertion.pass).slice(0, Math.max(0, KEY_LIMITS - failed.length))];
	if (run.error) return <p className="ev-notice">The run ended with an error: {run.error}</p>;
	if (run.assertions.length === 0) {
		return (
			<ul className="plain-list limits">
				{run.outputs.slice(0, 4).map((output) => (
					<li key={output.name} className="limits__row">
						<span className="limits__text" title={output.description}>
							{output.description ?? output.name}
						</span>
						<span className="limits__num">
							{display(output.value)} {output.unit ?? ""}
						</span>
					</li>
				))}
				<li className="ev-muted">No pass/fail limits; {run.outputs.length} results in the full view.</li>
			</ul>
		);
	}
	const rest = run.assertions.length - shown.length;
	return (
		<ul className="plain-list limits">
			{shown.map((assertion) => (
				<li key={assertion.id} className={cx("limits__row", !assertion.pass && "limits__row--fail")}>
					<span className={cx("limits__icon", assertion.pass ? "limits__icon--pass" : "limits__icon--fail")} aria-label={assertion.pass ? "met" : "not met"}>
						<Icon name={assertion.pass ? "check" : "cross"} />
					</span>
					<span className="limits__text" title={assertion.description}>
						{assertion.description}
					</span>
					<span className="limits__num">
						<strong>{display(assertion.actual)}</strong> <span className="ev-muted">limit {assertion.limit}</span>
					</span>
				</li>
			))}
			{rest > 0 ? <li className="ev-muted">{rest} more limit{rest === 1 ? "" : "s"}, all met, in the full result.</li> : null}
		</ul>
	);
}

function axesText(series: AnalysisSeries): string {
	const axis = (side: AnalysisSeries["x"]): string => `${side.label}${side.unit ? ` (${side.unit})` : ""}`;
	return `${axis(series.y)} against ${axis(series.x)}`;
}

function RunChart({ id, run }: { id: string; run: AnalysisRun }): ReactNode {
	const { slug } = useGateData();
	const [index, setIndex] = useState(0);
	const series = run.series[index] ?? run.series[0];
	if (!series) return null;
	const file = (relative: string): string => urls.file(slug, `analysis/${id}/runs/${run.runId}/${relative}`);
	return (
		<figure className="analysis-card__chart">
			{series.plot ? (
				<a href={file(series.plot)} target="_blank" rel="noreferrer" title="Open the chart at full size">
					<img src={file(series.plot)} alt={`${series.title}: ${axesText(series)}`} loading="lazy" />
				</a>
			) : (
				<CsvChart url={file(series.data)} series={series} />
			)}
			<figcaption>
				<strong>{series.title}</strong> <span className="ev-muted">{axesText(series)}</span>
			</figcaption>
			{run.series.length > 1 ? (
				<div className="chips" role="group" aria-label="Charts of this run">
					{run.series.map((candidate, position) => (
						<button key={candidate.id} type="button" className="chip" aria-pressed={position === index} title={candidate.title} onClick={() => setIndex(position)}>
							Chart {position + 1}
						</button>
					))}
				</div>
			) : null}
		</figure>
	);
}

/** Largest number of points drawn per line; long simulation traces are thinned to this. */
const MAX_POINTS = 600;

/** A line chart drawn from the series' CSV, for a run that rendered no picture. First column is x. */
function CsvChart({ url, series }: { url: string; series: AnalysisSeries }): ReactNode {
	const state = useAsync(async () => parseCsv(await api.text(url)), [url]);
	if (state.error) return <ErrorPanel compact title="Could not load the chart data" error={state.error} onRetry={state.reload} />;
	if (!state.data) return <p className="ev-muted">Loading the chart data…</p>;
	const { columns, rows } = state.data;
	if (rows.length < 2) return <p className="ev-muted">The series has fewer than two points.</p>;
	const step = Math.max(1, Math.ceil(rows.length / MAX_POINTS));
	const points = rows.filter((_, position) => position % step === 0);
	const xs = points.map((row) => row[0] ?? 0);
	const ys = points.flatMap((row) => row.slice(1));
	const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
	const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
	const sx = (x: number): number => 40 + ((x - x0) / (x1 - x0 || 1)) * 550;
	const sy = (y: number): number => 190 - ((y - y0) / (y1 - y0 || 1)) * 170;
	return (
		<svg className="csv-chart" viewBox="0 0 600 220" role="img" aria-label={`${series.title}: ${axesText(series)}`}>
			<line className="csv-chart__axis" x1={40} y1={190} x2={590} y2={190} />
			<line className="csv-chart__axis" x1={40} y1={20} x2={40} y2={190} />
			<text className="csv-chart__label" x={36} y={24} textAnchor="end">
				{display(y1)}
			</text>
			<text className="csv-chart__label" x={36} y={190} textAnchor="end">
				{display(y0)}
			</text>
			<text className="csv-chart__label" x={40} y={208}>
				{display(x0)}
			</text>
			<text className="csv-chart__label" x={590} y={208} textAnchor="end">
				{display(x1)}
			</text>
			{columns.slice(1).map((name, column) => (
				<polyline key={name} className={cx("csv-chart__line", column > 0 && "csv-chart__line--other")} points={points.map((row) => `${sx(row[0] ?? 0).toFixed(1)},${sy(row[column + 1] ?? 0).toFixed(1)}`).join(" ")}>
					<title>{name}</title>
				</polyline>
			))}
		</svg>
	);
}

function parseCsv(text: string): { columns: string[]; rows: number[][] } {
	const [head = "", ...lines] = text.trim().split(/\r?\n/);
	const columns = head.split(",").map((name) => name.trim());
	const rows = lines.map((line) => line.split(",").map(Number)).filter((row) => row.every(Number.isFinite));
	return { columns, rows };
}

/** The whole run in the analysis viewer (inputs, every limit, outputs, charts, earlier runs), opened on the cited run. */
function FullResult({ summary, run }: { summary: AnalysisSummary; run: AnalysisRun }): ReactNode {
	const { slug } = useGateData();
	const id = summary.definition.id;
	const entry = useMemo<ArtifactEntry>(() => ({ path: `analysis/${id}`, kind: "analysis", title: summary.definition.title || id, updatedAt: run.startedAt }), [id, summary.definition.title, run.startedAt]);
	const view = useMemo<ViewDescriptor>(() => ({ kind: "analysis", analysisId: id, filesUrl: urls.file(slug, `analysis/${id}`) }), [slug, id]);
	const loaders = useMemo<ViewerLoaders>(
		() => ({
			// The viewer opens on `summary.latest`; handing it the cited run makes that the one shown first.
			analysis: async () => ({ summary: { ...summary, latest: run }, runs: [...(await api.analysisRuns(slug, id)).runs] }),
		}),
		[slug, id, summary, run],
	);
	return (
		<div className="analysis-card__full">
			<ArtifactViewer
				entry={entry}
				view={view}
				loaders={loaders}
				onOpenSource={(source) => {
					const to = sourceLink(slug, source);
					if (to) navigate(to);
					else window.open(source.document, "_blank", "noopener");
				}}
			/>
		</div>
	);
}

/* ---------- Stored distributor and maker pages ---------- */

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
}

function StoredPage({ id }: { id: string }): ReactNode {
	const { slug } = useGateData();
	const record = useAsync(() => api.libraryFile<FetchEvidence>(`evidence/${id}.json`), [id]);
	const path = `library:${record.data?.snapshot ?? `evidence/${id}.json`}`;
	return (
		<li className="stored-page">
			<Icon name="files" />
			<div className="stored-page__text">
				<Link className="ev-link strong" to={artifactLink(slug, { path })}>
					{record.data ? `Stored page from ${hostOf(record.data.url)}` : `Stored evidence ${id}`}
				</Link>
				{record.data ? (
					<span className="ev-muted stored-page__meta">
						{record.data.url} · retrieved {formatTime(record.data.retrievedAt)} · {record.data.contentType.split(";")[0]} · HTTP {record.data.httpStatus} · <span className="ev-ref">{id}</span>
					</span>
				) : record.error ? (
					<span className="ev-notice">The record {id} could not be read ({record.error instanceof Error ? record.error.message : String(record.error)}).</span>
				) : (
					<span className="ev-muted">Loading…</span>
				)}
			</div>
		</li>
	);
}

/* ---------- Budgets ---------- */

type Loose = Readonly<Record<string, unknown>>;

function at(root: unknown, path: string): unknown {
	let value: unknown = root;
	for (const key of path.split(".")) value = typeof value === "object" && value !== null ? (value as Loose)[key] : undefined;
	return value;
}

function num(root: unknown, path: string): number | undefined {
	const value = at(root, path);
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function str(root: unknown, path: string): string | undefined {
	const value = at(root, path);
	return typeof value === "string" && value !== "" ? value : undefined;
}

interface Mark {
	readonly value: number;
	readonly label: string;
}

interface BudgetLine {
	readonly key: string;
	readonly label: string;
	readonly value: number;
	readonly limit?: Mark;
	/** A second reference, drawn as a dashed tick: a proposed ceiling, a re-stated target, a design maximum. */
	readonly mark?: Mark;
	/** `max`: the value must stay at or below the limit; `min`: at or above it (efficiency). */
	readonly direction: "max" | "min";
	readonly format: (value: number) => string;
	readonly note?: string;
	/** The agent's own status sentence for this budget. */
	readonly status?: string;
}

function markOf(value: number | undefined, label: string): Mark | undefined {
	return value === undefined ? undefined : { value, label };
}

function unit(suffix: string, digits = 1): (value: number) => string {
	return (value) => `${value.toLocaleString(undefined, { maximumFractionDigits: digits })} ${suffix}`;
}

/**
 * The budgets as meters. The contract gives cost, area and thermal; agents often add mass, power and a status
 * sentence per budget, which are read here when present and skipped when not.
 */
export function budgetLines(budgets: Budgets): BudgetLine[] {
	const lines: BudgetLine[] = [];
	const money = (value: number): string => formatMoney(value, budgets.cost.currency);
	const bomUnit = num(budgets, "cost.bomUnit");
	lines.push({
		key: "cost",
		label: `Cost per board at ${budgets.cost.quantity}`,
		value: budgets.cost.estimatedUnit,
		limit: markOf(budgets.cost.targetUnit, "target"),
		mark: markOf(num(budgets, "cost.proposedCeilingUnit"), "proposed ceiling"),
		direction: "max",
		format: money,
		note: budgets.cost.otherUnit !== undefined ? `${bomUnit !== undefined ? `${money(bomUnit)} BOM + ` : "includes "}${money(budgets.cost.otherUnit)} other parts and costs` : undefined,
		status: str(budgets, "cost.status"),
	});
	const utilisation = num(budgets, "area.utilisation");
	const outline = at(budgets, "area.outlineMm");
	const outlineText = Array.isArray(outline) && outline.length === 2 ? `${outline[0]} × ${outline[1]} mm` : undefined;
	lines.push({
		key: "area",
		label: outlineText ? `Board area, ${outlineText} outline` : "Board area",
		value: budgets.area.requiredMm2,
		limit: { value: budgets.area.availableMm2, label: "available" },
		direction: "max",
		format: unit("mm²", 0),
		note: utilisation !== undefined ? `${(utilisation * 100).toFixed(1)} % of the placeable area used` : undefined,
		status: str(budgets, "area.status"),
	});
	const specAvailable = num(budgets, "area.specOutline.availableMm2");
	if (specAvailable !== undefined) {
		const specOutline = at(budgets, "area.specOutline.outlineMm");
		lines.push({
			key: "area-spec",
			label: Array.isArray(specOutline) && specOutline.length === 2 ? `Board area on the spec's ${specOutline[0]} × ${specOutline[1]} mm outline` : "Board area on the spec's outline",
			value: num(budgets, "area.specOutline.requiredMm2") ?? budgets.area.requiredMm2,
			limit: { value: specAvailable, label: "available" },
			direction: "max",
			format: unit("mm²", 0),
		});
	}
	const mass = num(budgets, "mass.estimatedG");
	if (mass !== undefined) {
		lines.push({ key: "mass", label: "Mass", value: mass, limit: markOf(num(budgets, "mass.targetG"), "target"), mark: markOf(num(budgets, "mass.restatedG"), "re-stated"), direction: "max", format: unit("g"), status: str(budgets, "mass.status") });
	}
	const inputCurrent = num(budgets, "power.inputCurrentA.at7V8_worstCaseParts") ?? num(budgets, "power.inputCurrentA.at7V8_conservative");
	if (inputCurrent !== undefined) {
		const current = at(budgets, "power.inputCurrentA") as Loose;
		const specKey = Object.keys(current).find((key) => key.startsWith("spec"));
		lines.push({
			key: "input-current",
			label: `Input current at 7.8 V (${num(budgets, "power.inputCurrentA.at7V8_worstCaseParts") !== undefined ? "worst-case parts" : "conservative"})`,
			value: inputCurrent,
			limit: specKey ? markOf(num(current, specKey), `spec${specKey.length > 4 ? ` ${specKey.slice(4)}` : ""}`) : undefined,
			mark: markOf(num(current, "designMaximum"), "design maximum"),
			direction: "max",
			format: unit("A", 2),
		});
	}
	const efficiencies: readonly (readonly [string, string, string])[] = [
		["from12V_min_worstCaseParts", "requiredFrom12V", "Efficiency from 12 V (worst-case parts, lowest)"],
		["at7V8_conservative", "requiredFrom7V8", "Efficiency at 7.8 V"],
	];
	for (const [valueKey, limitKey, label] of efficiencies) {
		const value = num(budgets, `power.efficiencyPct.${valueKey}`);
		if (value !== undefined) lines.push({ key: valueKey, label, value, limit: markOf(num(budgets, `power.efficiencyPct.${limitKey}`), "required"), direction: "min", format: unit("%", 2) });
	}
	const idle = num(budgets, "power.idleDrawUA.estimated");
	if (idle !== undefined) lines.push({ key: "idle", label: "Idle draw", value: idle, limit: markOf(num(budgets, "power.idleDrawUA.limit"), "limit"), direction: "max", format: unit("µA", 0) });
	const rail = num(budgets, "power.rail5VmA.load");
	if (rail !== undefined) lines.push({ key: "rail5v", label: "5 V housekeeping rail load", value: rail, limit: markOf(num(budgets, "power.rail5VmA.capacity"), "capacity"), direction: "max", format: unit("mA", 1) });
	return lines;
}

function LimitMeter({ line, compact }: { line: BudgetLine; compact?: boolean }): ReactNode {
	const { value, limit, mark, format } = line;
	const bar = <LimitBar line={line} />;
	const over = limit !== undefined && (line.direction === "max" ? value > limit.value : value < limit.value);
	if (compact) {
		return (
			<li className={cx("budget-row", over && "budget-row--over")}>
				<span className="budget-row__label">{line.label}</span>
				{bar}
				<span className="budget-row__num">
					<Icon name={limit === undefined ? "circle" : over ? "cross" : "check"} /> <strong>{format(value)}</strong>
					{limit ? <span className="ev-muted"> {line.direction === "max" ? "of" : "vs"} {format(limit.value)} {limit.label}</span> : null}
					{mark ? <span className="ev-muted"> · {mark.label} {format(mark.value)}</span> : null}
				</span>
			</li>
		);
	}
	return <FullMeter line={line} over={over} bar={bar} />;
}

function LimitBar({ line }: { line: BudgetLine }): ReactNode {
	const { value, limit, mark, format } = line;
	const over = limit !== undefined && (line.direction === "max" ? value > limit.value : value < limit.value);
	// Efficiencies are read on 0–100 %; everything else is scaled so the largest of value, limit and mark fills the bar.
	const scale = line.direction === "min" ? 100 : Math.max(value, limit?.value ?? 0, mark?.value ?? 0) || 1;
	const share = (amount: number): string => `${Math.min(100, Math.max(0, (amount / scale) * 100))}%`;
	return (
		<div className="limit-bar" role="img" aria-label={`${format(value)}${limit ? `, ${limit.label} ${format(limit.value)}` : ""}${mark ? `, ${mark.label} ${format(mark.value)}` : ""}`}>
			<div className={cx("limit-bar__fill", over && "limit-bar__fill--over")} style={{ width: share(value) }} />
			{limit ? <div className="limit-bar__tick" style={{ left: share(limit.value) }} /> : null}
			{mark ? <div className="limit-bar__tick limit-bar__tick--mark" style={{ left: share(mark.value) }} /> : null}
		</div>
	);
}

function FullMeter({ line, over, bar }: { line: BudgetLine; over: boolean; bar: ReactNode }): ReactNode {
	const { value, limit, mark, format } = line;
	const gap = limit === undefined ? undefined : Math.abs(value - limit.value);
	return (
		<div className="meter">
			<div className="meter__head">
				<span className="ev-label">{line.label}</span>
				{limit === undefined ? (
					<Badge>no limit given</Badge>
				) : (
					<Badge tone={over ? "error" : "ok"} icon={over ? "cross" : "check"}>
						{over ? `${line.direction === "max" ? "over" : "below"} ${limit.label} by ${format(gap ?? 0)}` : `within ${limit.label}`}
					</Badge>
				)}
			</div>
			<div className="meter__value">
				<strong>{format(value)}</strong>
				{limit ? (
					<span className="ev-muted">
						{line.direction === "max" ? "of" : "against"} {format(limit.value)} {limit.label}
					</span>
				) : null}
			</div>
			{bar}
			{mark ? (
				<span className="ev-muted meter__legend">
					<span className="legend-tick" aria-hidden="true" /> {limit?.label ?? "limit"} <span className="legend-tick legend-tick--mark" aria-hidden="true" /> {mark.label} {format(mark.value)}
				</span>
			) : null}
			{line.note ? <span className="ev-muted">{line.note}</span> : null}
			{line.status ? (
				<details className="fold meter__status">
					<summary className="fold__summary ev-muted">What the concept says</summary>
					<p className="prose ev-muted">{line.status}</p>
				</details>
			) : null}
		</div>
	);
}

function prettyKey(key: string): string {
	return key
		.replace(/^vin/, "")
		.replace(/(\d)V(\d)/g, "$1.$2")
		.replace(/forced(\d+)mps/g, "$1 m/s air")
		.replace(/stillAir/g, "still air")
		.replace(/(\d+)C\b/g, "$1 °C")
		.replace(/worstCase/g, "worst case")
		.replace(/(\d)to(\d)/g, "$1–$2")
		.replace(/V$/, " V")
		.replace(/_/g, ", ");
}

/** A table of numbers keyed two levels deep (scenario × battery range), as agents write rated-power tables. */
function NumberTable({ table, unitText }: { table: Loose; unitText: string }): ReactNode {
	const rows = Object.entries(table).filter((entry): entry is [string, Loose] => typeof entry[1] === "object" && entry[1] !== null && !Array.isArray(entry[1]));
	const columns = Object.keys(rows[0]?.[1] ?? {});
	if (rows.length === 0 || columns.length === 0) return null;
	return (
		<div className="table-scroll">
			<table className="ev-table number-table">
				<thead>
					<tr>
						<th />
						{columns.map((column) => (
							<th key={column} className="ev-num">
								{prettyKey(column)}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map(([name, values]) => (
						<tr key={name}>
							<th scope="row">{prettyKey(name)}</th>
							{columns.map((column) => (
								<td key={column} className="ev-num">
									{typeof values[column] === "number" ? `${display(values[column])} ${unitText}` : "—"}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function ThermalBudget({ budgets, compact }: { budgets: Budgets; compact?: boolean }): ReactNode {
	const { slug, analyses } = useGateData();
	const summaries = analyses.data?.analyses;
	const rated = at(budgets, "thermal.ratedContinuousW_20V");
	const burstTypical = num(budgets, "thermal.burst100W.secondsTypical");
	const burstWorst = num(budgets, "thermal.burst100W.secondsWorstCase");
	const status = str(budgets, "thermal.status");
	const burst = burstTypical !== undefined || burstWorst !== undefined ? `100 W burst from a cold start: ${burstWorst ?? "—"} s worst case, ${burstTypical ?? "—"} s typical` : undefined;
	if (compact) {
		const verdicts = budgets.thermal.analyses.map((id) => summaries?.find((candidate) => candidate.definition.id === id));
		const failing = verdicts.filter((summary) => !summary || analysisVerdict(summary).tone !== "ok").length;
		return (
			<p className="budget-thermal">
				<span className="ev-label">Thermal, {budgets.thermal.ambientC} °C</span>{" "}
				{summaries ? (
					<Badge tone={failing > 0 ? "warning" : "ok"} icon={failing > 0 ? "alert" : "check"}>
						{budgets.thermal.analyses.length - failing} of {budgets.thermal.analyses.length} analyses pass
					</Badge>
				) : null}{" "}
				{burst ? <span className="ev-muted">{burst}</span> : null}
			</p>
		);
	}
	return (
		<div className="meter budgets__wide">
			<div className="meter__head">
				<span className="ev-label">Thermal, at {budgets.thermal.ambientC} °C ambient</span>
			</div>
			{budgets.thermal.analyses.length === 0 ? (
				<p className="ev-muted">No thermal analysis backs this budget.</p>
			) : (
				<ul className="plain-list thermal-analyses">
					{budgets.thermal.analyses.map((id) => {
						const summary = summaries?.find((candidate) => candidate.definition.id === id);
						return (
							<li key={id} className="row thermal-analyses__row">
								<VerdictBadge verdict={summary ? analysisVerdict(summary) : { tone: summaries ? "error" : "neutral", icon: summaries ? "cross" : "circle", label: summaries ? "missing" : "…" }} />
								<Link className="ev-link thermal-analyses__title" to={routes.analyses(slug, id)} title={summary?.definition.title}>
									{summary?.definition.title ?? id}
								</Link>
							</li>
						);
					})}
				</ul>
			)}
			{burst ? <p>{burst}</p> : null}
			{typeof rated === "object" && rated !== null ? (
				<>
					<span className="ev-label">Continuous 20 V power held, by battery voltage</span>
					<NumberTable table={rated as Loose} unitText="W" />
				</>
			) : null}
			{status ? (
				<details className="fold meter__status">
					<summary className="fold__summary ev-muted">What the concept says</summary>
					<p className="prose ev-muted">{status}</p>
				</details>
			) : null}
		</div>
	);
}

/** Every budget against its limit. `compact` (inside an item) leaves out the long status texts and tables. */
export function BudgetMeters({ budgets, compact }: { budgets: Budgets; compact?: boolean }): ReactNode {
	const lines = useMemo(() => budgetLines(budgets), [budgets]);
	if (compact) {
		return (
			<>
				<ul className="plain-list budget-rows">
					{lines.map((line) => (
						<LimitMeter key={line.key} line={line} compact />
					))}
				</ul>
				<ThermalBudget budgets={budgets} compact />
			</>
		);
	}
	return (
		<div className="budgets">
			{lines.map((line) => (
				<LimitMeter key={line.key} line={line} />
			))}
			<ThermalBudget budgets={budgets} />
			{budgets.notes ? <p className="ev-muted budgets__notes">{budgets.notes}</p> : null}
		</div>
	);
}

function BudgetsEvidence(): ReactNode {
	const { budgets } = useGateData();
	if (budgets.error && !budgets.data) return <ErrorPanel compact title="Could not load the budgets" error={budgets.error} onRetry={budgets.reload} />;
	if (!budgets.data) return <p className="ev-muted">Loading the budgets…</p>;
	return (
		<section className="evidence-block" aria-label="Budgets">
			<h5 className="ev-label">
				Budgets (concept/budgets.json) · <JumpLink to="gate-budgets">details</JumpLink>
			</h5>
			<BudgetMeters budgets={budgets.data} compact />
		</section>
	);
}

/* ---------- BOM cost ---------- */

interface CostGroup {
	readonly name: string;
	readonly amount: number;
	readonly lines: number;
}

/** The feature a BOM line belongs to, from the "feature: what it is" prefix agents put in its note. */
function featureOf(note: string | undefined, features: readonly string[]): string {
	const prefix = /^([^:]{1,60}):/.exec(note ?? "")?.[1];
	if (!prefix) return "not attributed";
	const named = prefix.split("/").map((part) => part.trim());
	return named.find((name) => features.includes(name)) ?? (features.length === 0 ? (named[0] ?? "not attributed") : "shared");
}

export function bomCost(bom: ProjectBom, features: readonly string[]): { groups: CostGroup[]; total: number; unpriced: number } {
	const groups = new Map<string, { amount: number; lines: number }>();
	let total = 0;
	let unpriced = 0;
	for (const line of bom.lines) {
		if (line.unitPrice === undefined) {
			unpriced += 1;
			continue;
		}
		const amount = line.unitPrice * line.quantity;
		total += amount;
		const name = featureOf(line.note, features);
		const group = groups.get(name) ?? { amount: 0, lines: 0 };
		groups.set(name, { amount: group.amount + amount, lines: group.lines + 1 });
	}
	return { groups: [...groups].map(([name, group]) => ({ name, ...group })).sort((a, b) => b.amount - a.amount), total, unpriced };
}

const TOP_LINES = 5;

/** Where the money per board goes: by feature, and the most expensive lines. */
export function BomBreakdown({ bom }: { bom: ProjectBom }): ReactNode {
	const { features } = useGateData();
	const currency = bom.totals.currency ?? bom.lines.find((line) => line.currency)?.currency ?? "USD";
	const money = (value: number): string => formatMoney(value, currency);
	const { groups, total, unpriced } = useMemo(() => bomCost(bom, features), [bom, features]);
	const top = useMemo(() => [...bom.lines].filter((line) => line.unitPrice !== undefined).sort((a, b) => (b.unitPrice ?? 0) * b.quantity - (a.unitPrice ?? 0) * a.quantity).slice(0, TOP_LINES), [bom.lines]);
	const largest = groups[0]?.amount || 1;
	const largestLine = top[0] ? (top[0].unitPrice ?? 0) * top[0].quantity || 1 : 1;
	return (
		<div className="bom-cost">
			<p>
				<strong>{money(total)}</strong> <span className="ev-muted">in parts per board at {bom.quantityBuilt} boards, {bom.lines.length} lines{unpriced > 0 ? `, ${unpriced} without an offer` : ""}</span>
			</p>
			<div className="bom-cost__columns">
				<div>
					<span className="ev-label">By feature</span>
					<ul className="plain-list cost-rows">
						{groups.map((group) => (
							<li key={group.name} className="cost-row">
								<span className="cost-row__name">{group.name}</span>
								<span className="bar cost-row__bar" aria-hidden="true">
									<span className="bar__fill" style={{ width: `${(group.amount / largest) * 100}%` }} />
								</span>
								<span className="cost-row__num">
									{money(group.amount)} <span className="ev-muted">{Math.round((group.amount / (total || 1)) * 100)} %</span>
								</span>
							</li>
						))}
					</ul>
				</div>
				<div>
					<span className="ev-label">Most expensive lines</span>
					<ul className="plain-list cost-rows">
						{top.map((line) => {
							const amount = (line.unitPrice ?? 0) * line.quantity;
							return (
								<li key={line.ipn} className="cost-row">
									<span className="cost-row__name" title={line.description}>
										{line.value} <span className="ev-muted">{line.quantity > 1 ? `${line.quantity} × ${money(line.unitPrice ?? 0)}` : line.mpn === line.value ? line.manufacturer : line.mpn}</span>
									</span>
									<span className="bar cost-row__bar" aria-hidden="true">
										<span className="bar__fill bar__fill--muted" style={{ width: `${(amount / largestLine) * 100}%` }} />
									</span>
									<span className="cost-row__num">{money(amount)}</span>
								</li>
							);
						})}
					</ul>
				</div>
			</div>
		</div>
	);
}

function BomEvidence(): ReactNode {
	const { bom } = useGateData();
	if (bom.error && !bom.data) return <ErrorPanel compact title="Could not load the bill of materials" error={bom.error} onRetry={bom.reload} />;
	if (!bom.data) return <p className="ev-muted">Loading the bill of materials…</p>;
	return (
		<section className="evidence-block" aria-label="BOM cost">
			<h5 className="ev-label">
				BOM cost (concept/bom.json) · <JumpLink to="gate-bom">full table</JumpLink>
			</h5>
			<BomBreakdown bom={bom.data} />
		</section>
	);
}
