import type { ReactNode } from "react";
import type { AnalysisSummary } from "@eisler/contracts";
import { routes } from "./links.js";
import { Link } from "./router.js";
import { analysisNeedsLook } from "./rounds.js";
import { Badge, type IconName, type Tone } from "./ui.js";

interface Verdict {
	readonly tone: Tone;
	readonly icon: IconName;
	readonly label: string;
}

/** One word for the state of an analysis; a load error and a stale result are never shown as a pass. */
export function analysisVerdict(summary: AnalysisSummary): Verdict {
	if (summary.loadError) return { tone: "error", icon: "alert", label: "load error" };
	if (!summary.latest) return { tone: "neutral", icon: "circle", label: "not run" };
	if (summary.stale) return { tone: "warning", icon: "alert", label: "stale" };
	if (summary.latest.status === "error") return { tone: "error", icon: "alert", label: "could not run" };
	const pass = summary.latest.status === "ok" && summary.latest.assertions.every((assertion) => assertion.pass);
	return pass ? { tone: "ok", icon: "check", label: "pass" } : { tone: "error", icon: "cross", label: "fail" };
}

/**
 * Agents write analysis titles as whole sentences (often 200+ characters). A long title is split at its first
 * colon: the part before it is the heading, the rest a line under it; without a colon it stays whole.
 */
export function splitTitle(title: string): { head: string; rest?: string } {
	if (title.length <= 80) return { head: title };
	const colon = title.indexOf(": ");
	if (colon <= 0 || colon > 80) return { head: title };
	const rest = title.slice(colon + 2);
	return { head: title.slice(0, colon), rest: `${rest.charAt(0).toUpperCase()}${rest.slice(1)}` };
}

export function AnalysisList({ slug, analyses }: { slug: string; analyses: readonly AnalysisSummary[] }): ReactNode {
	const sorted = [...analyses].sort((a, b) => Number(analysisNeedsLook(b)) - Number(analysisNeedsLook(a)) || a.definition.id.localeCompare(b.definition.id));
	return (
		<ul className="list-rows">
			{sorted.map((summary) => {
				const verdict = analysisVerdict(summary);
				const assertions = summary.latest?.assertions ?? [];
				const failed = assertions.filter((assertion) => !assertion.pass).length;
				const title = splitTitle(summary.definition.title || summary.definition.id);
				return (
					<li key={summary.definition.id}>
						<Link className="list-rows__row" to={routes.analyses(slug, summary.definition.id)}>
							<Badge tone={verdict.tone} icon={verdict.icon}>
								{verdict.label}
							</Badge>
							<span className="list-rows__main">
								<strong>{title.head}</strong>
								<span className="ev-muted list-rows__clamp">{summary.loadError ?? title.rest ?? summary.definition.purpose}</span>
							</span>
							<span className="ev-muted list-rows__figure">
								{assertions.length > 0 ? `${assertions.length - failed}/${assertions.length} assertions` : `${summary.latest?.outputs.length ?? 0} outputs`}
							</span>
						</Link>
					</li>
				);
			})}
		</ul>
	);
}

