import type { ArtifactRef } from "./artifacts.js";
import type { IsoTime, JsonValue } from "./json.js";
import type { DesignRevision, LibraryPaths, ProjectPaths } from "./workspace.js";

export type Severity = "error" | "warning" | "info";

export interface CheckIssue {
	/** Stable machine code, e.g. KiCad's violation type (`pin_not_connected`) or `missing-artifact`. */
	readonly code: string;
	readonly severity: Severity;
	readonly message: string;
	readonly at?: ArtifactRef;
	/** True when the issue is covered by a recorded, reviewed exclusion. Excluded issues never fail a check. */
	readonly excluded?: boolean;
}

/**
 * `pass`: ran, no unexcluded errors. `fail`: ran, found errors. `error`: could not run (tool missing, file does not
 * load) — never treated as a pass.
 */
export type CheckStatus = "pass" | "fail" | "error";

export interface CheckResult {
	readonly checkId: string;
	/** Stage key (set by the check from its context) and gate iteration (added by the harness when it stores the result). */
	readonly stageKey?: string;
	readonly iteration?: number;
	readonly title: string;
	readonly status: CheckStatus;
	readonly summary: string;
	readonly issues: readonly CheckIssue[];
	readonly counts: { readonly error: number; readonly warning: number; readonly info: number; readonly excluded: number };
	readonly startedAt: IsoTime;
	readonly durationMs: number;
	readonly revision?: DesignRevision;
	/** Tool that produced the result, e.g. `kicad-cli 10.0.5 sch erc`. */
	readonly tool?: string;
	/** Raw report (path relative to the project root) kept for audit. */
	readonly rawReport?: string;
	readonly data?: JsonValue;
}

export interface CheckContext {
	readonly project: ProjectPaths;
	readonly library: LibraryPaths;
	/** Stage key the check runs for, e.g. `schematic` or `concept:usb-pd`. */
	readonly stageKey: string;
	/** Gate iteration the check runs in; absent when a check is run outside the gate (`run_checks`, tests). */
	readonly iteration?: number;
	readonly signal: AbortSignal;
}

/** A deterministic check. Packages export arrays of these; the harness runs the ones a stage names. */
export interface CheckDefinition {
	/** Globally unique, kebab-case, prefixed by the owning package: `kicad.erc`, `parts.status`. */
	readonly id: string;
	readonly title: string;
	readonly description: string;
	run(context: CheckContext): Promise<CheckResult>;
}

/** Builds the `counts` field from issues. */
export function countIssues(issues: readonly CheckIssue[]): CheckResult["counts"] {
	const counts = { error: 0, warning: 0, info: 0, excluded: 0 };
	for (const issue of issues) {
		if (issue.excluded) counts.excluded += 1;
		else counts[issue.severity] += 1;
	}
	return counts;
}
