import type { CheckResult, CriticKind, DecisionEntry, Feedback, Finding, FindingResponse, GateDecision, StageRequirement, StallAction } from "@eisler/contracts";
import { criticStageNotes } from "@eisler/knowledge";
import { stageCheckIds } from "./checks.js";
import type { ReviewMode } from "./docs.js";
import type { IssueTrack, ProgressState } from "./progress.js";
import { describeFeedback } from "./project-files.js";
import { expandPattern, iterationName, stageDirName } from "./stages.js";

/** One of a critic's own earlier blocking findings with the generator's answer to it. */
export interface PriorFinding {
	readonly iteration: number;
	readonly finding: Finding;
	readonly response?: FindingResponse;
	/** The one decision a `deviation` response cites. */
	readonly decision?: DecisionEntry;
	/** How many consecutive review rounds the issue has been open, and an arbiter's ruling on it, if any. */
	readonly rounds?: number;
	readonly ruling?: IssueTrack["ruling"];
}

export interface CriticBriefInput {
	readonly slug: string;
	readonly requirement: StageRequirement;
	readonly stageKey: string;
	readonly item?: string;
	readonly iteration: number;
	/** Approved gate decision, when one exists. */
	readonly gateDecision?: GateDecision;
	/** This critic's own blocking findings from earlier iterations. */
	readonly history: readonly PriorFinding[];
	/** Checks of this iteration that fail: non-empty only when the round goes to the critics before every check passes. */
	readonly failingChecks?: readonly CheckResult[];
	/** Why the critics review while checks fail: the owner's override, the generator's milestone request, or a stall. */
	readonly mode?: ReviewMode;
	/** The generator's `request_review` focus (milestone mode). */
	readonly focus?: string;
	/** The stage's progress figure, for a stall diagnosis. */
	readonly progress?: ProgressState;
}

export interface CriticBrief {
	readonly text: string;
	/** What the critic was given, recorded in `Review.inputs`. */
	readonly inputs: readonly string[];
}

const MAX_MESSAGE_BYTES = 12_000;

function clip(text: string, limit: number): string {
	return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function requirementLines(slug: string, requirement: StageRequirement, item: string | undefined): string[] {
	return [
		"Required artifacts:",
		...requirement.artifacts.map((a) => `- ${expandPattern(a.pattern, slug, item)} — ${a.description}`),
		`Deterministic checks: ${stageCheckIds(requirement).join(", ")}`,
	];
}

/** Each failing check with its summary, result file and first error issues. */
function failingCheckLines(checks: readonly CheckResult[], checkDir: string): string[] {
	const lines: string[] = [];
	for (const check of checks) {
		lines.push(`- ${check.checkId} (${check.status}): ${clip(check.summary, 300)} — full result: ${checkDir}${check.checkId}.json`);
		const issues = check.issues.filter((i) => i.severity === "error" && i.excluded !== true);
		for (const issue of issues.slice(0, 10)) {
			lines.push(`  - ${issue.code}: ${clip(issue.message, 300)}${issue.at === undefined ? "" : anchorText([issue.at])}`);
		}
		if (issues.length > 10) lines.push(`  - … ${issues.length - 10} more in the result file`);
	}
	return lines;
}

/** One line on the stage's progress figure. */
export function progressLine(progress: ProgressState | undefined): string | undefined {
	if (progress === undefined) return undefined;
	const what = progress.kind === "checkpoint" ? "failing check items" : "open blocking issues";
	const history = progress.history.slice(-8).join(" → ");
	return `Progress: ${progress.defects} ${what} (best ${progress.best}, round ${progress.bestIteration}; recent ${history}; this round: ${progress.class}).`;
}

/** Tells the critics why they review while checks still fail, and what to do about the failures. */
function knownFailureLines(checks: readonly CheckResult[], checkDir: string, mode: ReviewMode | undefined, focus: string | undefined, progress: ProgressState | undefined): string[] {
	if (checks.length === 0) return [];
	const why: string[] =
		mode === "milestone"
			? [
					"## Milestone review requested by the generator",
					`The generator finished a milestone and asked for your review before every check passes: "${clip(focus ?? "", 600)}".`,
					"Review that work in depth. The checks below still fail; they are expected at this point. Report their causes only where they bear on the milestone.",
				]
			: mode === "diagnose"
				? [
						"## The stage has stalled: diagnose it",
						`The generator's last rounds did not reduce the failing checks. ${progressLine(progress) ?? ""}`.trim(),
						"Find why. Look at the design itself (renders, files, analyses), not only at the check messages, and propose concrete fixes: what to change, where, and why it clears the check.",
						"Say plainly when the cause lies in an earlier stage (for example a placement that leaves no room to route), naming what that stage must change.",
					]
				: [
						"## Deterministic checks that still fail",
						"The owner asked for your review although these checks fail. The stage cannot pass until they do. Treat them as known problems:",
						"find their causes in the design and propose concrete fixes as findings (what to change, where, and why it clears the check).",
					];
	return ["", ...why, "Do not merely restate a check's messages; the generator already has them.", ...failingCheckLines(checks, checkDir)];
}

function historyLines(history: readonly PriorFinding[]): string[] {
	if (history.length === 0) return [];
	const lines = [
		"",
		"## Your earlier blocking findings and the generator's responses",
		"For each one: confirm it is fixed (look at the artifact, not the note), accept the deviation, or restate it with reasons.",
		"A finding you restate carries `restates: { iteration, findingId }` naming the earlier finding, so the harness can count how long the issue has stayed open.",
		"An issue an arbiter overruled is closed: do not raise it again. An issue an arbiter upheld must meet the arbiter's requirement.",
	];
	for (const prior of history) {
		const { finding, response } = prior;
		const open = prior.rounds !== undefined && prior.rounds > 1 ? ` — open ${prior.rounds} rounds` : "";
		lines.push(`- [iteration ${prior.iteration}] ${finding.id} (${finding.severity}) ${finding.title}${open}: ${clip(finding.detail, 600)}`);
		if (prior.ruling !== undefined) {
			lines.push(`  Arbiter (round ${prior.ruling.iteration}): ${prior.ruling.ruling} — ${clip(prior.ruling.reason, 400)}${prior.ruling.requirement === undefined ? "" : ` Requirement: ${clip(prior.ruling.requirement, 400)}`}`);
		}
		if (response === undefined) lines.push("  Response: unanswered.");
		else if (response.action === "fixed") lines.push(`  Response: fixed — ${clip(response.note, 600)}`);
		else {
			lines.push(`  Response: deviation — ${clip(response.note, 600)}`);
			if (prior.decision !== undefined) {
				lines.push(`  Recorded as ${prior.decision.id} "${prior.decision.title}": ${clip(prior.decision.decision, 600)} Rationale: ${clip(prior.decision.rationale, 600)}`);
			}
		}
	}
	return lines;
}

function commonBrief(kind: CriticKind, input: CriticBriefInput): { lines: string[]; inputs: string[] } {
	const { slug, requirement, stageKey, item, iteration } = input;
	const checksDir = `checks/${stageDirName(stageKey)}/${iterationName(iteration)}/`;
	const failing = input.failingChecks ?? [];
	const inputs = ["spec/", checksDir, ...requirement.artifacts.map((a) => expandPattern(a.pattern, slug, item))];
	const lines = [
		`# ${kind === "blind" ? "Blind review" : "Design review"}: stage "${requirement.title}" (${stageKey}), round ${iteration}`,
		"",
		`Project "${slug}". Review whether the stage's work meets its requirement and the specification.`,
		...requirementLines(slug, requirement, item),
		"",
		"What you may read (through the read-only tools):",
		"- spec/spec.md, spec/assumptions.json, spec/features.json — the derived specification and its assumptions",
		`- ${checksDir} — the deterministic check results of this round (${failing.length === 0 ? "all passed" : `${failing.length} still failing, listed below`})`,
		"- the artifacts listed above and the design files they refer to; look at renders of every drawing you judge",
		...knownFailureLines(failing, checksDir, input.mode, input.focus, input.progress),
	];
	const notes = criticStageNotes(requirement.stage);
	if (notes !== undefined) lines.push("", notes);
	if (failing.length > 0) inputs.push("failing check results");
	if (input.mode === "milestone") inputs.push("milestone focus");
	if (input.gateDecision !== undefined) {
		lines.push("", "## Owner's gate decision", "```json", clip(JSON.stringify(input.gateDecision, null, 1), 2000), "```");
		inputs.push("gate decision");
	}
	if (input.history.length > 0) inputs.push("own earlier blocking findings with the generator's responses");
	return { lines, inputs };
}

const FINISH = [
	"",
	"Finish by calling `submit_review` exactly once with your verdict, a summary and your findings.",
	"`blocker` and `major` findings send the work back; `minor` and `note` are recorded only. Raise a blocking finding only for a real fault you can point to.",
];

/** Brief of the blind critic: stage requirement and artifacts, never the generator's reasoning. */
export function blindBrief(input: CriticBriefInput): CriticBrief {
	const { lines, inputs } = commonBrief("blind", input);
	lines.push(
		"",
		"You are reviewing blind: you are not given the generator's reasoning, and the review package and decision log are closed to you.",
		"Judge the artifacts on their own evidence.",
		...historyLines(input.history),
		...FINISH,
	);
	return { text: lines.join("\n"), inputs };
}

/** Brief of the design-review critic: everything the blind critic gets plus the review package and the decision log. */
export function designReviewBrief(input: CriticBriefInput): CriticBrief {
	const { lines, inputs } = commonBrief("design-review", input);
	const dir = `reviews/${stageDirName(input.stageKey)}/`;
	const packagePath = `${dir}${iterationName(input.iteration)}/package.md`;
	lines.push(
		"",
		"## Review package",
		`- ${packagePath} — the generator's review package for this round (decisions with ids, alternatives, calculations)`,
		`- ${dir}progress.md — the generator's progress note (what it tried and abandoned, and why)`,
		"- decisions/log.jsonl — the decision log the package cites",
		"Challenge the reasoning: are the decisions sound, the alternatives real, the calculations right?",
		...historyLines(input.history),
		...FINISH,
	);
	inputs.push(packagePath, `${dir}progress.md`, "decisions/log.jsonl");
	return { text: lines.join("\n"), inputs };
}

/** One issue an arbiter rules on: the critic's findings over the rounds and the generator's answers. */
export interface ArbitrationIssue {
	readonly key: string;
	readonly critic: CriticKind;
	readonly iteration: number;
	readonly findingId: string;
	readonly rounds: number;
	/** The finding as raised and restated, oldest first, each with the generator's response. */
	readonly thread: readonly { readonly iteration: number; readonly finding: Finding; readonly response?: FindingResponse; readonly decision?: DecisionEntry }[];
}

export interface ArbitrationBriefInput {
	readonly slug: string;
	readonly requirement: StageRequirement;
	readonly stageKey: string;
	readonly item?: string;
	readonly iteration: number;
	readonly issues: readonly ArbitrationIssue[];
}

/** Brief of an independent arbiter: rule on issues that a critic and the generator have disagreed on for three rounds. */
export function arbitrationBrief(input: ArbitrationBriefInput): CriticBrief {
	const { slug, requirement, stageKey, item, iteration } = input;
	const lines = [
		`# Arbitration: stage "${requirement.title}" (${stageKey}), round ${iteration}`,
		"",
		`Project "${slug}". The issues below have stayed open for ${Math.min(...input.issues.map((issue) => issue.rounds))} or more review rounds: a critic keeps raising them and the generator's answers have not settled them.`,
		"You are an independent arbiter. You did not take part. Read the evidence yourself — the artifacts, the analyses (re-run them when it matters), the datasheets and the specification — and rule on each issue:",
		"- `uphold`: the finding is right. State a `requirement` the design must meet, written so it can be checked. The generator must meet it; no deviation will be accepted.",
		"- `overrule`: the finding is wrong, or the design's answer is adequate. The issue is closed for this stage and the critic may not raise it again.",
		"Rule on engineering grounds, not on who argued more. Your ruling is final for this run; no person will review it.",
		...requirementLines(slug, requirement, item),
		"",
	];
	const inputs = ["spec/", ...requirement.artifacts.map((a) => expandPattern(a.pattern, slug, item)), "issue threads"];
	for (const issue of input.issues) {
		lines.push(`## Issue ${issue.critic}:${issue.iteration}:${issue.findingId} — open ${issue.rounds} rounds`);
		for (const entry of issue.thread) {
			lines.push(`- [round ${entry.iteration}] ${entry.finding.id} (${entry.finding.severity}) ${entry.finding.title}: ${clip(entry.finding.detail, 1200)}`);
			if (entry.finding.recommendation !== undefined) lines.push(`  Recommendation: ${clip(entry.finding.recommendation, 500)}`);
			if (entry.response === undefined) lines.push("  Generator: no response.");
			else lines.push(`  Generator (${entry.response.action}): ${clip(entry.response.note, 1200)}`);
			if (entry.decision !== undefined) lines.push(`  Decision ${entry.decision.id}: ${clip(entry.decision.decision, 800)} Rationale: ${clip(entry.decision.rationale, 800)}`);
		}
		lines.push("");
	}
	lines.push(
		"Finish by calling `submit_arbitration` exactly once with one ruling per issue: `{ critic, iteration, findingId, ruling, reason, requirement? }`,",
		"using the critic, iteration and finding id from each issue's heading.",
	);
	return { text: lines.join("\n"), inputs };
}

type RaisedFindingLine = { readonly critic: CriticKind; readonly iteration: number; readonly finding: Finding };

export interface ContinueInput {
	readonly slug: string;
	readonly requirement: StageRequirement;
	readonly stageKey: string;
	readonly item?: string;
	/** The round the generator is now starting. */
	readonly iteration: number;
	readonly checks: readonly CheckResult[];
	/** Blocking findings of the round just reviewed (empty when the checks failed and no critic ran). */
	readonly findings: readonly RaisedFindingLine[];
	/** The critics reviewed this round although checks failed. */
	readonly reviewedDespiteChecks?: boolean;
	readonly feedback: readonly Feedback[];
	/** A critic that produced no review, when that is why the round is repeated. */
	readonly note?: string;
	readonly progress?: ProgressState;
	/** The stall action the harness took. */
	readonly action?: StallAction;
	/** Issues open for two rounds: their key and title. */
	readonly changeMethod?: readonly { readonly key: string; readonly title: string }[];
	/** Rulings an arbiter made in the round just finished. */
	readonly rulings?: readonly { readonly key: string; readonly title: string; readonly ruling: "uphold" | "overrule"; readonly reason: string; readonly requirement?: string }[];
	/** The harness-built state block (decisions, files, tool errors, progress note). */
	readonly state?: string;
	/** Earlier stages this stage may reopen with `request_upstream_change`. */
	readonly upstream?: readonly string[];
}

/** The blocking findings the generator must answer, with where the full reviews and the responses file are. */
function findingLines(heading: string, stageKey: string, findings: readonly RaisedFindingLine[]): string[] {
	const reviewDir = `reviews/${stageDirName(stageKey)}/${iterationName(Math.max(...findings.map((raised) => raised.iteration)))}/`;
	const lines = [`## ${heading} (full reviews: ${reviewDir})`];
	for (const { critic, iteration, finding } of findings) {
		lines.push(`- ${critic} ${finding.id} (${finding.severity}, round ${iteration}) ${finding.title}: ${clip(finding.detail, 500)}${anchorText(finding.at)}`);
		if (finding.recommendation !== undefined) lines.push(`  Recommendation: ${clip(finding.recommendation, 300)}`);
	}
	lines.push(
		`Answer every one in reviews/${stageDirName(stageKey)}/responses.json (FindingResponse[]: critic, iteration, findingId, action "fixed" | "deviation", note, decisionId for a deviation).`,
	);
	return lines;
}

function anchorText(at: Finding["at"] | undefined): string {
	if (at === undefined || at.length === 0) return "";
	return ` [${at.map((ref) => (ref.anchor === undefined || ref.anchor.kind === "artifact" ? ref.path : `${ref.path} ${JSON.stringify(ref.anchor)}`)).join("; ")}]`;
}

/** What a stall action asks of the generator. */
function actionLines(input: ContinueInput): string[] {
	const upstream = input.upstream !== undefined && input.upstream.length > 0 ? input.upstream.join(" or ") : undefined;
	switch (input.action) {
		case "change-method":
			return [
				"## Change method",
				"The last rounds have not reduced the failing items. Do not repeat what you have been doing.",
				"Re-read the failures and your progress note's \"Tried and abandoned\", find the cause, and take a different approach: re-plan the affected part of the design, simulate instead of estimating, change the circuit or the layout.",
				...(upstream === undefined
					? []
					: [`If the cause lies in an earlier stage (${upstream}), call \`request_upstream_change\` with what that stage must change and the evidence, then finish.`]),
				"Write the new approach into your progress note before you start.",
				"",
			];
		case "effort":
			return ["## Thinking effort raised", "The harness raised your thinking level because progress stopped. Plan the next steps carefully before acting.", ""];
		case "critics":
			return ["The critics diagnosed the stalled state; their findings are listed above. Act on the causes they found.", ""];
		default:
			return [];
	}
}

/**
 * The message that sends the generator back to work. It always starts with the stage's requirement summary, the
 * round and the check status, so the facts the stage depends on survive compaction.
 */
export function continueMessage(input: ContinueInput): string {
	const { requirement, stageKey, checks, findings, feedback } = input;
	const failing = checks.filter((c) => c.status !== "pass");
	const checkDir = `checks/${stageDirName(stageKey)}/${iterationName(input.iteration - 1)}/`;
	const lines = [
		`# Stage "${requirement.title}" (${stageKey}) is not accepted yet — round ${input.iteration}`,
		...requirementLines(input.slug, requirement, input.item),
		`Check status: ${checks.length === 0 ? "not run" : checks.map((c) => `${c.checkId}=${c.status}`).join(", ")}`,
	];
	const progress = progressLine(input.progress);
	if (progress !== undefined) lines.push(progress);
	lines.push("");
	if (failing.length > 0) {
		lines.push(
			input.reviewedDespiteChecks === true
				? "## Failing checks (the critics reviewed this round although they fail; the stage passes only once every check passes)"
				: "## Failing checks (critics review once every check passes, at a milestone you request, or when progress stalls)",
		);
		lines.push(...failingCheckLines(failing, checkDir), "");
	}
	if (findings.length > 0) lines.push(...findingLines("Blocking review findings", stageKey, findings), "");
	if (input.rulings !== undefined && input.rulings.length > 0) {
		lines.push("## Arbiter's rulings (final for this run)");
		for (const ruling of input.rulings) {
			lines.push(`- ${ruling.key} "${clip(ruling.title, 160)}": ${ruling.ruling} — ${clip(ruling.reason, 500)}`);
			if (ruling.ruling === "uphold" && ruling.requirement !== undefined) lines.push(`  You must meet: ${clip(ruling.requirement, 500)} (no deviation is accepted for this issue).`);
		}
		lines.push("");
	}
	if (input.changeMethod !== undefined && input.changeMethod.length > 0) {
		lines.push("## Issues open for two rounds: change method", "Your answers to these have not settled them. Take a different approach and say which in your response:");
		for (const issue of input.changeMethod) lines.push(`- ${issue.key}: ${clip(issue.title, 200)}`);
		lines.push("Simulate instead of estimating, change the circuit or the layout, or — if the finding is wrong — log a deviation with evidence the critic can check. A third round goes to an independent arbiter.", "");
	}
	lines.push(...actionLines(input));
	if (feedback.length > 0) {
		lines.push("## Owner feedback to act on in this stage");
		for (const item of feedback) lines.push(`- ${clip(describeFeedback(item), 600)}`);
		lines.push("Close each with `resolve_feedback` (addressed or declined, with a note).", "");
	}
	if (input.note !== undefined) lines.push(input.note, "");
	if (input.state !== undefined && input.state !== "") lines.push(input.state, "");
	lines.push(
		"Fix each item, or log a `deviation` decision that explains why it is not followed. Update your progress note, then finish again.",
		"There is no round limit: keep going until the stage passes.",
	);
	const text = lines.join("\n");
	return text.length <= MAX_MESSAGE_BYTES ? text : `${text.slice(0, MAX_MESSAGE_BYTES - 120)}\n… (truncated; read the result files named above for the rest)`;
}

export interface StageBriefInput {
	/** The stage brief from the knowledge base. */
	readonly brief: string;
	readonly slug: string;
	readonly requirement: StageRequirement;
	readonly stageKey: string;
	readonly item?: string;
	readonly iteration: number;
	readonly specSummary?: string;
	readonly gateDecision?: GateDecision;
	readonly feedback: readonly Feedback[];
	readonly retryNote?: string;
	/** Blocking findings an earlier attempt of this stage left unanswered; `harness.review-package` requires a response to each. */
	readonly openFindings?: readonly RaisedFindingLine[];
}

/** The generator's first message for a stage: the knowledge-base brief plus what this run adds to it. */
export function stageBriefMessage(input: StageBriefInput): string {
	const dir = `reviews/${stageDirName(input.stageKey)}/`;
	const upstream = input.requirement.upstream ?? [];
	const lines = [
		input.brief.trim(),
		"",
		`## What the gate will require (${input.stageKey}, starting at round ${input.iteration})`,
		...requirementLines(input.slug, input.requirement, input.item),
		"When you finish, the checks run first, then the critics. `stage_status` shows what is still missing.",
		`Keep ${dir}progress.md current (## Now, ## Tried and abandoned, ## Next, ## For the critics) and update it before every finish.`,
		"There is no round limit. Ask for a critic review at a milestone with `request_review` even while checks still fail.",
		...(upstream.length === 0
			? []
			: [`If what blocks this stage lies in an earlier stage (${upstream.join(", ")}), call \`request_upstream_change\` with what must change there and the evidence, then finish: the run goes back to that stage and returns here.`]),
	];
	if (input.retryNote !== undefined) lines.push("", "## Guidance for this attempt", input.retryNote);
	if (input.openFindings !== undefined && input.openFindings.length > 0) {
		lines.push("", ...findingLines("Blocking findings left by the previous attempt", input.stageKey, input.openFindings));
	}
	if (input.gateDecision !== undefined) lines.push("", "## Owner's gate decision", "```json", clip(JSON.stringify(input.gateDecision, null, 1), 3000), "```");
	if (input.feedback.length > 0) {
		lines.push("", "## Open owner feedback to act on in this stage");
		for (const item of input.feedback) lines.push(`- ${clip(describeFeedback(item), 600)}`);
		lines.push("Close each with `resolve_feedback` (addressed or declined, with a note).");
	}
	if (input.specSummary !== undefined) lines.push("", "## Specification (start of spec/spec.md)", clip(input.specSummary, 4000));
	return lines.join("\n");
}

/** The state block of a continue message: what the stage has done, built from disk and the tool log, never from memory. */
export function stateBlock(input: {
	readonly stageKey: string;
	readonly decisions: readonly DecisionEntry[];
	readonly written: readonly string[];
	readonly errors: readonly { readonly tool: string; readonly message: string; readonly count: number }[];
	readonly progressNote?: string;
}): string {
	const lines = ["## Stage state (built by the harness from disk)"];
	const own = input.decisions.filter((entry) => entry.stageKey === input.stageKey);
	if (own.length > 0) {
		lines.push(`Decisions logged in this stage (${own.length}):`);
		for (const entry of own.slice(-25)) {
			lines.push(`- ${entry.id} (${entry.kind}) ${clip(entry.title, 140)}`);
			for (const alternative of entry.alternatives?.slice(0, 2) ?? []) lines.push(`  rejected: ${clip(alternative.option, 100)} — ${clip(alternative.rejectedBecause, 140)}`);
		}
	}
	if (input.written.length > 0) {
		const shown = input.written.slice(-40);
		lines.push(`Files changed in this stage${input.written.length > shown.length ? ` (last ${shown.length} of ${input.written.length})` : ""}: ${shown.join(", ")}`);
	}
	if (input.errors.length > 0) {
		lines.push("Tool calls that failed in this stage (do not repeat them unchanged):");
		for (const error of [...input.errors].sort((a, b) => b.count - a.count).slice(0, 12)) lines.push(`- ${error.tool} ×${error.count}: ${clip(error.message, 200)}`);
	}
	if (input.progressNote !== undefined && input.progressNote.trim() !== "") {
		lines.push(`Your progress note (reviews/${stageDirName(input.stageKey)}/progress.md):`, clip(input.progressNote.trim(), 3000));
	}
	return lines.length === 1 ? "" : lines.join("\n");
}
