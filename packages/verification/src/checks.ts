import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { STAGE_IDS, countIssues, statusRank } from "@eisler/contracts";
import type { CheckContext, CheckDefinition, CheckIssue, CheckResult, CheckStatus, JsonValue, LibraryItemKind, LibraryItemRef, ProjectPaths, ReleaseManifest, StageId, StatusReport, UnsettledCheck } from "@eisler/contracts";
import { pinPadAgreement, readFootprint, readSymbolFile } from "@eisler/kicad-lib";
import type { Parts } from "@eisler/parts";
import { readJson } from "@eisler/store";
import { assess } from "./assess.js";
import { coverageCheck, libraryPath } from "./coverage.js";
import { reportItems, sameReport } from "./report.js";
import { waiverFor } from "./waivers.js";
import type { Verification } from "./verification.js";

const LOCK_PATH = "kicad/lib/lock.json";
const ALL_KINDS: readonly LibraryItemKind[] = ["symbol", "footprint", "model3d"];

const error = (code: string, message: string, path?: string): CheckIssue => ({ code, severity: "error", message, ...(path ? { at: { path } } : {}) });

/**
 * Which item kinds a stage must have at the minimum status: symbols once the schematic exists, the rest once they
 * are placed, and everything in the library stage, at release and in any other stage.
 */
export function kindsForStage(stageKey: string): readonly LibraryItemKind[] {
	const stage = stageKey.split(":")[0];
	if (stage === "schematic") return ["symbol"];
	if (stage === "placement") return ["footprint", "model3d"];
	return ALL_KINDS;
}

/**
 * Stages after `library` work from the project's snapshot, so they need `kicad/lib/lock.json`. Up to the library
 * stage the report may come from the approved BOM instead (the lock is written at the end of the library stage).
 */
function lockRequired(stageKey: string): boolean {
	const index = STAGE_IDS.indexOf(stageKey.split(":")[0] as StageId);
	return index === -1 || index > STAGE_IDS.indexOf("library");
}

/** The unsettled checks of an item for a message: id and, shortened, what the verifier searched. */
function describeUnsettled(checks: readonly UnsettledCheck[]): string {
	return checks.map((check) => `${check.id} (${check.reason.length > 160 ? `${check.reason.slice(0, 157)}…` : check.reason})`).join("; ");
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

async function statusIssues(v: Verification, context: CheckContext): Promise<{ issues: CheckIssue[]; report?: StatusReport; belowMinimum?: BelowMinimum[] }> {
	if (!existsSync(context.project.kicadLibLock)) {
		if (lockRequired(context.stageKey)) return { issues: [error("missing-lock", `${LOCK_PATH} does not exist: the design has no library snapshot to report on; run library_sync`, LOCK_PATH)] };
		if (!existsSync(join(context.project.concept, "bom.json"))) return { issues: [error("missing-bom", `neither ${LOCK_PATH} nor concept/bom.json exists: nothing names the library items the design uses`, "concept/bom.json")] };
	}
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
	const belowMinimum: BelowMinimum[] = [];
	for (const entry of reportItems(report)) {
		const { status } = entry;
		if (!kinds.includes(status.kind) || statusRank(status.status) >= statusRank(v.minimumStatus)) continue;
		const users = entry.ipns.length > 0 ? ` (used by ${entry.ipns.join(", ")})` : "";
		const path = `library:${libraryPath(status.kind, status.name)}`;
		const below = `${status.kind} ${status.name} is ${status.status}, below the required ${v.minimumStatus}${users}`;
		const waiver = waiverFor(report.waivers, status, status.contentHash);
		const unsettled = status.unsettled ?? [];
		belowMinimum.push({ kind: status.kind, name: status.name, contentHash: status.contentHash, status: status.status, ...(waiver ? { waivedBy: waiver.decisionId } : {}), ...(unsettled.length > 0 ? { unsettled: unsettled.map((check) => check.id) } : {}) });
		if (unsettled.length > 0) {
			const ids = unsettled.map((check) => check.id).join(", ");
			const message = `${below}; an independent verifier found every other checklist item right, but no stored document settles ${describeUnsettled(unsettled)}. The design may use it: ${ids} must be checked in person on the first article (${unsettled[0]?.recordId ?? ""}).`;
			issues.push({ code: "unsettled", severity: "warning", message, at: { path } });
			continue;
		}
		if (waiver) {
			issues.push({ code: "owner-waiver", severity: "warning", message: `${below}; accepted by the owner for this design: ${waiver.reason} (${waiver.decisionId})`, at: { path } });
			continue;
		}
		issues.push(error("below-minimum-status", `${below}; ${await remedy(v, status)}`, path));
	}
	if (context.stageKey.split(":")[0] === "release") issues.push(...(await releaseReportIssues(context.project, report)));
	return { issues, report, belowMinimum };
}

/** An item the check found below the minimum status: what the web UI needs to offer the owner's waiver. */
interface BelowMinimum {
	kind: LibraryItemKind;
	name: string;
	contentHash: string;
	status: string;
	/** The owner's waiver decision that accepts it, when there is one. */
	waivedBy?: string;
	/** Checklist items no stored document settles: the item is usable and checked in person on the first article. */
	unsettled?: string[];
}

const UNSETTLED_PATH =
	'If no stored document can settle a checklist item marked "may be undeterminable" (the documents assign no pin 1 and mark no polarity), the verifier records it as undeterminable: the item stays draft, passes this check with a warning and is listed for an in-person check on the first article. Store every document that could settle it first (a separate package drawing, the drawing on the product page) with datasheet_add.';

/** Which path gets an item to the minimum: verification against a datasheet or a KB rule, or an unsettled record. */
async function remedy(v: Verification, item: LibraryItemRef): Promise<string> {
	if (v.minimumStatus !== "datasheet-verified") return `it needs a person's attestation to reach ${v.minimumStatus}`;
	let assessment: Awaited<ReturnType<typeof assess>>;
	try {
		assessment = await assess(v.parts, item);
	} catch {
		return "it is missing from the library: create it, then have it verified with library_verify";
	}
	const failed = (await v.evidence(item)).filter((record) => record.type === "verification" && record.contentHash === assessment.contentHash && record.verdict === "fail").length;
	const tries = failed > 0 ? ` ${failed} verification(s) of this content failed; read their refusedBecause (library_status) and fix what they found before verifying again.` : "";
	if (assessment.classes.includes("board-feature")) {
		return `it is a board feature (no part uses it, no manufacturer datasheet): it is verified against the knowledge-base rule it was built from (e.g. design.connectors-mounting rule 2 for a mounting hole), cited by section and rule, plus any stored fastener drawing. Name that rule in the item's description and have it verified with library_verify.${tries}`;
	}
	return `have it verified against its datasheet with library_verify.${tries} ${UNSETTLED_PATH}`;
}

/**
 * `verification.status`: everything the stage relies on is at or above the minimum status (or unsettled) and the
 * snapshot is current. `library.coverage`: the library holds every item the approved BOM needs.
 */
export function createChecks(v: Verification): CheckDefinition[] {
	return [statusCheck(v), coverageCheck(v)];
}

function statusSummary(v: Verification, stageKey: string, status: CheckStatus, issues: readonly CheckIssue[], belowMinimum: readonly BelowMinimum[], report: StatusReport | undefined): string {
	if (status === "error") return "the check could not run";
	if (status === "fail") return `${issues.filter((issue) => issue.severity === "error").length} problem(s): ${(issues.find((issue) => issue.severity === "error") ?? issues[0])?.message ?? ""}`;
	const unsettled = belowMinimum.filter((item) => item.unsettled !== undefined).length;
	const waived = belowMinimum.filter((item) => item.waivedBy !== undefined && item.unsettled === undefined).length;
	const except = [...(unsettled > 0 ? [`${unsettled} unsettled item(s) to check in person on the first article`] : []), ...(waived > 0 ? [`${waived} accepted by the owner for this design`] : [])];
	return `every ${kindsForStage(stageKey).join(", ")} item is at least ${v.minimumStatus}${except.length > 0 ? `, except ${except.join(" and ")}` : ""}${report ? ` (overall ${report.overall})` : ""}`;
}

function statusCheck(v: Verification): CheckDefinition {
	const id = "verification.status";
	const title = "Library release status";
	return {
		id,
		title,
		description:
			"Every library item the stage relies on (symbols in schematic; footprints and 3D models in placement; everything in the library stage and otherwise) is at or above the minimum release status, the project snapshot matches the library, each part's symbol pins have pads on its footprint, and in the release stage release/<revision>/status-report.json exists and is current. Up to the library stage, without a lock, the items are those of concept/bom.json. A board feature (no part uses it) is verified against the knowledge-base rule it was built from. An unsettled item (verified except facts no stored document settles) is a warning naming the checks to make in person on the first article; so is an item the owner accepted for this design (a waiver bound to its content, from before 2026-11-30).",
		async run(context): Promise<CheckResult> {
			const started = Date.now();
			let issues: CheckIssue[];
			let report: StatusReport | undefined;
			let belowMinimum: BelowMinimum[] = [];
			let couldNotRun = false;
			try {
				({ issues, report, belowMinimum = [] } = await statusIssues(v, context));
			} catch (failure) {
				if (context.signal.aborted) throw failure;
				issues = [error("check-could-not-run", failure instanceof Error ? failure.message : String(failure))];
				couldNotRun = true;
			}
			const counts = countIssues(issues);
			const status: CheckStatus = couldNotRun ? "error" : counts.error > 0 ? "fail" : "pass";
			return {
				checkId: id,
				stageKey: context.stageKey,
				title,
				status,
				summary: statusSummary(v, context.stageKey, status, issues, belowMinimum, report),
				issues,
				counts,
				startedAt: new Date(started).toISOString(),
				durationMs: Date.now() - started,
				...(report ? { data: { overall: report.overall, counts: report.counts, minimumStatus: v.minimumStatus, belowMinimum } as unknown as JsonValue } : {}),
			};
		},
	};
}
