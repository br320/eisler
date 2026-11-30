import type { ReactNode } from "react";
import { STAGE_IDS } from "@eisler/contracts";
import type { LibraryItemKind, RunState, StatusReport, UnsettledCheck } from "@eisler/contracts";
import { routes } from "./links.js";
import { Link } from "./router.js";
import { Badge } from "./ui.js";

/*
 * Library items an independent verifier recorded as `unsettled`: every checklist item passed except facts no stored
 * document can settle (a datasheet that assigns no pin 1). The design may use them as drafts; nobody has to waive
 * them, and the run does not wait. They are listed so a person checks them on the first article.
 */

export const KIND_NAMES: Readonly<Record<LibraryItemKind, string>> = { symbol: "Symbol", footprint: "Footprint", model3d: "3D model" };

const LIBRARY_FROM = STAGE_IDS.indexOf("library");

/**
 * True once a stage from `library` on has started: from then the design has a library snapshot to report on. A run
 * recorded before the library stage existed starts using it at the schematic, which comes later in the order.
 */
export function usesLibrary(run: RunState | undefined): boolean {
	return run?.stages.some((stage) => STAGE_IDS.indexOf(stage.stage) >= LIBRARY_FROM && (stage.status !== "pending" || stage.iteration > 0)) ?? false;
}

export type UnsettledItem = NonNullable<StatusReport["unsettled"]>[number];

export function UnsettledBadge({ checks }: { checks: readonly UnsettledCheck[] }): ReactNode {
	return (
		<Badge tone="warning" icon="person" title={checks.map((check) => `${check.id}: ${check.reason}`).join("\n")}>
			needs an in-person check
		</Badge>
	);
}

/** Each check the verifier could not settle, with what it searched and the record that says so. */
export function UnsettledChecks({ checks }: { checks: readonly UnsettledCheck[] }): ReactNode {
	return (
		<ul className="plain-list unsettled">
			{checks.map((check) => (
				<li key={`${check.recordId}/${check.id}`} className="unsettled__check">
					<span className="ev-ref">{check.id}</span> <span>{check.reason}</span> <span className="ev-muted">(record {check.recordId})</span>
				</li>
			))}
		</ul>
	);
}

/** The design's items that need an in-person check, each linked to its library page (where it is attested). */
export function InPersonChecks({ items }: { items: readonly UnsettledItem[] }): ReactNode {
	if (items.length === 0) return null;
	return (
		<section className="section" aria-labelledby="in-person-checks">
			<h2 id="in-person-checks" className="section__title">
				Needs an in-person check <span className="ev-count">{items.length}</span>
			</h2>
			<p className="ev-muted prose">
				An independent verifier passed everything else about these library items; what is listed cannot be settled from any stored document. The design uses them as drafts and the
				run does not wait for you: check them on the first article, then attest each item on its library page.
			</p>
			<ul className="plain-list unsettled-items">
				{items.map((item) => (
					<li key={`${item.kind}:${item.name}`} className="unsettled-item">
						<div className="row">
							<UnsettledBadge checks={item.checks} />
							<Link className="ev-link" to={routes.item(item.kind, item.name)}>
								{KIND_NAMES[item.kind]} <span className="ev-ref">{item.name}</span>
							</Link>
						</div>
						<UnsettledChecks checks={item.checks} />
					</li>
				))}
			</ul>
		</section>
	);
}
