import { countIssues } from "@eisler/contracts";
import type { CheckDefinition, CheckIssue, CheckResult } from "@eisler/contracts";
import { stableStringify } from "@eisler/store";
import { buildSkeleton } from "./skeleton.js";
import { loadReport } from "./storage.js";
import { REPORT_FILE } from "./types.js";
import type { ReportDeps } from "./types.js";
import { validateReport } from "./validate.js";
import type { ReportProblem } from "./validate.js";

function issue(code: string, problem: ReportProblem): CheckIssue {
	const where = problem.slide === "" ? "" : `slide ${problem.slide}: `;
	return {
		code,
		severity: "error",
		message: `${where}${problem.problem}`,
		at: problem.slide === "" ? { path: REPORT_FILE } : { path: REPORT_FILE, anchor: { kind: "slide", slide: problem.slide } },
	};
}

/**
 * `report.valid`: the report validates (see `validateReport`) and its generated slides still say what the project
 * files say. The second part is what keeps facts "assembled by code": a generated slide that was edited by hand,
 * or that predates a change to its source files, differs from a fresh skeleton and fails; so does a report that
 * lacks a slide the files now produce (unless it was removed on purpose or a narrative slide took its id).
 */
export function createChecks(deps: ReportDeps): CheckDefinition[] {
	return [
		{
			id: "report.valid",
			title: "Report is complete, sourced and current",
			description:
				"report/report.json exists and is well formed; every fact block names an existing source; every number with a machine-readable source matches it; every section has a slide; no slide is overloaded; generated slides match the project files; index.html was rendered from the current report.json.",
			async run(context): Promise<CheckResult> {
				const startedAt = new Date().toISOString();
				const started = Date.now();
				const validation = await validateReport(context.project, { library: context.library, analyses: deps.analyses });
				const issues = validation.problems.map((problem) => issue("report-invalid", problem));
				const loaded = await loadReport(context.project);
				if (loaded.report !== undefined) {
					const fresh = new Map((await buildSkeleton(context.project, deps)).slides.map((slide) => [slide.id, slide]));
					// Ids the report holds (a narrative slide may have taken one over) or left out on purpose.
					const accounted = new Set([...loaded.report.slides.map((slide) => slide.id), ...(loaded.report.omitted ?? [])]);
					for (const id of fresh.keys()) {
						if (!accounted.has(id)) issues.push(issue("report-stale", { slide: id, problem: "is missing: the project files now produce this generated slide; run report_skeleton, then report_render" }));
					}
					for (const slide of loaded.report.slides.filter((candidate) => candidate.generated === true)) {
						const expected = fresh.get(slide.id);
						if (expected === undefined) issues.push(issue("report-stale", { slide: slide.id, problem: "is marked generated but the project files no longer produce it; run report_skeleton" }));
						else if (stableStringify(expected) !== stableStringify(slide)) issues.push(issue("report-stale", { slide: slide.id, problem: "generated slide differs from what the project files say now (edited by hand, or its sources changed); run report_skeleton, then report_render" }));
					}
				}
				const counts = countIssues(issues);
				return {
					checkId: "report.valid",
					stageKey: context.stageKey,
					title: "Report is complete, sourced and current",
					status: issues.length === 0 ? "pass" : "fail",
					summary: issues.length === 0 ? `${loaded.report?.slides.length ?? 0} slides, every fact sourced and current` : `${issues.length} problem(s): ${issues.slice(0, 3).map((entry) => entry.message).join(" | ")}${issues.length > 3 ? " | …" : ""}`,
					issues,
					counts,
					startedAt,
					durationMs: Date.now() - started,
					tool: "@eisler/report validateReport",
				};
			},
		},
	];
}
