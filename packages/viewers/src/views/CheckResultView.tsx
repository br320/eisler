import type { ReactNode } from "react";
import type { ArtifactRef, CheckIssue, CheckResult, CheckStatus, Severity } from "@eisler/contracts";
import { formatDuration, formatTime, RefLink } from "../shared/format.js";
import { Badge, type Tone } from "../shared/ui.js";

const STATUS_TONES: Readonly<Record<CheckStatus, Tone>> = { pass: "ok", fail: "error", error: "error" };
const STATUS_LABELS: Readonly<Record<CheckStatus, string>> = { pass: "Pass", fail: "Fail", error: "Could not run" };
const SEVERITIES: readonly Severity[] = ["error", "warning", "info"];
const SEVERITY_TITLES: Readonly<Record<Severity, string>> = { error: "Errors", warning: "Warnings", info: "Information" };
const SEVERITY_TONES: Readonly<Record<Severity, Tone>> = { error: "error", warning: "warning", info: "info" };

function IssueList({ issues, onOpenIssue }: { issues: readonly CheckIssue[]; onOpenIssue?: (at: ArtifactRef) => void }): ReactNode {
	return (
		<ul className="ev-issues">
			{issues.map((issue, index) => (
				<li key={index} className="ev-issue">
					<div className="ev-issue__head">
						<code>{issue.code}</code>
						{issue.excluded ? <Badge>Excluded</Badge> : null}
					</div>
					<div className="ev-issue__message">{issue.message}</div>
					{issue.at ? <RefLink at={issue.at} onOpen={onOpenIssue} /> : null}
				</li>
			))}
		</ul>
	);
}

/** One deterministic check's result, issues grouped by severity; recorded exclusions are listed last. */
export function CheckResultView({ result, onOpenIssue }: { result: CheckResult; onOpenIssue?: (at: ArtifactRef) => void }): ReactNode {
	const active = result.issues.filter((issue) => !issue.excluded);
	const excluded = result.issues.filter((issue) => issue.excluded);
	return (
		<article className="ev-root ev-card" data-view="check-result" aria-label={result.title}>
			<header className="ev-card__header">
				<div className="ev-card__heading">
					<Badge tone={STATUS_TONES[result.status]}>{STATUS_LABELS[result.status]}</Badge>
					<h2 className="ev-card__title">{result.title}</h2>
				</div>
				<p className="ev-card__summary">{result.summary}</p>
				<p className="ev-muted">
					<code>{result.checkId}</code>
					{result.stageKey ? ` · stage ${result.stageKey}` : ""}
					{result.iteration !== undefined ? ` · iteration ${result.iteration}` : ""} · {formatTime(result.startedAt)} · {formatDuration(result.durationMs)}
					{result.tool ? ` · ${result.tool}` : ""}
					{result.rawReport ? ` · raw report ${result.rawReport}` : ""}
				</p>
				<div className="ev-badges">
					<Badge tone={result.counts.error > 0 ? "error" : "neutral"}>{result.counts.error} errors</Badge>
					<Badge tone={result.counts.warning > 0 ? "warning" : "neutral"}>{result.counts.warning} warnings</Badge>
					<Badge>{result.counts.info} info</Badge>
					<Badge>{result.counts.excluded} excluded</Badge>
				</div>
			</header>
			{result.issues.length === 0 ? <p className="ev-muted">No issues were reported.</p> : null}
			{SEVERITIES.map((severity) => {
				const issues = active.filter((issue) => issue.severity === severity);
				if (issues.length === 0) return null;
				return (
					<section key={severity} className="ev-section" data-severity={severity}>
						<h3 className="ev-section__title">
							<Badge tone={SEVERITY_TONES[severity]}>{SEVERITY_TITLES[severity]}</Badge>
							<span className="ev-count">{issues.length}</span>
						</h3>
						<IssueList issues={issues} onOpenIssue={onOpenIssue} />
					</section>
				);
			})}
			{excluded.length > 0 ? (
				<section className="ev-section" data-severity="excluded">
					<h3 className="ev-section__title">
						Excluded by a recorded decision <span className="ev-count">{excluded.length}</span>
					</h3>
					<IssueList issues={excluded} onOpenIssue={onOpenIssue} />
				</section>
			) : null}
		</article>
	);
}
