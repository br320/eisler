import { defineDoc, defineSignal } from "@earendil-works/pi-durable";
import { arr, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { AgentRole, CriticKind, Escalation, RunStatus, StageId, StageStatus } from "@eisler/contracts";

/** One stage in the live run document; the contract `StageState` without `readonly`. */
export type StageDocState = {
	key: string;
	stage: StageId;
	item?: string;
	title: string;
	status: StageStatus;
	iteration: number;
	maxIterations: number;
	checks: { checkId: string; status: "pass" | "fail" | "error" | "pending"; summary?: string }[];
	reviews: { critic: CriticKind; verdict: "accept" | "revise" | "pending"; blocking: number; total: number }[];
	conversations: { role: AgentRole; conversationId: number; active: boolean }[];
	startedAt?: string;
	endedAt?: string;
	/** The owner's "review even when checks fail" override (contract `ReviewDespiteChecks`). Absent: off. */
	reviewDespiteChecks?: { reason: string; decidedBy?: string; since: string };
};

/** The contract `Escalation` as a plain JSON type (its `open` refs carry paths only). */
export type EscalationDocState = {
	id: string;
	stageKey: string;
	reason: Escalation["reason"];
	summary: string;
	open: { path: string }[];
	raisedAt: string;
	/** The task the resolution is signalled to; absent: the run task (serial stages). Not part of `RunState`. */
	taskId?: number;
};

/** One entry of the run's work queue. A per-feature stage without `item` is expanded when it is reached. */
export type QueuedStage = {
	stage: StageId;
	item?: string;
	/** Guidance passed to the generator (retry, redirect). */
	note?: string;
	/** Run it even when the run document says it already passed. */
	force?: boolean;
};

/** The live `RunState` plus what the harness needs to find its own task again. */
export type RunDocState = {
	project: string;
	status: RunStatus;
	stages: StageDocState[];
	currentStage?: string;
	gate?: { open: boolean; round: number };
	escalation?: EscalationDocState;
	/** Escalations raised while `escalation` was open; each becomes `escalation` in turn. */
	escalationQueue?: EscalationDocState[];
	costUsd: number;
	startedAt?: string;
	updatedAt: string;
	detail?: string;
	/** Task id of the `eisler.run` task that drives (or last drove) the run. Not part of `RunState`. */
	runTaskId?: number;
	escalationCount: number;
	/**
	 * What the run still has to do, kept current by the run task: the queue (the stage in progress at its head, with
	 * redirect and retry notes) and the gate round. A stopped or failed run starts again from it. Not part of `RunState`.
	 */
	pending?: { queue: QueuedStage[]; round: number };
};

export const RunDoc = defineDoc<RunDocState>({
	kind: "eisler.run",
	version: 1,
	scope: "session",
	initial: () => ({ project: "", status: "idle", stages: [], costUsd: 0, updatedAt: "", escalationCount: 0 }),
	checkpointWhen: () => false,
});

export type AgentStatus = "generating" | "checking" | "reviewing" | "passed" | "escalated";

/**
 * What an Eisler conversation is: set in the commit that creates it. Tools and hooks read it to learn role and
 * stage. The generator's document also carries the stage's gate state and the counters for `StageMetrics`.
 */
export type EislerAgentState = {
	/** Empty for a conversation that is not an Eisler agent (the root anchor). */
	role: AgentRole | "";
	model: string;
	stage: StageId | "";
	stageKey: string;
	item?: string;
	round: number;
	iteration: number;
	/** The iteration this conversation's attempt started at; numbering continues across attempts of a stage. */
	firstIteration: number;
	maxIterations: number;
	status: AgentStatus;
	escalation?: { reason: Escalation["reason"]; summary: string; open: string[] };
	/** Feedback ids waiting for the gate's next `continue` message. */
	held: string[];
	/** Feedback ids delivered to this stage. */
	delivered: string[];
	toolCalls: number;
	toolErrors: number;
	/** Cost of the stage's critic conversations so far, for the budget guard. */
	otherCostUsd: number;
	checkRuns: number;
	checkFailures: Record<string, number>;
	/** Consecutive `error` results per check id. */
	checkErrorStreak: Record<string, number>;
	findings: Record<string, Record<string, number>>;
	/** Critic and delegate conversations of the stage (kept on the generator's document). */
	conversations: { role: AgentRole; conversationId: number }[];
	startedAt?: string;
	/** Generator conversation of the stage, on critic and delegate documents. */
	generator?: number;
	critic?: CriticKind;
	/** What a critic was given; copied into its `Review.inputs`. */
	inputs?: string[];
	/** The agent whose tool call created this delegate conversation. */
	delegatedBy?: { role: AgentRole; model: string; conversationId: number };
};

export const EislerAgentDoc = defineDoc<EislerAgentState>({
	kind: "eisler.agent",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({
		role: "",
		model: "",
		stage: "",
		stageKey: "",
		round: 1,
		iteration: 1,
		firstIteration: 1,
		maxIterations: 1,
		status: "generating",
		held: [],
		delivered: [],
		toolCalls: 0,
		toolErrors: 0,
		otherCostUsd: 0,
		checkRuns: 0,
		checkFailures: {},
		checkErrorStreak: {},
		findings: {},
		conversations: [],
	}),
	checkpointWhen: () => false,
});

export const GateSignal = defineSignal({
	name: "eisler.gate",
	version: 1,
	schema: obj({
		round: int({ minimum: 1 }),
		action: oneOf(["approve", "redirect"]),
		items: opt(arr(obj({ id: str(), action: oneOf(["approve", "change"]), note: opt(str()) }))),
		note: opt(str()),
		decidedBy: opt(str()),
		decidedAt: opt(str()),
	}),
});

export const EscalationSignal = defineSignal({
	name: "eisler.escalation",
	version: 1,
	schema: obj({
		escalationId: str(),
		action: oneOf(["retry", "accept-as-is", "stop"]),
		note: opt(str()),
	}),
});
