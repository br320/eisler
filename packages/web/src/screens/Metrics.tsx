import type { ReactNode } from "react";
import type { CriticKind, FindingSeverity, MetricsResponse, StageMetrics } from "@eisler/contracts";
import { api } from "../api.js";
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
	const maxIterations = Math.max(...data.stages.map((stage) => stage.iterations), 0);
	const results = data.stages.filter((stage) => stage.outcome !== "stopped");
	return (
		<div className="table-scroll">
			<table className="ev-table metrics">
				<thead>
					<tr>
						<th>Stage</th>
						<th>Outcome</th>
						<th>Iterations</th>
						<th>Cost</th>
						<th>Wall time</th>
						<th className="ev-num">Check failures</th>
						<th>Blind critic findings</th>
						<th>Design-review findings</th>
						<th className="ev-num">Tool calls</th>
						<th className="ev-num">Tool errors</th>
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
										<Bar value={stage.iterations} max={maxIterations} muted={stopped} />
									</span>
								</td>
								<td title={stage.usage.map((usage) => `${usage.role} · ${usage.model}: ${formatMoney(usage.costUsd)} (${usage.inputTokens} in, ${usage.outputTokens} out)`).join("\n") || undefined}>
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
			<PageHeader title="Capability assessment" lead="What each stage took: rounds, failed checks, what the critics found, tool use, cost and time. Stopped attempts count towards cost and are not stage results." />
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
