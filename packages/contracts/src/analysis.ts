import type { SourceRef } from "./artifacts.js";
import type { IsoTime, JsonValue } from "./json.js";
import type { DesignRevision } from "./workspace.js";

export type AnalysisKind = "calculation" | "spice" | "thermal";

/** `analysis/<id>/definition.json`. */
export interface AnalysisDefinition {
	readonly schema: 1;
	/** Kebab-case, unique in the project: `buck-inductor-ripple`. */
	readonly id: string;
	readonly kind: AnalysisKind;
	readonly title: string;
	/** What question the analysis answers and what would make it fail. */
	readonly purpose: string;
	/** Entry file relative to the analysis directory: `calc.mjs`, `calc.py`, `circuit.cir`, `thermal.json`. */
	readonly entry: string;
	readonly runtime: "node" | "python" | "ngspice" | "builtin-thermal";
	/** Named inputs passed to the script. Each should say where it came from. */
	readonly inputs: { readonly [name: string]: { readonly value: JsonValue; readonly unit?: string; readonly source?: SourceRef | string } };
	/** Project-relative files whose content the result depends on (hashed into the run's revision). */
	readonly dependsOn: readonly string[];
	/** Requirement / assumption ids this analysis supports. */
	readonly supports?: readonly string[];
	/** Stage that defined the analysis. It must stay current from that stage onward. */
	readonly stageKey?: string;
	/** For `ngspice`: which vectors to keep as series, and pass/fail limits on `.meas` results. */
	readonly spice?: {
		readonly plot?: readonly string[];
		readonly limits?: readonly { readonly id: string; readonly description: string; readonly measure: string; readonly min?: number; readonly max?: number }[];
	};
}

export interface AnalysisQuantity {
	readonly name: string;
	readonly value: number | string | boolean;
	readonly unit?: string;
	readonly description?: string;
}

/** A pass/fail statement an analysis makes about the design. */
export interface AnalysisAssertion {
	readonly id: string;
	readonly description: string;
	readonly pass: boolean;
	readonly actual: number | string;
	readonly limit: string;
}

export interface AnalysisSeries {
	readonly id: string;
	readonly title: string;
	readonly x: { readonly label: string; readonly unit?: string; readonly scale?: "linear" | "log" };
	readonly y: { readonly label: string; readonly unit?: string; readonly scale?: "linear" | "log" };
	/** CSV file (relative to the run directory) with a header row; first column is x. */
	readonly data: string;
	/** Rendered chart (relative to the run directory). */
	readonly plot?: string;
}

/** `analysis/<id>/runs/<runId>/result.json`. */
export interface AnalysisRun {
	readonly schema: 1;
	readonly analysisId: string;
	/** Sortable: `YYYYMMDDTHHMMSSZ-<8 hex of inputsHash>`. */
	readonly runId: string;
	readonly status: "ok" | "failed" | "error";
	readonly revision: DesignRevision;
	readonly startedAt: IsoTime;
	readonly durationMs: number;
	/** Exact command line, for reproduction. */
	readonly command: readonly string[];
	readonly toolVersion?: string;
	readonly outputs: readonly AnalysisQuantity[];
	readonly assertions: readonly AnalysisAssertion[];
	readonly series: readonly AnalysisSeries[];
	readonly sources?: readonly SourceRef[];
	/** File name of the run log, relative to the run directory (`log.txt`). */
	readonly log: string;
	readonly error?: string;
}

export interface AnalysisSummary {
	/** For an analysis that could not be loaded this holds what could be recovered (at least `id`); see `loadError`. */
	readonly definition: AnalysisDefinition;
	/** Why the analysis directory could not be read (bad `definition.json`, unreadable run). It is then not current. */
	readonly loadError?: string;
	readonly latest?: AnalysisRun;
	/** True when `latest.revision.inputsHash` no longer matches the current inputs. */
	readonly stale: boolean;
	readonly runCount: number;
}
