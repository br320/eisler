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
		<>
			<span className="metrics__tokens">
				{formatTokens(tokens.input)} in · {formatTokens(tokens.output)} out
			</span>
			{cached ? (
				<div className="ev-muted metrics__tokens">
					cache {formatTokens(tokens.cacheRead ?? 0)} read · {formatTokens(tokens.cacheWrite ?? 0)} written
				</div>
			) : null}
		</>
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

function MetricsTable({ data }: { data: MetricsResponse }): ReactNode {
	const maxCost = Math.max(...data.stages.map((stage) => stage.costUsd), 0);
	const maxWall = Math.max(...data.stages.map((stage) => stage.wallMs), 0);
	const maxRounds = Math.max(...data.stages.map((stage) => stage.iterations), 0);
	const results = data.stages.filter((stage) => stage.outcome !== "stopped");
	// Columns a harness before progress tracking (2026-11-30) did not record are left out rather than shown empty.
	const withProgress = data.stages.some((stage) => stage.progress !== undefined);
	const withStalls = data.stages.some((stage) => stage.stallActions !== undefined);
	const withCompactions = data.stages.some((stage) => stage.compactions !== undefined);
	const total = tokensOf(data.stages.flatMap((stage) => stage.usage));
	return (
		<div className="table-scroll">
			<table className="ev-table metrics">
				<thead>
					<tr>
						<th>Stage</th>
						<th>Outcome</th>
						<th>Rounds</th>
						{withProgress ? <th title="Failing check items (checkpoint rounds) or open blocking issues (review rounds) after each round">Progress</th> : null}
						<th>Cost</th>
						<th>Wall time</th>
						<th className="ev-num">Check failures</th>
						<th>Blind critic findings</th>
						<th>Design-review findings</th>
						<th className="ev-num">Tool calls</th>
						<th className="ev-num">Tool errors</th>
						{withStalls ? <th className="ev-num" title="Critics diagnosing, change of method, raised effort, arbitration: what the harness did when progress stopped">Stall actions</th> : null}
						{withCompactions ? <th className="ev-num" title="Times the generator's conversation was summarised to fit the model's context">Compactions</th> : null}
						<th>Tokens</th>
					</tr>
				</thead>
				<tbody>
					{data.stages.map((stage, index) => {
						const stopped = stage.outcome === "stopped";
						const failures = Object.entries(stage.checkFailures).filter(([, count]) => count > 0);
						return (
							<tr key={`${stage.stageKey}-${index}`} className={stopped ? "metrics__stopped" : undefined} title={stopped ? "An attempt you stopped: its cost counts, its result does not" : undefined}>
								<td>
									<span className="ev-ref">{stage.stageKey}</span>
									{stopped ? <div className="ev-muted">stopped attempt — cost only</div> : null}
								</td>
								<td>
									<StatusBadge table={STAGE_STATUS} status={stage.outcome} />
								</td>
								<td>
									<span className="metrics__cell">
										<span className="metrics__number">{stage.iterations}</span>
										<Bar value={stage.iterations} max={maxRounds} muted={stopped} />
									</span>
								</td>
								{withProgress ? (
									<td>
										<ProgressCell history={stage.progress ?? []} />
									</td>
								) : null}
								<td title={usageTitle(stage)}>
									<span className="metrics__cell">
										<span className="metrics__number">{formatMoney(stage.costUsd)}</span>
										<Bar value={stage.costUsd} max={maxCost} muted={stopped} />
									</span>
								</td>
								<td>
									<span className="metrics__cell">
										<span className="metrics__number">{formatDuration(stage.wallMs)}</span>
										<Bar value={stage.wallMs} max={maxWall} muted={stopped} />
									</span>
								</td>
								<td className="ev-num" title={failures.map(([id, count]) => `${id}: ${count}`).join("\n") || undefined}>
									{checkFailures(stage)} <span className="ev-muted">/ {stage.checkRuns} runs</span>
								</td>
								{CRITICS.map((critic) => (
									<td key={critic}>
										{findingCount(stage, critic)} <span className="ev-muted">({findingText(stage, critic)})</span>
									</td>
								))}
								<td className="ev-num">{stage.toolCalls}</td>
								<td className="ev-num">{stage.toolErrors}</td>
								{withStalls ? <td className="ev-num">{stage.stallActions ?? "—"}</td> : null}
								{withCompactions ? <td className="ev-num">{stage.compactions ?? "—"}</td> : null}
								<td title={usageTitle(stage)}>
									<TokensCell tokens={tokensOf(stage.usage)} />
								</td>
							</tr>
						);
					})}
				</tbody>
				<tfoot>
					<tr>
						<td>
							<strong>Total</strong>
						</td>
						<td className="ev-muted">
							{results.length} stage result{results.length === 1 ? "" : "s"}
							{results.length < data.stages.length ? `, ${data.stages.length - results.length} stopped` : ""}
						</td>
						<td>
							<strong>{data.totals.iterations}</strong>
						</td>
						{withProgress ? <td /> : null}
						<td>
							<strong>{formatMoney(data.totals.costUsd)}</strong>
						</td>
						<td>
							<strong>{formatDuration(data.totals.wallMs)}</strong>
						</td>
						<td className="ev-num">{sum(results.map(checkFailures))}</td>
						{CRITICS.map((critic) => (
							<td key={critic}>{sum(results.map((stage) => findingCount(stage, critic)))}</td>
						))}
						<td className="ev-num">{sum(data.stages.map((stage) => stage.toolCalls))}</td>
						<td className="ev-num">{sum(data.stages.map((stage) => stage.toolErrors))}</td>
						{withStalls ? <td className="ev-num">{sum(data.stages.map((stage) => stage.stallActions ?? 0))}</td> : null}
						{withCompactions ? <td className="ev-num">{sum(data.stages.map((stage) => stage.compactions ?? 0))}</td> : null}
						<td>
							<TokensCell tokens={total} />
						</td>
					</tr>
				</tfoot>
			</table>
		</div>
	);
}

export default function Metrics({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const state = useAsync(() => api.metrics(slug), [slug, live.versions.metrics]);
	return (
		<div className="page">
			<PageHeader
				title="Capability assessment"
				lead="What each stage took: rounds and how its figure moved, failed checks, what the critics found, stall actions, tool use, tokens, cost and time. Stopped attempts count towards cost and are not stage results."
			/>
			<Async state={state} what="the metrics">
				{(data) =>
					data.stages.length === 0 ? (
						<Empty title="No stage has finished yet">A line appears for each stage when it ends, whether it passed, was accepted, escalated or was stopped.</Empty>
					) : (
						<section className="section section--flush">
							<MetricsTable data={data} />
						</section>
					)
				}
			</Async>
		</div>
	);
}
