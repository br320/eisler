import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { countIssues, statusRank } from "@eisler/contracts";
import type { CheckContext, CheckDefinition, CheckIssue, CheckResult, CheckStatus, JsonValue, LibraryItemKind, ProjectPaths, ReleaseManifest, StatusReport } from "@eisler/contracts";
import { pinPadAgreement, readFootprint, readSymbolFile } from "@eisler/kicad-lib";
import type { Parts } from "@eisler/parts";
import { readJson } from "@eisler/store";
import { reportItems, sameReport } from "./report.js";
import type { Verification } from "./verification.js";

const LOCK_PATH = "kicad/lib/lock.json";
const ALL_KINDS: readonly LibraryItemKind[] = ["symbol", "footprint", "model3d"];

const error = (code: string, message: string, path?: string): CheckIssue => ({ code, severity: "error", message, ...(path ? { at: { path } } : {}) });

/** Which item kinds a stage must have at the minimum status: symbols once the schematic exists, the rest once they are placed. */
export function kindsForStage(stageKey: string): readonly LibraryItemKind[] {
	const stage = stageKey.split(":")[0];
	if (stage === "schematic") return ["symbol"];
	if (stage === "placement") return ["footprint", "model3d"];
	return ALL_KINDS;
}

/** The release directory that counts: the newest manifest's, or the last by name while no manifest exists. */
async function newestRevision(project: ProjectPaths): Promise<string | undefined> {
	let names: string[];
	try {
		names = (await readdir(project.release, { withFileTypes: true })).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name);
	} catch (failure) {
		if ((failure as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw failure;
	}
	let newest: { name: string; createdAt: string } | undefined;
	for (const name of names) {
		const manifest = await readJson<ReleaseManifest>(join(project.release, name, "manifest.json")).catch(() => undefined);
		if (typeof manifest?.createdAt === "string" && (newest === undefined || manifest.createdAt > newest.createdAt)) newest = { name, createdAt: manifest.createdAt };
	}
	return newest?.name ?? names.sort().at(-1);
}

/** Pins of a part's symbol that have no pad on its footprint, read from the library. */
async function pinPadProblems(parts: Parts, ipn: string): Promise<string | undefined> {
	const record = await parts.get(ipn);
	if (!record) return undefined;
	const symbolFile = parts.itemFile({ kind: "symbol", name: record.symbol });
	const footprintFile = parts.itemFile({ kind: "footprint", name: record.footprint });
	if (!existsSync(symbolFile) || !existsSync(footprintFile)) return undefined; // reported as a draft item already
	const { missingPads } = pinPadAgreement(await readSymbolFile(symbolFile), readFootprint(await readFile(footprintFile, "utf8")));
	return missingPads.length > 0 ? `part ${ipn}: symbol ${record.symbol} pin(s) ${missingPads.join(", ")} have no pad of that number on footprint ${record.footprint}` : undefined;
}

async function releaseReportIssues(project: ProjectPaths, fresh: StatusReport): Promise<CheckIssue[]> {
	const revision = await newestRevision(project);
	if (revision === undefined) return [error("status-report-missing", "there is no release/<revision>/ directory yet, so no status report was written; build the release, then call status_report_write")];
	const path = `release/${revision}/status-report.json`;
	let written: StatusReport | undefined;
	try {
		written = await readJson<StatusReport>(join(project.release, revision, "status-report.json"));
	} catch (failure) {
		return [error("status-report-unreadable", failure instanceof Error ? failure.message : String(failure), path)];
	}
	if (written === undefined) return [error("status-report-missing", `${path} does not exist; call status_report_write with revision "${revision}"`, path)];
	if (!sameReport(written, fresh)) return [error("status-report-stale", `${path} no longer matches the library and the design (statuses, snapshot or parts changed since it was written); call status_report_write with revision "${revision}" again`, path)];
	return [];
}

async function statusIssues(v: Verification, context: CheckContext): Promise<{ issues: CheckIssue[]; report?: StatusReport }> {
	if (!existsSync(context.project.kicadLibLock)) return { issues: [error("missing-lock", `${LOCK_PATH} does not exist: the design has no library snapshot to report on; run library_sync`, LOCK_PATH)] };
	const report = await v.statusReport(context.project);
	const kinds = kindsForStage(context.stageKey);
	const issues: CheckIssue[] = [];
	for (const part of report.parts) {
		if (part.outOfDate) issues.push(error("snapshot-out-of-date", `part ${part.ipn}: the project snapshot differs from the library's current content; run library_sync, then check the design still fits`, LOCK_PATH));
		const mismatch = await pinPadProblems(v.parts, part.ipn);
		if (mismatch) issues.push(error("pin-pad-mismatch", mismatch));
	}
	for (const other of report.otherItems) {
		if (other.outOfDate) issues.push(error("snapshot-out-of-date", `${other.kind} ${other.name}: the project snapshot differs from the library's current content; run library_sync`, LOCK_PATH));
	}
	for (const entry of reportItems(report)) {
		const { status } = entry;
		if (!kinds.includes(status.kind) || statusRank(status.status) >= statusRank(v.minimumStatus)) continue;
		const users = entry.ipns.length > 0 ? ` (used by ${entry.ipns.join(", ")})` : "";
		const remedy = v.minimumStatus === "datasheet-verified" ? "have it verified with library_verify" : `it needs a person's attestation to reach ${v.minimumStatus}`;
		issues.push(error("below-minimum-status", `${status.kind} ${status.name} is ${status.status}, below the required ${v.minimumStatus}${users}; ${remedy}`, `library:${libraryPath(status.kind, status.name)}`));
	}
	if (context.stageKey.split(":")[0] === "release") issues.push(...(await releaseReportIssues(context.project, report)));
	return { issues, report };
}

function libraryPath(kind: LibraryItemKind, name: string): string {
	if (kind === "symbol") return `symbols/${name}.kicad_sym`;
	if (kind === "footprint") return `footprints/eisler.pretty/${name}.kicad_mod`;
	return `models/${name}.step`;
}

/** `verification.status`: everything the stage relies on is at or above the minimum status and the snapshot is current. */
export function createChecks(v: Verification): CheckDefinition[] {
	const id = "verification.status";
	const title = "Library release status";
	return [
		{
			id,
			title,
			description:
				"Every library item the stage relies on (symbols in schematic; footprints and 3D models in placement; everything otherwise) is at or above the minimum release status, the project snapshot matches the library, each part's symbol pins have pads on its footprint, and in the release stage release/<revision>/status-report.json exists and is current.",
			async run(context): Promise<CheckResult> {
				const started = Date.now();
				let issues: CheckIssue[];
				let report: StatusReport | undefined;
				let couldNotRun = false;
				try {
					({ issues, report } = await statusIssues(v, context));
				} catch (failure) {
					if (context.signal.aborted) throw failure;
					issues = [error("check-could-not-run", failure instanceof Error ? failure.message : String(failure))];
					couldNotRun = true;
				}
				const counts = countIssues(issues);
				const status: CheckStatus = couldNotRun ? "error" : counts.error > 0 ? "fail" : "pass";
				const kinds = kindsForStage(context.stageKey).join(", ");
				const summary = status === "pass" ? `every ${kinds} item is at least ${v.minimumStatus}${report ? ` (overall ${report.overall})` : ""}` : status === "fail" ? `${counts.error} problem(s): ${issues[0]?.message ?? ""}` : "the check could not run";
				return {
					checkId: id,
					stageKey: context.stageKey,
					title,
					status,
					summary,
					issues,
					counts,
					startedAt: new Date(started).toISOString(),
					durationMs: Date.now() - started,
					...(report ? { data: { overall: report.overall, counts: report.counts, minimumStatus: v.minimumStatus } as JsonValue } : {}),
				};
			},
		},
	];
}
