import { extname } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { SubmissionSettled, UsageDoc, configure, defineTask } from "@earendil-works/pi-durable";
import type { AfterToolsDecision, ConversationId, TaskRuntime, YieldDecision } from "@earendil-works/pi-durable";
import { isBlocking } from "@eisler/contracts";
import type { AgentRole, CheckResult, CriticKind, Escalation, Feedback, Review, StageId, StageRequirement } from "@eisler/contracts";
import { readJson } from "@eisler/store";
import { blindBrief, continueMessage, designReviewBrief } from "./briefs.js";
import type { CriticBrief, PriorFinding } from "./briefs.js";
import { runStageChecks, stageCheckIds } from "./checks.js";
import { EislerAgentDoc } from "./docs.js";
import type { EislerAgentState } from "./docs.js";
import {
	checksRel,
	copyIfPresent,
	ownBlockingFindings,
	readDecisions,
	readGateDecision,
	readResponses,
	readReview,
	responseTo,
	reviewsDir,
	reviewsRel,
	updateFeedback,
	writeCheckResult,
} from "./project-files.js";
import type { RaisedFinding } from "./project-files.js";
import { agentDoc, findStage, runDoc } from "./runtime.js";
import type { ProjectContext } from "./runtime.js";
import { iterationName } from "./stages.js";

type GateCheckpoint =
	| { phase: "checks" }
	/** Creates the critic's conversation. */
	| { phase: "critic"; critic: CriticKind }
	/** Submits the brief (attempt 1) or the reminder to call `submit_review`. */
	| { phase: "critic-submit"; critic: CriticKind; attempt: number; conversationId: number; brief: string }
	| { phase: "critic-done"; critic: CriticKind; attempt: number; conversationId: number; brief: string }
	| { phase: "decide" };

type GateRuntime = TaskRuntime<null, GateCheckpoint, YieldDecision | null, object>;

function usageCost(usage: Readonly<{ models: Record<string, { cost?: { total?: number } }> }> | undefined): number {
	let total = 0;
	for (const entry of Object.values(usage?.models ?? {})) total += entry.cost?.total ?? 0;
	return total;
}

/** Cost so far of a stage: its generator conversation plus the critic conversations already finished. */
export async function stageCostUsd(reader: Pick<GateRuntime, "snapshot">, conversationId: number, context: Context): Promise<number> {
	const agent = await reader.snapshot(EislerAgentDoc, conversationId as ConversationId, context);
	const usage = await reader.snapshot(UsageDoc, conversationId as ConversationId, context);
	return usageCost(usage) + (agent?.otherCostUsd ?? 0);
}

function criticRole(requirement: StageRequirement, critic: CriticKind): AgentRole {
	return critic === "blind" ? (requirement.blindRole ?? "blind-critic") : "design-review-critic";
}

async function loadAgent(runtime: GateRuntime, context: Context): Promise<Readonly<EislerAgentState>> {
	const agent = await runtime.snapshot(EislerAgentDoc, runtime.conversationId, context);
	if (agent === undefined || agent.role !== "generator" || agent.stage === "") {
		throw new Error(`Review gate ran in conversation ${runtime.conversationId}, which is not a stage generator`);
	}
	return agent;
}

/** The stored check results of one iteration of a stage, in the stage's check order. */
async function storedChecks(project: ProjectContext, requirement: StageRequirement, stageKey: string, iteration: number): Promise<CheckResult[]> {
	const checks: CheckResult[] = [];
	for (const entry of stageCheckIds(requirement)) {
		const stored = await readJson<CheckResult>(`${project.project.root}/${checksRel(stageKey, iteration, `${entry}.json`)}`).catch(() => undefined);
		if (stored !== undefined) checks.push(stored);
	}
	return checks;
}

/**
 * Builds a critic's brief from disk: requirement, gate decision, the critic's own earlier findings and, when the
 * owner's override sent a round with failing checks to the critics, those checks.
 */
export async function buildCriticBrief(project: ProjectContext, agent: Readonly<EislerAgentState>, critic: CriticKind): Promise<CriticBrief> {
	const requirement = project.requirement(agent.stage as StageId);
	const responses = (await readResponses(`${reviewsDir(project.project, agent.stageKey)}/${iterationName(agent.iteration)}/responses.json`)) ?? [];
	const decisions = await readDecisions(project.project);
	const history: PriorFinding[] = (await ownBlockingFindings(project.project, agent.stageKey, critic, agent.iteration)).map((raised) => {
		const response = responseTo(responses, raised);
		const decision = response?.action === "deviation" ? decisions.find((d) => d.id === response.decisionId) : undefined;
		return { iteration: raised.iteration, finding: raised.finding, ...(response ? { response } : {}), ...(decision ? { decision } : {}) };
	});
	const gateDecision = await readGateDecision(project.project);
	const input = {
		slug: project.project.slug,
		requirement,
		stageKey: agent.stageKey,
		...(agent.item === undefined ? {} : { item: agent.item }),
		iteration: agent.iteration,
		...(gateDecision?.action === "approve" ? { gateDecision } : {}),
		history,
		failingChecks: (await storedChecks(project, requirement, agent.stageKey, agent.iteration)).filter((check) => check.status !== "pass"),
	};
	return critic === "blind" ? blindBrief(input) : designReviewBrief(input);
}

type RoundEnd =
	| { kind: "pass" }
	| { kind: "continue"; checks: readonly CheckResult[]; findings: readonly RaisedFinding[]; note?: string; reviewedDespiteChecks?: boolean }
	| { kind: "escalate"; reason: Escalation["reason"]; summary: string; open: readonly string[] };

/** Creates the review-gate and budget-guard tasks of one project. */
export function createGateTasks(project: ProjectContext) {
	/** Ends the gate round: lets the answer stand (pass, escalate) or sends the generator back with a message. */
	async function endRound(runtime: GateRuntime, context: Context, end: RoundEnd, record?: { results: readonly CheckResult[] }): Promise<void> {
		const agent = await loadAgent(runtime, context);
		const requirement = project.requirement(agent.stage as StageId);
		let decision: YieldDecision | null = null;
		let delivered: Feedback[] = [];
		if (end.kind === "continue") {
			for (const id of agent.held) {
				const item = await updateFeedback(project.project, id, (f) => (f.status === "open" ? { ...f, status: "delivered", deliveredTo: agent.stageKey } : f));
				if (item !== undefined) {
					delivered.push(item);
					project.emit({ type: "feedback", feedback: item });
				}
			}
			delivered = delivered.filter((item) => item.status === "delivered");
			decision = {
				continue: continueMessage({
					slug: project.project.slug,
					requirement,
					stageKey: agent.stageKey,
					...(agent.item === undefined ? {} : { item: agent.item }),
					iteration: agent.iteration + 1,
					maxIterations: agent.maxIterations,
					checks: end.checks,
					findings: end.findings,
					feedback: delivered,
					...(end.note === undefined ? {} : { note: end.note }),
					...(end.reviewedDespiteChecks === true ? { reviewedDespiteChecks: true } : {}),
				}),
			};
		}
		const flushed = new Set(agent.held);
		await runtime.commit(async (tx) => {
			const doc = await agentDoc(tx, runtime.conversationId);
			const run = await runDoc(tx, project);
			const stage = findStage(run, doc.stageKey);
			for (const result of record?.results ?? []) {
				doc.checkRuns += 1;
				if (result.status !== "pass") doc.checkFailures[result.checkId] = (doc.checkFailures[result.checkId] ?? 0) + 1;
				if (result.status === "error") doc.checkErrorStreak[result.checkId] = (doc.checkErrorStreak[result.checkId] ?? 0) + 1;
				else delete doc.checkErrorStreak[result.checkId];
			}
			if (end.kind === "continue") {
				doc.iteration += 1;
				doc.status = "generating";
				doc.delivered.push(...doc.held.filter((id) => flushed.has(id)));
				doc.held = doc.held.filter((id) => !flushed.has(id));
			} else if (end.kind === "pass") {
				doc.status = "passed";
			} else {
				doc.status = "escalated";
				doc.escalation = { reason: end.reason, summary: end.summary, open: [...end.open] };
			}
			if (stage !== undefined) {
				stage.iteration = doc.iteration;
				stage.status = end.kind === "continue" ? "generating" : end.kind === "pass" ? "passed" : "escalated";
				if (end.kind === "continue") stage.reviews = [];
			}
			return { status: "terminal", outcome: { status: "completed", result: decision } };
		}, context);
	}

	/** Chooses between sending the generator back and escalating at the iteration cap. */
	function sendBackOrEscalate(agent: Readonly<EislerAgentState>, back: Extract<RoundEnd, { kind: "continue" }>, open: readonly string[], what: string): RoundEnd {
		if (agent.iteration + 1 <= agent.maxIterations) return back;
		const rounds = agent.maxIterations - agent.firstIteration + 1;
		const summary = `Stage ${agent.stageKey} did not converge in ${rounds} iteration(s) (stopped at iteration ${agent.iteration}): ${what}`;
		return { kind: "escalate", reason: "iteration-limit", summary, open };
	}

	const ReviewGateTask = defineTask<null, GateCheckpoint, YieldDecision | null>({
		name: "eisler.review-gate",
		version: 1,
		initial: () => ({ phase: "checks" }),
		phases: {
			checks: async (_task, runtime, context) => {
				await runtime.commit(async (tx) => {
					const doc = await agentDoc(tx, runtime.conversationId);
					if (doc.role !== "generator") return undefined;
					doc.status = "checking";
					const stage = findStage(await runDoc(tx, project), doc.stageKey);
					if (stage !== undefined) stage.status = "checking";
					return undefined;
				}, context);
				const agent = await loadAgent(runtime, context);
				const requirement = project.requirement(agent.stage as StageId);
				const { results: raw } = await runStageChecks(project.checks, requirement, {
					project: project.project,
					library: project.library,
					stageKey: agent.stageKey,
					iteration: agent.iteration,
					signal: runtime.signal,
				});
				const results = raw.map((result) => ({ ...result, stageKey: agent.stageKey, iteration: agent.iteration }));
				for (const result of results) {
					// The raw tool report is frozen beside the result under its own name: a KiCad check's report is
					// `<checkId>.json` too, and copying it under that name would overwrite the result.
					let stored = result;
					if (result.rawReport !== undefined) {
						const frozen = checksRel(agent.stageKey, agent.iteration, `${result.checkId}.raw${extname(result.rawReport)}`);
						if (await copyIfPresent(`${project.project.root}/${result.rawReport}`, `${project.project.root}/${frozen}`)) stored = { ...result, rawReport: frozen };
					}
					await writeCheckResult(project.project, stored);
				}
				// The owner's override is read once the checks have run, so a change made while they ran applies.
				let override = false;
				await runtime.commit(async (tx) => {
					const stage = findStage(await runDoc(tx, project), agent.stageKey);
					if (stage !== undefined) stage.checks = results.map((r) => ({ checkId: r.checkId, status: r.status, summary: r.summary }));
					override = stage?.reviewDespiteChecks !== undefined;
					return undefined;
				}, context);

				const failing = results.filter((result) => result.status !== "pass");
				const failingPaths = failing.map((result) => checksRel(agent.stageKey, agent.iteration, `${result.checkId}.json`));
				const repeatedError = failing.find((result) => result.status === "error" && (agent.checkErrorStreak[result.checkId] ?? 0) >= 1);
				if (repeatedError !== undefined) {
					const summary = `Check ${repeatedError.checkId} could not run twice in a row: ${repeatedError.summary}`;
					return endRound(runtime, context, { kind: "escalate", reason: "check-error", summary, open: failingPaths }, { results });
				}
				// A check that could not run (`error`) is never reviewed past: there is no result to review against.
				const reviewAnyway = override && failing.length > 0 && failing.every((result) => result.status === "fail");
				if (failing.length > 0 && !reviewAnyway) {
					const what = `failing checks ${failing.map((r) => r.checkId).join(", ")}`;
					return endRound(runtime, context, sendBackOrEscalate(agent, { kind: "continue", checks: results, findings: [] }, failingPaths, what), { results });
				}

				const reviewDir = `${reviewsDir(project.project, agent.stageKey)}/${iterationName(agent.iteration)}`;
				await copyIfPresent(`${reviewsDir(project.project, agent.stageKey)}/package.md`, `${reviewDir}/package.md`);
				await copyIfPresent(`${reviewsDir(project.project, agent.stageKey)}/responses.json`, `${reviewDir}/responses.json`);
				const label = failing.length === 0 ? "checks pass" : `checks fail (${failing.map((r) => r.checkId).join(", ")}), reviewed by owner override`;
				await project.commitStage(agent.stageKey, `stage(${agent.stageKey}) i${agent.iteration}: ${label}`, { role: "generator", model: agent.model, conversationId: runtime.conversationId });

				const first = requirement.critics[0];
				await runtime.commit(async (tx) => {
					const doc = await agentDoc(tx, runtime.conversationId);
					for (const result of results) {
						doc.checkRuns += 1;
						if (result.status !== "pass") doc.checkFailures[result.checkId] = (doc.checkFailures[result.checkId] ?? 0) + 1;
						delete doc.checkErrorStreak[result.checkId];
					}
					if (first === undefined) return { status: "running", checkpoint: { phase: "decide" } };
					doc.status = "reviewing";
					const stage = findStage(await runDoc(tx, project), doc.stageKey);
					if (stage !== undefined) {
						stage.status = "reviewing";
						stage.reviews = requirement.critics.map((critic) => ({ critic, verdict: "pending", blocking: 0, total: 0 }));
					}
					return { status: "running", checkpoint: { phase: "critic", critic: first } };
				}, context);
			},

			critic: async (task, runtime, context) => {
				const { critic } = task.state.checkpoint;
				const agent = await loadAgent(runtime, context);
				const requirement = project.requirement(agent.stage as StageId);
				const role = criticRole(requirement, critic);
				const brief = await buildCriticBrief(project, agent, critic);
				await runtime.commit(async (tx) => {
					const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: runtime.taskId } });
					await configure(tx, conversation.id, project.agentChange(role, requirement.stage));
					const doc = await agentDoc(tx, conversation.id);
					Object.assign(doc, {
						role,
						model: project.modelOf(role),
						stage: agent.stage,
						stageKey: agent.stageKey,
						round: agent.round,
						iteration: agent.iteration,
						firstIteration: agent.firstIteration,
						maxIterations: agent.maxIterations,
						status: "reviewing",
						critic,
						inputs: [...brief.inputs],
						generator: runtime.conversationId,
					});
					if (agent.item !== undefined) doc.item = agent.item;
					(await agentDoc(tx, runtime.conversationId)).conversations.push({ role, conversationId: conversation.id });
					findStage(await runDoc(tx, project), agent.stageKey)?.conversations.push({ role, conversationId: conversation.id, active: true });
					return { status: "running", checkpoint: { phase: "critic-submit", critic, attempt: 1, conversationId: conversation.id, brief: brief.text } };
				}, context);
			},

			"critic-submit": async (task, runtime, context) => {
				const { critic, attempt, conversationId, brief } = task.state.checkpoint;
				const conversation = await runtime.conversation(conversationId as ConversationId, context);
				if (conversation === undefined) throw new Error(`Critic conversation ${conversationId} does not exist`);
				const key = `${critic}-${attempt}`;
				const content = attempt === 1 ? brief : "Your review was not recorded. You must call `submit_review` with your verdict, summary and findings to finish.";
				await conversation.submit({ type: "input", content, requestId: `review:${runtime.taskId}:${key}`, notify: { taskId: runtime.taskId, key } }, context);
				await runtime.commit(
					() => ({ status: "sleeping", signals: [SubmissionSettled.key(key)], checkpoint: { phase: "critic-done", critic, attempt, conversationId, brief } }),
					context,
				);
			},

			"critic-done": async (task, runtime, context) => {
				const { critic, attempt, conversationId, brief } = task.state.checkpoint;
				const agent = await loadAgent(runtime, context);
				const requirement = project.requirement(agent.stage as StageId);
				const review = await readReview(project.project, agent.stageKey, agent.iteration, critic);
				if (review === undefined && attempt < project.limits.criticAttempts) {
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "critic-submit", critic, attempt: attempt + 1, conversationId, brief } }), context);
					return;
				}
				const criticCost = usageCost(await runtime.snapshot(UsageDoc, conversationId as ConversationId, context));
				if (review === undefined) {
					const settled = await runtime.readSignal(SubmissionSettled, `${critic}-${attempt}`, context);
					const why = settled?.kind === "value" && settled.value.status === "unanswered" ? ` (last run: ${settled.value.reason})` : "";
					await runtime.commit(async (tx) => {
						(await agentDoc(tx, runtime.conversationId)).otherCostUsd += criticCost;
						return undefined;
					}, context);
					const summary = `The ${critic} critic produced no review after ${attempt} attempt(s)${why}`;
					return endRound(runtime, context, { kind: "escalate", reason: "agent-failure", summary, open: [] });
				}
				const next = requirement.critics[requirement.critics.indexOf(critic) + 1];
				await runtime.commit(async (tx) => {
					const doc = await agentDoc(tx, runtime.conversationId);
					doc.otherCostUsd += criticCost;
					// Build the counts as a plain object: a value assigned into a draft is not itself a draft.
					const counts: Record<string, number> = { ...(doc.findings[critic] ?? {}) };
					for (const finding of review.findings) counts[finding.severity] = (counts[finding.severity] ?? 0) + 1;
					doc.findings[critic] = counts;
					const stage = findStage(await runDoc(tx, project), agent.stageKey);
					const entry = stage?.reviews.find((r) => r.critic === critic);
					if (entry !== undefined) Object.assign(entry, { verdict: review.verdict, blocking: review.findings.filter(isBlocking).length, total: review.findings.length });
					const listed = stage?.conversations.find((c) => c.conversationId === conversationId);
					if (listed !== undefined) listed.active = false;
					return { status: "running", checkpoint: next === undefined ? { phase: "decide" } : { phase: "critic", critic: next } };
				}, context);
			},

			decide: async (_task, runtime, context) => {
				const agent = await loadAgent(runtime, context);
				const requirement = project.requirement(agent.stage as StageId);
				const findings: RaisedFinding[] = [];
				const open: string[] = [];
				for (const critic of requirement.critics) {
					const review: Review | undefined = await readReview(project.project, agent.stageKey, agent.iteration, critic);
					const blocking = (review?.findings ?? []).filter(isBlocking);
					if (blocking.length > 0) open.push(reviewsRel(agent.stageKey, iterationName(agent.iteration), `${critic}.json`));
					for (const finding of blocking) findings.push({ critic, iteration: agent.iteration, finding });
				}
				// Checks failing here were reviewed under the owner's override; they still keep the stage from passing.
				const checks = await storedChecks(project, requirement, agent.stageKey, agent.iteration);
				const failing = checks.filter((check) => check.status !== "pass");
				if (findings.length === 0 && agent.held.length === 0 && failing.length === 0) return endRound(runtime, context, { kind: "pass" });
				open.unshift(...failing.map((check) => checksRel(agent.stageKey, agent.iteration, `${check.checkId}.json`)));
				const reasons = [
					...(failing.length > 0 ? [`failing checks ${failing.map((check) => check.checkId).join(", ")}`] : []),
					...(findings.length > 0 ? [`${findings.length} blocking finding(s)`] : []),
				];
				const what = reasons.length > 0 ? reasons.join(" and ") : "owner feedback is waiting";
				const back: Extract<RoundEnd, { kind: "continue" }> = { kind: "continue", checks, findings, ...(failing.length > 0 ? { reviewedDespiteChecks: true } : {}) };
				return endRound(runtime, context, sendBackOrEscalate(agent, back, open, what));
			},
		},
		abort: (_task, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	const BudgetGuardTask = defineTask<null, { phase: "stop" }, AfterToolsDecision | null>({
		name: "eisler.budget-guard",
		version: 1,
		initial: () => ({ phase: "stop" }),
		phases: {
			stop: async (_task, runtime, context) => {
				const cost = await stageCostUsd(runtime, runtime.conversationId, context);
				await runtime.commit(async (tx) => {
					const doc = await agentDoc(tx, runtime.conversationId);
					doc.status = "escalated";
					doc.escalation = {
						reason: "budget",
						summary: `Stage ${doc.stageKey} spent $${cost.toFixed(2)} and reached its budget of $${project.limits.stageCostUsd}`,
						open: [],
					};
					const stage = findStage(await runDoc(tx, project), doc.stageKey);
					if (stage !== undefined) stage.status = "escalated";
					return { status: "terminal", outcome: { status: "completed", result: { terminate: true } } };
				}, context);
			},
		},
		abort: (_task, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	return { ReviewGateTask, BudgetGuardTask };
}
