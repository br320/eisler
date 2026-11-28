import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { RELEASE_STATUSES, statusRank } from "@eisler/contracts";
import type { AttestationRecord, LibraryItemRef, LibraryPaths, ReleaseStatus, VerificationRecord } from "@eisler/contracts";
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

/** True when a verification record carries a finding (a check that did not pass), not only a procedural refusal. */
export function hasFinding(record: StoredVerificationRecord): boolean {
	return record.checks.some((check) => check.pass !== true);
}

function independent(record: StoredVerificationRecord): boolean {
	return record.verifier.role === "library-verifier" && record.verifier.conversationId !== undefined && record.verifier.conversationId !== record.author.conversationId;
}

/**
 * THE status rules (PLAN §5.4), applied to the records of one item in the order they were written. Only records
 * for the current content hash count. A passing independent verification grants `datasheet-verified`; a later
 * verification with a failed check takes that back while no person has attested the item; a person's attestation
 * grants `prototype-proven` on a verified item and `production` on a proven one.
 */
export function deriveStatus(records: readonly StoredRecord[], contentHash: string): { status: ReleaseStatus; evidence: string[] } {
	let status: ReleaseStatus = "draft";
	let evidence: string[] = [];
	for (const record of records) {
		if (record.contentHash !== contentHash) continue;
		if (record.type === "verification") {
			if (record.verdict === "pass" && !record.refusedBecause?.length && independent(record)) {
				if (status === "draft") status = "datasheet-verified";
				evidence.push(record.id);
			} else if (status === "datasheet-verified" && hasFinding(record)) {
				status = "draft";
				evidence = [];
			}
			continue;
		}
		if (record.attestedBy.role !== "human" || !RELEASE_STATUSES.includes(record.grants)) continue;
		const required: ReleaseStatus = record.grants === "production" ? "prototype-proven" : "datasheet-verified";
		if (statusRank(status) < statusRank(required)) continue;
		if (statusRank(record.grants) > statusRank(status)) status = record.grants;
		evidence.push(record.id);
	}
	return { status, evidence };
}
