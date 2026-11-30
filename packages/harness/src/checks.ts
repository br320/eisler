import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { countIssues } from "@eisler/contracts";
import type {
	Budgets,
	CheckContext,
	CheckDefinition,
	CheckIssue,
	CheckResult,
	FeatureEntry,
	GatePackage,
	IntakeQuestion,
	ProjectBom,
	ProjectPaths,
	SpecAssumption,
	StageRequirement,
} from "@eisler/contracts";
import { readJson } from "@eisler/store";
import {
	checksRel,
	listFeedback,
	previousBlockingFindings,
	readDecisions,
	readResponses,
	readText,
	responseTo,
	reviewIterations,
	reviewsRel,
} from "./project-files.js";
import { DEFAULT_STAGES, artifactPresence, dependencyProblems, isNonEmptyFile, parseStageKey } from "./stages.js";

type IssueSink = (code: string, message: string, path?: string, severity?: CheckIssue["severity"]) => void;

async function runCheck(id: string, title: string, body: (issue: IssueSink) => Promise<string | undefined>): Promise<CheckResult> {
	const startedAt = new Date();
	const issues: CheckIssue[] = [];
	const sink: IssueSink = (code, message, path, severity = "error") => {
		issues.push({ code, severity, message, ...(path === undefined ? {} : { at: { path } }) });
	};
	const note = await body(sink);
	const counts = countIssues(issues);
	return {
		checkId: id,
		title,
		status: counts.error > 0 ? "fail" : "pass",
		summary: counts.error > 0 ? `${counts.error} problem(s): ${issues.find((i) => i.severity === "error")?.message}` : (note ?? "ok"),
		issues,
		counts,
		startedAt: startedAt.toISOString(),
		durationMs: Date.now() - startedAt.getTime(),
		tool: "eisler harness",
	};
}

/** Reads a JSON file for a check; reports a missing or unreadable file as an issue and returns undefined. */
async function loadJson<T>(project: ProjectPaths, rel: string, issue: IssueSink): Promise<T | undefined> {
	try {
		const value = await readJson<T>(`${project.root}/${rel}`);
		if (value === undefined) issue("missing-file", `${rel} does not exist`, rel);
		return value;
	} catch (error) {
		issue("invalid-json", `${rel} is not valid JSON: ${(error as Error).message}`, rel);
		return undefined;
	}
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Reports each named field of `value` that is not a non-empty string. */
function requireText(value: Record<string, unknown>, fields: readonly string[], where: string, rel: string, issue: IssueSink): void {
	for (const field of fields) {
		if (!isText(value[field])) issue("invalid-field", `${where}: "${field}" must be a non-empty string`, rel);
	}
}

function artifactsCheck(stages: readonly StageRequirement[]): CheckDefinition {
	return {
		id: "harness.artifacts",
		title: "Required artifacts exist",
		description: "Every required artifact pattern of the stage matches at least one non-empty file.",
		run: (context) =>
			runCheck("harness.artifacts", "Required artifacts exist", async (issue) => {
				const { stage, item } = parseStageKey(context.stageKey);
				const requirement = stages.find((s) => s.stage === stage);
				if (requirement === undefined) {
					issue("unknown-stage", `No stage requirement for "${context.stageKey}"`);
					return undefined;
				}
				const presence = await artifactPresence(context.project, requirement, item);
				for (const artifact of presence) {
					if (artifact.files.length === 0) issue("missing-artifact", `Missing or empty: ${artifact.pattern} (${artifact.description})`, artifact.pattern);
				}
				return `${presence.length} required artifact(s) present`;
			}),
	};
}

const specShapeCheck: CheckDefinition = {
	id: "harness.spec-shape",
	title: "Spec files have the agreed shape",
	description: "assumptions.json, questions.json and features.json validate; every assumption is in the decision log.",
	run: (context) =>
		runCheck("harness.spec-shape", "Spec files have the agreed shape", async (issue) => {
			const { project } = context;
			const assumptions = await loadJson<SpecAssumption[]>(project, "spec/assumptions.json", issue);
			if (assumptions !== undefined && !Array.isArray(assumptions)) issue("invalid-shape", "spec/assumptions.json must be an array", "spec/assumptions.json");
			else if (assumptions !== undefined) {
				const logged = (await readDecisions(project)).filter((d) => d.kind === "assumption");
				assumptions.forEach((assumption, index) => {
					const where = `spec/assumptions.json[${index}]`;
					if (!isRecord(assumption)) return issue("invalid-shape", `${where} must be an object`, "spec/assumptions.json");
					requireText(assumption, ["id", "statement", "basis", "risk"], where, "spec/assumptions.json", issue);
					const id = assumption.id;
					const matched = isText(id) && logged.some((d) => d.key === id || d.title.includes(id) || d.decision.includes(id));
					if (!matched) issue("assumption-not-logged", `${where}: no decision-log entry of kind "assumption" names ${String(id)} (use it as the key)`, "decisions/log.jsonl");
				});
			}

			const questions = await loadJson<IntakeQuestion[]>(project, "spec/questions.json", issue);
			if (questions !== undefined && !Array.isArray(questions)) issue("invalid-shape", "spec/questions.json must be an array", "spec/questions.json");
			else if (questions !== undefined) {
				if (questions.length > 3) issue("too-many-questions", `spec/questions.json has ${questions.length} questions; at most 3 are allowed`, "spec/questions.json");
				questions.forEach((question, index) => {
					const where = `spec/questions.json[${index}]`;
					if (!isRecord(question)) return issue("invalid-shape", `${where} must be an object`, "spec/questions.json");
					requireText(question, ["id", "question", "default", "impact"], where, "spec/questions.json", issue);
				});
			}

			const features = await loadJson<FeatureEntry[]>(project, "spec/features.json", issue);
			if (features !== undefined && (!Array.isArray(features) || features.length === 0)) {
				issue("invalid-shape", "spec/features.json must be a non-empty array", "spec/features.json");
			} else if (features !== undefined) {
				const seen = new Set<string>();
				features.forEach((feature, index) => {
					const where = `spec/features.json[${index}]`;
					if (!isRecord(feature)) return issue("invalid-shape", `${where} must be an object`, "spec/features.json");
					requireText(feature, ["id", "title", "summary"], where, "spec/features.json", issue);
					const id = String(feature.id);
					if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) issue("invalid-field", `${where}: id "${id}" must be kebab-case`, "spec/features.json");
					if (seen.has(id)) issue("duplicate-id", `${where}: id "${id}" is used twice`, "spec/features.json");
					seen.add(id);
					const deps = feature.dependsOn;
					if (deps !== undefined && (!Array.isArray(deps) || deps.some((dep) => typeof dep !== "string"))) {
						issue("invalid-field", `${where}: dependsOn must be an array of feature ids`, "spec/features.json");
					}
				});
				const wellFormed = features.filter((feature) => isRecord(feature) && (feature.dependsOn === undefined || (Array.isArray(feature.dependsOn) && feature.dependsOn.every((dep) => typeof dep === "string"))));
				for (const problem of dependencyProblems(wellFormed.map((feature) => ({ id: String(feature.id), ...(feature.dependsOn === undefined ? {} : { dependsOn: feature.dependsOn }) })))) {
					issue("invalid-dependency", `spec/features.json: ${problem}`, "spec/features.json");
				}
			}
			return undefined;
		}),
};

/** Status of the newest run of an analysis, or undefined when it has no readable run. */
async function latestAnalysisStatus(project: ProjectPaths, analysisId: string): Promise<string | undefined> {
	const runsDir = `${project.analysis}/${analysisId}/runs`;
	let runIds: string[];
	try {
		runIds = await readdir(runsDir);
	} catch {
		return undefined;
	}
	let latest: { at: string; status: string } | undefined;
	for (const runId of runIds.sort()) {
		let result: { status?: string; startedAt?: string; endedAt?: string } | undefined;
		try {
			result = await readJson(`${runsDir}/${runId}/result.json`);
		} catch {
			result = undefined;
		}
		if (result?.status === undefined) continue;
		const at = result.endedAt ?? result.startedAt ?? "";
		if (latest === undefined || at >= latest.at) latest = { at, status: result.status };
	}
	return latest?.status;
}

const budgetsCheck: CheckDefinition = {
	id: "harness.budgets",
	title: "Cost, area and thermal budgets hold",
	description: "budgets.json validates, agrees with the BOM total, fits the area and rests on passing thermal analyses.",
	run: (context) =>
		runCheck("harness.budgets", "Cost, area and thermal budgets hold", async (issue) => {
			const { project } = context;
			const rel = "concept/budgets.json";
			const budgets = await loadJson<Budgets>(project, rel, issue);
			if (budgets === undefined) return undefined;
			if (!isRecord(budgets) || !isRecord(budgets.cost) || !isRecord(budgets.area) || !isRecord(budgets.thermal)) {
				issue("invalid-shape", `${rel} must have "cost", "area" and "thermal" objects`, rel);
				return undefined;
			}
			const { cost, area, thermal } = budgets;
			if (!isNumber(cost.estimatedUnit)) issue("invalid-field", `${rel}: cost.estimatedUnit must be a number`, rel);
			if (!isText(cost.currency)) issue("invalid-field", `${rel}: cost.currency must be a non-empty string`, rel);
			if (!isNumber(cost.quantity)) issue("invalid-field", `${rel}: cost.quantity must be a number`, rel);
			if (!isNumber(area.availableMm2) || !isNumber(area.requiredMm2)) issue("invalid-field", `${rel}: area.availableMm2 and area.requiredMm2 must be numbers`, rel);
			if (!isText(area.basis)) issue("invalid-field", `${rel}: area.basis must say how the area was estimated`, rel);
			if (!isNumber(thermal.ambientC)) issue("invalid-field", `${rel}: thermal.ambientC must be a number`, rel);
			if (!Array.isArray(thermal.analyses)) issue("invalid-field", `${rel}: thermal.analyses must be an array of analysis ids`, rel);

			const bom = await loadJson<ProjectBom>(project, "concept/bom.json", issue);
			const bomTotal = bom?.totals?.unitCost;
			if (bom !== undefined && isNumber(cost.estimatedUnit)) {
				if (!isNumber(bomTotal)) issue("bom-total-missing", "concept/bom.json has no totals.unitCost to compare the estimate with", "concept/bom.json");
				else {
					const expected = bomTotal + (isNumber(cost.otherUnit) ? cost.otherUnit : 0);
					if (Math.abs(expected - cost.estimatedUnit) > 0.01) {
						issue("cost-mismatch", `${rel}: cost.estimatedUnit ${cost.estimatedUnit} differs from BOM total ${bomTotal} + otherUnit ${cost.otherUnit ?? 0} = ${expected}`, rel);
					}
				}
				if (bom.totals?.currency !== undefined && bom.totals.currency !== cost.currency) {
					issue("currency-mismatch", `${rel}: currency ${cost.currency} differs from the BOM's ${bom.totals.currency}`, rel);
				}
				if (bom.quantityBuilt !== cost.quantity) issue("quantity-mismatch", `${rel}: cost.quantity ${cost.quantity} differs from the BOM's quantityBuilt ${bom.quantityBuilt}`, rel);
			}
			if (isNumber(area.requiredMm2) && isNumber(area.availableMm2) && area.requiredMm2 > area.availableMm2) {
				issue("area-exceeded", `${rel}: required area ${area.requiredMm2} mm2 exceeds the available ${area.availableMm2} mm2`, rel);
			}
			for (const analysisId of Array.isArray(thermal.analyses) ? thermal.analyses : []) {
				const status = await latestAnalysisStatus(project, String(analysisId));
				if (status === undefined) issue("analysis-missing", `${rel}: thermal analysis "${analysisId}" has no run result`, `analysis/${analysisId}`);
				else if (status !== "ok") issue("analysis-not-ok", `${rel}: latest run of thermal analysis "${analysisId}" has status "${status}"`, `analysis/${analysisId}`);
			}
			if (isNumber(cost.targetUnit) && isNumber(cost.estimatedUnit) && cost.estimatedUnit > cost.targetUnit) {
				issue("cost-over-target", `Estimated unit cost ${cost.estimatedUnit} exceeds the target ${cost.targetUnit} ${cost.currency}; the owner decides at the gate`, rel, "warning");
			}
			return undefined;
		}),
};

const gatePackageCheck: CheckDefinition = {
	id: "harness.gate-package",
	title: "Gate package is complete",
	description: "gate/package.json validates; every item is a proposal; open questions, the BOM and a budget item are present.",
	run: (context) =>
		runCheck("harness.gate-package", "Gate package is complete", async (issue) => {
			const { project } = context;
			const rel = "gate/package.json";
			const gate = await loadJson<GatePackage>(project, rel, issue);
			if (gate === undefined) return undefined;
			if (!isRecord(gate) || !Array.isArray(gate.items)) {
				issue("invalid-shape", `${rel} must be an object with an "items" array`, rel);
				return undefined;
			}
			if (gate.schema !== 1) issue("invalid-field", `${rel}: schema must be 1`, rel);
			if (gate.project !== project.slug) issue("invalid-field", `${rel}: project must be "${project.slug}"`, rel);
			if (!isNumber(gate.round) || gate.round < 1) issue("invalid-field", `${rel}: round must be a number >= 1`, rel);
			if (!isText(gate.summary)) issue("invalid-field", `${rel}: summary must be a non-empty string`, rel);

			let features: FeatureEntry[] = [];
			try {
				features = (await readJson<FeatureEntry[]>(`${project.spec}/features.json`)) ?? [];
			} catch {
				issue("invalid-json", "spec/features.json is not valid JSON", "spec/features.json");
			}
			const kinds = ["decision", "assumption", "question", "bom", "budget", "risk"];
			const ids = new Set<string>();
			gate.items.forEach((item, index) => {
				const where = `${rel} items[${index}]`;
				if (!isRecord(item)) return issue("invalid-shape", `${where} must be an object`, rel);
				requireText(item, ["id", "title"], where, rel, issue);
				if (!kinds.includes(String(item.kind))) issue("invalid-field", `${where}: kind must be one of ${kinds.join(", ")}`, rel);
				if (!isText(item.proposal)) issue("open-question", `${where}: "proposal" is empty; every gate item must say what will be done if approved`, rel);
				if (ids.has(String(item.id))) issue("duplicate-id", `${where}: id "${String(item.id)}" is used twice`, rel);
				ids.add(String(item.id));
				if (item.feature !== undefined && !features.some((f) => f.id === item.feature)) {
					issue("unknown-feature", `${where}: feature "${String(item.feature)}" is not in spec/features.json`, rel);
				}
			});
			if (!gate.items.some((item) => item?.kind === "budget")) issue("no-budget-item", `${rel} has no item of kind "budget"`, rel);

			let questions: IntakeQuestion[] = [];
			try {
				questions = (await readJson<IntakeQuestion[]>(`${project.spec}/questions.json`)) ?? [];
			} catch {
				questions = [];
			}
			for (const question of Array.isArray(questions) ? questions : []) {
				if (isText(question.answer)) continue;
				const listed = gate.items.some((item) => item?.kind === "question" && (item.id === question.id || `${item.title} ${item.proposal}`.includes(question.id)));
				if (!listed) issue("question-not-listed", `${rel}: unanswered intake question ${question.id} is not a gate item of kind "question"`, rel);
			}
			const bomPath = isRecord(gate.bom) ? gate.bom.path : undefined;
			if (!isText(bomPath)) issue("invalid-field", `${rel}: bom.path must name the BOM file`, rel);
			else if (bomPath.includes("..") || !(await isNonEmptyFile(`${project.root}/${bomPath}`))) issue("bom-missing", `${rel}: bom path "${bomPath}" does not exist`, rel);
			return undefined;
		}),
};

const reviewPackageCheck: CheckDefinition = {
	id: "harness.review-package",
	title: "Review package is ready",
	description: "The review package exists and cites a logged decision; earlier blocking findings each have a response.",
	run: (context) =>
		runCheck("harness.review-package", "Review package is ready", async (issue) => {
			const { project, stageKey } = context;
			const rel = reviewsRel(stageKey, "package.md");
			const text = await readText(`${project.root}/${rel}`);
			const decisions = await readDecisions(project);
			if (text === undefined || text.trim() === "") {
				issue("package-missing", `${rel} is missing or empty; write the review package (decisions with ids, alternatives, calculations)`, rel);
			} else {
				const cited = [...text.matchAll(/\bD-\d+\b/g)].map((m) => m[0]);
				if (!cited.some((id) => decisions.some((d) => d.id === id))) {
					issue("no-decision-cited", `${rel} cites no decision id (D-nnnn) that exists in decisions/log.jsonl`, rel);
				}
			}

			// Outside a gate round the context may carry no iteration: the round after the newest reviewed one is assumed.
			const iteration = context.iteration ?? ((await reviewIterations(project, stageKey)).at(-1) ?? 0) + 1;
			const raised = await previousBlockingFindings(project, stageKey, iteration);
			if (raised.length === 0) return undefined;
			const responsesRel = reviewsRel(stageKey, "responses.json");
			const responses = await readResponses(`${project.root}/${responsesRel}`);
			if (responses === undefined) {
				issue("responses-missing", `${responsesRel} must be a FindingResponse[] answering the ${raised.length} blocking finding(s) of iteration ${raised[0]?.iteration}`, responsesRel);
				return undefined;
			}
			for (const finding of raised) {
				const label = `${finding.critic} finding ${finding.finding.id} of iteration ${finding.iteration}`;
				const response = responseTo(responses, finding);
				if (response === undefined) {
					issue("finding-unanswered", `${responsesRel} has no response to ${label}`, responsesRel);
				} else if (response.action !== "fixed" && response.action !== "deviation") {
					issue("invalid-field", `${responsesRel}: response to ${label} must have action "fixed" or "deviation"`, responsesRel);
				} else if (!isText(response.note)) {
					issue("invalid-field", `${responsesRel}: response to ${label} needs a note`, responsesRel);
				} else if (response.action === "deviation" && !decisions.some((d) => d.id === response.decisionId && d.kind === "deviation")) {
					issue("deviation-not-logged", `${responsesRel}: deviation for ${label} must name a decision of kind "deviation" (got ${response.decisionId ?? "none"})`, responsesRel);
				}
			}
			return undefined;
		}),
};

const feedbackResolvedCheck: CheckDefinition = {
	id: "harness.feedback-resolved",
	title: "Owner feedback is resolved",
	description: "No feedback delivered to the stage being checked is still waiting for resolve_feedback.",
	run: (context) =>
		runCheck("harness.feedback-resolved", "Owner feedback is resolved", async (issue) => {
			for (const item of await listFeedback(context.project)) {
				if (item.status === "delivered" && item.deliveredTo === context.stageKey) {
					issue("feedback-open", `Feedback ${item.id} on ${item.target.path} is not resolved: "${item.text}". Act on it, then call resolve_feedback.`, `feedback/${item.id}.json`);
				}
			}
			return undefined;
		}),
};

/** Sections of a progress note (`reviews/<stage>/progress.md`); a missing one is a warning. */
export const PROGRESS_NOTE_SECTIONS = ["## Now", "## Tried and abandoned", "## Next", "## For the critics"] as const;

/**
 * The generator's progress note: present, and changed since the previous round. It carries what context
 * compaction would lose (above all what was tried and why it failed), and the critics read it.
 */
const progressNoteCheck: CheckDefinition = {
	id: "harness.progress-note",
	title: "Progress note is current",
	description: "reviews/<stage>/progress.md exists, has the sections Now, Tried and abandoned, Next and For the critics, and changed since the previous round.",
	run: async (context) => {
		const rel = reviewsRel(context.stageKey, "progress.md");
		let sha256: string | undefined;
		const result = await runCheck("harness.progress-note", "Progress note is current", async (issue) => {
			const text = await readText(`${context.project.root}/${rel}`);
			if (text === undefined || text.trim() === "") {
				issue("progress-note-missing", `${rel} is missing or empty. Write it with write_file before you finish: ${PROGRESS_NOTE_SECTIONS.join(", ")}.`, rel);
				return undefined;
			}
			sha256 = createHash("sha256").update(text).digest("hex");
			for (const section of PROGRESS_NOTE_SECTIONS) {
				if (!text.includes(section)) issue("progress-note-section", `${rel} has no "${section}" section`, rel, "warning");
			}
			if (context.iteration !== undefined && context.iteration > 1) {
				const previous = await readJson<CheckResult>(`${context.project.root}/${checksRel(context.stageKey, context.iteration - 1, "harness.progress-note.json")}`).catch(() => undefined);
				const before = (previous?.data as { sha256?: unknown } | undefined)?.sha256;
				if (before === sha256) {
					issue("progress-note-unchanged", `${rel} is unchanged since round ${context.iteration - 1}. Update it: what you did this round, what you tried and abandoned and why, what comes next.`, rel);
				}
			}
			return `${rel} is current (${text.length} characters)`;
		});
		return sha256 === undefined ? result : { ...result, data: { sha256 } };
	},
};

/** The harness's own checks for a given stage table. */
export function createHarnessChecks(stages: readonly StageRequirement[]): readonly CheckDefinition[] {
	return [artifactsCheck(stages), specShapeCheck, budgetsCheck, gatePackageCheck, reviewPackageCheck, feedbackResolvedCheck, progressNoteCheck];
}

/** The harness checks for `DEFAULT_STAGES`. */
export const harnessChecks: readonly CheckDefinition[] = createHarnessChecks(DEFAULT_STAGES);

export interface StageCheckRun {
	readonly results: readonly CheckResult[];
	/** Ids named by the stage for which no check is registered (reported as `error` results too). */
	readonly missing: readonly string[];
}

/** Check ids a stage instance runs, in order: the stage's own, then those the harness always adds. */
export function stageCheckIds(requirement: StageRequirement): string[] {
	const ids = [...requirement.checks];
	if (requirement.critics.includes("design-review") && !ids.includes("harness.review-package")) ids.push("harness.review-package");
	if (!ids.includes("harness.feedback-resolved")) ids.push("harness.feedback-resolved");
	return ids;
}

/** Runs every check of a stage (never fail-fast). A missing or throwing check yields an `error` result. */
export async function runStageChecks(checks: ReadonlyMap<string, CheckDefinition>, requirement: StageRequirement, context: CheckContext): Promise<StageCheckRun> {
	const results: CheckResult[] = [];
	const missing: string[] = [];
	for (const id of stageCheckIds(requirement)) {
		const check = checks.get(id);
		const startedAt = new Date();
		const failed = (summary: string): CheckResult => ({
			checkId: id,
			title: check?.title ?? id,
			status: "error",
			summary,
			issues: [{ code: "check-error", severity: "error", message: summary }],
			counts: { error: 1, warning: 0, info: 0, excluded: 0 },
			startedAt: startedAt.toISOString(),
			durationMs: Date.now() - startedAt.getTime(),
		});
		if (check === undefined) {
			missing.push(id);
			results.push(failed(`No check with id "${id}" is registered with the harness`));
			continue;
		}
		try {
			results.push(await check.run(context));
		} catch (error) {
			results.push(failed(`Check "${id}" threw: ${(error as Error).message}`));
		}
	}
	return { results, missing };
}
