import type { ReactNode } from "react";
import type { CriticKind, FindingSeverity, MetricsResponse, StageMetrics } from "@eisler/contracts";
import { api } from "../api.js";
import { Sparkline } from "../progress.js";
import { useProjectLive } from "../store.js";
import { Async, Empty, PageHeader, STAGE_STATUS, StatusBadge, cx, formatDuration, formatMoney, useAsync } from "../ui.js";

const SEVERITIES: readonly FindingSeverity[] = ["blocker", "major", "minor", "note"];
const CRITICS: readonly CriticKind[] = ["blind", "design-review"];

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const checkFailures = (stage: StageMetrics): number => sum(Object.values(stage.checkFailures));
const findingCount = (stage: StageMetrics, critic: CriticKind): number => sum(SEVERITIES.map((severity) => stage.findings[critic]?.[severity] ?? 0));

function findingText(stage: StageMetrics, critic: CriticKind): string {
	const parts = SEVERITIES.map((severity) => [severity, stage.findings[critic]?.[severity] ?? 0] as const).filter(([, count]) => count > 0);
	return parts.length === 0 ? "none" : parts.map(([severity, count]) => `${count} ${severity}`).join(", ");
}

/** 640, 12.5 k, 90 k, 1.24 M: token counts at a glance (the tooltip has them in full). */
export function formatTokens(count: number): string {
	if (count < 1000) return String(count);
	if (count < 1_000_000) return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)} k`;
	return `${(count / 1_000_000).toFixed(count < 10_000_000 ? 2 : 1)} M`;
}

interface Tokens {
	readonly input: number;
	readonly output: number;
	/** Undefined when no usage line reported the figure (providers without caching report none). */
	readonly cacheRead?: number;
	readonly cacheWrite?: number;
}

function addOptional(a: number | undefined, b: number | undefined): number | undefined {
	return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
}

function tokensOf(usage: StageMetrics["usage"]): Tokens {
	return usage.reduce<Tokens>(
		(total, line) => ({ input: total.input + line.inputTokens, output: total.output + line.outputTokens, cacheRead: addOptional(total.cacheRead, line.cacheReadTokens), cacheWrite: addOptional(total.cacheWrite, line.cacheWriteTokens) }),
		{ input: 0, output: 0 },
	);
}

function usageTitle(stage: StageMetrics): string | undefined {
	const lines = stage.usage.map((usage) => {
		const cache = [usage.cacheReadTokens === undefined ? "" : `, ${usage.cacheReadTokens.toLocaleString()} cache read`, usage.cacheWriteTokens === undefined ? "" : `, ${usage.cacheWriteTokens.toLocaleString()} cache written`].join("");
		return `${usage.role} · ${usage.model}: ${formatMoney(usage.costUsd)} (${usage.inputTokens.toLocaleString()} in, ${usage.outputTokens.toLocaleString()} out${cache})`;
	});
	return lines.join("\n") || undefined;
}

function TokensCell({ tokens }: { tokens: Tokens }): ReactNode {
	const cached = tokens.cacheRead !== undefined || tokens.cacheWrite !== undefined;
	return (
		<span className="metrics__lines metrics__tokens">
			<span>
				{formatTokens(tokens.input)} in · {formatTokens(tokens.output)} out
			</span>
			{cached ? (
				<span className="ev-muted metrics__small">
					cache {formatTokens(tokens.cacheRead ?? 0)} read · {formatTokens(tokens.cacheWrite ?? 0)} written
				</span>
			) : null}
		</span>
	);
}

/** The figure per round of the attempt (failing check items or open blocking issues), first → last. */
function ProgressCell({ history }: { history: readonly number[] }): ReactNode {
	if (history.length === 0) return <span className="ev-muted">—</span>;
	return (
		<span className="metrics__cell">
			<Sparkline
				values={history}
				label={`Failing check items or open blocking issues per round of this attempt, oldest first: ${history.join(", ")}`}
				pointLabel={(value, index) => `Round ${index + 1} of this attempt: ${value}`}
			/>
			<span className="metrics__number">
				{history[0]} → {history.at(-1)}
			</span>
		</span>
	);
}

/** A plain proportional bar; the number beside it carries the value, the bar only the comparison. */
function Bar({ value, max, muted }: { value: number; max: number; muted?: boolean }): ReactNode {
	return (
		<span className="bar bar--inline" aria-hidden="true">
			<span className={cx("bar__fill", muted && "bar__fill--muted")} style={{ width: `${max <= 0 ? 0 : Math.max(2, (value / max) * 100)}%` }} />
		</span>
	);
}

/** A total at the top of the page: the number first, what it counts under it. */
function Tile({ value, label, detail }: { value: ReactNode; label: string; detail?: ReactNode }): ReactNode {
	return (
		<div className="mx-tile">
			<span className="mx-tile__value">{value}</span>
			<span className="mx-tile__label">{label}</span>
			{detail ? <span className="mx-tile__detail">{detail}</span> : null}
		</div>
	);
}

function Totals({ data }: { data: MetricsResponse }): ReactNode {
	const results = data.stages.filter((stage) => stage.outcome !== "stopped");
	const stopped = data.stages.length - results.length;
	const tokens = tokensOf(data.stages.flatMap((stage) => stage.usage));
	const calls = sum(data.stages.map((stage) => stage.toolCalls));
	const errors = sum(data.stages.map((stage) => stage.toolErrors));
	return (
		<div className="mx-tiles" aria-label="Totals">
			<Tile value={formatMoney(data.totals.costUsd)} label="model cost" detail={stopped > 0 ? `incl. ${stopped} stopped attempt${stopped === 1 ? "" : "s"}` : undefined} />
			<Tile value={formatDuration(data.totals.wallMs)} label="wall time" />
			<Tile value={data.totals.iterations} label="rounds" detail={`${results.length} stage result${results.length === 1 ? "" : "s"}`} />
			<Tile value={calls} label="tool calls" detail={errors > 0 ? `${errors} failed` : "none failed"} />
			<Tile
				value={formatTokens(tokens.input + tokens.output)}
				label="tokens"
				detail={
					tokens.cacheRead !== undefined || tokens.cacheWrite !== undefined
						? `cache ${formatTokens(tokens.cacheRead ?? 0)} read · ${formatTokens(tokens.cacheWrite ?? 0)} written`
						: `${formatTokens(tokens.input)} in · ${formatTokens(tokens.output)} out`
				}
			/>
		</div>
	);
}

/** Serious findings only (blocker, major); every severity is in the tooltip. */
function seriousText(stage: StageMetrics, critic: CriticKind): string {
	return (["blocker", "major"] as const)
		.map((severity) => [severity, stage.findings[critic]?.[severity] ?? 0] as const)
		.filter(([, count]) => count > 0)
		.map(([severity, count]) => `${count} ${severity}`)
		.join(", ");
}

function Findings({ stage }: { stage: StageMetrics }): ReactNode {
	return (
		<span className="metrics__lines" title={CRITICS.map((critic) => `${critic}: ${findingText(stage, critic)}`).join("\n")}>
			{CRITICS.map((critic) => {
				const serious = seriousText(stage, critic);
				return (
					<span key={critic}>
						<span className="metrics__strong">{findingCount(stage, critic)}</span> <span className="ev-muted">{critic === "blind" ? "blind" : "design review"}</span>
						{serious ? <span className="ev-muted metrics__small"> · {serious}</span> : null}
					</span>
				);
			})}
		</span>
	);
}

function StageTable({ data, title }: { data: MetricsResponse; title: (key: string) => string }): ReactNode {
	const stages = data.stages.filter((stage) => stage.outcome !== "stopped");
	const maxCost = Math.max(...data.stages.map((stage) => stage.costUsd), 0);
	// Columns a harness before progress tracking (2026-11-30) did not record are left out rather than shown empty.
	const withProgress = data.stages.some((stage) => stage.progress !== undefined);
	const withStalls = data.stages.some((stage) => stage.stallActions !== undefined);
	const withCompactions = data.stages.some((stage) => stage.compactions !== undefined);
	return (
		<table className="ev-table metrics table-cards">
			<thead>
				<tr>
					<th>Stage</th>
					<th className="ev-num">Rounds</th>
					{withProgress ? <th>Progress</th> : null}
					<th>Cost</th>
					<th>Wall time</th>
					<th className="ev-num">Check failures</th>
					<th>Findings</th>
					<th className="ev-num">Tool calls</th>
					{withStalls ? <th className="ev-num metrics__opt">Stall actions</th> : null}
					{withCompactions ? <th className="ev-num metrics__opt">Compactions</th> : null}
					<th>Tokens</th>
				</tr>
			</thead>
			<tbody>
				{stages.map((stage, index) => {
					const failures = Object.entries(stage.checkFailures).filter(([, count]) => count > 0);
					return (
						<tr key={`${stage.stageKey}-${index}`}>
							<td className="metrics__stage">
								<span className="metrics__name">{title(stage.stageKey)}</span>
								<StatusBadge table={STAGE_STATUS} status={stage.outcome} />
							</td>
							<td className="ev-num" data-label="Rounds">
								{stage.iterations}
							</td>
							{withProgress ? (
								<td data-label="Progress" title="Failing check items (checkpoint rounds) or open blocking issues (review rounds) after each round">
									<ProgressCell history={stage.progress ?? []} />
								</td>
							) : null}
							<td data-label="Cost">
								<span className="metrics__lines">
									<span className="metrics__strong">{formatMoney(stage.costUsd)}</span>
									<Bar value={stage.costUsd} max={maxCost} />
								</span>
							</td>
							<td data-label="Wall time">
								{formatDuration(stage.wallMs)}
							</td>
							<td className="ev-num" data-label="Check failures">
								<span>
									<span className={checkFailures(stage) > 0 ? "metrics__strong metrics__bad" : "metrics__strong"}>{checkFailures(stage)}</span> <span className="ev-muted">of {stage.checkRuns}</span>
								</span>
								{failures.length > 0 ? <span className="ev-muted metrics__small metrics__failed">{failures.map(([id, count]) => `${id} ×${count}`).join(", ")}</span> : null}
							</td>
							<td data-label="Findings">
								<Findings stage={stage} />
							</td>
							<td className="ev-num" data-label="Tool calls">
								<span className="metrics__lines">
									<span>{stage.toolCalls}</span>
									{stage.toolErrors > 0 ? <span className="ev-muted metrics__small">{stage.toolErrors} failed</span> : null}
								</span>
							</td>
							{withStalls ? (
								<td className="ev-num metrics__opt" data-label="Stall actions">
									{stage.stallActions ?? "—"}
								</td>
							) : null}
							{withCompactions ? (
								<td className="ev-num metrics__opt" data-label="Compactions">
									{stage.compactions ?? "—"}
								</td>
							) : null}
							<td data-label="Tokens">
								<TokensCell tokens={tokensOf(stage.usage)} />
							</td>
						</tr>
					);
				})}
			</tbody>
		</table>
	);
}

/** Attempts the owner stopped: their cost counts, their result does not. */
function StoppedAttempts({ data, title }: { data: MetricsResponse; title: (key: string) => string }): ReactNode {
	const stopped = data.stages.filter((stage) => stage.outcome === "stopped");
	if (stopped.length === 0) return null;
	return (
		<section className="section" aria-labelledby="mx-stopped">
			<div className="section__head">
				<h2 id="mx-stopped" className="section__title">
					Stopped attempts <span className="ev-count">{stopped.length}</span>
				</h2>
				<span className="ev-muted">Their cost counts in the totals; their results do not.</span>
			</div>
			<ul className="mx-stopped">
				{stopped.map((stage, index) => (
					<li key={`${stage.stageKey}-${index}`} className="mx-stopped__row">
						<span className="mx-stopped__name">{title(stage.stageKey)}</span>
						<span className="ev-muted">
							{stage.iterations} round{stage.iterations === 1 ? "" : "s"} · {formatDuration(stage.wallMs)}
						</span>
						<span className="mx-stopped__cost">{formatMoney(stage.costUsd)}</span>
					</li>
				))}
			</ul>
		</section>
	);
}

export default function Metrics({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const state = useAsync(() => api.metrics(slug), [slug, live.versions.metrics]);
	const titles = new Map((live.run?.stages ?? []).map((stage) => [stage.key, stage.title]));
	const title = (key: string): string => titles.get(key) ?? key;
	return (
		<div className="page">
			<PageHeader
				title="Cost and capability"
				lead="What each stage took: rounds and how its figure moved, failed checks, what the critics found, tool use, tokens, cost and time."
			/>
			<Async state={state} what="the metrics">
				{(data) =>
					data.stages.length === 0 ? (
						<Empty title="No stage has finished yet" icon="gauge">
							A line appears for each stage when it ends, whether it passed, was accepted, escalated or was stopped.
						</Empty>
					) : (
						<>
							<Totals data={data} />
							<section className="section section--flush" aria-labelledby="mx-stages">
								<h2 id="mx-stages" className="section__title section__title--inset">
									Per stage
								</h2>
								<StageTable data={data} title={title} />
							</section>
							<StoppedAttempts data={data} title={title} />
						</>
					)
				}
			</Async>
		</div>
	);
}
