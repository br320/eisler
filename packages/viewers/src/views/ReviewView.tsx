import type { ReactNode } from "react";
import type { ArtifactRef, Finding, FindingSeverity, Review } from "@eisler/contracts";
import { formatTime, RefLink, SourceCite } from "../shared/format.js";
import { Badge, type Tone } from "../shared/ui.js";

const SEVERITIES: readonly FindingSeverity[] = ["blocker", "major", "minor", "note"];
const SEVERITY_TITLES: Readonly<Record<FindingSeverity, string>> = { blocker: "Blockers", major: "Major", minor: "Minor", note: "Notes" };
const SEVERITY_TONES: Readonly<Record<FindingSeverity, Tone>> = { blocker: "error", major: "error", minor: "warning", note: "info" };
const CRITIC_NAMES: Readonly<Record<Review["critic"], string>> = { blind: "Blind review", "design-review": "Design review" };

function FindingCard({ finding, onOpenFinding, extra }: { finding: Finding; onOpenFinding?: (at: ArtifactRef) => void; extra?: ReactNode }): ReactNode {
	return (
		<li className="ev-issue" data-finding={finding.id} id={`finding-${finding.id}`}>
			<div className="ev-issue__head">
				<code>{finding.id}</code>
				<strong>{finding.title}</strong>
			</div>
			<div className="ev-issue__message">{finding.detail}</div>
			{finding.recommendation ? (
				<div className="ev-issue__message">
					<span className="ev-label">Recommendation</span> {finding.recommendation}
				</div>
			) : null}
			{finding.at && finding.at.length > 0 ? (
				<div className="ev-issue__refs">
					{finding.at.map((at, index) => (
						<RefLink key={index} at={at} onOpen={onOpenFinding} />
					))}
				</div>
			) : null}
			{finding.evidence && finding.evidence.length > 0 ? (
				<div className="ev-issue__refs">
					<span className="ev-label">Evidence</span>
					{finding.evidence.map((source, index) => (
						<SourceCite key={index} source={source} />
					))}
				</div>
			) : null}
			{finding.relatesTo && finding.relatesTo.length > 0 ? <div className="ev-muted">Relates to {finding.relatesTo.join(", ")}</div> : null}
			{extra}
		</li>
	);
}

export interface ReviewViewProps {
	review: Review;
	onOpenFinding?: (at: ArtifactRef) => void;
	/** Shown at the end of each finding: the app puts the generator's answer there. */
	renderFindingExtra?: (finding: Finding) => ReactNode;
}

/** One critic's review: verdict, summary, then findings from most to least severe. */
export function ReviewView({ review, onOpenFinding, renderFindingExtra }: ReviewViewProps): ReactNode {
	return (
		<article className="ev-root ev-card" data-view="review" aria-label={`${CRITIC_NAMES[review.critic]} of ${review.stageKey}`}>
			<header className="ev-card__header">
				<div className="ev-card__heading">
					<Badge tone={review.verdict === "accept" ? "ok" : "error"}>{review.verdict === "accept" ? "Accepted" : "Revise"}</Badge>
					<h2 className="ev-card__title">
						{CRITIC_NAMES[review.critic]} · {review.stageKey}
					</h2>
				</div>
				<p className="ev-card__summary">{review.summary}</p>
				<p className="ev-muted">
					Iteration {review.iteration} · {formatTime(review.createdAt)} · {review.reviewer.role}
					{review.reviewer.model ? ` (${review.reviewer.model})` : ""}
					{review.reviewer.name ? ` ${review.reviewer.name}` : ""}
				</p>
			</header>
			{review.findings.length === 0 ? <p className="ev-muted">The critic raised no findings.</p> : null}
			{SEVERITIES.map((severity) => {
				const findings = review.findings.filter((finding) => finding.severity === severity);
				if (findings.length === 0) return null;
				return (
					<section key={severity} className="ev-section" data-severity={severity}>
						<h3 className="ev-section__title">
							<Badge tone={SEVERITY_TONES[severity]}>{SEVERITY_TITLES[severity]}</Badge>
							<span className="ev-count">{findings.length}</span>
						</h3>
						<ul className="ev-issues">
							{findings.map((finding) => (
								<FindingCard key={finding.id} finding={finding} onOpenFinding={onOpenFinding} extra={renderFindingExtra?.(finding)} />
							))}
						</ul>
					</section>
				);
			})}
			<details className="ev-details">
				<summary>What the critic was given ({review.inputs.length})</summary>
				<ul className="ev-list">
					{review.inputs.map((input) => (
						<li key={input}>
							<code>{input}</code>
						</li>
					))}
				</ul>
			</details>
		</article>
	);
}
