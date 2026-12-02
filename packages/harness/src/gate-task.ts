import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { SubmissionSettled, UsageDoc, configure, defineTask } from "@earendil-works/pi-durable";
import type { AfterToolsDecision, ConversationId, EntryRecord, TaskRuntime, YieldDecision } from "@earendil-works/pi-durable";
import { isBlocking } from "@eisler/contracts";
import type { AgentRole, Arbitration, CheckResult, CriticKind, Escalation, Feedback, ProgressRecord, Review, StageId, StageRequirement, StallAction } from "@eisler/contracts";
import { appendJsonl, readJson } from "@eisler/store";
import { arbitrationBrief, blindBrief, continueMessage, designReviewBrief, stateBlock } from "./briefs.js";
import type { ArbitrationIssue, ContinueInput, CriticBrief, PriorFinding } from "./briefs.js";
import { runStageChecks, stageCheckIds } from "./checks.js";
import { EislerAgentDoc } from "./docs.js";
import type { EislerAgentState, ReviewMode } from "./docs.js";
import { afterAction, classifyRound, defectsOf, isStall, issueOf, raisedEffort, recurring, stallAction, trackIssues } from "./progress.js";
import type { IssueTrack, ProgressState } from "./progress.js";
import {
	checksRel,
	copyIfPresent,
	ownBlockingFindings,
	readDecisions,
	readGateDecision,
	readResponses,
	readReview,
	readText,
	responseTo,
	reviewIterations,
	reviewsDir,
	reviewsRel,
	updateFeedback,
	writeCheckResult,
} from "./project-files.js";
import type { RaisedFinding } from "./project-files.js";
import { agentDoc, findStage, runDoc } from "./runtime.js";
import type { ProjectContext } from "./runtime.js";
import { expandPattern, findFiles, iterationName } from "./stages.js";

type GateCheckpoint =
	| { phase: "checks" }
	/** Creates the critic's conversation. */
	| { phase: "critic"; critic: CriticKind }
	/** Submits the brief (attempt 1) or the reminder to call `submit_review`. */
	| { phase: "critic-submit"; critic: CriticKind; attempt: number; conversationId: number; brief: string }
	| { phase: "critic-done"; critic: CriticKind; attempt: number; conversationId: number; brief: string }
	| { phase: "decide" }
	/** An independent arbiter rules on issues open for three review rounds. */
	| { phase: "arbiter" }
	| { phase: "arbiter-submit"; attempt: number; conversationId: number; brief: string }
	| { phase: "arbiter-done"; attempt: number; conversationId: number; brief: string };

type GateRuntime = TaskRuntime<null, GateCheckpoint, YieldDecision | null, object>;

/** Context size at which the gate compacts the generator at a round boundary, where the prompt cache is cold anyway. */
export const BOUNDARY_COMPACTION_TOKENS = 400_000;

/** What a compaction must keep; the summary is the generator's only memory of the cut part. */
export const COMPACTION_INSTRUCTIONS = [
	"Keep every exact identifier in use: file paths, net names, reference designators and pads, part numbers, analysis ids, decision ids, check ids and the argument shapes of tool calls that worked.",
	"Keep every approach that was tried and abandoned, with the reason it failed.",
	"Keep the current progress figure, the open findings with their state, and the next steps in order.",
	"Drop tool output that can be fetched again (renders, check reports, file contents).",
].join(" ");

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
 * A hash of the stage's own files (its required artifacts and every file its tools changed): equal hashes in two
 * rounds mean the generator handed back without changing the design.
 */
async function stageFingerprint(project: ProjectContext, requirement: StageRequirement, agent: Readonly<EislerAgentState>): Promise<string> {
	const paths = new Set<string>();
	for (const artifact of requirement.artifacts) {
		for (const file of await findFiles(project.project, expandPattern(artifact.pattern, project.project.slug, agent.item))) paths.add(file);
	}
	for (const path of agent.written ?? []) paths.add(path);
	const hash = createHash("sha256");
	for (const path of [...paths].sort()) {
		const absolute = path.startsWith("library:") ? `${project.library.root}/${path.slice("library:".length)}` : `${project.project.root}/${path}`;
		const content = await readFile(absolute).catch(() => undefined);
		hash.update(path).update("\0").update(content === undefined ? "-" : createHash("sha256").update(content).digest("hex")).update("\n");
	}
	return hash.digest("hex");
}

/** Context tokens of the generator's latest model request, read from its newest assistant entry. */
async function latestContextTokens(runtime: GateRuntime, context: Context): Promise<number> {
	const page = await runtime.entries({}, 40, undefined, context);
	for (const entry of page.items as readonly EntryRecord[]) {
		const message = (entry as { model?: readonly { role?: string; usage?: { input?: number; cacheRead?: number; cacheWrite?: number } }[] }).model?.[0];
		if (message?.role !== "assistant" || message.usage === undefined) continue;
		return (message.usage.input ?? 0) + (message.usage.cacheRead ?? 0) + (message.usage.cacheWrite ?? 0);
	}
	return 0;
}

/** True when a stall may still raise the generator's thinking level. */
function canRaiseEffort(project: ProjectContext, agent: Readonly<EislerAgentState>): boolean {
	return agent.effortRaised === undefined && raisedEffort(project.options.roles.generator?.thinkingLevel) !== undefined;
}

/** The contract view of a progress state (without the keys) and its metrics line. */
function stageProgressOf(state: ProgressState): Omit<ProgressState, "keys"> {
	const { keys: _keys, ...shown } = state;
	return shown;
}

/**
 * Builds a critic's brief from disk: requirement, gate decision, the critic's own earlier findings (with how long
 * each issue has been open and any ruling) and, when the round goes to the critics before every check passes, those
 * checks and why.
 */
export async function buildCriticBrief(project: ProjectContext, agent: Readonly<EislerAgentState>, critic: CriticKind): Promise<CriticBrief> {
	const requirement = project.requirement(agent.stage as StageId);
	const responses = (await readResponses(`${reviewsDir(project.project, agent.stageKey)}/${iterationName(agent.iteration)}/responses.json`)) ?? [];
	const decisions = await readDecisions(project.project);
	const issues = agent.issues ?? {};
	const history: PriorFinding[] = (await ownBlockingFindings(project.project, agent.stageKey, critic, agent.iteration)).map((raised) => {
		const response = responseTo(responses, raised);
		const decision = response?.action === "deviation" ? decisions.find((d) => d.id === response.decisionId) : undefined;
		const track = issues[issueOf(issues, critic, raised.iteration, raised.finding)];
		return {
			iteration: raised.iteration,
			finding: raised.finding,
			...(response ? { response } : {}),
			...(decision ? { decision } : {}),
			...(track === undefined ? {} : { rounds: track.rounds }),
			...(track?.ruling === undefined ? {} : { ruling: track.ruling }),
		};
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
		...(agent.reviewMode === undefined ? {} : { mode: agent.reviewMode }),
		...(agent.reviewRequest === undefined ? {} : { focus: agent.reviewRequest }),
		...(agent.progress === undefined ? {} : { progress: agent.progress }),
	};
	return critic === "blind" ? blindBrief(input) : designReviewBrief(input);
}

/** The thread of one issue across the critic's reviews, with the generator's responses: what an arbiter reads. */
async function issueThread(project: ProjectContext, agent: Readonly<EislerAgentState>, key: string, track: IssueTrack): Promise<ArbitrationIssue> {
	const thread: ArbitrationIssue["thread"][number][] = [];
	const decisions = await readDecisions(project.project);
	const issues = agent.issues ?? {};
	// The generator keeps every answer in the stage's cumulative responses file.
	const responses = (await readResponses(`${reviewsDir(project.project, agent.stageKey)}/responses.json`)) ?? [];
	for (const iteration of await reviewIterations(project.project, agent.stageKey)) {
		if (iteration > agent.iteration) continue;
		const review = await readReview(project.project, agent.stageKey, iteration, track.critic);
		for (const finding of review?.findings.filter(isBlocking) ?? []) {
			if (issueOf(issues, track.critic, iteration, finding) !== key) continue;
			const response = responseTo(responses, { critic: track.critic, iteration, finding });
			const decision = response?.action === "deviation" ? decisions.find((d) => d.id === response.decisionId) : undefined;
			thread.push({ iteration, finding, ...(response ? { response } : {}), ...(decision ? { decision } : {}) });
		}
	}
	return { key, critic: track.critic, iteration: track.iteration, findingId: track.findingId, rounds: track.rounds, thread };
}

type RoundEnd =
	| { kind: "pass" }
	| {
			kind: "continue";
			checks: readonly CheckResult[];
			findings: readonly RaisedFinding[];
			note?: string;
			reviewedDespiteChecks?: boolean;
			action?: StallAction;
			changeMethod?: ContinueInput["changeMethod"];
			rulings?: ContinueInput["rulings"];
	  }
	| { kind: "escalate"; reason: Escalation["reason"]; summary: string; open: readonly string[] }
	/** The generator asked for an upstream change: the stage ends and the run reopens the earlier stage. */
	| { kind: "reopen" };

/** The blocking findings of one review round, and the issue tracks after it. */
interface ReviewRound {
	readonly round: number;
	readonly findings: RaisedFinding[];
	readonly open: string[];
	readonly issues: Record<string, IssueTrack>;
	readonly reviewFiles: string[];
}

/** Creates the review-gate and budget-guard tasks of one project. */
export function createGateTasks(project: ProjectContext) {
	const progressFile = `${project.project.root}/metrics/progress.jsonl`;

	/** Writes the round's progress to the agent document, the stage, `metrics/progress.jsonl` and the event stream. */
	async function recordProgress(
		runtime: GateRuntime,
		context: Context,
		state: ProgressState,
		extra: { closed: number; opened: number; changed: boolean; fingerprint?: string; recurringIssues?: ProgressRecord["recurring"] },
	): Promise<void> {
		const agent = await loadAgent(runtime, context);
		const injection = state.action !== "continue" && state.action !== "pass";
		await runtime.commit(async (tx) => {
			const doc = await agentDoc(tx, runtime.conversationId);
			if (state.kind === "checkpoint") doc.progress = state;
			else doc.reviewProgress = state;
			if (extra.fingerprint !== undefined) doc.fingerprint = extra.fingerprint;
			if (injection) doc.stallActions = (doc.stallActions ?? 0) + 1;
			const stage = findStage(await runDoc(tx, project), agent.stageKey);
			if (stage !== undefined) stage.progress = stageProgressOf(state);
			return undefined;
		}, context);
		const record: ProgressRecord = {
			...stageProgressOf(state),
			stageKey: agent.stageKey,
			iteration: agent.iteration,
			closed: extra.closed,
			opened: extra.opened,
			changed: extra.changed,
			recurring: extra.recurringIssues ?? [],
			at: project.iso(),
		};
		try {
			await appendJsonl(progressFile, record);
		} catch (error) {
			project.report("metrics-write", `metrics/progress.jsonl could not be written: ${(error as Error).message}`);
		}
		project.emit({ type: "progress", record });
	}

	/** Asks pi durable to compact the generator at this round boundary when its context is large. */
	async function compactAtBoundary(runtime: GateRuntime, context: Context): Promise<boolean> {
		try {
			if ((await latestContextTokens(runtime, context)) < BOUNDARY_COMPACTION_TOKENS) return false;
			return await project.compact(runtime.conversationId, COMPACTION_INSTRUCTIONS);
		} catch (error) {
			project.report("compaction", `The generator could not be compacted at the round boundary: ${(error as Error).message}`);
			return false;
		}
	}

	async function continueText(agent: Readonly<EislerAgentState>, requirement: StageRequirement, end: Extract<RoundEnd, { kind: "continue" }>, delivered: readonly Feedback[]): Promise<string> {
		const decisions = await readDecisions(project.project).catch(() => []);
		const progressNote = await readText(`${project.project.root}/${reviewsRel(agent.stageKey, "progress.md")}`);
		const state = stateBlock({
			stageKey: agent.stageKey,
			decisions,
			written: agent.written ?? [],
			errors: agent.recentErrors ?? [],
			...(progressNote === undefined ? {} : { progressNote }),
		});
		const progress = end.checks.some((check) => check.status !== "pass") ? agent.progress : (agent.reviewProgress ?? agent.progress);
		return continueMessage({
			slug: project.project.slug,
			requirement,
			stageKey: agent.stageKey,
			...(agent.item === undefined ? {} : { item: agent.item }),
			iteration: agent.iteration + 1,
			checks: end.checks,
			findings: end.findings,
			feedback: delivered,
			...(end.note === undefined ? {} : { note: end.note }),
			...(end.reviewedDespiteChecks === true ? { reviewedDespiteChecks: true } : {}),
			...(progress === undefined ? {} : { progress }),
			...(end.action === undefined ? {} : { action: end.action }),
			...(end.changeMethod === undefined ? {} : { changeMethod: end.changeMethod }),
			...(end.rulings === undefined ? {} : { rulings: end.rulings }),
			state,
			...(requirement.upstream === undefined ? {} : { upstream: requirement.upstream }),
		});
	}

	/** Ends the gate round: lets the answer stand (pass, escalate, reopen) or sends the generator back with a message. */
	async function endRound(runtime: GateRuntime, context: Context, end: RoundEnd, record?: { results: readonly CheckResult[] }): Promise<void> {
		const agent = await loadAgent(runtime, context);
		const requirement = project.requirement(agent.stage as StageId);
		let decision: YieldDecision | null = null;
		let delivered: Feedback[] = [];
		const raiseTo = end.kind === "continue" && end.action === "effort" ? raisedEffort(project.options.roles.generator?.thinkingLevel) : undefined;
		if (end.kind === "continue") {
			for (const id of agent.held) {
				const item = await updateFeedback(project.project, id, (f) => (f.status === "open" ? { ...f, status: "delivered", deliveredTo: agent.stageKey } : f));
				if (item !== undefined) {
					delivered.push(item);
					project.emit({ type: "feedback", feedback: item });
				}
			}
			delivered = delivered.filter((item) => item.status === "delivered");
			decision = { continue: await continueText(agent, requirement, end, delivered) };
		}
		const compacted = end.kind === "continue" ? await compactAtBoundary(runtime, context) : false;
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
			delete doc.reviewRequest;
			delete doc.reviewMode;
			delete doc.arbitrationQueue;
			if (compacted) doc.compactions = (doc.compactions ?? 0) + 1;
			if (end.kind === "continue") {
				doc.iteration += 1;
				doc.status = "generating";
				doc.delivered.push(...doc.held.filter((id) => flushed.has(id)));
				doc.held = doc.held.filter((id) => !flushed.has(id));
				if (raiseTo !== undefined) {
					await configure(tx, runtime.conversationId, { thinkingLevel: raiseTo });
					doc.effortRaised = raiseTo;
				}
			} else if (end.kind === "pass") {
				doc.status = "passed";
			} else if (end.kind === "reopen") {
				doc.status = "reopened";
			} else {
				doc.status = "escalated";
				doc.escalation = { reason: end.reason, summary: end.summary, open: [...end.open] };
			}
			if (stage !== undefined) {
				stage.iteration = doc.iteration;
				stage.status = end.kind === "continue" ? "generating" : end.kind === "pass" ? "passed" : end.kind === "reopen" ? "pending" : "escalated";
				if (end.kind === "continue") stage.reviews = [];
			}
			return { status: "terminal", outcome: { status: "completed", result: decision } };
		}, context);
	}

	/**
	 * Reads the blocking findings of the round just reviewed. `retrack`: count the round in the issue tracks
	 * (restated findings join their issue); false after an arbiter ruled, when the round was already counted.
	 */
	async function readRound(agent: Readonly<EislerAgentState>, requirement: StageRequirement, retrack: boolean): Promise<ReviewRound> {
		const round = retrack ? (agent.reviewRounds ?? 0) + 1 : (agent.reviewRounds ?? 1);
		const blocking: { critic: CriticKind; finding: Review["findings"][number] }[] = [];
		const reviewFiles: string[] = [];
		for (const critic of requirement.critics) {
			const review = await readReview(project.project, agent.stageKey, agent.iteration, critic);
			const found = (review?.findings ?? []).filter(isBlocking);
			if (found.length > 0) reviewFiles.push(reviewsRel(agent.stageKey, iterationName(agent.iteration), `${critic}.json`));
			for (const finding of found) blocking.push({ critic, finding });
		}
		const known = agent.issues ?? {};
		const tracked = retrack
			? trackIssues(known, round, agent.iteration, blocking)
			: {
					issues: known as Record<string, IssueTrack>,
					open: [...new Set(blocking.map(({ critic, finding }) => issueOf(known, critic, agent.iteration, finding)).filter((key) => known[key]?.ruling?.ruling !== "overrule"))].sort(),
				};
		const open = new Set(tracked.open);
		// A finding of an overruled issue no longer blocks; the critic was told not to raise it.
		const findings: RaisedFinding[] = blocking
			.filter(({ critic, finding }) => open.has(issueOf(tracked.issues, critic, agent.iteration, finding)))
			.map(({ critic, finding }) => ({ critic, iteration: agent.iteration, finding }));
		return { round, findings, open: tracked.open, issues: tracked.issues, reviewFiles };
	}

	/** After a review round: pass, send to an arbiter, or continue with the recurring issues marked. */
	async function concludeReview(runtime: GateRuntime, context: Context, rulings?: ContinueInput["rulings"]): Promise<void> {
		const agent = await loadAgent(runtime, context);
		const requirement = project.requirement(agent.stage as StageId);
		const round = await readRound(agent, requirement, rulings === undefined);
		// Checks failing here were reviewed while they fail; they still keep the stage from passing.
		const checks = await storedChecks(project, requirement, agent.stageKey, agent.iteration);
		const failing = checks.filter((check) => check.status !== "pass");
		const { changeMethod, arbitrate } = recurring(round.issues, round.open);
		if (rulings === undefined) {
			await runtime.commit(async (tx) => {
				const doc = await agentDoc(tx, runtime.conversationId);
				doc.issues = round.issues;
				doc.reviewRounds = round.round;
				return undefined;
			}, context);
		}
		if (round.findings.length === 0 && agent.held.length === 0 && failing.length === 0) {
			const outcome = classifyRound(agent.reviewProgress, "review", [], true, agent.iteration);
			await recordProgress(runtime, context, afterAction(outcome.state, "pass"), { closed: outcome.closed, opened: outcome.opened, changed: true });
			return endRound(runtime, context, { kind: "pass" });
		}
		if (arbitrate.length > 0 && rulings === undefined) {
			return runtime.commit(async (tx) => {
				const doc = await agentDoc(tx, runtime.conversationId);
				doc.arbitrationQueue = arbitrate;
				return { status: "running", checkpoint: { phase: "arbiter" } };
			}, context);
		}
		const outcome = classifyRound(agent.reviewProgress, "review", round.open, true, agent.iteration);
		const stalled = isStall(outcome.state);
		const action: StallAction = stalled ? stallAction(outcome.state, canRaiseEffort(project, agent), false) : changeMethod.length > 0 ? "change-method" : "continue";
		const state = stalled ? afterAction(outcome.state, action) : { ...outcome.state, action };
		const recurringIssues = round.open.map((key) => ({ issue: key, rounds: round.issues[key]?.rounds ?? 1 })).filter((issue) => issue.rounds > 1);
		await recordProgress(runtime, context, state, { closed: outcome.closed, opened: outcome.opened, changed: true, recurringIssues });
		const back: Extract<RoundEnd, { kind: "continue" }> = {
			kind: "continue",
			checks,
			findings: round.findings,
			...(failing.length > 0 ? { reviewedDespiteChecks: true } : {}),
			action,
			changeMethod: changeMethod.map((key) => ({ key, title: round.issues[key]?.title ?? key })),
			...(rulings === undefined ? {} : { rulings }),
		};
		return endRound(runtime, context, back);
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
				// An upstream change was requested: this stage ends here and the run reopens the earlier stage.
				if (agent.upstream !== undefined) return endRound(runtime, context, { kind: "reopen" });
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
				// A check that cannot run three rounds in a row is a broken tool, not a design problem: the owner is needed.
				const brokenCheck = failing.find((result) => result.status === "error" && (agent.checkErrorStreak[result.checkId] ?? 0) >= 2);
				if (brokenCheck !== undefined) {
					const summary = `Check ${brokenCheck.checkId} could not run three rounds in a row: ${brokenCheck.summary}`;
					return endRound(runtime, context, { kind: "escalate", reason: "check-error", summary, open: failingPaths }, { results });
				}
				const fingerprint = await stageFingerprint(project, requirement, agent);
				const changed = agent.fingerprint === undefined || agent.fingerprint !== fingerprint;
				const outcome = classifyRound(agent.progress, "checkpoint", [...defectsOf(results).keys()], changed, agent.iteration);
				// A check that could not run (`error`) is never reviewed past: there is no result to review against.
				const reviewable = failing.every((result) => result.status === "fail") && requirement.critics.length > 0;
				let mode: ReviewMode | undefined;
				let action: StallAction = "continue";
				if (failing.length === 0) mode = "full";
				else {
					action = stallAction(outcome.state, canRaiseEffort(project, agent), reviewable);
					if (reviewable && override) mode = "override";
					else if (reviewable && agent.reviewRequest !== undefined) mode = "milestone";
					else if (action === "critics") mode = "diagnose";
					// Critics that review a stalled stage for another reason are the stall's new information too.
					if (mode !== undefined && isStall(outcome.state)) action = "critics";
				}
				const state = action === "continue" ? outcome.state : afterAction(outcome.state, action);
				await recordProgress(runtime, context, state, { closed: outcome.closed, opened: outcome.opened, changed, fingerprint });
				if (mode === undefined) {
					return endRound(runtime, context, { kind: "continue", checks: results, findings: [], action }, { results });
				}
				const reviewDir = `${reviewsDir(project.project, agent.stageKey)}/${iterationName(agent.iteration)}`;
				await copyIfPresent(`${reviewsDir(project.project, agent.stageKey)}/package.md`, `${reviewDir}/package.md`);
				await copyIfPresent(`${reviewsDir(project.project, agent.stageKey)}/responses.json`, `${reviewDir}/responses.json`);
				await copyIfPresent(`${reviewsDir(project.project, agent.stageKey)}/progress.md`, `${reviewDir}/progress.md`);
				const label =
					failing.length === 0
						? "checks pass"
						: `checks fail (${failing.map((r) => r.checkId).join(", ")}), reviewed: ${mode === "override" ? "owner override" : mode === "milestone" ? "milestone requested" : "stall diagnosis"}`;
				await project.commitStage(agent.stageKey, `stage(${agent.stageKey}) i${agent.iteration}: ${label}`, { role: "generator", model: agent.model, conversationId: runtime.conversationId });
				const first = requirement.critics[0];
				await runtime.commit(async (tx) => {
					const doc = await agentDoc(tx, runtime.conversationId);
					for (const result of results) {
						doc.checkRuns += 1;
						if (result.status !== "pass") doc.checkFailures[result.checkId] = (doc.checkFailures[result.checkId] ?? 0) + 1;
						delete doc.checkErrorStreak[result.checkId];
					}
					doc.reviewMode = mode;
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

			decide: async (_task, runtime, context) => concludeReview(runtime, context),

			arbiter: async (_task, runtime, context) => {
				const agent = await loadAgent(runtime, context);
				const requirement = project.requirement(agent.stage as StageId);
				const issues = agent.issues ?? {};
				const threads: ArbitrationIssue[] = [];
				for (const key of agent.arbitrationQueue ?? []) {
					const track = issues[key];
					if (track !== undefined) threads.push(await issueThread(project, agent, key, track));
				}
				if (threads.length === 0) return concludeReview(runtime, context, []);
				const brief = arbitrationBrief({
					slug: project.project.slug,
					requirement,
					stageKey: agent.stageKey,
					...(agent.item === undefined ? {} : { item: agent.item }),
					iteration: agent.iteration,
					issues: threads,
				});
				const role: AgentRole = "design-review-critic";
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
						status: "reviewing",
						critic: "design-review",
						inputs: [...brief.inputs],
						generator: runtime.conversationId,
						arbitration: threads.map((thread) => ({ key: thread.key, critic: thread.critic, iteration: thread.iteration, findingId: thread.findingId })),
					});
					if (agent.item !== undefined) doc.item = agent.item;
					(await agentDoc(tx, runtime.conversationId)).conversations.push({ role, conversationId: conversation.id });
					findStage(await runDoc(tx, project), agent.stageKey)?.conversations.push({ role, conversationId: conversation.id, active: true });
					return { status: "running", checkpoint: { phase: "arbiter-submit", attempt: 1, conversationId: conversation.id, brief: brief.text } };
				}, context);
			},

			"arbiter-submit": async (task, runtime, context) => {
				const { attempt, conversationId, brief } = task.state.checkpoint;
				const conversation = await runtime.conversation(conversationId as ConversationId, context);
				if (conversation === undefined) throw new Error(`Arbiter conversation ${conversationId} does not exist`);
				const key = `arbiter-${attempt}`;
				const content = attempt === 1 ? brief : "Your ruling was not recorded. You must call `submit_arbitration` with one ruling per issue to finish.";
				await conversation.submit({ type: "input", content, requestId: `arbitration:${runtime.taskId}:${key}`, notify: { taskId: runtime.taskId, key } }, context);
				await runtime.commit(() => ({ status: "sleeping", signals: [SubmissionSettled.key(key)], checkpoint: { phase: "arbiter-done", attempt, conversationId, brief } }), context);
			},

			"arbiter-done": async (task, runtime, context) => {
				const { attempt, conversationId, brief } = task.state.checkpoint;
				const agent = await loadAgent(runtime, context);
				const path = `${reviewsDir(project.project, agent.stageKey)}/${iterationName(agent.iteration)}/arbitration.json`;
				const arbitration = await readJson<Arbitration>(path).catch(() => undefined);
				if (arbitration === undefined && attempt < project.limits.criticAttempts) {
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "arbiter-submit", attempt: attempt + 1, conversationId, brief } }), context);
					return;
				}
				const cost = usageCost(await runtime.snapshot(UsageDoc, conversationId as ConversationId, context));
				const issues = agent.issues ?? {};
				const rulings: { key: string; title: string; ruling: "uphold" | "overrule"; reason: string; requirement?: string }[] = [];
				await runtime.commit(async (tx) => {
					const doc = await agentDoc(tx, runtime.conversationId);
					doc.otherCostUsd += cost;
					for (const ruling of arbitration?.rulings ?? []) {
						const key = Object.keys(issues).find((candidate) => {
							const track = issues[candidate];
							return track !== undefined && track.critic === ruling.critic && ((track.iteration === ruling.iteration && track.findingId === ruling.findingId) || (track.latest.iteration === ruling.iteration && track.latest.findingId === ruling.findingId));
						});
						const track = key === undefined ? undefined : doc.issues[key];
						if (key === undefined || track === undefined) continue;
						track.ruling = { ruling: ruling.ruling, reason: ruling.reason, iteration: agent.iteration, ...(ruling.requirement === undefined ? {} : { requirement: ruling.requirement }) };
						rulings.push({ key, title: track.title, ruling: ruling.ruling, reason: ruling.reason, ...(ruling.requirement === undefined ? {} : { requirement: ruling.requirement }) });
					}
					const stage = findStage(await runDoc(tx, project), agent.stageKey);
					const listed = stage?.conversations.find((c) => c.conversationId === conversationId);
					if (listed !== undefined) listed.active = false;
					return undefined;
				}, context);
				if (arbitration === undefined) project.report("arbitration", `The arbiter of ${agent.stageKey} round ${agent.iteration} gave no ruling; the issues stay open and the generator must change method.`);
				else project.emit({ type: "artifacts", changed: [{ path: reviewsRel(agent.stageKey, iterationName(agent.iteration), "arbitration.json") }] });
				return concludeReview(runtime, context, rulings);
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
