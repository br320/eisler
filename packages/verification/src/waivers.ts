import { existsSync } from "node:fs";
import { isOwnerWaiver, statusRank } from "@eisler/contracts";
import type { DecisionEntry, LibraryItemRef, OwnerWaiver, ProjectPaths, ReleaseStatus, StatusReport } from "@eisler/contracts";
import { readJsonl } from "@eisler/store";
import { reportItems } from "./report.js";

const waiverId = (kind: string, name: string, contentHash: string): string => `${kind}:${name}:${contentHash}`;

/**
 * The owner's waivers in a project's decision log, by item and content hash. Only human `exclusion` entries
 * written through the waiver path count (`isOwnerWaiver`); an agent's exclusion never waives a library item.
 */
export async function readWaivers(project: ProjectPaths): Promise<Map<string, OwnerWaiver>> {
	const waivers = new Map<string, OwnerWaiver>();
	if (!existsSync(project.decisionLog)) return waivers;
	for (const entry of await readJsonl<DecisionEntry>(project.decisionLog)) {
		if (!isOwnerWaiver(entry)) continue;
		const { kind, name, contentHash } = entry.waives;
		waivers.set(waiverId(kind, name, contentHash), {
			kind,
			name,
			contentHash,
			reason: entry.rationale,
			decisionId: entry.id,
			...(entry.author.name === undefined ? {} : { decidedBy: entry.author.name }),
			decidedAt: entry.createdAt,
		});
	}
	return waivers;
}

/** The waiver of an item at this content, if the owner gave one. */
export function waiverFor(waivers: readonly OwnerWaiver[] | undefined, item: LibraryItemRef, contentHash: string): OwnerWaiver | undefined {
	return waivers?.find((waiver) => waiver.kind === item.kind && waiver.name === item.name && waiver.contentHash === contentHash);
}

/**
 * The report with the waivers in effect: an item of the design, below the minimum status, whose current content
 * is the content the owner accepted. `waivers` is left out when there are none, so a report without waivers is
 * the same as before waivers existed.
 */
export function withWaivers(report: StatusReport, waivers: ReadonlyMap<string, OwnerWaiver>, minimumStatus: ReleaseStatus): StatusReport {
	const { waivers: _old, ...plain } = report;
	const effective = reportItems(plain)
		.filter((entry) => statusRank(entry.status.status) < statusRank(minimumStatus))
		.flatMap((entry) => waivers.get(waiverId(entry.status.kind, entry.status.name, entry.status.contentHash)) ?? [])
		.sort((a, b) => (waiverId(a.kind, a.name, "") < waiverId(b.kind, b.name, "") ? -1 : 1));
	return effective.length === 0 ? plain : { ...plain, waivers: effective };
}
