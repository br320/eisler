import type { LibraryItemKind, SourceRef } from "@eisler/contracts";

/**
 * How far a rule can be trusted.
 * - `verified`     the primary source was read and the rule quotes it (`source.locator` + `source.quote`).
 * - `second-hand`  taken from a summary or search snippet of the source; must be re-checked before it gates anything.
 * - `internal`     Eisler's own rule, written from engineering practice or derived from verified rules.
 * - `unverified`   placeholder structure; never enforced.
 */
export type Provenance = "verified" | "second-hand" | "internal" | "unverified";
export const PROVENANCES: readonly Provenance[] = ["verified", "second-hand", "internal", "unverified"];

export type CheckKind = "equals" | "min" | "max" | "multiple-of" | "one-of" | "pattern";
export const CHECK_KINDS: readonly CheckKind[] = ["equals", "min", "max", "multiple-of", "one-of", "pattern"];

export interface RuleCheck {
	kind: CheckKind;
	/** Property name from the vocabulary in `content/style/properties.json`. */
	property: string;
	value: number | string | (number | string)[];
	unit?: "mm" | "mil";
}

/**
 * What a rule is about. Only `library-item` rules are for `library.lint`.
 * - `library-item`   a symbol, footprint or model file in the library (the default when a rule names no scope).
 * - `placed-symbol`  a symbol instance in a schematic (the fields the harness stamps on it).
 * - `part-number`    an internal part number string.
 * - `schematic`      a schematic sheet as a whole.
 */
export type RuleScope = "library-item" | "placed-symbol" | "part-number" | "schematic";
export const RULE_SCOPES: readonly RuleScope[] = ["library-item", "placed-symbol", "part-number", "schematic"];

/**
 * Kinds of item a rule can exempt. How each is recognised is defined in `content/style/properties.json`.
 * - `power-symbol`          a symbol with the `(power)` flag (reference `#PWR` / `#FLG`).
 * - `non-bom-symbol`        a symbol excluded from the BOM (`in_bom no`).
 * - `mechanical-footprint`  a footprint with `exclude_from_bom` or `board_only` (mounting hole, fiducial, logo).
 * - `board-feature`         a footprint or non-BOM symbol that no part uses and that has at most one pad or pin
 *                           number: mounting hole, test pad, fiducial, tooling hole. No manufacturer datasheet stands
 *                           behind it, so it is verified against the knowledge-base rule it was built from. Assigned by
 *                           verification (it depends on the parts database), never by lint.
 */
export type ItemClass = "power-symbol" | "non-bom-symbol" | "mechanical-footprint" | "board-feature";
export const ITEM_CLASSES: readonly ItemClass[] = ["power-symbol", "non-bom-symbol", "mechanical-footprint", "board-feature"];

export interface StyleRule {
	/** Stable id: `sym.pin-grid`, `fp.courtyard-line-width`. */
	id: string;
	appliesTo: LibraryItemKind | "naming";
	/** What the rule is about; absent means `library-item`. Read it with `ruleScope()`. */
	scope?: RuleScope;
	/** Item classes the rule does not apply to. A checker must skip these items, not fail them. */
	exempt?: ItemClass[];
	/** One sentence a person can check, including how it maps to KiCad. */
	statement: string;
	/** Machine-checkable form when the rule is numeric or structural; absent for judgement rules. */
	check?: RuleCheck;
	source: SourceRef;
	provenance: Provenance;
	/** Where the convention really comes from, in words (e.g. "IPC-7351 practice; standard not read"). */
	basis?: string;
}

/** Keys of the fab profile's KiCad mapping, all in mm. */
export interface KicadConstraints {
	minTrackWidth?: number;
	minClearance?: number;
	minViaDiameter?: number;
	minViaDrill?: number;
	/** Smallest plated component (pad) hole. */
	minThroughHole?: number;
	/** Via annular ring. */
	minAnnularRing?: number;
	/** Component-hole (through-hole pad) annular ring. */
	minPadAnnularRing?: number;
	minHoleToHole?: number;
	/** Hole wall to copper of another net. */
	minHoleClearance?: number;
	copperToEdge?: number;
	minSilkLineWidth?: number;
	minSilkTextHeight?: number;
	solderMaskExpansion?: number;
	minSolderMaskWeb?: number;
	minSlotWidth?: number;
}
export type KicadConstraintKey = keyof KicadConstraints;
export const KICAD_CONSTRAINT_KEYS: readonly KicadConstraintKey[] = [
	"minTrackWidth",
	"minClearance",
	"minViaDiameter",
	"minViaDrill",
	"minThroughHole",
	"minAnnularRing",
	"minPadAnnularRing",
	"minHoleToHole",
	"minHoleClearance",
	"copperToEdge",
	"minSilkLineWidth",
	"minSilkTextHeight",
	"solderMaskExpansion",
	"minSolderMaskWeb",
	"minSlotWidth",
];

export interface FabRule {
	id: string;
	description: string;
	/** The value in inches exactly as the fab prints it, for a fab whose pages are in inches. */
	valueIn?: number;
	/**
	 * The value in mm. With `valueIn` it is `valueIn` × 25.4 rounded to 0.1 µm (the loader rejects a file where the two
	 * disagree); without, it is the value as a fab that prints millimetres prints it.
	 */
	valueMm?: number;
	/** A dimensionless limit, e.g. 10 for a 10:1 plated-hole aspect ratio. */
	valueRatio?: number;
	valueText?: string;
	/** The KiCad constraint this rule sets. At most one rule per constraint. */
	kicad?: KicadConstraintKey;
	/** Why this value was chosen when the source offers several (tier, facility, copper weight). */
	basis?: string;
	/** Ids of the rules an `internal` rule is computed from. */
	derivedFrom?: string[];
	source: SourceRef;
	provenance: Provenance;
}

/** One ply of a fab stackup, listed top to bottom. */
export interface FabStackupPly {
	kind: "copper" | "prepreg" | "core";
	thicknessMm: number;
	/** Copper weight (`1 oz`), prepreg style (`7628`) or core material. */
	material?: string;
}

export interface FabStackup {
	id: string;
	layers: number;
	thicknessMm: number;
	copperOz: { outer: number; inner?: number };
	note?: string;
	/** The ply construction, when the fab publishes it. */
	layerStack?: FabStackupPly[];
	/** Where the stackup is published; a `verified` stackup needs locator and quote, checked like a rule's. */
	source?: SourceRef;
	provenance: Provenance;
}

export interface FabProfile {
	id: string;
	fab: string;
	tier: string;
	/** ISO date the fab's pages were retrieved. */
	retrievedAt: string;
	/** How values were chosen where the fab's pages give several. */
	selectionPolicy?: string;
	rules: FabRule[];
	/** Subset mapped onto KiCad board constraints, mm. Undefined entries are not constrained by the profile. */
	kicad: KicadConstraints;
	stackups: FabStackup[];
	/** Questions the fab's pages did not answer. */
	openQuestions?: string[];
}

export interface ChecklistItem {
	/** Stable id, `<kind>.<slug>`; `VerificationRecord.checks[].id` refers to it. */
	id: string;
	kind: LibraryItemKind;
	description: string;
	how: string;
	needsDatasheet: boolean;
	/** Item classes the item does not apply to; `checklist(kind, itemClasses)` leaves it out for them. */
	exempt?: ItemClass[];
	/** Item classes the item exists for: it is listed only when `checklist()` is given one of them. */
	onlyFor?: ItemClass[];
	/**
	 * True when the fact can be missing from every document the manufacturer publishes (the drawing assigns no pin 1
	 * and marks no polarity). A verifier may then record the check `undeterminable` instead of passing or failing it;
	 * the item stays `draft` and is listed for an in-person check on the first article. Only datasheet items qualify.
	 */
	mayBeUndeterminable?: boolean;
}

export interface KnowledgeSection {
	id: string;
	title: string;
	/** Path relative to the knowledge package root. */
	path: string;
	tags: string[];
	text: string;
}

export const LIBRARY_ITEM_KINDS: readonly LibraryItemKind[] = ["symbol", "footprint", "model3d"];
