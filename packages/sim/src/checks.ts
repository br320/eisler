import { countIssues } from "@eisler/contracts";
import type { AnalysisSummary, CheckDefinition, CheckIssue, CheckResult } from "@eisler/contracts";
import type { Sim, ToolVersions } from "./sim.js";
import { stageInScope } from "./stages.js";

const CHECK_ID = "sim.analyses";
const TITLE = "Analyses are current and pass";

function runtimeAvailable(summary: AnalysisSummary, versions: ToolVersions): boolean {
	const runtime = summary.definition.runtime;
	if (runtime === "builtin-thermal") return true;
	if (runtime === "node") return !versions.node.startsWith("unavailable");
	return versions[runtime] !== undefined;
}

/** The reason an analysis does not count as proven, or undefined when its latest run is `ok` and current. */
function problemOf(summary: AnalysisSummary): { code: string; message: string } | undefined {
	const { definition, latest } = summary;
	const name = `Analysis "${definition.id}" (${definition.title})`;
	if (!latest) return { code: "analysis-not-run", message: `${name} has never been run.` };
	if (summary.stale) return { code: "analysis-stale", message: `${name} is stale: its inputs or the files it depends on changed after run ${latest.runId}. Re-run it.` };
	if (latest.status === "error") return { code: "analysis-error", message: `${name} could not be evaluated in run ${latest.runId}: ${(latest.error ?? "see log.txt").split("\n")[0]}` };
	if (latest.status === "failed") {
		const failed = latest.assertions.filter((assertion) => !assertion.pass).map((assertion) => `${assertion.id} (actual ${assertion.actual}, limit ${assertion.limit})`);
		return { code: "analysis-failed", message: `${name} fails in run ${latest.runId}: ${failed.join("; ")}` };
	}
	return undefined;
}

/**
 * `sim.analyses`: every analysis in scope of the stage has a latest run that is `ok` and not stale. The check never
 * runs an analysis itself; it reports `error` when one needs a run and its runtime is not installed.
 */
export function createChecks(sim: Sim): CheckDefinition[] {
	const analyses: CheckDefinition = {
		id: CHECK_ID,
		title: TITLE,
		description:
			"Every analysis defined for this stage or an earlier one (or for no stage) has a latest run that is ok and was made against the current inputs. Does not decide which analyses a design needs.",
		async run(context): Promise<CheckResult> {
			const startedAt = `${new Date().toISOString().slice(0, 19)}Z`;
			const clock = performance.now();
			const finish = (status: CheckResult["status"], summary: string, issues: CheckIssue[]): CheckResult => ({
				checkId: CHECK_ID,
				title: TITLE,
				status,
				summary,
				issues,
				counts: countIssues(issues),
				startedAt,
				durationMs: Math.round(performance.now() - clock),
				tool: "eisler sim",
			});
			let inScope: AnalysisSummary[];
			let versions: ToolVersions;
			try {
				inScope = (await sim.list(context.project)).filter((summary) => stageInScope(summary.definition.stageKey, context.stageKey));
				versions = await sim.toolVersions();
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return finish("error", `Could not read the project's analyses: ${message}`, [{ code: "analyses-unreadable", severity: "error", message }]);
			}
			if (inScope.length === 0) {
				return finish("pass", "No analyses are defined for this stage.", [
					{ code: "no-analyses", severity: "info", message: "No analysis is defined for this stage or an earlier one. Whether the stage needs one is for the reviewers to judge." },
				]);
			}
			const issues: CheckIssue[] = [];
			let runtimeMissing = 0;
			let unproven = 0;
			for (const summary of inScope) {
				const at = { path: `analysis/${summary.definition.id}/definition.json` };
				if (summary.loadError !== undefined) {
					// The definition shown is a placeholder, so nothing else (status, runtime) can be said about this analysis.
					unproven += 1;
					issues.push({ code: "analysis-unreadable", severity: "error", message: `Analysis "${summary.definition.id}" could not be loaded: ${summary.loadError}. Repair or remove the file, then run the analysis again.`, at: { path: `analysis/${summary.definition.id}` } });
					continue;
				}
				const problem = problemOf(summary);
				if (!problem) {
					// Proven as far as this check goes, but a run without assertions has not tested anything against a limit.
					if (summary.latest?.assertions.length === 0) {
						issues.push({ code: "analysis-no-assertions", severity: "warning", message: `Analysis "${summary.definition.id}" (${summary.definition.title}) is current and ok but makes no assertion, so it compares nothing with a limit.`, at });
					}
					continue;
				}
				unproven += 1;
				issues.push({ code: problem.code, severity: "error", message: problem.message, at });
				if (!runtimeAvailable(summary, versions)) {
					runtimeMissing += 1;
					issues.push({ code: "runtime-missing", severity: "error", message: `Analysis "${summary.definition.id}" needs the "${summary.definition.runtime}" runtime, which is not available on this machine, so it cannot be re-run here.`, at });
				}
			}
			if (runtimeMissing > 0) return finish("error", `${runtimeMissing} analysis runtime(s) missing; ${unproven} of ${inScope.length} analyses are not proven.`, issues);
			if (unproven > 0) return finish("fail", `${unproven} of ${inScope.length} analyses are not run, stale, failing, in error or unreadable.`, issues);
			return finish("pass", `${inScope.length} analyses are current and pass.`, issues);
		},
	};
	return [analyses];
}
