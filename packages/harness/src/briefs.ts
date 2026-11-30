import type { CheckResult, CriticKind, DecisionEntry, Feedback, Finding, FindingResponse, GateDecision, StageRequirement } from "@eisler/contracts";
import { criticStageNotes } from "@eisler/knowledge";
import { stageCheckIds } from "./checks.js";
import { describeFeedback } from "./project-files.js";
import { expandPattern, iterationName, stageDirName } from "./stages.js";

/** One of a critic's own earlier blocking findings with the generator's answer to it. */
export interface PriorFinding {
	readonly iteration: number;
	readonly finding: Finding;
	readonly response?: FindingResponse;
	/** The one decision a `deviation` response cites. */
	readonly decision?: DecisionEntry;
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
	/**
	 * Checks of this iteration that fail: non-empty only when the owner's "review even when checks fail" override
	 * sent the round to the critics anyway.
	 */
	readonly failingChecks?: readonly CheckResult[];
}

export interface CriticBrief {
	readonly text: string;
	/** What the critic was given, recorded in `Review.inputs`. */
	readonly inputs: readonly string[];
}

const MAX_MESSAGE_BYTES = 6000;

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

/** Tells a critic which checks still fail and that it is to diagnose them, not restate them. */
function knownFailureLines(checks: readonly CheckResult[], checkDir: string): string[] {
	if (checks.length === 0) return [];
	return [
		"",
		"## Deterministic checks that still fail",
		"The owner asked for your review although these checks fail. The stage cannot pass until they do. Treat them as known problems:",
		"find their causes in the design and propose concrete fixes as findings (what to change, where, and why it clears the check).",
		"Do not merely restate a check's messages; the generator already has them.",
		...failingCheckLines(checks, checkDir),
	];
}

function historyLines(history: readonly PriorFinding[]): string[] {
	if (history.length === 0) return [];
	const lines = [
		"",
		"## Your earlier blocking findings and the generator's responses",
		"For each one: confirm fixed, accept the deviation, or restate with reasons.",
	];
	for (const prior of history) {
		const { finding, response } = prior;
		lines.push(`- [iteration ${prior.iteration}] ${finding.id} (${finding.severity}) ${finding.title}: ${clip(finding.detail, 600)}`);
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
		`# ${kind === "blind" ? "Blind review" : "Design review"}: stage "${requirement.title}" (${stageKey}), iteration ${iteration}`,
		"",
		`Project "${slug}". Review whether the stage's work meets its requirement and the specification.`,
		...requirementLines(slug, requirement, item),
		"",
		"What you may read (through the read-only tools):",
		"- spec/spec.md, spec/assumptions.json, spec/features.json — the derived specification and its assumptions",
		`- ${checksDir} — the deterministic check results of this iteration (${failing.length === 0 ? "all passed" : `${failing.length} still failing, listed below`})`,
		"- the artifacts listed above and the design files they refer to",
		...knownFailureLines(failing, checksDir),
	];
	const notes = criticStageNotes(requirement.stage);
	if (notes !== undefined) lines.push("", notes);
	if (failing.length > 0) inputs.push("failing check results");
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
	"`blocker` and `major` findings send the work back; `minor` and `note` are recorded only.",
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
	const packagePath = `reviews/${stageDirName(input.stageKey)}/${iterationName(input.iteration)}/package.md`;
	lines.push(
		"",
		"## Review package",
		`- ${packagePath} — the generator's review package for this iteration (decisions with ids, alternatives, calculations)`,
		"- decisions/log.jsonl — the decision log the package cites",
		"Challenge the reasoning: are the decisions sound, the alternatives real, the calculations right?",
		...historyLines(input.history),
		...FINISH,
	);
	inputs.push(packagePath, "decisions/log.jsonl");
	return { text: lines.join("\n"), inputs };
}

type RaisedFindingLine = { readonly critic: CriticKind; readonly iteration: number; readonly finding: Finding };

export interface ContinueInput {
	readonly slug: string;
	readonly requirement: StageRequirement;
	readonly stageKey: string;
	readonly item?: string;
	/** The iteration the generator is now starting, and the cap. */
	readonly iteration: number;
	readonly maxIterations: number;
	readonly checks: readonly CheckResult[];
	/** Blocking findings of the round just reviewed (empty when the checks failed and no critic ran). */
	readonly findings: readonly RaisedFindingLine[];
	/** The critics reviewed this round although checks failed (the owner's override). */
	readonly reviewedDespiteChecks?: boolean;
	readonly feedback: readonly Feedback[];
	/** A critic that produced no review, when that is why the round is repeated. */
	readonly note?: string;
}

/** The blocking findings the generator must answer, with where the full reviews and the responses file are. */
function findingLines(heading: string, stageKey: string, findings: readonly RaisedFindingLine[]): string[] {
	const reviewDir = `reviews/${stageDirName(stageKey)}/${iterationName(Math.max(...findings.map((raised) => raised.iteration)))}/`;
	const lines = [`## ${heading} (full reviews: ${reviewDir})`];
	for (const { critic, iteration, finding } of findings) {
		lines.push(`- ${critic} ${finding.id} (${finding.severity}, iteration ${iteration}) ${finding.title}: ${clip(finding.detail, 500)}${anchorText(finding.at)}`);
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

/**
 * The message that sends the generator back to work. It always starts with the stage's requirement summary, the
 * iteration and the check status, so the facts the stage depends on survive compaction.
 */
export function continueMessage(input: ContinueInput): string {
	const { requirement, stageKey, checks, findings, feedback } = input;
	const failing = checks.filter((c) => c.status !== "pass");
	const checkDir = `checks/${stageDirName(stageKey)}/${iterationName(input.iteration - 1)}/`;
	const lines = [
		`# Stage "${requirement.title}" (${stageKey}) is not accepted yet — iteration ${input.iteration} / ${input.maxIterations}`,
		...requirementLines(input.slug, requirement, input.item),
		`Check status: ${checks.length === 0 ? "not run" : checks.map((c) => `${c.checkId}=${c.status}`).join(", ")}`,
		"",
	];
	if (failing.length > 0) {
		lines.push(
			input.reviewedDespiteChecks === true
				? "## Failing checks (the critics reviewed anyway, by the owner's override; the stage passes only once every check passes)"
				: "## Failing checks (critics run only after every check passes)",
		);
		lines.push(...failingCheckLines(failing, checkDir), "");
	}
	if (findings.length > 0) lines.push(...findingLines("Blocking review findings", stageKey, findings), "");
	if (feedback.length > 0) {
		lines.push("## Owner feedback to act on in this stage");
		for (const item of feedback) lines.push(`- ${clip(describeFeedback(item), 600)}`);
		lines.push("Close each with `resolve_feedback` (addressed or declined, with a note).", "");
	}
	if (input.note !== undefined) lines.push(input.note, "");
	lines.push("Fix each item, or log a `deviation` decision that explains why it is not followed, then finish again.");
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
	readonly maxIterations: number;
	readonly specSummary?: string;
	readonly gateDecision?: GateDecision;
	readonly feedback: readonly Feedback[];
	readonly retryNote?: string;
	/** Blocking findings an earlier attempt of this stage left unanswered; `harness.review-package` requires a response to each. */
	readonly openFindings?: readonly RaisedFindingLine[];
}

/** The generator's first message for a stage: the knowledge-base brief plus what this run adds to it. */
export function stageBriefMessage(input: StageBriefInput): string {
	const lines = [
		input.brief.trim(),
		"",
		`## What the gate will require (${input.stageKey}, iterations ${input.iteration}–${input.maxIterations})`,
		...requirementLines(input.slug, input.requirement, input.item),
		"When you finish, the checks run first, then the critics. `stage_status` shows what is still missing.",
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
