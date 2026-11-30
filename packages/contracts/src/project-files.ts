import type { IsoTime, Sha256 } from "./json.js";
import type { ReleaseStatus } from "./parts.js";

/**
 * Shapes of project files that one package writes and others read. The path of each is in the comment; paths are
 * relative to the project root (see `ProjectPaths`).
 */

/** `spec/assumptions.json` is an array of these. Each also has an `assumption` entry in the decision log. */
export interface SpecAssumption {
	/** `A-01`. */
	readonly id: string;
	readonly statement: string;
	/** What in the brief (or its silence) led to it. */
	readonly basis: string;
	/** What goes wrong if it is false. */
	readonly risk: string;
}

/** `spec/questions.json` is an array of at most three of these. They never block the run. */
export interface IntakeQuestion {
	/** `Q-1`. */
	readonly id: string;
	readonly question: string;
	/** What the harness assumes unless told otherwise. */
	readonly default: string;
	/** Why the answer would change the design. */
	readonly impact: string;
	/** Filled when the owner answers before the gate. */
	readonly answer?: string;
}

/** `spec/features.json` is a non-empty array of these. `concept` runs once per entry. */
export interface FeatureEntry {
	/** Kebab-case; used in stage keys (`concept:<id>`) and directory names (`concept/<id>/`). */
	readonly id: string;
	readonly title: string;
	readonly summary: string;
	/**
	 * Feature ids whose concept must have passed before this feature's concept starts. Optional; absent means the
	 * feature is independent. Unknown ids and cycles are refused by `harness.spec-shape`.
	 */
	readonly dependsOn?: readonly string[];
	/**
	 * False for a feature with no circuit of its own (board outline, mounting, enclosure fit): it gets a concept but
	 * no schematic sheet. Absent means true.
	 */
	readonly circuit?: boolean;
}

/** `concept/<feature>/components.json` is an array of these: the core components of one feature. */
export interface ConceptComponent {
	/** What the component does in the feature: `buck controller`, `input connector`. */
	readonly role: string;
	readonly quantity: number;
	/** Internal part number of an existing or newly created part record. */
	readonly ipn: string;
	readonly reason: string;
	/** Analyses (ids) that justify the choice. */
	readonly analyses?: readonly string[];
}

export interface BomLine {
	readonly ipn: string;
	readonly quantity: number;
	readonly refs?: readonly string[];
	readonly value: string;
	readonly description: string;
	readonly manufacturer: string;
	readonly mpn: string;
	/** Unit price at the build quantity, from the offer named by `offerEvidence`. Absent only when no offer exists. */
	readonly unitPrice?: number;
	readonly currency?: string;
	readonly stock?: number;
	readonly distributor?: string;
	/** `FetchEvidence.id` behind price and stock, and when it was retrieved. */
	readonly offerEvidence?: string;
	readonly priceSeenAt?: IsoTime;
	/** Lowest release status of the part's symbol, footprint and model. */
	readonly status: ReleaseStatus;
	/** True when the part record was created for this project. */
	readonly isNewPart: boolean;
	readonly note?: string;
}

/** `concept/bom.json`, and `release/<revision>/bom/bom.json` (written by `parts_record_release`). */
export interface ProjectBom {
	readonly schema: 1;
	readonly project: string;
	/** Number of boards the prices are for. */
	readonly quantityBuilt: number;
	readonly lines: readonly BomLine[];
	readonly totals: { readonly unitCost?: number; readonly currency?: string; readonly lineCount: number; readonly newParts: number; readonly reusedParts: number };
	readonly generatedAt: IsoTime;
}

/** `concept/budgets.json`: cost, board area and thermal budget, checked before the gate. */
export interface Budgets {
	readonly schema: 1;
	readonly cost: {
		/** The brief's target per board, when it gave one. */
		readonly targetUnit?: number;
		/** Must equal the BOM total plus `otherUnit` (board fabrication, assembly), when given. */
		readonly estimatedUnit: number;
		readonly otherUnit?: number;
		readonly currency: string;
		readonly quantity: number;
	};
	readonly area: {
		readonly availableMm2: number;
		readonly requiredMm2: number;
		/** How `requiredMm2` was estimated (sum of courtyards × factor, …), or the analysis id that computed it. */
		readonly basis: string;
	};
	readonly thermal: {
		readonly ambientC: number;
		/** Analysis ids (thermal estimates) the budget rests on; each must exist and pass. */
		readonly analyses: readonly string[];
	};
	readonly notes?: string;
}

export type ReleaseRole =
	| "gerber"
	| "drill"
	| "position"
	| "bom"
	| "fab-drawing"
	| "assembly-drawing"
	| "schematic-pdf"
	| "step"
	| "netlist"
	| "render"
	| "job"
	| "archive";

/** `release/<revision>/manifest.json`. Written by kicad-runner; `commit` is stamped by the harness. */
export interface ReleaseManifest {
	readonly schema: 1;
	readonly project: string;
	readonly revision: string;
	readonly createdAt: IsoTime;
	readonly kicadVersion: string;
	/**
	 * Project commit that holds the design files this release was built from. Null until the harness stamps it
	 * after the release stage's commit; `inputs` is what proves the outputs match the design.
	 */
	readonly commit: string | null;
	/** Every `kicad/` file the outputs were generated from. */
	readonly inputs: readonly { readonly path: string; readonly sha256: Sha256 }[];
	/** `layer` is the KiCad layer name of a gerber. */
	readonly files: readonly { readonly path: string; readonly role: ReleaseRole; readonly layer?: string; readonly sha256: Sha256; readonly bytes: number }[];
	/** Problems KiCad reported for a file it still wrote (e.g. bodies missing from the STEP). */
	readonly warnings?: readonly string[];
}
