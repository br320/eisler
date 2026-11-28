import type { ArtifactRef, SourceRef } from "./artifacts.js";
import type { IsoTime } from "./json.js";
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
	readonly author: AgentIdentity;
	readonly createdAt: IsoTime;
}
