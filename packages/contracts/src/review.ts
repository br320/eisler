import type { ArtifactRef, SourceRef } from "./artifacts.js";
import type { IsoTime } from "./json.js";
import type { DesignRevision } from "./workspace.js";

/** `blind` never sees the generator's reasoning; `design-review` works from the generator's review package. */
export type CriticKind = "blind" | "design-review";

/** `blocker` and `major` send the work back; `minor` and `note` are recorded and do not block. */
export type FindingSeverity = "blocker" | "major" | "minor" | "note";
export const BLOCKING_SEVERITIES: readonly FindingSeverity[] = ["blocker", "major"];

export interface Finding {
	/** Unique within the review, e.g. `B3`. */
	readonly id: string;
	readonly severity: FindingSeverity;
	readonly title: string;
	/** What is wrong and why it matters. */
	readonly detail: string;
	/** What would resolve it, when the critic knows. */
	readonly recommendation?: string;
	readonly at?: readonly ArtifactRef[];
	/** Evidence the critic relied on (datasheet page, calculation, rule). */
	readonly evidence?: readonly SourceRef[];
	/** Requirement, assumption or design-rule id this finding relates to. */
	readonly relatesTo?: readonly string[];
}

export type ReviewVerdict = "accept" | "revise";

export interface Review {
	readonly schema: 1;
	readonly stageKey: string;
	readonly iteration: number;
	readonly critic: CriticKind;
	readonly verdict: ReviewVerdict;
	readonly summary: string;
	readonly findings: readonly Finding[];
	/** What the critic was given, so the context limit is auditable. */
	readonly inputs: readonly string[];
	readonly reviewer: AgentIdentity;
	readonly createdAt: IsoTime;
	readonly revision?: DesignRevision;
}

/**
 * A generator's answer to one blocking finding. The generator writes `reviews/<stageKey>/responses.json` (an array
 * of these); the gate copies it to `reviews/<stageKey>/<iteration>/responses.json` each round.
 */
export interface FindingResponse {
	readonly critic: CriticKind;
	/** Iteration the finding was raised in, and its id in that review. */
	readonly iteration: number;
	readonly findingId: string;
	readonly action: "fixed" | "deviation";
	/** What was changed, or why the finding is not followed. */
	readonly note: string;
	/** Required for `deviation`: the decision-log entry that records it. */
	readonly decisionId?: string;
}

export const AGENT_ROLES = ["generator", "blind-critic", "design-review-critic", "library-verifier", "report-critic"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

/** Who did something: enough to prove independence (different conversation) and to attribute cost. */
export interface AgentIdentity {
	readonly role: AgentRole | "human" | "harness";
	/** `provider/modelId`; absent for humans and the harness. */
	readonly model?: string;
	/** pi durable conversation id. */
	readonly conversationId?: number;
	/** Human display name, when role is `human`. */
	readonly name?: string;
}

export function isBlocking(finding: Finding): boolean {
	return BLOCKING_SEVERITIES.includes(finding.severity);
}
