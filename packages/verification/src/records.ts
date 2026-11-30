import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { RELEASE_STATUSES, statusRank } from "@eisler/contracts";
import type { AttestationRecord, LibraryItemRef, LibraryPaths, ReleaseStatus, UnsettledCheck, VerificationRecord } from "@eisler/contracts";
import { readJson, stableStringify } from "@eisler/store";

/**
 * A verification record as this package stores it: the contract record plus the promotion rules it did not meet.
 * `refusedBecause` is absent on a record that promoted (or would promote) the item.
 */
export type StoredVerificationRecord = VerificationRecord;
export type StoredRecord = StoredVerificationRecord | AttestationRecord;

const RECORD_FILE = /^(\d{4,})\.json$/;

export function itemKey(item: LibraryItemRef): string {
	return `${item.kind}:${item.name}`;
}

export function recordDir(library: LibraryPaths, item: LibraryItemRef): string {
	return join(library.verification, item.kind, item.name);
}

export function statusFile(library: LibraryPaths, item: LibraryItemRef): string {
	return join(library.status, item.kind, `${item.name}.json`);
}

export function recordId(type: StoredRecord["type"], item: LibraryItemRef, number: number): string {
	return `${type === "verification" ? "V" : "A"}-${item.kind}-${item.name}-${String(number).padStart(4, "0")}`;
}

export function recordFileName(number: number): string {
	return `${String(number).padStart(4, "0")}.json`;
}

/** Every record of an item, oldest first, with the number its file carries. */
export async function readRecords(library: LibraryPaths, item: LibraryItemRef): Promise<{ number: number; file: string; record: StoredRecord }[]> {
	const dir = recordDir(library, item);
	let names: string[];
	try {
		names = await readdir(dir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const numbered = names.flatMap((name) => {
		const match = RECORD_FILE.exec(name);
		return match ? [{ number: Number(match[1]), file: join(dir, name) }] : [];
	});
	numbered.sort((a, b) => a.number - b.number);
	const records: { number: number; file: string; record: StoredRecord }[] = [];
	for (const entry of numbered) {
		const record = await readJson<StoredRecord>(entry.file);
		if (record === undefined) continue;
		if (record.type !== "verification" && record.type !== "attestation") throw new Error(`${entry.file} is not a verification or attestation record (type "${String((record as { type?: unknown }).type)}")`);
		records.push({ ...entry, record });
	}
	return records;
}

/** A record's content without the fields this package assigns, in stable form: equal content → equal text. */
export function recordContent(record: Omit<StoredRecord, "id" | "createdAt"> | StoredRecord): string {
	const { id: _id, createdAt: _createdAt, ...content } = record as StoredRecord;
	return stableStringify(content);
}

/**
 * True when a verification record carries a finding: a check that did not pass and is not merely undeterminable.
 * A record refused only on procedure (a missing id, a page not cited) has none.
 */
export function hasFinding(record: StoredVerificationRecord): boolean {
	return record.checks.some((check) => check.pass !== true && check.undeterminable !== true);
}

function independent(record: StoredVerificationRecord): boolean {
	return record.verifier.role === "library-verifier" && record.verifier.conversationId !== undefined && record.verifier.conversationId !== record.author.conversationId;
}

/**
 * What a verification record says about the item. `pass` and `unsettled` count only from an independent verifier
 * whose record met every promotion rule; a finding counts from anyone; `none` is a record refused on procedure only.
 */
export type VerificationOutcome = "pass" | "unsettled" | "finding" | "none";

export function verificationOutcome(record: StoredVerificationRecord): VerificationOutcome {
	if (hasFinding(record)) return "finding";
	if (record.refusedBecause?.length || !independent(record)) return "none";
	if (record.verdict === "pass") return "pass";
	return record.verdict === "unsettled" ? "unsettled" : "none";
}

/** The checks of an `unsettled` record that no stored document settles, as the status lists them. */
export function unsettledChecks(record: StoredVerificationRecord): UnsettledCheck[] {
	return record.checks.filter((check) => check.undeterminable === true).map((check) => ({ id: check.id, reason: check.observed, recordId: record.id }));
}

export interface DerivedStatus {
	status: ReleaseStatus;
	evidence: string[];
	/** Set while the newest counting verification of the content is `unsettled` (the item is then `draft`). */
	unsettled?: UnsettledCheck[];
}

/**
 * THE status rules (PLAN §5.4), applied to the records of one item in the order they were written. Only records
 * for the current content hash count.
 * - A passing independent verification grants `datasheet-verified`.
 * - An `unsettled` one (every check passed except facts no stored document settles) leaves the item `draft` with
 *   those checks listed; it also takes a `datasheet-verified` back, since the newest verification decides.
 * - A verification with a finding takes `datasheet-verified` back to `draft` and clears an unsettled list.
 * - A person's attestation grants `prototype-proven` on a verified item, or on an unsettled one (the in-person
 *   check settles what no document could), and `production` on a proven one. Verifications do not touch either.
 */
export function deriveStatus(records: readonly StoredRecord[], contentHash: string): DerivedStatus {
	let status: ReleaseStatus = "draft";
	let evidence: string[] = [];
	let unsettled: UnsettledCheck[] | undefined;
	const attested = (): boolean => statusRank(status) > statusRank("datasheet-verified");
	for (const record of records) {
		if (record.contentHash !== contentHash) continue;
		if (record.type === "verification") {
			const outcome = verificationOutcome(record);
			if (outcome === "pass") {
				if (status === "draft") {
					status = "datasheet-verified";
					evidence = [];
				}
				evidence.push(record.id);
				unsettled = undefined;
			} else if (outcome === "unsettled" && !attested()) {
				status = "draft";
				evidence = [record.id];
				unsettled = unsettledChecks(record);
			} else if (outcome === "finding") {
				if (status === "datasheet-verified") status = "draft";
				if (status === "draft") evidence = [];
				unsettled = undefined;
			}
			continue;
		}
		if (record.attestedBy.role !== "human" || !RELEASE_STATUSES.includes(record.grants)) continue;
		const required: ReleaseStatus = record.grants === "production" ? "prototype-proven" : "datasheet-verified";
		const settledInPerson = record.grants === "prototype-proven" && unsettled !== undefined;
		if (statusRank(status) < statusRank(required) && !settledInPerson) continue;
		if (statusRank(record.grants) > statusRank(status)) status = record.grants;
		evidence.push(record.id);
		unsettled = undefined;
	}
	return { status, evidence, ...(unsettled ? { unsettled } : {}) };
}
