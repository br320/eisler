import { readdir } from "node:fs/promises";
import type { Context } from "@earendil-works/chord/context";
import { defineTask } from "@earendil-works/pi-durable";
import type { Draft } from "@earendil-works/chord/delta";
import type { TaskId, TaskRuntime, Tx } from "@earendil-works/pi-durable";
import { stageKey as makeStageKey } from "@eisler/contracts";
import type { FeatureEntry, GateDecision, GatePackage, ReleaseManifest, StageId, UpstreamChange } from "@eisler/contracts";
import { readJson, writeJson } from "@eisler/store";
import { EscalationSignal, GateSignal } from "./docs.js";
import type { QueuedStage, RunDocState } from "./docs.js";
import { humanDecision as logHumanDecision, retryNote } from "./escalations.js";
import type { FeatureTaskInput, FeatureTaskResult, createFeatureTask } from "./feature-task.js";
import { HARNESS_IDENTITY, findStage, runDoc, stageEntry } from "./runtime.js";
import type { ProjectContext } from "./runtime.js";
import type { StageTaskInput, StageTaskResult, createStageTask } from "./stage-task.js";
import { hasPassed } from "./stages.js";

export type { QueuedStage };

export type RunTaskInput = {
	queue: QueuedStage[];
	round: number;
	/** Skip queued stages the run document shows as passed (resuming a stopped run). */
	skipPassed: boolean;
};

export type RunTaskResult = { status: "completed" | "stopped" | "failed"; detail?: string };

/** One feature of a per-feature stage the run works through in parallel. */
export interface FeatureSlot {
	stage: StageId;
	item: string;
	note?: string;
	force?: boolean;
	/** Features of the same batch that must have passed first. */
	after: string[];
	/** The `eisler.feature` task, once started. */
	task?: number;
	done?: boolean;
}

type RunCheckpoint =
	| { phase: "next"; queue: QueuedStage[]; round: number }
	/** Up to `maxParallelAgents` features of one per-feature stage at once; `queue` is what follows the batch. */
	| { phase: "features"; queue: QueuedStage[]; round: number; batch: FeatureSlot[] }
	| { phase: "collect"; queue: QueuedStage[]; round: number; current: QueuedStage; child: number }
	| { phase: "resolved"; queue: QueuedStage[]; round: number; current: QueuedStage; escalationId: string }
	| { phase: "decided"; queue: QueuedStage[]; round: number };

type RunRuntime = TaskRuntime<RunTaskInput, RunCheckpoint, RunTaskResult, object>;

export function createRunTask(project: ProjectContext, StageTask: ReturnType<typeof createStageTask>, FeatureTask: ReturnType<typeof createFeatureTask>) {
	async function end(runtime: RunRuntime, context: Context, result: RunTaskResult): Promise<void> {
		await runtime.commit(async (tx) => {
			const run = await runDoc(tx, project);
			run.status = result.status;
			if (result.detail !== undefined) run.detail = result.detail;
			else delete run.detail;
			if (result.status === "completed") {
				delete run.currentStage;
				delete run.pending;
			}
			return { status: "terminal", outcome: { status: "completed", result } };
		}, context);
	}

	/**
	 * Records what the run still has to do. Called in every commit that changes the queue or the round, so a run
	 * stopped at any point starts again with the same stages, notes and gate round.
	 */
	function remember(run: Draft<RunDocState>, queue: readonly QueuedStage[], round: number): void {
		run.pending = { queue: queue.map((entry) => ({ ...entry })), round };
	}

	async function features(): Promise<FeatureEntry[]> {
		const features = await readJson<FeatureEntry[]>(`${project.project.spec}/features.json`);
		if (!Array.isArray(features) || features.length === 0) throw new Error("spec/features.json has no features to run the per-feature stage for");
		return features;
	}

	function humanDecision(key: string, stageKey: string, title: string, decision: string, rationale: string, name?: string): Promise<void> {
		return logHumanDecision(project, key, stageKey, title, decision, rationale, name);
	}

	/**
	 * The batch a per-feature stage at the head of the queue becomes: the consecutive entries of that stage (one
	 * without a feature stands for every feature), each with the features of the batch it depends on.
	 */
	async function featureBatch(queue: readonly QueuedStage[]): Promise<{ batch: FeatureSlot[]; rest: QueuedStage[] }> {
		const stage = queue[0]?.stage;
		const entries = await features();
		const dependsOn = new Map(entries.map((feature) => [feature.id, feature.dependsOn ?? []]));
		const batch: FeatureSlot[] = [];
		let index = 0;
		for (; index < queue.length && queue[index]?.stage === stage; index++) {
			const entry = queue[index] as QueuedStage;
			for (const item of entry.item === undefined ? entries.map((feature) => feature.id) : [entry.item]) {
				if (batch.some((slot) => slot.item === item)) continue;
				batch.push({ stage: entry.stage, item, after: [], ...(entry.note === undefined ? {} : { note: entry.note }), ...(entry.force === undefined ? {} : { force: entry.force }) });
			}
		}
		const inBatch = new Set(batch.map((slot) => slot.item));
		// A dependency outside the batch passed in an earlier round (a redirect that redoes some features only).
		for (const slot of batch) slot.after = (dependsOn.get(slot.item) ?? []).filter((dep) => inBatch.has(dep) && dep !== slot.item);
		return { batch, rest: queue.slice(index) };
	}

	/** What the run still has to do while a batch runs: its unfinished features, then the rest of the queue. */
	function batchPending(batch: readonly FeatureSlot[], rest: readonly QueuedStage[]): QueuedStage[] {
		const open = batch
			.filter((slot) => slot.done !== true)
			.map((slot): QueuedStage => ({ stage: slot.stage, item: slot.item, ...(slot.note === undefined ? {} : { note: slot.note }), ...(slot.force === undefined ? {} : { force: slot.force }) }));
		return [...open, ...rest];
	}

	async function startSlot(tx: Tx, runtime: RunRuntime, slot: FeatureSlot, round: number): Promise<number> {
		const requirement = project.requirement(slot.stage);
		const run = await runDoc(tx, project);
		stageEntry(run, requirement, makeStageKey(slot.stage, slot.item), slot.item);
		const input: FeatureTaskInput = { stage: slot.stage, item: slot.item, round, ...(slot.note === undefined ? {} : { note: slot.note }) };
		return tx.createTask(FeatureTask, input, { ownership: { kind: "task", taskId: runtime.taskId } });
	}

	/**
	 * Writes the release commit into the newest manifest that lacks one, commits the stamp and tags the release.
	 * A release that cannot be stamped is reported (`release-stamp`), never passed over silently.
	 */
	async function stampRelease(): Promise<void> {
		const revisions = await readdir(project.project.release).catch((error: Error) => {
			project.report("release-stamp", `The release directory could not be read, so no release was stamped: ${error.message}`);
			return [] as string[];
		});
		let newest: { path: string; manifest: ReleaseManifest } | undefined;
		for (const revision of revisions) {
			const path = `${project.project.release}/${revision}/manifest.json`;
			let manifest: ReleaseManifest | undefined;
			try {
				manifest = await readJson<ReleaseManifest>(path);
			} catch (error) {
				project.report("release-stamp", `${path} could not be read and was not stamped: ${(error as Error).message}`);
			}
			if (manifest !== undefined && (newest === undefined || manifest.createdAt >= newest.manifest.createdAt)) newest = { path, manifest };
		}
		if (newest === undefined) {
			project.report("release-stamp", "The release stage ended without a readable release/<revision>/manifest.json; no commit was recorded and no tag set");
			return;
		}
		const { path, manifest } = newest;
		if (manifest.commit === null) {
			const head = await project.versions.head();
			if (head === null) throw new Error("The project repository has no commit to record in the release manifest");
			await writeJson(path, { ...manifest, commit: head });
		}
		await project.versions.commit({ message: `release(${manifest.revision}): record commit`, paths: [path], author: HARNESS_IDENTITY });
		try {
			await project.versions.tag(`release-${manifest.revision}`);
		} catch (error) {
			project.report("release-tag", `Tag release-${manifest.revision} was not set: ${(error as Error).message}`);
		}
	}

	/** Features to redo after a redirect: those named by the changed items, or all when one names none. */
	async function redirectedFeatures(decision: GateDecision): Promise<string[] | "all"> {
		const changed = (decision.items ?? []).filter((item) => item.action === "change");
		if (changed.length === 0) return "all";
		const gate = await readJson<GatePackage>(`${project.project.gate}/package.json`).catch(() => undefined);
		const features = new Set<string>();
		for (const change of changed) {
			const feature = gate?.items.find((item) => item.id === change.id)?.feature;
			if (feature === undefined) return "all";
			features.add(feature);
		}
		return [...features];
	}

	/** What the reopened stage is told: who asked, what must change, and the evidence. */
	function upstreamNote(change: UpstreamChange): string {
		const lines = [`Stage ${change.from} could not finish and reopened this stage (${change.decisionId}). Change what it needs, keep everything else:`];
		for (const item of change.items) lines.push(`- ${item.what} — because ${item.why}`);
		if (change.evidence.length > 0) lines.push(`Evidence: ${change.evidence.join(", ")}`);
		lines.push(`When this stage passes, the run goes forward again to ${change.from}.`);
		return lines.join("\n");
	}

	/** The queue after an upstream change: the earlier stage, every stage between, then the stage that asked. */
	function reopenQueue(change: UpstreamChange, current: QueuedStage, queue: readonly QueuedStage[]): QueuedStage[] {
		const order = project.stages.map((stage) => stage.stage);
		const from = order.indexOf(change.to);
		const to = order.indexOf(current.stage);
		if (from < 0 || to < 0 || from >= to) throw new Error(`Stage ${current.stage} cannot reopen ${change.to}: it is not an earlier stage`);
		const between = order
			.slice(from + 1, to)
			.filter((stage) => stage !== "gate" && project.stages.find((s) => s.stage === stage)?.perFeature !== true)
			.map((stage): QueuedStage => ({ stage, force: true, note: `Re-run because ${change.from} reopened ${change.to} (${change.decisionId}); the earlier stage's changes may affect this one.` }));
		const back: QueuedStage = { ...current, force: true, note: `${change.to} was reopened at this stage's request (${change.decisionId}) and has passed again. Continue from the new ${change.to} result.` };
		return [{ stage: change.to, force: true, note: upstreamNote(change) }, ...between, back, ...queue];
	}

	function redirectNote(decision: GateDecision): string {
		const lines = [`The owner redirected the design at the gate (round ${decision.round}).`];
		if (decision.note !== undefined) lines.push(`Note: ${decision.note}`);
		for (const item of decision.items ?? []) if (item.action === "change") lines.push(`Change item ${item.id}: ${item.note ?? "(no note)"}`);
		return lines.join("\n");
	}


	const RunTask = defineTask<RunTaskInput, RunCheckpoint, RunTaskResult>({
		name: "eisler.run",
		version: 1,
		initial: (input) => ({ phase: "next", queue: input.queue, round: input.round }),
		phases: {
			next: async (task, runtime, context) => {
				const { queue, round } = task.state.checkpoint;
				const [head, ...rest] = queue;
				if (head === undefined) return end(runtime, context, { status: "completed" });
				const requirement = project.stages.find((s) => s.stage === head.stage);
				const advance = (next: QueuedStage[]) =>
					runtime.commit(async (tx) => {
						remember(await runDoc(tx, project), next, round);
						return { status: "running", checkpoint: { phase: "next", queue: next, round } };
					}, context);
				if (requirement === undefined) return advance(rest);
				if (requirement.perFeature === true) {
					const { batch, rest: after } = await featureBatch(queue);
					return runtime.commit(async (tx) => {
						const run = await runDoc(tx, project);
						for (const slot of batch) {
							const entry = stageEntry(run, requirement, makeStageKey(slot.stage, slot.item), slot.item);
							if (task.input.skipPassed && slot.force !== true && hasPassed(entry.status)) slot.done = true;
						}
						remember(run, batchPending(batch, after), round);
						return { status: "running", checkpoint: { phase: "features", queue: after, round, batch } };
					}, context);
				}
				const key = makeStageKey(head.stage, head.item);
				await runtime.commit(async (tx) => {
					const run = await runDoc(tx, project);
					const entry = stageEntry(run, requirement, key, head.item);
					if (task.input.skipPassed && head.force !== true && hasPassed(entry.status)) {
						remember(run, rest, round);
						return { status: "running", checkpoint: { phase: "next", queue: rest, round } };
					}
					// The stage in progress stays at the head until it is collected.
					remember(run, queue, round);
					run.currentStage = key;
					delete run.detail;
					if (head.stage === "gate") {
						run.status = "awaiting-gate";
						run.gate = { open: true, round };
						entry.status = "awaiting-human";
						entry.startedAt = project.iso();
						delete entry.endedAt;
						return { status: "sleeping", signals: [GateSignal.key(`gate-${round}`)], checkpoint: { phase: "decided", queue: rest, round } };
					}
					run.status = "running";
					const input: StageTaskInput = { stage: head.stage, round, ...(head.item === undefined ? {} : { item: head.item }), ...(head.note === undefined ? {} : { note: head.note }) };
					const child = await tx.createTask(StageTask, input, { ownership: { kind: "task", taskId: runtime.taskId } });
					return { status: "waiting", on: [child], policy: "allSettled", checkpoint: { phase: "collect", queue: rest, round, current: head, child } };
				}, context);
			},

			features: async (task, runtime, context) => {
				const { queue, round } = task.state.checkpoint;
				const batch = task.state.checkpoint.batch.map((slot) => ({ ...slot, after: [...slot.after] }));
				// Collect the features whose task ended.
				for (const slot of batch) {
					if (slot.task === undefined || slot.done === true) continue;
					const record = await runtime.getTask(slot.task as TaskId<FeatureTaskResult>, context);
					if (record?.state.status !== "terminal") continue;
					const outcome = record.state.outcome;
					const key = makeStageKey(slot.stage, slot.item);
					if (outcome.status === "completed" && (outcome.result.outcome === "passed" || outcome.result.outcome === "accepted")) {
						slot.done = true;
						continue;
					}
					// Stopped by the owner, or the feature's stage could not go on: the other features end too.
					for (const other of batch) if (other.task !== undefined && other !== slot && other.done !== true) await runtime.abortOwned(other.task as TaskId, context);
					if (outcome.status === "completed" && outcome.result.outcome === "stopped") return end(runtime, context, { status: "stopped", ...(outcome.result.detail === undefined ? {} : { detail: outcome.result.detail }) });
					const why = outcome.status === "completed" ? (outcome.result.detail ?? "") : outcome.status === "faulted" || outcome.status === "failed" ? `Stage ${key} ended ${outcome.status}: ${outcome.error.message}` : `Stage ${key} ended ${outcome.status}`;
					return end(runtime, context, { status: "failed", detail: why });
				}
				const done = new Set(batch.filter((slot) => slot.done === true).map((slot) => slot.item));
				if (done.size === batch.length) {
					return runtime.commit(async (tx) => {
						remember(await runDoc(tx, project), queue, round);
						return { status: "running", checkpoint: { phase: "next", queue, round } };
					}, context);
				}
				// Fill the free slots with ready features, in the order of spec/features.json; asked anew each time.
				const limit = project.maxParallelAgents();
				return runtime.commit(async (tx) => {
					let working = batch.filter((slot) => slot.task !== undefined && slot.done !== true).length;
					for (const slot of batch) {
						if (working >= limit) break;
						if (slot.task !== undefined || slot.done === true || !slot.after.every((dep) => done.has(dep))) continue;
						slot.task = await startSlot(tx, runtime, slot, round);
						working += 1;
					}
					const on = batch.filter((slot) => slot.task !== undefined && slot.done !== true).map((slot) => slot.task as TaskId);
					const run = await runDoc(tx, project);
					if (on.length === 0) {
						const blocked = batch.filter((slot) => slot.done !== true).map((slot) => `${slot.item} (after ${slot.after.join(", ")})`);
						run.status = "failed";
						run.detail = `No feature can start: their dependencies never pass: ${blocked.join("; ")}`;
						return { status: "terminal", outcome: { status: "completed", result: { status: "failed", detail: run.detail } } };
					}
					remember(run, batchPending(batch, queue), round);
					return { status: "waiting", on, policy: "any", checkpoint: { phase: "features", queue, round, batch } };
				}, context);
			},

			collect: async (task, runtime, context) => {
				const { queue, round, current, child } = task.state.checkpoint;
				const key = makeStageKey(current.stage, current.item);
				const [outcome] = await runtime.outcomes([child as TaskId<StageTaskResult>], context);
				if (outcome?.status !== "completed") {
					const why = outcome?.status === "faulted" || outcome?.status === "failed" ? `: ${outcome.error.message}` : "";
					return end(runtime, context, { status: "failed", detail: `Stage ${key} ended ${outcome?.status ?? "without an outcome"}${why}` });
				}
				const result = outcome.result;
				if (result.outcome === "passed") {
					if (current.stage === "release") await stampRelease();
					return runtime.commit(async (tx) => {
						remember(await runDoc(tx, project), queue, round);
						return { status: "running", checkpoint: { phase: "next", queue, round } };
					}, context);
				}
				if (result.outcome === "reopened" && result.upstream !== undefined) {
					const change = result.upstream;
					const next = reopenQueue(change, current, queue);
					project.emit({ type: "upstream", change });
					return runtime.commit(async (tx) => {
						const run = await runDoc(tx, project);
						run.status = "running";
						const plain = { ...change, items: change.items.map((item) => ({ ...item })), evidence: [...change.evidence] };
						run.upstream = [...(run.upstream ?? []).map((entry) => ({ ...entry, items: entry.items.map((item) => ({ ...item })), evidence: [...entry.evidence] })), plain].slice(-20);
						remember(run, next, round);
						return { status: "running", checkpoint: { phase: "next", queue: next, round } };
					}, context);
				}
				const raised = result.escalation ?? { reason: "agent-failure" as const, summary: `Stage ${key} did not pass`, open: [] };
				await runtime.commit(async (tx) => {
					const run = await runDoc(tx, project);
					const id = `E-${String(run.escalationCount + 1).padStart(4, "0")}`;
					run.escalationCount += 1;
					run.escalation = { id, stageKey: key, reason: raised.reason, summary: raised.summary, open: raised.open.map((path) => ({ path })), raisedAt: project.iso() };
					run.status = "awaiting-human";
					return { status: "sleeping", signals: [EscalationSignal.key(id)], checkpoint: { phase: "resolved", queue, round, current, escalationId: id } };
				}, context);
			},

			resolved: async (task, runtime, context) => {
				const { queue, round, current, escalationId } = task.state.checkpoint;
				const key = makeStageKey(current.stage, current.item);
				const state = await runtime.readSignal(EscalationSignal, escalationId, context);
				if (state?.kind !== "value") throw new Error(`Run task woke without the resolution of escalation ${escalationId}`);
				const resolution = state.value;
				if (resolution.action === "stop") {
					await runtime.commit(async (tx) => {
						delete (await runDoc(tx, project)).escalation;
						return undefined;
					}, context);
					return end(runtime, context, { status: "stopped", detail: `Stopped by the owner at escalation ${escalationId}` });
				}
				const retry = resolution.action === "retry";
				await humanDecision(
					`escalation:${runtime.taskId}:${escalationId}`,
					key,
					`Escalation ${escalationId}: ${retry ? "retry" : "accepted as is"}`,
					retry ? `Retry stage ${key}.` : `Stage ${key} is accepted as it is; the run continues.`,
					resolution.note ?? "No note given.",
				);
				if (!retry && current.stage === "release") await stampRelease();
				await runtime.commit(async (tx) => {
					const run = await runDoc(tx, project);
					const again: QueuedStage = { ...current, force: true, note: retryNote(run.escalation, resolution.note, findStage(run, key)?.reviewDespiteChecks !== undefined) };
					delete run.escalation;
					run.status = "running";
					const stage = findStage(run, key);
					if (!retry && stage !== undefined) stage.status = "accepted";
					const next = retry ? [again, ...queue] : queue;
					remember(run, next, round);
					return { status: "running", checkpoint: { phase: "next", queue: next, round } };
				}, context);
			},

			decided: async (task, runtime, context) => {
				const { queue, round } = task.state.checkpoint;
				const state = await runtime.readSignal(GateSignal, `gate-${round}`, context);
				if (state?.kind !== "value") throw new Error(`Run task woke without the gate decision of round ${round}`);
				const decidedAt = await runtime.memo(`decidedAt-${round}`, project.iso(), context);
				const decision: GateDecision = { ...state.value, round, decidedAt: state.value.decidedAt ?? decidedAt };
				await writeJson(`${project.project.gate}/decision.json`, decision);
				const approve = decision.action === "approve";
				if (!approve) {
					await humanDecision(`gate:${runtime.taskId}:${round}`, "gate", `Gate round ${round}: redirected`, redirectNote(decision), "Owner decision at the gate.", decision.decidedBy);
				}
				await project.commitRepository(`gate: ${approve ? "approved" : "redirected"} round ${round}`, { role: "human", ...(decision.decidedBy === undefined ? {} : { name: decision.decidedBy }) });
				if (approve) {
					try {
						await project.versions.tag(`gate-approved-${round}`);
					} catch (error) {
						project.report("gate-tag", `Tag gate-approved-${round} was not set: ${(error as Error).message}`);
					}
				}
				let next: QueuedStage[] = queue;
				if (!approve) {
					const note = redirectNote(decision);
					const features = await redirectedFeatures(decision);
					const concept: QueuedStage[] = features === "all" ? [{ stage: "concept", force: true, note }] : features.map((item) => ({ stage: "concept" as StageId, item, force: true, note }));
					next = [...concept, { stage: "concept-integration", force: true, note }, { stage: "gate", force: true }, ...queue];
				}
				await runtime.commit(async (tx) => {
					const run = await runDoc(tx, project);
					run.gate = { open: false, round };
					run.status = "running";
					const gate = findStage(run, "gate");
					if (gate !== undefined) {
						gate.status = approve ? "passed" : "pending";
						gate.endedAt = project.iso();
					}
					const nextRound = approve ? round : round + 1;
					remember(run, next, nextRound);
					return { status: "running", checkpoint: { phase: "next", queue: next, round: nextRound } };
				}, context);
			},
		},
		abort: async (_task, runtime, context) => {
			await runtime.commit(async (tx) => {
				const run = await runDoc(tx, project);
				if (run.status !== "completed" && run.status !== "failed") run.status = "stopped";
				if (run.gate?.open === true) run.gate.open = false;
				delete run.escalation;
				delete run.escalationQueue;
				return { status: "terminal", outcome: { status: "aborted" } };
			}, context);
		},
	});

	return RunTask;
}
