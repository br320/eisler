import type { ArtifactRef, SourceRef } from "./artifacts.js";
import type { IsoTime, Sha256 } from "./json.js";
import type { LibraryItemKind } from "./parts.js";
import type { AgentIdentity } from "./review.js";

export type DecisionKind = "decision" | "assumption" | "exclusion" | "deviation" | "human";

/** One line of `decisions/log.jsonl`. Append-only; a later entry supersedes an earlier one by naming it. */
export interface DecisionEntry {
	/** `D-0001`, assigned by the log. */
	readonly id: string;
	/** Caller-chosen idempotency key: logging the same key twice keeps the first entry. */
	readonly key: string;
	readonly kind: DecisionKind;
	readonly stageKey: string;
	readonly title: string;
	readonly decision: string;
	readonly rationale: string;
	readonly alternatives?: readonly { readonly option: string; readonly rejectedBecause: string }[];
	/** Calculations, simulations, datasheet pages and artifacts the decision rests on. */
	readonly evidence?: readonly (ArtifactRef | SourceRef)[];
	readonly supersedes?: string;
	/**
	 * Set on an owner's waiver (kind `exclusion`, author role `human`): the library item, at this content, that the
	 * design may use although it is below the minimum release status. Only the harness's waiver path writes it.
	 */
	readonly waives?: LibraryWaiverTarget;
	readonly author: AgentIdentity;
	readonly createdAt: IsoTime;
}

/** The library item content an owner's waiver accepts for one design. An edited item is no longer waived. */
export interface LibraryWaiverTarget {
	readonly kind: LibraryItemKind;
	readonly name: string;
	readonly contentHash: Sha256;
}

/** Decision-log key of an owner's waiver; the agent's `log_decision` refuses keys with this prefix. */
export const WAIVER_KEY_PREFIX = "waiver:";

export function waiverKey(target: LibraryWaiverTarget): string {
	return `${WAIVER_KEY_PREFIX}${target.kind}:${target.name}:${target.contentHash}`;
}

/** True for an entry that waives a library item: an exclusion a person logged through the waiver path. */
export function isOwnerWaiver(entry: DecisionEntry): entry is DecisionEntry & { readonly waives: LibraryWaiverTarget } {
	return entry.kind === "exclusion" && entry.author.role === "human" && entry.waives !== undefined && entry.key === waiverKey(entry.waives);
}
