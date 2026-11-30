import type { ArtifactKind, ArtifactRef } from "./artifacts.js";
import type { CheckStatus } from "./checks.js";
import type { DecisionEntry, LibraryWaiverTarget } from "./decisions.js";
import type { Feedback, NewFeedback } from "./feedback.js";
import type { IsoTime } from "./json.js";
import type { AgentRole, CriticKind, FindingSeverity, ReviewVerdict } from "./review.js";

/** The stages of a design run, in order. `gate` is the single human gate. */
export const STAGE_IDS = [
	"intake",
	"concept",
	"concept-integration",
	"gate",
	"schematic",
	"pcb-setup",
	"placement",
	"routing",
	"release",
	"report",
] as const;
export type StageId = (typeof STAGE_IDS)[number];

/** `<stageId>` or `<stageId>:<item>` when a stage runs once per item (concept per feature). */
export type StageKey = string;
export function stageKey(stage: StageId, item?: string): StageKey {
	return item === undefined ? stage : `${stage}:${item}`;
}

export type StageStatus =
	| "pending"
	| "generating"
	| "checking"
	| "reviewing"
	| "awaiting-human"
	| "passed"
	/** The owner accepted the stage as it is after an escalation. Counts as passed for stage order. */
	| "accepted"
	| "escalated"
	| "failed"
	| "skipped";

/** What a stage must produce. A stage passes only when every required artifact exists and every check passes. */
export interface StageRequirement {
	readonly stage: StageId;
	readonly title: string;
	/** Runs once per feature listed in `spec/features.json`. */
	readonly perFeature?: boolean;
	/** Project-relative path patterns (`{slug}`, `{item}` placeholders, `*` wildcard) that must exist. */
	readonly artifacts: readonly { readonly pattern: string; readonly kind: ArtifactKind; readonly description: string }[];
	/** Check ids run, in order, before any critic. */
	readonly checks: readonly string[];
	readonly critics: readonly CriticKind[];
	/** Role (model and prompt) the blind critic runs under; default `blind-critic`. The report stage uses `report-critic`. */
	readonly blindRole?: AgentRole;
	/** Review iterations before the stage escalates to a person. */
	readonly maxIterations: number;
}

export interface StageMetrics {
	readonly stageKey: StageKey;
	/** Generator → checks → critics rounds, starting at 1. */
	readonly iterations: number;
	readonly checkRuns: number;
	/** Failed runs per check id. */
	readonly checkFailures: { readonly [checkId: string]: number };
	/** Findings per critic per severity, summed over iterations. */
	readonly findings: { readonly [C in CriticKind]?: { readonly [S in FindingSeverity]?: number } };
	readonly toolCalls: number;
	readonly toolErrors: number;
	/** Token and cost totals per `provider/model`, per role. */
	readonly usage: readonly { readonly role: AgentRole; readonly model: string; readonly inputTokens: number; readonly outputTokens: number; readonly costUsd: number }[];
	readonly costUsd: number;
	readonly wallMs: number;
	readonly feedbackItems: number;
	/** `stopped`: the owner stopped the run during this attempt (count its cost, not its result). */
	readonly outcome: StageStatus | "stopped";
	readonly startedAt: IsoTime;
	readonly endedAt?: IsoTime;
}

export interface StageState {
	readonly key: StageKey;
	readonly stage: StageId;
	readonly item?: string;
	readonly title: string;
	readonly status: StageStatus;
	readonly iteration: number;
	readonly maxIterations: number;
	readonly checks: readonly { readonly checkId: string; readonly status: CheckStatus | "pending"; readonly summary?: string }[];
	readonly reviews: readonly { readonly critic: CriticKind; readonly verdict: ReviewVerdict | "pending"; readonly blocking: number; readonly total: number }[];
	/** Conversations a UI can attach to. */
	readonly conversations: readonly { readonly role: AgentRole; readonly conversationId: number; readonly active: boolean }[];
	readonly startedAt?: IsoTime;
	readonly endedAt?: IsoTime;
	/** Set while the owner lets the critics review this stage although deterministic checks fail. Absent: off. */
	readonly reviewDespiteChecks?: ReviewDespiteChecks;
}

/**
 * The owner's override "review even when checks fail" on one stage. While it is on, a round whose checks fail
 * (status `fail`, not `error`) still goes to the critics; the stage still cannot pass until every check passes.
 * It holds for the current attempt and every retry of the stage until the owner turns it off.
 */
export interface ReviewDespiteChecks {
	readonly reason: string;
	readonly decidedBy?: string;
	readonly since: IsoTime;
}

/** Turns a stage's {@link ReviewDespiteChecks} override on or off. Only a person sets it, through the server. */
export interface ReviewDespiteChecksChange {
	readonly stageKey: StageKey;
	readonly enabled: boolean;
	/** Why; required to turn it on. */
	readonly reason?: string;
	readonly decidedBy?: string;
}

export type RunStatus = "idle" | "running" | "awaiting-gate" | "awaiting-human" | "completed" | "stopped" | "failed";

/** One item the owner approves or redirects at the gate. Never an open-ended question. */
export interface GateItem {
	readonly id: string;
	readonly kind: "decision" | "assumption" | "question" | "bom" | "budget" | "risk";
	/** Feature id (from `spec/features.json`) the item belongs to. A changed item re-runs concept for that feature only. */
	readonly feature?: string;
	readonly title: string;
	/** What the harness will do if approved. */
	readonly proposal: string;
	readonly rationale?: string;
	readonly evidence?: readonly ArtifactRef[];
}

/** `gate/package.json`. */
export interface GatePackage {
	readonly schema: 1;
	readonly project: string;
	/** Increases each time the gate is presented again after a redirect. */
	readonly round: number;
	readonly summary: string;
	readonly items: readonly GateItem[];
	readonly bom: ArtifactRef;
	readonly estimatedUnitCost?: { readonly value: number; readonly currency: string; readonly quantity: number };
	readonly createdAt: IsoTime;
	/**
	 * Feedback posted while the run waits at the gate. Not in `gate/package.json`: the harness adds it when it
	 * returns the package (`RunController.getGate`), so the gate screen shows it beside the items.
	 */
	readonly feedback?: readonly Feedback[];
}

/** `gate/decision.json`: the owner's answer. `redirect` sends the run back to concept with the notes. */
export interface GateDecision {
	readonly round: number;
	readonly action: "approve" | "redirect";
	/** Per-item overrides; items not listed are approved as proposed. */
	readonly items?: readonly { readonly id: string; readonly action: "approve" | "change"; readonly note?: string }[];
	readonly note?: string;
	readonly decidedBy?: string;
	readonly decidedAt?: IsoTime;
}

/** Raised when a stage cannot converge. The only way a run returns to a person after the gate. */
export interface Escalation {
	readonly id: string;
	readonly stageKey: StageKey;
	readonly reason: "iteration-limit" | "check-error" | "agent-failure" | "budget";
	readonly summary: string;
	/** Unresolved blocking findings and failing checks. */
	readonly open: readonly ArtifactRef[];
	readonly raisedAt: IsoTime;
}

export interface EscalationResolution {
	readonly escalationId: string;
	readonly action: "retry" | "accept-as-is" | "stop";
	/** Guidance given to the generator on retry; recorded as a human decision. */
	readonly note?: string;
	/**
	 * With `retry`: turn on the stage's {@link ReviewDespiteChecks} override before retrying, so the critics review
	 * the retried stage even while checks fail. Absent or false leaves the override as it is.
	 */
	readonly reviewDespiteChecks?: boolean;
	/** Who answered; recorded with the override when `reviewDespiteChecks` turns it on. */
	readonly decidedBy?: string;
}

/** `project.json`. */
export interface ProjectRecord {
	readonly schema: 1;
	readonly slug: string;
	readonly name: string;
	readonly createdAt: IsoTime;
}

export interface ProjectSummary extends ProjectRecord {
	readonly status: RunStatus;
	readonly currentStage?: StageKey;
	readonly updatedAt: IsoTime;
}

export interface RunState {
	readonly project: string;
	readonly status: RunStatus;
	readonly stages: readonly StageState[];
	readonly currentStage?: StageKey;
	readonly gate?: { readonly open: boolean; readonly round: number };
	/** The escalation the owner is asked to resolve now. */
	readonly escalation?: Escalation;
	/**
	 * Escalations raised while `escalation` was open (features whose concept runs in parallel), oldest first. Each
	 * becomes `escalation` in turn once the one before it is resolved. Absent or empty: none waiting.
	 */
	readonly escalationQueue?: readonly Escalation[];
	readonly costUsd: number;
	readonly startedAt?: IsoTime;
	readonly updatedAt: IsoTime;
	/** Why the run failed or stopped, when it did. */
	readonly detail?: string;
	/**
	 * What each working agent conversation is doing right now, read from its live state when the run state is
	 * asked for (never stored). Absent or empty: no agent has a model request in flight or a tool running.
	 */
	readonly live?: readonly AgentLive[];
	/**
	 * The last time anything happened in the run: a state change, or a piece of a model answer or of tool output
	 * arriving. `updatedAt` moves with state changes only, so a long model answer leaves it behind.
	 */
	readonly lastActivityAt?: IsoTime;
}

/**
 * - `requesting`: a model request is in flight and nothing of the answer has arrived yet (also while the request
 *   is held back by a provider limit);
 * - `thinking` / `writing`: the answer is streaming, its newest part being reasoning / text or a tool call;
 * - `tool`: tool calls of the current round are running (`tools`);
 * - `retrying`: the last request failed and the next attempt is scheduled (`retry`);
 * - `compacting`: the conversation is being summarised before the next request;
 * - `waiting`: the agent answered and the harness is checking and reviewing the answer;
 * - `idle`: nothing is in flight. Sent once as an event when the work ends; never listed in `RunState.live`.
 */
export type AgentLivePhase = "requesting" | "thinking" | "writing" | "tool" | "retrying" | "compacting" | "waiting" | "idle";

/** The current state of one agent conversation: a value that replaces the previous one, not a log entry. */
export interface AgentLive {
	readonly conversationId: number;
	readonly role: AgentRole;
	readonly stageKey: StageKey;
	readonly phase: AgentLivePhase;
	/** When this phase began. */
	readonly since: IsoTime;
	/** When the conversation last changed (a piece of the answer, tool output, a new entry). */
	readonly lastActivityAt: IsoTime;
	/** `tool`: the calls of the round that have not finished. `writing`: the tool call being written, if any. */
	readonly tools?: readonly { readonly name: string; readonly status: "pending" | "running" | "parked" }[];
	/** The end of the reasoning of the answer in flight (bounded), and its full length in characters. */
	readonly thinking?: string;
	readonly thinkingChars?: number;
	/** The end of the text of the answer in flight (bounded), and its full length in characters. */
	readonly text?: string;
	readonly textChars?: number;
	readonly retry?: { readonly at: IsoTime; readonly error: string };
}

/** Live activity of one agent conversation, coarse enough to stream to a browser. */
export interface AgentActivity {
	readonly conversationId: number;
	readonly role: AgentRole;
	readonly stageKey: StageKey;
	readonly kind: "text" | "tool-start" | "tool-end" | "idle";
	readonly text?: string;
	readonly tool?: { readonly name: string; readonly summary?: string; readonly isError?: boolean };
}

export type RunEvent =
	| { readonly type: "run"; readonly state: RunState }
	| { readonly type: "stage"; readonly stage: StageState }
	| { readonly type: "activity"; readonly activity: AgentActivity }
	/** At most about one per second per conversation while it works; the newest replaces the earlier ones. */
	| { readonly type: "live"; readonly live: AgentLive }
	| { readonly type: "artifacts"; readonly changed: readonly ArtifactRef[] }
	| { readonly type: "decision"; readonly entry: DecisionEntry }
	| { readonly type: "feedback"; readonly feedback: Feedback }
	| { readonly type: "gate"; readonly open: boolean; readonly round: number }
	| { readonly type: "escalation"; readonly escalation: Escalation }
	| { readonly type: "metrics"; readonly metrics: StageMetrics };

export interface TranscriptItem {
	readonly entryId: number;
	readonly role: "user" | "assistant" | "tool" | "system";
	readonly text: string;
	readonly tool?: { readonly name: string; readonly isError?: boolean };
	readonly at?: IsoTime;
	/** The model's reasoning in an assistant entry. An entry can hold reasoning and no text. */
	readonly thinking?: string;
	/** The answer was cut off (a stop, or a restart of the service while it streamed); what had arrived is kept. */
	readonly interrupted?: boolean;
	/** The provider's error when the request failed. */
	readonly error?: string;
}

/**
 * The boundary between the web server and the harness. The harness implements it; the server only calls it.
 * Every method is safe to call again after a restart.
 */
export interface RunController {
	listProjects(): Promise<readonly ProjectSummary[]>;
	createProject(input: { readonly name: string; readonly brief: string; readonly slug?: string }): Promise<ProjectSummary>;
	getRun(project: string): Promise<RunState>;
	/**
	 * Starts the run, or a revision run from `fromStage` once a run has completed. No-op when already running
	 * (feedback given during a run is routed to the running stage instead — see `submitFeedback`).
	 */
	startRun(project: string, options?: { readonly fromStage?: StageId }): Promise<RunState>;
	stopRun(project: string): Promise<RunState>;
	getGate(project: string): Promise<GatePackage | undefined>;
	decideGate(project: string, decision: GateDecision): Promise<{ readonly accepted: boolean; readonly reason?: string }>;
	resolveEscalation(project: string, resolution: EscalationResolution): Promise<{ readonly accepted: boolean; readonly reason?: string }>;
	submitFeedback(project: string, feedback: NewFeedback): Promise<Feedback>;
	/**
	 * Logs a person's waiver of one library item at one content hash for this design (a human `exclusion` decision
	 * with `waives`). Idempotent per item and hash. Optional: a controller without it cannot take waivers.
	 */
	waiveLibraryItem?(project: string, waiver: { readonly target: LibraryWaiverTarget; readonly reason: string; readonly decidedBy?: string }): Promise<DecisionEntry>;
	/**
	 * Turns a stage's "review even when checks fail" override on or off, logged as a human decision. Idempotent: a
	 * change to the state the stage is already in logs nothing. Optional: a controller without it has no override.
	 */
	setReviewDespiteChecks?(project: string, change: ReviewDespiteChecksChange): Promise<StageState>;
	listStageMetrics(project: string): Promise<readonly StageMetrics[]>;
	stageRequirements(): readonly StageRequirement[];
	transcript(project: string, conversationId: number, options?: { readonly before?: number; readonly limit?: number }): Promise<readonly TranscriptItem[]>;
	/** Returns an unsubscribe function. Listeners must not throw. */
	subscribe(project: string, listener: (event: RunEvent) => void): () => void;
}
