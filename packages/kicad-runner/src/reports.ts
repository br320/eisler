import { countIssues } from "@eisler/contracts";
import type { Anchor, CheckIssue, CheckResult, JsonObject, JsonValue, Severity } from "@eisler/contracts";

/** Which list of a KiCad report a violation came from. ERC has one list; DRC has three. */
export type ViolationList = "erc" | "violations" | "unconnected_items" | "schematic_parity";

/** One KiCad violation with every item, in millimetres. `CheckResult.data.violations[i]` describes `issues[i]`. */
export interface ViolationDetail {
	list: ViolationList;
	type: string;
	severity: Severity;
	/** KiCad's own severity, present only when it was raised to `error` (parity in {@link parseDrcReport}, silkscreen in `kicad.silkscreen`). */
	reportedSeverity?: Severity;
	description: string;
	excluded: boolean;
	/** Human sheet path (`/`, `/power/`) for ERC violations. */
	sheet?: string;
	items: { description: string; uuid?: string; x?: number; y?: number }[];
}

/** Shape of `CheckResult.data` for `erc()` and `drc()` results. */
export interface KicadCheckData {
	kicadVersion: string;
	/** Absolute path of the raw KiCad JSON report. */
	report: string;
	violations: ViolationDetail[];
}

/** KiCad reports ERC positions in units of 100 mm although the report says `mm` (verified on 10.0.5). */
const ERC_POSITION_SCALE = 100;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asString = (value: unknown): string => (typeof value === "string" ? value : "");
const round = (value: number): number => Math.round(value * 1e4) / 1e4;

function parseViolation(raw: unknown, list: ViolationList, scale: number, sheet?: string): ViolationDetail {
	if (!isObject(raw)) throw new Error(`violation is not an object: ${JSON.stringify(raw)}`);
	const reported = asString(raw.severity);
	const excluded = raw.excluded === true || reported === "exclusion";
	const severity: Severity = reported === "error" ? "error" : reported === "warning" ? "warning" : excluded ? "warning" : "info";
	const items = asArray(raw.items)
		.filter(isObject)
		.map((item) => {
			const pos = isObject(item.pos) ? item.pos : undefined;
			const uuid = asString(item.uuid);
			return {
				description: asString(item.description),
				...(uuid ? { uuid } : {}),
				...(pos && typeof pos.x === "number" && typeof pos.y === "number" ? { x: round(pos.x * scale), y: round(pos.y * scale) } : {}),
			};
		});
	return { list, type: asString(raw.type) || "unknown", severity, description: asString(raw.description), excluded, ...(sheet ? { sheet } : {}), items };
}

export function parseErcReport(text: string): { kicadVersion: string; violations: ViolationDetail[] } {
	const report: unknown = JSON.parse(text);
	if (!isObject(report) || !Array.isArray(report.sheets)) throw new Error("not a KiCad ERC report: no `sheets` array");
	const violations = report.sheets.filter(isObject).flatMap((sheet) =>
		asArray(sheet.violations).map((raw) => parseViolation(raw, "erc", ERC_POSITION_SCALE, asString(sheet.path) || "/")),
	);
	return { kicadVersion: asString(report.kicad_version), violations };
}

/**
 * KiCad's default severity for every schematic-parity rule is `warning`, so a board that does not match its
 * schematic would pass a gate that fails only on errors. A parity entry that is not excluded is therefore an error
 * here; the severity KiCad reported is kept in `reportedSeverity`.
 */
function parityIsAnError(violation: ViolationDetail): ViolationDetail {
	if (violation.list !== "schematic_parity" || violation.excluded || violation.severity === "error") return violation;
	return { ...violation, severity: "error", reportedSeverity: violation.severity };
}

export function parseDrcReport(text: string): { kicadVersion: string; violations: ViolationDetail[] } {
	const report: unknown = JSON.parse(text);
	if (!isObject(report) || !Array.isArray(report.violations)) throw new Error("not a KiCad DRC report: no `violations` array");
	const lists: ViolationList[] = ["violations", "unconnected_items", "schematic_parity"];
	const violations = lists.flatMap((list) => asArray(report[list]).map((raw) => parityIsAnError(parseViolation(raw, list, 1))));
	return { kicadVersion: asString(report.kicad_version), violations };
}

function anchorOf(violation: ViolationDetail): Anchor {
	const first = violation.items[0];
	if (first?.x !== undefined && first.y !== undefined) {
		return { kind: "point", x: first.x, y: first.y, ...(violation.sheet ? { sheet: violation.sheet } : {}), ...(first.uuid ? { uuid: first.uuid } : {}) };
	}
	return first?.uuid ? { kind: "uuid", uuid: first.uuid } : { kind: "artifact" };
}

function issueOf(violation: ViolationDetail, artifactPath: string): CheckIssue {
	const items = violation.items.map((item) => item.description).filter(Boolean);
	const text = items.length ? `${violation.description} — ${items.join("; ")}` : violation.description;
	const why = violation.list === "schematic_parity" ? "board does not match the schematic; " : "";
	return {
		code: violation.type,
		severity: violation.severity,
		message: violation.reportedSeverity ? `${text} (${why}KiCad severity: ${violation.reportedSeverity})` : text,
		at: { path: artifactPath, anchor: anchorOf(violation) },
		...(violation.excluded ? { excluded: true } : {}),
	};
}

export interface CheckHeader {
	checkId: string;
	title: string;
	tool: string;
	startedAt: Date;
}

const finish = (header: CheckHeader) => ({
	checkId: header.checkId,
	title: header.title,
	tool: header.tool,
	startedAt: header.startedAt.toISOString(),
	durationMs: Date.now() - header.startedAt.getTime(),
});

/**
 * Builds the result of a check that ran. `fail` only when an unexcluded error exists; warnings never fail (parity
 * entries arrive here already raised to errors).
 */
export function violationsResult(header: CheckHeader, artifactPath: string, data: KicadCheckData): CheckResult {
	const issues = data.violations.map((violation) => issueOf(violation, artifactPath));
	const counts = countIssues(issues);
	const status = counts.error > 0 ? "fail" : "pass";
	return {
		...finish(header),
		status,
		summary: summarise(counts, data.violations),
		issues,
		counts,
		data: data as unknown as JsonObject,
	};
}

function summarise(counts: CheckResult["counts"], violations: ViolationDetail[]): string {
	const byType = new Map<string, number>();
	for (const violation of violations) {
		if (!violation.excluded) byType.set(violation.type, (byType.get(violation.type) ?? 0) + 1);
	}
	const types = [...byType].sort((a, b) => b[1] - a[1]).map(([type, count]) => `${type} ×${count}`);
	const head = `${counts.error} errors, ${counts.warning} warnings, ${counts.excluded} excluded`;
	return types.length ? `${head} (${types.join(", ")})` : head;
}

/** Builds the result of a check that could not run. Never a pass. */
export function errorResult(header: CheckHeader, message: string, data?: JsonValue): CheckResult {
	const issues: CheckIssue[] = [{ code: "kicad-could-not-run", severity: "error", message }];
	return { ...finish(header), status: "error", summary: message.split("\n")[0] ?? message, issues, counts: countIssues(issues), ...(data === undefined ? {} : { data }) };
}

/** Reads the typed payload back out of an `erc()` / `drc()` result; undefined for `status: "error"` results. */
export function checkData(result: CheckResult): KicadCheckData | undefined {
	const data = result.data;
	if (!isObject(data) || !Array.isArray(data.violations)) return undefined;
	return data as unknown as KicadCheckData;
}

/** Re-derives a result from the subset of violations that `keep` accepts (used for the DRC variants). */
export function filterViolations(result: CheckResult, header: Pick<CheckHeader, "checkId" | "title">, keep: (violation: ViolationDetail) => boolean): CheckResult {
	const data = checkData(result);
	if (!data) return { ...result, ...header };
	const artifactPath = result.issues[0]?.at?.path ?? "";
	const filtered = violationsResult(
		{ ...header, tool: result.tool ?? "", startedAt: new Date(result.startedAt) },
		artifactPath,
		{ ...data, violations: data.violations.filter(keep) },
	);
	return { ...filtered, durationMs: result.durationMs, ...(result.rawReport ? { rawReport: result.rawReport } : {}) };
}
