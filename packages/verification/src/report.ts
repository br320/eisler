import { existsSync } from "node:fs";
import { join } from "node:path";
import { lowestStatus } from "@eisler/contracts";
import type { LibraryItemRef, LibraryItemStatus, LibraryLock, ProjectBom, ProjectPaths, ReleaseStatus, StatusReport } from "@eisler/contracts";
import type { KicadRunner } from "@eisler/kicad-runner";
import { partItems, readLock, schematicComponents } from "@eisler/parts";
import type { Parts } from "@eisler/parts";
import { readJson, stableStringify } from "@eisler/store";
import { itemKey } from "./records.js";

export interface ReportDeps {
	parts: Parts;
	kicad: KicadRunner;
	status(item: LibraryItemRef): Promise<LibraryItemStatus>;
	now(): Date;
}

const EPOCH = "1970-01-01T00:00:00Z";
const isoTime = (date: Date): string => date.toISOString().replace(/\.\d{3}Z$/, "Z");

export function statusReportFile(project: ProjectPaths, revision: string): string {
	return join(project.release, revision, "status-report.json");
}

/**
 * Two reports say the same thing when they differ in times only: `generatedAt`, and the `updatedAt` of an item,
 * which for a never-verified item is its file's modification time and changes with a checkout or a copy. What a
 * status rests on is its content hash and evidence, and those are compared.
 */
export function sameReport(a: StatusReport, b: StatusReport): boolean {
	const timeless = (report: StatusReport): string => {
		const item = <S extends LibraryItemStatus>(status: S): S => ({ ...status, updatedAt: "" });
		const parts = report.parts.map((part) => ({ ...part, symbol: item(part.symbol), footprint: item(part.footprint), ...(part.model3d ? { model3d: item(part.model3d) } : {}) }));
		return stableStringify({ ...report, generatedAt: "", parts, otherItems: report.otherItems.map(item) });
	};
	return timeless(a) === timeless(b);
}

/** Reference designators per part number: from the schematic when there is one, else from the concept BOM. */
async function refsByPart(deps: ReportDeps, project: ProjectPaths): Promise<{ refs: Map<string, string[]>; bomIpns: string[] }> {
	const refs = new Map<string, string[]>();
	const bom = await readJson<ProjectBom>(join(project.concept, "bom.json"));
	const bomIpns = (bom?.lines ?? []).map((line) => line.ipn);
	if (existsSync(project.kicadSchematic)) {
		for (const component of await schematicComponents(deps.kicad, project)) {
			if (component.ipn !== "") refs.set(component.ipn, [...(refs.get(component.ipn) ?? []), component.ref]);
		}
	} else {
		for (const line of bom?.lines ?? []) refs.set(line.ipn, [...(refs.get(line.ipn) ?? []), ...(line.refs ?? [])]);
	}
	for (const list of refs.values()) list.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
	return { refs, bomIpns };
}

/**
 * What a design reports about every library item it uses. The items are the ones `kicad/lib/lock.json` names (the
 * concept BOM's parts while there is no snapshot yet); each status is the library's current one, and `outOfDate`
 * says the snapshot holds other content than the library does now. Deterministic for unchanged files apart from
 * `generatedAt`.
 */
export async function buildStatusReport(deps: ReportDeps, project: ProjectPaths): Promise<StatusReport> {
	const lock: LibraryLock | undefined = await readLock(project);
	const { refs, bomIpns } = await refsByPart(deps, project);
	const locked = new Map((lock?.items ?? []).map((item) => [itemKey(item), item.contentHash]));
	const statuses = new Map<string, LibraryItemStatus>();
	const hashes = new Map<string, string | undefined>();

	const look = async (item: LibraryItemRef): Promise<{ status: LibraryItemStatus; outOfDate: boolean }> => {
		const key = itemKey(item);
		if (!statuses.has(key)) {
			const hash = await deps.parts.itemHash(item);
			hashes.set(key, hash);
			// An item the library no longer holds has no status to show: it is a draft, and the snapshot is out of date.
			statuses.set(key, hash === undefined ? { kind: item.kind, name: item.name, status: "draft", contentHash: "", evidence: [], updatedAt: lock?.syncedAt ?? EPOCH } : await deps.status(item));
		}
		const outOfDate = lock !== undefined && locked.get(key) !== hashes.get(key);
		return { status: statuses.get(key) as LibraryItemStatus, outOfDate };
	};

	const ipns = [...new Set(lock ? lock.parts.map((part) => part.ipn) : bomIpns)].sort();
	const parts: StatusReport["parts"][number][] = [];
	const ofParts = new Set<string>();
	for (const ipn of ipns) {
		const record = await deps.parts.get(ipn);
		if (!record) throw new Error(`project ${project.slug} uses part ${ipn}, which has no record in the library`);
		const looked = new Map<string, { status: LibraryItemStatus; outOfDate: boolean }>();
		// The model is the record's own or the one its footprint references; a footprint's second model stays an other item.
		for (const item of await partItems(deps.parts, record)) {
			if (looked.has(item.kind)) continue;
			ofParts.add(itemKey(item));
			looked.set(item.kind, await look(item));
		}
		const symbol = looked.get("symbol") as { status: LibraryItemStatus; outOfDate: boolean };
		const footprint = looked.get("footprint") as { status: LibraryItemStatus; outOfDate: boolean };
		const model3d = looked.get("model3d");
		const all = [symbol, footprint, ...(model3d ? [model3d] : [])];
		parts.push({
			ipn,
			refs: refs.get(ipn) ?? [],
			value: record.value,
			symbol: symbol.status,
			footprint: footprint.status,
			...(model3d ? { model3d: model3d.status } : {}),
			lowest: lowestStatus(all.map((entry) => entry.status.status)),
			outOfDate: all.some((entry) => entry.outOfDate),
		});
	}

	const otherItems: (LibraryItemStatus & { outOfDate: boolean })[] = [];
	const others = (lock?.items ?? []).filter((item) => !ofParts.has(itemKey(item))).sort((a, b) => (itemKey(a) < itemKey(b) ? -1 : 1));
	for (const item of others) {
		const { status, outOfDate } = await look({ kind: item.kind, name: item.name });
		otherItems.push({ ...status, outOfDate });
	}

	const counts: { [S in ReleaseStatus]: number } = { draft: 0, "datasheet-verified": 0, "prototype-proven": 0, production: 0 };
	for (const status of statuses.values()) counts[status.status] += 1;
	const all = [...statuses.values()].map((status) => status.status);
	const unsettled = unsettledItems([...statuses.values()]);
	// A design that uses nothing has proven nothing: `draft`, not the empty minimum.
	return { project: project.slug, generatedAt: isoTime(deps.now()), overall: all.length === 0 ? "draft" : lowestStatus(all), parts, otherItems, counts, ...(unsettled.length > 0 ? { unsettled } : {}) };
}

/** The items whose newest verification is `unsettled`, with the checks to make in person on the first article. */
function unsettledItems(statuses: readonly LibraryItemStatus[]): NonNullable<StatusReport["unsettled"]>[number][] {
	return statuses
		.filter((status) => (status.unsettled?.length ?? 0) > 0)
		.map((status) => ({ kind: status.kind, name: status.name, contentHash: status.contentHash, checks: status.unsettled ?? [] }))
		.sort((a, b) => (itemKey(a) < itemKey(b) ? -1 : 1));
}

/** Every distinct item of a report with the part numbers that use it. */
export function reportItems(report: StatusReport): { status: LibraryItemStatus; outOfDate: boolean; ipns: string[] }[] {
	const items = new Map<string, { status: LibraryItemStatus; outOfDate: boolean; ipns: string[] }>();
	for (const part of report.parts) {
		for (const status of [part.symbol, part.footprint, ...(part.model3d ? [part.model3d] : [])]) {
			const entry = items.get(itemKey(status)) ?? { status, outOfDate: false, ipns: [] };
			entry.ipns.push(part.ipn);
			items.set(itemKey(status), entry);
		}
	}
	for (const other of report.otherItems) {
		const { outOfDate, ...status } = other;
		items.set(itemKey(other), { status, outOfDate, ipns: [] });
	}
	return [...items.values()];
}
