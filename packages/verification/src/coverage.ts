import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { countIssues } from "@eisler/contracts";
import type { ArtifactRef, CheckDefinition, CheckIssue, CheckResult, CheckStatus, JsonValue, LibraryItemKind, LibraryItemRef, LibraryLock, ProjectBom, ProjectPaths } from "@eisler/contracts";
import { footprintClasses, readFootprint } from "@eisler/kicad-lib";
import { partItems, readLock } from "@eisler/parts";
import type { Parts } from "@eisler/parts";
import { readJson } from "@eisler/store";
import { itemKey } from "./records.js";
import type { Verification } from "./verification.js";

const BOM_PATH = "concept/bom.json";
const LOCK_PATH = "kicad/lib/lock.json";
const CHECK_ID = "library.coverage";

const error = (code: string, message: string, at: ArtifactRef): CheckIssue => ({ code, severity: "error", message, at });

export function libraryPath(kind: LibraryItemKind, name: string): string {
	if (kind === "symbol") return `symbols/${name}.kicad_sym`;
	if (kind === "footprint") return `footprints/eisler.pretty/${name}.kicad_mod`;
	return `models/${name}.step`;
}

/** A mounting hole, fiducial or logo footprint (`exclude_from_bom` / `board_only`): it needs no 3D model. */
async function isMechanical(parts: Parts, footprint: string): Promise<boolean> {
	const text = await readFile(parts.itemFile({ kind: "footprint", name: footprint }), "utf8");
	return footprintClasses(readFootprint(text)).includes("mechanical-footprint");
}

/** What one BOM part lacks: its record, a model, an item in the library, or the item in the lock at its current content. */
async function partIssues(parts: Parts, ipn: string, lock: LibraryLock | undefined): Promise<{ issues: CheckIssue[]; items: LibraryItemRef[] }> {
	const inBom: ArtifactRef = { path: BOM_PATH, anchor: { kind: "text", quote: ipn } };
	const record = await parts.get(ipn);
	if (!record) return { issues: [error("missing-record", `part ${ipn} in ${BOM_PATH} has no part record in the library`, inBom)], items: [] };
	const issues: CheckIssue[] = [];
	const items = await partItems(parts, record);
	const hashes = new Map<string, string | undefined>();
	for (const item of items) hashes.set(itemKey(item), await parts.itemHash(item));
	for (const item of items) {
		if (hashes.get(itemKey(item)) === undefined) issues.push(error("missing-item", `part ${ipn}: ${item.kind} ${item.name} is not in the library (library:${libraryPath(item.kind, item.name)}); create it`, inBom));
	}
	const footprintExists = hashes.get(itemKey({ kind: "footprint", name: record.footprint })) !== undefined;
	if (!items.some((item) => item.kind === "model3d") && footprintExists && !(await isMechanical(parts, record.footprint))) {
		issues.push(error("no-model", `part ${ipn}: no 3D model — the record names none and footprint ${record.footprint} references none; create the model named like the footprint and reference it from the footprint (only a mechanical footprint needs no model)`, inBom));
	}
	if (lock === undefined) return { issues, items };

	const locked = new Map(lock.items.map((item) => [itemKey(item), item.contentHash]));
	if (!lock.parts.some((part) => part.ipn === ipn)) issues.push(error("part-not-locked", `part ${ipn} is not in ${LOCK_PATH}; run library_sync`, { path: LOCK_PATH }));
	for (const item of items) {
		const current = hashes.get(itemKey(item));
		const snapshot = locked.get(itemKey(item));
		if (current === undefined) continue; // reported above
		if (snapshot === undefined) issues.push(error("not-locked", `part ${ipn}: ${item.kind} ${item.name} is not in ${LOCK_PATH}; run library_sync`, { path: LOCK_PATH }));
		else if (snapshot !== current) issues.push(error("lock-out-of-date", `part ${ipn}: ${item.kind} ${item.name} is locked at content ${snapshot.slice(0, 12)}…, the library now has ${current.slice(0, 12)}…; run library_sync`, { path: LOCK_PATH }));
	}
	return { issues, items };
}

async function coverage(parts: Parts, project: ProjectPaths): Promise<{ issues: CheckIssue[]; summary?: string; data?: JsonValue }> {
	const bom = await readJson<ProjectBom>(join(project.concept, "bom.json"));
	if (bom === undefined) return { issues: [error("missing-bom", `${BOM_PATH} does not exist: there is no approved BOM to build the library for`, { path: BOM_PATH })] };
	const ipns = [...new Set(bom.lines.map((line) => line.ipn))].sort();
	if (ipns.length === 0) return { issues: [error("empty-bom", `${BOM_PATH} lists no parts: there is nothing for the library to cover`, { path: BOM_PATH })] };
	const lock = await readLock(project);
	const issues: CheckIssue[] = [];
	const items = new Set<string>();
	for (const ipn of ipns) {
		const part = await partIssues(parts, ipn, lock);
		issues.push(...part.issues);
		for (const item of part.items) items.add(itemKey(item));
	}
	const where = lock === undefined ? "in the library (no lock yet)" : `in the library and in ${LOCK_PATH} at their current content`;
	return {
		issues,
		...(issues.length === 0 ? { summary: `${ipns.length} BOM part(s): all ${items.size} symbol, footprint and model item(s) are ${where}` } : {}),
		data: { parts: ipns.length, items: items.size, locked: lock !== undefined },
	};
}

/**
 * `library.coverage`: every part of the approved BOM has a record that names a symbol and a footprint, a 3D model
 * (the record's or the footprint's; not needed for a mechanical footprint), each in the library and — once the lock
 * exists — in the lock at the library's current content. Board features and power symbols belong to no BOM part:
 * they are the lock's other items and are not required here.
 */
export function coverageCheck(v: Verification): CheckDefinition {
	const title = "Library covers the BOM";
	return {
		id: CHECK_ID,
		title,
		description:
			"Every part of concept/bom.json has a part record naming a symbol and a footprint, and a 3D model (named by the record or referenced by the footprint; a mechanical footprint needs none); each item exists in the library; once kicad/lib/lock.json exists, each is in it at the library's current content. Board features (mounting holes, fiducials, test pads) and power symbols belong to no BOM part and are not required.",
		async run(context): Promise<CheckResult> {
			const started = Date.now();
			let outcome: { issues: CheckIssue[]; summary?: string; data?: JsonValue };
			let couldNotRun = false;
			try {
				outcome = await coverage(v.parts, context.project);
			} catch (failure) {
				if (context.signal.aborted) throw failure;
				outcome = { issues: [{ code: "check-could-not-run", severity: "error", message: failure instanceof Error ? failure.message : String(failure) }] };
				couldNotRun = true;
			}
			const counts = countIssues(outcome.issues);
			const status: CheckStatus = couldNotRun ? "error" : counts.error > 0 ? "fail" : "pass";
			const summary = outcome.summary ?? (status === "fail" ? `${counts.error} problem(s): ${outcome.issues[0]?.message ?? ""}` : "the check could not run");
			return {
				checkId: CHECK_ID,
				stageKey: context.stageKey,
				title,
				status,
				summary,
				issues: outcome.issues,
				counts,
				startedAt: new Date(started).toISOString(),
				durationMs: Date.now() - started,
				...(outcome.data === undefined ? {} : { data: outcome.data }),
			};
		},
	};
}
