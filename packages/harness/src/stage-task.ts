import type { Context } from "@earendil-works/chord/context";
import { SubmissionSettled, UsageDoc, configure, defineTask } from "@earendil-works/pi-durable";
import type { ConversationId, TaskRuntime } from "@earendil-works/pi-durable";
import { stageKey as makeStageKey } from "@eisler/contracts";
import type { AgentRole, CriticKind, Escalation, FindingSeverity, StageId, StageMetrics, StageStatus, UpstreamChange } from "@eisler/contracts";
import { appendJsonl, buildManifest, readJsonl, writeJson } from "@eisler/store";
import { stageBrief, stageBriefVariables } from "@eisler/knowledge";
import { stageBriefMessage } from "./briefs.js";
import { EislerAgentDoc } from "./docs.js";
import type { EislerAgentState } from "./docs.js";
import { listFeedback, previousBlockingFindings, readGateDecision, readText, updateFeedback } from "./project-files.js";
import { agentDoc, findStage, runDoc, stageEntry } from "./runtime.js";
import type { ProjectContext } from "./runtime.js";
import { hasPassed, owningStage, stageDirName } from "./stages.js";

export interface StageTaskInput {
	stage: StageId;
	item?: string;
	/** Owner guidance for a retry or a redirect. */
	note?: string;
	round: number;
}

export interface StageTaskResult {
	/** `reopened`: the generator asked for an upstream change; `upstream` says which stage must change and how. */
	outcome: "passed" | "escalated" | "reopened";
	conversationId: number;
	iteration: number;
	escalation?: { reason: Escalation["reason"]; summary: string; open: string[] };
	upstream?: UpstreamChange;
}

type StageCheckpoint =
	| { phase: "start" }
	| { phase: "submit"; conversationId: number }
	/** `n` counts the continues submitted after unanswered runs. */
	| { phase: "settled"; conversationId: number; n: number };

type StageRuntime = TaskRuntime<StageTaskInput, StageCheckpoint, StageTaskResult, object>;

export function createStageTask(project: ProjectContext) {
	async function buildBrief(input: StageTaskInput, agent: Readonly<EislerAgentState>): Promise<{ text: string; feedbackIds: string[] }> {
		const requirement = project.requirement(input.stage);
		const key = makeStageKey(input.stage, input.item);
		const available: Record<string, string> = {
			slug: project.project.slug,
			stageKey: key,
			// The stage's directory under checks/ and reviews/: where its progress note and review package live.
			stageDir: stageDirName(key),
			...(input.item === undefined ? {} : { item: input.item }),
		};
		const vars: Record<string, string> = {};
		for (const name of stageBriefVariables(input.stage)) {
			const value = available[name];
			if (value === undefined) throw new Error(`Stage brief of "${input.stage}" needs variable "${name}", which the harness does not supply`);
			vars[name] = value;
		}
		const feedback = (await listFeedback(project.project)).filter((item) => item.status === "open");
		const gateDecision = await readGateDecision(project.project);
		const specSummary = input.stage === "intake" ? undefined : await readText(`${project.project.spec}/spec.md`);
		// A later attempt of a stage inherits the blocking findings of its last reviewed round.
		const openFindings = agent.iteration > 1 ? await previousBlockingFindings(project.project, key, agent.iteration) : [];
		const text = stageBriefMessage({
			brief: stageBrief(input.stage, vars),
			slug: project.project.slug,
			requirement,
			stageKey: key,
			...(input.item === undefined ? {} : { item: input.item }),
			iteration: agent.iteration,
			...(specSummary === undefined ? {} : { specSummary }),
			...(gateDecision === undefined ? {} : { gateDecision }),
			feedback,
			...(input.note === undefined ? {} : { retryNote: input.note }),
			openFindings,
		});
		return { text, feedbackIds: feedback.map((item) => item.id) };
	}

	/** Usage of the stage's conversations, per role and model. */
	async function collectUsage(runtime: StageRuntime, conversationId: number, agent: Readonly<EislerAgentState>, context: Context): Promise<StageMetrics["usage"]> {
		const usage: { role: AgentRole; model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number }[] = [];
		const conversations = [{ role: "generator" as AgentRole, conversationId }, ...agent.conversations];
		for (const conversation of conversations) {
			const doc = await runtime.snapshot(UsageDoc, conversation.conversationId as ConversationId, context);
			for (const [model, totals] of Object.entries(doc?.models ?? {})) {
				let entry = usage.find((u) => u.role === conversation.role && u.model === model);
				if (entry === undefined) {
					entry = { role: conversation.role, model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
					usage.push(entry);
				}
				entry.inputTokens += totals.input ?? 0;
				entry.outputTokens += totals.output ?? 0;
				entry.cacheReadTokens += totals.cacheRead ?? 0;
				entry.cacheWriteTokens += totals.cacheWrite ?? 0;
				entry.costUsd += totals.cost?.total ?? 0;
			}
		}
		return usage;
	}

	async function toolCounts(runtime: StageRuntime, agent: Readonly<EislerAgentState>, context: Context): Promise<{ calls: number; errors: number }> {
		let calls = agent.toolCalls;
		let errors = agent.toolErrors;
		for (const conversation of agent.conversations) {
			const doc = await runtime.snapshot(EislerAgentDoc, conversation.conversationId as ConversationId, context);
			calls += doc?.toolCalls ?? 0;
			errors += doc?.toolErrors ?? 0;
		}
		return { calls, errors };
	}

	/** Builds the metrics of one attempt and appends its line to `metrics/stages.jsonl` unless it is already there. */
	async function recordMetrics(runtime: StageRuntime, conversationId: number, outcome: StageMetrics["outcome"], context: Context): Promise<{ metrics: StageMetrics; agent: Readonly<EislerAgentState> }> {
		const agent = await runtime.snapshot(EislerAgentDoc, conversationId as ConversationId, context);
		if (agent === undefined) throw new Error(`Generator conversation ${conversationId} has no eisler.agent document`);
		const startedAt = agent.startedAt ?? project.iso();
		const endedAt = await runtime.memo("endedAt", project.iso(), context);
		const usage = await collectUsage(runtime, conversationId, agent, context);
		const tools = await toolCounts(runtime, agent, context);
		const metrics: StageMetrics = {
			stageKey: agent.stageKey,
			// Rounds of this attempt, like every other counter of the line; the stage's numbering continues in RunState.
			iterations: agent.iteration - agent.firstIteration + 1,
			checkRuns: agent.checkRuns,
			checkFailures: { ...agent.checkFailures },
			findings: agent.findings as { [C in CriticKind]?: { [S in FindingSeverity]?: number } },
			toolCalls: tools.calls,
			toolErrors: tools.errors,
			usage,
			costUsd: usage.reduce((sum, u) => sum + u.costUsd, 0),
			wallMs: Date.parse(endedAt) - Date.parse(startedAt),
			feedbackItems: agent.delivered.length,
			...(agent.progress === undefined ? {} : { progress: [...agent.progress.history] }),
			stallActions: agent.stallActions ?? 0,
			compactions: agent.compactions ?? 0,
			outcome,
			startedAt,
			endedAt,
		};
		const lines = await readJsonl<StageMetrics>(project.project.metrics);
		if (!lines.some((line) => line.stageKey === metrics.stageKey && line.startedAt === metrics.startedAt)) {
			await appendJsonl(project.project.metrics, metrics);
			project.emit({ type: "metrics", metrics });
		}
		return { metrics, agent };
	}

	/** Writes the stage's metrics line (once), the artifact manifest and the stage commit. */
	async function recordStage(runtime: StageRuntime, conversationId: number, outcome: StageStatus, context: Context): Promise<StageMetrics> {
		const { metrics, agent } = await recordMetrics(runtime, conversationId, outcome, context);
		const manifest = await buildManifest(project.project, {
			library: project.library,
			stageOf: (path) => {
				const owner = owningStage(project.stages, project.project.slug, path);
				return owner === undefined ? undefined : owner === agent.stage ? agent.stageKey : owner;
			},
		});
		await writeJson(project.project.manifest, manifest);
		// A per-feature stage commits its own paths only; the manifest (whole project) waits for the next full commit.
		await project.commitStage(agent.stageKey, `stage(${agent.stageKey}): ${outcome}`, { role: "generator", model: agent.model, conversationId });
		return metrics;
	}

	async function finish(runtime: StageRuntime, conversationId: number, forced: StageTaskResult["escalation"] | undefined, context: Context): Promise<void> {
		if (forced !== undefined) {
			await runtime.commit(async (tx) => {
				const doc = await agentDoc(tx, conversationId);
				doc.status = "escalated";
				doc.escalation = forced;
				return undefined;
			}, context);
		}
		const agent = await runtime.snapshot(EislerAgentDoc, conversationId as ConversationId, context);
		const outcome: StageTaskResult["outcome"] = agent?.status === "passed" ? "passed" : agent?.status === "reopened" && agent.upstream !== undefined ? "reopened" : "escalated";
		const escalation = agent?.escalation ?? { reason: "agent-failure" as const, summary: `Stage ended in state "${agent?.status}" without a verdict`, open: [] };
		const metrics = await recordStage(runtime, conversationId, outcome === "reopened" ? "pending" : outcome, context);
		await runtime.commit(async (tx) => {
			const run = await runDoc(tx, project);
			run.costUsd += metrics.costUsd;
			const stage = findStage(run, metrics.stageKey);
			if (stage !== undefined) {
				stage.status = outcome === "reopened" ? "pending" : outcome;
				stage.endedAt = metrics.endedAt ?? project.iso();
				for (const conversation of stage.conversations) conversation.active = false;
			}
			const result: StageTaskResult = {
				outcome,
				conversationId,
				iteration: agent?.iteration ?? 0,
				...(outcome === "escalated" ? { escalation: { ...escalation, open: [...escalation.open] } } : {}),
				...(outcome === "reopened" && agent?.upstream !== undefined ? { upstream: { ...agent.upstream, items: agent.upstream.items.map((item) => ({ ...item })), evidence: [...agent.upstream.evidence] } } : {}),
			};
			return { status: "terminal", outcome: { status: "completed", result } };
		}, context);
	}

	const StageTask = defineTask<StageTaskInput, StageCheckpoint, StageTaskResult>({
		name: "eisler.stage",
		version: 1,
		initial: () => ({ phase: "start" }),
		phases: {
			start: async (task, runtime, context) => {
				const { stage, item, round } = task.input;
				const requirement = project.requirement(stage);
				const key = makeStageKey(stage, item);
				await runtime.commit(async (tx) => {
					const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: runtime.taskId } });
					await configure(tx, conversation.id, project.agentChange("generator", stage));
					const run = await runDoc(tx, project);
					const entry = stageEntry(run, requirement, key, item);
					const iteration = entry.iteration + 1;
					const startedAt = project.iso();
					Object.assign(entry, { status: "generating", iteration, checks: [], reviews: [], startedAt });
					delete entry.progress;
					delete entry.endedAt;
					for (const conversationEntry of entry.conversations) conversationEntry.active = false;
					entry.conversations.push({ role: "generator", conversationId: conversation.id, active: true });
					run.currentStage = key;
					// While another feature's escalation is open the run keeps waiting for the owner; this stage works on.
					if (run.escalation === undefined) run.status = "running";
					const doc = await agentDoc(tx, conversation.id);
					Object.assign(doc, { role: "generator", model: project.modelOf("generator"), stage, stageKey: key, round, iteration, firstIteration: iteration, status: "generating", startedAt });
					if (item !== undefined) doc.item = item;
					return { status: "running", checkpoint: { phase: "submit", conversationId: conversation.id } };
				}, context);
			},

			submit: async (task, runtime, context) => {
				const { conversationId } = task.state.checkpoint;
				const agent = await runtime.snapshot(EislerAgentDoc, conversationId as ConversationId, context);
				const conversation = await runtime.conversation(conversationId as ConversationId, context);
				if (agent === undefined || conversation === undefined) throw new Error(`Generator conversation ${conversationId} does not exist`);
				const brief = await buildBrief(task.input, agent);
				const delivered: string[] = [];
				for (const id of brief.feedbackIds) {
					const item = await updateFeedback(project.project, id, (f) => (f.status === "open" ? { ...f, status: "delivered", deliveredTo: agent.stageKey } : f));
					if (item === undefined) continue;
					delivered.push(id);
					project.emit({ type: "feedback", feedback: item });
				}
				await conversation.submit(
					{ type: "input", content: brief.text, requestId: `stage:${runtime.taskId}`, notify: { taskId: runtime.taskId, key: "settled-0" } },
					context,
				);
				await runtime.commit(async (tx) => {
					const doc = await agentDoc(tx, conversationId);
					for (const id of delivered) if (!doc.delivered.includes(id)) doc.delivered.push(id);
					return { status: "sleeping", signals: [SubmissionSettled.key("settled-0")], checkpoint: { phase: "settled", conversationId, n: 0 } };
				}, context);
			},

			settled: async (task, runtime, context) => {
				const { conversationId, n } = task.state.checkpoint;
				const state = await runtime.readSignal(SubmissionSettled, `settled-${n}`, context);
				if (state?.kind !== "value") throw new Error(`Stage task woke without the settled-${n} signal`);
				const settled = state.value;
				const agent = await runtime.snapshot(EislerAgentDoc, conversationId as ConversationId, context);
				if (settled.status === "done" || agent?.status === "escalated" || agent?.status === "passed") {
					return finish(runtime, conversationId, undefined, context);
				}
				if (n >= project.limits.generatorContinues) {
					const detail = settled.detail === undefined ? "" : `: ${typeof settled.detail === "string" ? settled.detail : JSON.stringify(settled.detail)}`;
					const summary = `The generator's run ended without an answer ${n + 1} time(s) (${settled.reason}${detail})`;
					return finish(runtime, conversationId, { reason: "agent-failure", summary, open: [] }, context);
				}
				const conversation = await runtime.conversation(conversationId as ConversationId, context);
				if (conversation === undefined) throw new Error(`Generator conversation ${conversationId} does not exist`);
				const key = `settled-${n + 1}`;
				await conversation.submit({ type: "continue", requestId: `stage:${runtime.taskId}:continue-${n + 1}`, notify: { taskId: runtime.taskId, key } }, context);
				await runtime.commit(() => ({ status: "sleeping", signals: [SubmissionSettled.key(key)], checkpoint: { phase: "settled", conversationId, n: n + 1 } }), context);
			},
		},
		abort: async (task, runtime, context) => {
			const key = makeStageKey(task.input.stage, task.input.item);
			// A stopped attempt still spent tokens: record it (outcome `stopped`) so metrics and the run's cost stay whole.
			const checkpoint = task.state.checkpoint;
			let costUsd = 0;
			if (checkpoint.phase !== "start") {
				try {
					costUsd = (await recordMetrics(runtime, checkpoint.conversationId, "stopped", context)).metrics.costUsd;
				} catch (error) {
					project.report("metrics-write", `Metrics of the stopped attempt of ${key} were not recorded: ${(error as Error).message}`);
				}
			}
			await runtime.commit(async (tx) => {
				const run = await runDoc(tx, project);
				run.costUsd += costUsd;
				const stage = findStage(run, key);
				if (stage !== undefined && !hasPassed(stage.status) && stage.status !== "escalated") {
					stage.status = "pending";
					for (const conversation of stage.conversations) conversation.active = false;
				}
				return { status: "terminal", outcome: { status: "aborted" } };
			}, context);
		},
	});

	return StageTask;
}
