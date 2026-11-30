import { defineTask } from "@earendil-works/pi-durable";
import type { TaskId } from "@earendil-works/pi-durable";
import { stageKey as makeStageKey } from "@eisler/contracts";
import type { StageId } from "@eisler/contracts";
import { EscalationSignal } from "./docs.js";
import { humanDecision, raiseEscalation, retryNote, takeEscalation } from "./escalations.js";
import { findStage, runDoc } from "./runtime.js";
import type { ProjectContext } from "./runtime.js";
import type { StageTaskInput, StageTaskResult, createStageTask } from "./stage-task.js";

export interface FeatureTaskInput {
	stage: StageId;
	item: string;
	round: number;
	/** Guidance for the first attempt (a redirect's note). */
	note?: string;
}

/** How one feature's stage ended: it passed, the owner accepted it as is, or stopped the run at its escalation. */
export interface FeatureTaskResult {
	outcome: "passed" | "accepted" | "stopped" | "failed";
	detail?: string;
}

type FeatureCheckpoint =
	| { phase: "start"; note?: string }
	| { phase: "collect"; child: number }
	| { phase: "resolved"; escalationId: string };

/**
 * `eisler.feature`: one feature's instance of a per-feature stage, run beside other features. It runs the stage
 * task and, when that escalates, waits for the owner's answer itself (retry, accept, stop), so the other features
 * keep working. The run task starts up to `maxParallelAgents` of these and waits for any of them to end.
 */
export function createFeatureTask(project: ProjectContext, StageTask: ReturnType<typeof createStageTask>) {
	return defineTask<FeatureTaskInput, FeatureCheckpoint, FeatureTaskResult>({
		name: "eisler.feature",
		version: 1,
		initial: (input) => ({ phase: "start", ...(input.note === undefined ? {} : { note: input.note }) }),
		phases: {
			start: async (task, runtime, context) => {
				const { stage, item, round } = task.input;
				const { note } = task.state.checkpoint;
				await runtime.commit(async (tx) => {
					const input: StageTaskInput = { stage, item, round, ...(note === undefined ? {} : { note }) };
					const child = await tx.createTask(StageTask, input, { ownership: { kind: "task", taskId: runtime.taskId } });
					return { status: "waiting", on: [child], policy: "allSettled", checkpoint: { phase: "collect", child } };
				}, context);
			},

			collect: async (task, runtime, context) => {
				const { child } = task.state.checkpoint;
				const key = makeStageKey(task.input.stage, task.input.item);
				const [outcome] = await runtime.outcomes([child as TaskId<StageTaskResult>], context);
				if (outcome?.status !== "completed") {
					const why = outcome?.status === "faulted" || outcome?.status === "failed" ? `: ${outcome.error.message}` : "";
					const detail = `Stage ${key} ended ${outcome?.status ?? "without an outcome"}${why}`;
					return runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { outcome: "failed", detail } } }), context);
				}
				if (outcome.result.outcome === "passed") {
					return runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { outcome: "passed" } } }), context);
				}
				const raised = outcome.result.escalation ?? { reason: "agent-failure" as const, summary: `Stage ${key} did not pass`, open: [] };
				await runtime.commit(async (tx) => {
					const escalationId = raiseEscalation(await runDoc(tx, project), project, key, raised, runtime.taskId);
					return { status: "sleeping", signals: [EscalationSignal.key(escalationId)], checkpoint: { phase: "resolved", escalationId } };
				}, context);
			},

			resolved: async (task, runtime, context) => {
				const { escalationId } = task.state.checkpoint;
				const key = makeStageKey(task.input.stage, task.input.item);
				const state = await runtime.readSignal(EscalationSignal, escalationId, context);
				if (state?.kind !== "value") throw new Error(`Feature task of ${key} woke without the resolution of escalation ${escalationId}`);
				const resolution = state.value;
				if (resolution.action === "stop") {
					return runtime.commit(async (tx) => {
						takeEscalation(await runDoc(tx, project), escalationId);
						return { status: "terminal", outcome: { status: "completed", result: { outcome: "stopped", detail: `Stopped by the owner at escalation ${escalationId}` } } };
					}, context);
				}
				const retry = resolution.action === "retry";
				await humanDecision(
					project,
					`escalation:${runtime.taskId}:${escalationId}`,
					key,
					`Escalation ${escalationId}: ${retry ? "retry" : "accepted as is"}`,
					retry ? `Retry stage ${key} with a fresh iteration budget.` : `Stage ${key} is accepted as it is; the run continues.`,
					resolution.note ?? "No note given.",
				);
				await runtime.commit(async (tx) => {
					const run = await runDoc(tx, project);
					const escalation = takeEscalation(run, escalationId);
					if (retry) return { status: "running", checkpoint: { phase: "start", note: retryNote(escalation, resolution.note, findStage(run, key)?.reviewDespiteChecks !== undefined) } };
					const stage = findStage(run, key);
					if (stage !== undefined) stage.status = "accepted";
					return { status: "terminal", outcome: { status: "completed", result: { outcome: "accepted" } } };
				}, context);
			},
		},
		abort: async (_task, runtime, context) => {
			await runtime.commit(async (tx) => {
				const run = await runDoc(tx, project);
				const own = [run.escalation, ...(run.escalationQueue ?? [])].filter((entry) => entry?.taskId === runtime.taskId);
				for (const entry of own) if (entry !== undefined) takeEscalation(run, entry.id);
				return { status: "terminal", outcome: { status: "aborted" } };
			}, context);
		},
	});
}
