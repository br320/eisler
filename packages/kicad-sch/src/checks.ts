import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { countIssues } from "@eisler/contracts";
import type { CheckDefinition, CheckIssue, CheckResult, JsonValue } from "@eisler/contracts";
import type { SchematicDeps } from "./editor.js";
import { LAYOUT_WAIVERS_FILE, layoutReport } from "./layout.js";
import type { LayoutIssue } from "./layout.js";

export const LAYOUT_CHECK_ID = "sch.layout";
const TITLE = "Schematic drafting (layout and readability)";

function toCheckIssue(issue: LayoutIssue): CheckIssue {
	const anchor = issue.box
		? { kind: "region" as const, x: issue.box.x1, y: issue.box.y1, width: issue.box.x2 - issue.box.x1, height: issue.box.y2 - issue.box.y1, sheet: issue.sheet }
		: { kind: "artifact" as const };
	return { code: issue.code, severity: issue.severity, message: `${issue.sheet}: ${issue.message} [waiver key: ${issue.key}]`, at: { path: issue.file, anchor }, ...(issue.waived ? { excluded: true } : {}) };
}

/** `sch.layout`: the drafting rules of `kb:design.schematic-layout` that can be measured. Fails on any unwaived error. */
export function createChecks(deps: SchematicDeps): CheckDefinition[] {
	return [
		{
			id: LAYOUT_CHECK_ID,
			title: TITLE,
			description:
				`Measures the drawn sheets: text printed over text, wires or parts (text extents from KiCad's own plot); parts joined only by local labels; diagonal wires and wires over parts; power symbols pointing the wrong way; decoupling far from its pin; empty sheets and block diagrams without connections; page use and title blocks. Errors fail; warnings are reported. A finding that is right on purpose is waived in kicad/${LAYOUT_WAIVERS_FILE} with its key and a reason.`,
			async run(context): Promise<CheckResult> {
				const startedAt = new Date();
				try {
					const report = await layoutReport(context.project, deps);
					const issues = report.issues.map(toCheckIssue);
					for (const key of report.staleWaivers) issues.push({ code: "stale-waiver", severity: "warning", message: `The waiver "${key}" in kicad/${LAYOUT_WAIVERS_FILE} matches no finding; remove it.`, at: { path: `kicad/${LAYOUT_WAIVERS_FILE}` } });
					const counts = countIssues(issues);
					const byCode = new Map<string, number>();
					for (const issue of report.issues) if (!issue.waived && issue.severity === "error") byCode.set(issue.code, (byCode.get(issue.code) ?? 0) + 1);
					const reportFile = join(context.project.state, "kicad", `${LAYOUT_CHECK_ID}.json`);
					await mkdir(join(context.project.state, "kicad"), { recursive: true });
					await writeFile(reportFile, `${JSON.stringify(report, null, 1)}\n`);
					return {
						checkId: LAYOUT_CHECK_ID,
						stageKey: context.stageKey,
						title: TITLE,
						status: counts.error > 0 ? "fail" : "pass",
						summary:
							counts.error > 0
								? `${counts.error} drafting error(s): ${[...byCode].map(([code, count]) => `${count} ${code}`).join(", ")}; ${counts.warning} warning(s). Run sch_layout_check (render: true) to see them marked on the sheets.`
								: `no drafting errors; ${counts.warning} warning(s), ${counts.excluded} waived`,
						issues,
						counts,
						startedAt: startedAt.toISOString(),
						durationMs: Date.now() - startedAt.getTime(),
						rawReport: relative(context.project.root, reportFile).split("\\").join("/"),
						data: { sheets: report.sheets } as unknown as JsonValue,
					};
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					const issues: CheckIssue[] = [{ code: "layout-check-error", severity: "error", message }];
					return { checkId: LAYOUT_CHECK_ID, stageKey: context.stageKey, title: TITLE, status: "error", summary: `The layout check could not run: ${message}`, issues, counts: countIssues(issues), startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime() };
				}
			},
		},
	];
}
