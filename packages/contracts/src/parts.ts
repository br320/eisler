import type { SourceRef } from "./artifacts.js";
import type { IsoTime, JsonValue, Sha256 } from "./json.js";
import type { AgentIdentity } from "./review.js";

/** Ordered: later is more trusted. */
export const RELEASE_STATUSES = ["draft", "datasheet-verified", "prototype-proven", "production"] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];

export function statusRank(status: ReleaseStatus): number {
	return RELEASE_STATUSES.indexOf(status);
}
export function lowestStatus(statuses: readonly ReleaseStatus[]): ReleaseStatus {
	return statuses.reduce<ReleaseStatus>((low, s) => (statusRank(s) < statusRank(low) ? s : low), "production");
}

export type LibraryItemKind = "symbol" | "footprint" | "model3d";

export interface LibraryItemRef {
	readonly kind: LibraryItemKind;
	/** File base name in the library (`symbols/<name>.kicad_sym`, `footprints/eisler.pretty/<name>.kicad_mod`, `models/<name>.step`). */
	readonly name: string;
}

/** Status of one library item, kept in `library/status/<kind>/<name>.json` by the verification package. */
export interface LibraryItemStatus extends LibraryItemRef {
	readonly status: ReleaseStatus;
	/** Hash of the item content this status applies to. A different current hash means the item reverted to `draft`. */
	readonly contentHash: Sha256;
	/** Record ids (verification or attestation) that justify the status, newest last. */
	readonly evidence: readonly string[];
	readonly updatedAt: IsoTime;
	/**
	 * Set while the item is `draft` because its newest verification for the current content is `unsettled`: every
	 * checklist item passed except these, which no stored document can settle. Absent otherwise.
	 */
	readonly unsettled?: readonly UnsettledCheck[];
}

/** A checklist item an independent verifier could not settle from any stored document, and why. */
export interface UnsettledCheck {
	/** Checklist item id; only items the checklist marks `mayBeUndeterminable` qualify. */
	readonly id: string;
	/** What was searched and why it cannot be settled, e.g. "the datasheet assigns no pin 1 (pages 3, 7 searched)". */
	readonly reason: string;
	/** Verification record that recorded it. */
	readonly recordId: string;
}

/** Part classes; the first segment of an internal part number. */
export const PART_CLASSES = {
	RES: "Resistor",
	CAP: "Capacitor",
	IND: "Inductor / ferrite",
	DIO: "Diode / TVS / LED",
	TRN: "Transistor / FET",
	ICS: "Integrated circuit",
	CON: "Connector",
	XTL: "Crystal / oscillator",
	SWT: "Switch / relay",
	PRT: "Protection (fuse, PTC, varistor)",
	MEC: "Mechanical / hardware",
	MOD: "Module",
} as const;
export type PartClass = keyof typeof PART_CLASSES;

/**
 * Proof that something was actually retrieved: the response is stored and hashed. `library/evidence/<id>.json`
 * holds this record; `snapshot` is the stored body beside it.
 */
export interface FetchEvidence {
	/** `E-<first 16 hex of sha256>`. */
	readonly id: string;
	readonly url: string;
	readonly retrievedAt: IsoTime;
	/** Library-relative path of the stored response body. */
	readonly snapshot: string;
	readonly sha256: Sha256;
	readonly contentType: string;
	readonly httpStatus: number;
	/** Supplier provider that made the request (`web-fetch` today). */
	readonly provider: string;
	/** Every retrieval that returned this same body, oldest first. */
	readonly seen?: readonly { readonly at: IsoTime; readonly url: string; readonly httpStatus: number }[];
}

/** One price / stock observation. Not valid without evidence. */
export interface Offer {
	readonly distributor: string;
	readonly sku?: string;
	readonly unitPrice: number;
	readonly currency: string;
	/** Quantity break the price applies to. */
	readonly quantity: number;
	readonly stock?: number;
	/** `FetchEvidence.id` of the stored page or API response the numbers were read from. */
	readonly evidence: string;
	/** Text copied from the snapshot that shows the price (and stock); a check confirms it occurs there. */
	readonly quote: string;
	/** Equals the evidence's `retrievedAt`. */
	readonly seenAt: IsoTime;
}

/** A purchasable part that satisfies a record. Generic parts list several. */
export interface PartSource {
	readonly manufacturer: string;
	readonly mpn: string;
	/** Datasheet stored in the library (`datasheets/…`), with its hash. */
	readonly datasheet?: SourceRef;
	readonly preferred?: boolean;
	readonly offers?: readonly Offer[];
}

/** `library/parts/<class>/<IPN>.json`: one text record per internal part number. */
export interface PartRecord {
	readonly schema: 1;
	/** Internal part number. Generic: `RES-0603-10K0-F`; specific: `ICS-00012`. */
	readonly ipn: string;
	readonly class: PartClass;
	/** True when the record describes a specification met by interchangeable sources (resistors, capacitors). */
	readonly generic: boolean;
	readonly description: string;
	/** Schematic value text, IEC 60062 style: `10k`, `100n`, `TPS25750`. */
	readonly value: string;
	/** Parametric data in SI base units keyed by name (`resistance`, `tolerance`, `voltageRating`, …). */
	readonly parameters: { readonly [name: string]: JsonValue };
	readonly symbol: string;
	readonly footprint: string;
	readonly model3d?: string;
	readonly sources: readonly PartSource[];
	/** Why a new part was created instead of reusing an existing one. Required when candidates existed. */
	readonly creationNote?: string;
	readonly createdAt: IsoTime;
	readonly createdBy: AgentIdentity;
	readonly lifecycle: "active" | "not-recommended" | "obsolete";
}

/** One fact compared against a datasheet. */
export interface VerificationCheck {
	/** Checklist item id from the knowledge base, e.g. `symbol.pin-map`, `footprint.pad-pitch`. */
	readonly id: string;
	readonly description: string;
	readonly expected: string;
	readonly observed: string;
	readonly source: SourceRef;
	readonly pass: boolean;
	/**
	 * The fact cannot be settled from any stored document (for example the datasheet assigns no pin 1). Only allowed
	 * on checklist items marked `mayBeUndeterminable`, with `pass: false` and `observed` saying what was searched. A
	 * record whose only non-passing checks are undeterminable has verdict `unsettled`.
	 */
	readonly undeterminable?: boolean;
}

/** `library/verification/<kind>/<name>/<nnnn>.json`: an independent datasheet check of one item. */
export interface VerificationRecord {
	readonly schema: 1;
	/** `V-<kind>-<name>-<nnnn>`. */
	readonly id: string;
	readonly type: "verification";
	readonly item: LibraryItemRef;
	readonly contentHash: Sha256;
	/** The datasheet the checks were made against. `document: ""` for an item whose checklist needs none (power symbols). */
	readonly datasheet: SourceRef;
	readonly checks: readonly VerificationCheck[];
	/**
	 * `pass`: every check passed. `fail`: a check found a fault. `unsettled`: every check passed except
	 * undeterminable ones; the item stays `draft`, the design may use it, and every report lists it for an
	 * in-person check.
	 */
	readonly verdict: "pass" | "fail" | "unsettled";
	/** Why a stored record did not promote the item: every promotion rule it did not meet. Absent when all were met. */
	readonly refusedBecause?: readonly string[];
	readonly notes?: string;
	readonly verifier: AgentIdentity;
	/** Who authored the item; must be a different conversation from the verifier. */
	readonly author: AgentIdentity;
	readonly createdAt: IsoTime;
}

/** A person's statement that an item was proven on real hardware. Only people create these. */
export interface AttestationRecord {
	readonly schema: 1;
	/** `A-<kind>-<name>-<nnnn>`. */
	readonly id: string;
	readonly type: "attestation";
	readonly item: LibraryItemRef;
	readonly contentHash: Sha256;
	readonly grants: Extract<ReleaseStatus, "prototype-proven" | "production">;
	/** What was built and observed: project, board revision, quantity, what was checked. */
	readonly statement: string;
	readonly project?: string;
	readonly boardRevision?: string;
	readonly attestedBy: AgentIdentity;
	readonly createdAt: IsoTime;
}

export type EvidenceRecord = VerificationRecord | AttestationRecord;

/** One line of `library/usage/usage.jsonl`. */
export interface UsageEntry {
	readonly ipn: string;
	readonly project: string;
	readonly quantity: number;
	readonly refs: readonly string[];
	readonly event: "selected" | "released" | "removed";
	readonly at: IsoTime;
	/** For `released`: the release revision (`release/<revision>/`). */
	readonly release?: string;
	readonly projectCommit?: string;
}

/** `kicad/lib/lock.json`: exactly which library content a design uses. */
export interface LibraryLock {
	readonly schema: 1;
	readonly libraryCommit: string | null;
	readonly syncedAt: IsoTime;
	readonly parts: readonly { readonly ipn: string; readonly recordHash: Sha256 }[];
	readonly items: readonly (LibraryItemRef & { readonly contentHash: Sha256 })[];
}

/** What a design reports about everything it uses. */
export interface StatusReport {
	readonly project: string;
	readonly generatedAt: IsoTime;
	/** Lowest status across every item used. */
	readonly overall: ReleaseStatus;
	readonly parts: readonly {
		readonly ipn: string;
		readonly refs: readonly string[];
		readonly value: string;
		readonly symbol: LibraryItemStatus;
		readonly footprint: LibraryItemStatus;
		readonly model3d?: LibraryItemStatus;
		readonly lowest: ReleaseStatus;
		/** True when the project snapshot differs from the library's current content. */
		readonly outOfDate: boolean;
	}[];
	/** Items in the snapshot that belong to no part: power symbols, flags, graphics. */
	readonly otherItems: readonly (LibraryItemStatus & { readonly outOfDate: boolean })[];
	/** Number of items (parts' and other) per status. */
	readonly counts: { readonly [S in ReleaseStatus]: number };
	/** Items below the minimum status that the owner accepted for this design, for their current content. Absent when none. */
	readonly waivers?: readonly OwnerWaiver[];
	/**
	 * Items the design uses at `draft` because an independent verifier recorded them `unsettled` for their current
	 * content: what must be checked in person on the first article. Absent when none.
	 */
	readonly unsettled?: readonly (LibraryItemRef & { readonly contentHash: Sha256; readonly checks: readonly UnsettledCheck[] })[];
}

/** An owner's acceptance of one below-minimum library item for one design (a human `exclusion` decision). */
export interface OwnerWaiver {
	readonly kind: LibraryItemKind;
	readonly name: string;
	readonly contentHash: Sha256;
	readonly reason: string;
	/** `D-nnnn` in the project's decision log. */
	readonly decisionId: string;
	readonly decidedBy?: string;
	readonly decidedAt: IsoTime;
}

/** One line of `library/changelog.jsonl`. */
export interface LibraryChange {
	readonly at: IsoTime;
	readonly commit: string | null;
	readonly action: "create" | "update" | "status" | "delete";
	readonly subject: string;
	readonly summary: string;
	readonly by: AgentIdentity;
	readonly project?: string;
}
