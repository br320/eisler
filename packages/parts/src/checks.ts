import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { EISLER_LIB_NICKNAME, PART_FIELDS, countIssues } from "@eisler/contracts";
import type { BomLine, CheckContext, CheckDefinition, CheckIssue, CheckResult, CheckStatus, ConceptComponent, FeatureEntry, JsonValue, LibraryItemRef, PartRecord, ProjectBom, ProjectPaths, ReleaseManifest } from "@eisler/contracts";
import { itemNodeHash, libraryItemHash, symbolNodes, value } from "@eisler/kicad-core";
import { readJson, sha256File, toProjectRelative } from "@eisler/store";
import { MAX_OFFER_AGE_DAYS, partItems } from "./parts.js";
import type { Parts } from "./parts.js";
import { bomTotals, readLock, schematicComponents, schematicUse, snapshotFile, snapshotPaths } from "./project.js";

export { MAX_OFFER_AGE_DAYS };

const error = (code: string, message: string, path?: string): CheckIssue => ({ code, severity: "error", message, ...(path ? { at: { path } } : {}) });
const warning = (code: string, message: string, path?: string): CheckIssue => ({ code, severity: "warning", message, ...(path ? { at: { path } } : {}) });

interface Outcome {
	issues: CheckIssue[];
	/** Set when the check could not run at all; never a pass. */
	couldNotRun?: boolean;
	summary?: string;
	data?: JsonValue;
}

function define(id: string, title: string, description: string, body: (context: CheckContext) => Promise<Outcome>): CheckDefinition {
	return {
		id,
		title,
		description,
		async run(context): Promise<CheckResult> {
			const started = Date.now();
			let outcome: Outcome;
			try {
				outcome = await body(context);
			} catch (failure) {
				if (context.signal.aborted) throw failure;
				outcome = { issues: [error("check-could-not-run", failure instanceof Error ? failure.message : String(failure))], couldNotRun: true };
			}
			const counts = countIssues(outcome.issues);
			const status: CheckStatus = outcome.couldNotRun ? "error" : counts.error > 0 ? "fail" : "pass";
			const summary = outcome.summary ?? (status === "pass" ? `no problems${counts.warning ? `, ${counts.warning} warning(s)` : ""}` : status === "fail" ? `${counts.error} error(s), ${counts.warning} warning(s)` : "the check could not run");
			return { checkId: id, stageKey: context.stageKey, title, status, summary, issues: outcome.issues, counts, startedAt: new Date(started).toISOString(), durationMs: Date.now() - started, ...(outcome.data === undefined ? {} : { data: outcome.data }) };
		},
	};
}

async function readProjectJson<T>(project: ProjectPaths, file: string, issues: CheckIssue[]): Promise<T | undefined> {
	const path = toProjectRelative(project, file);
	try {
		const content = await readJson<T>(file);
		if (content === undefined) issues.push(error("missing-artifact", `${path} does not exist`, path));
		return content;
	} catch (failure) {
		issues.push(error("unreadable-artifact", failure instanceof Error ? failure.message : String(failure), path));
		return undefined;
	}
}

/** True when some source of the record has a sound stored datasheet and an offer that verifies; otherwise says why not. */
async function sourcingProblems(parts: Parts, record: PartRecord): Promise<string[]> {
	if (record.sources.length === 0) return ["the record lists no manufacturer source"];
	const problems: string[] = [];
	for (const source of record.sources) {
		const datasheet = await parts.verifyDatasheet(source.datasheet);
		const offers = await Promise.all((source.offers ?? []).map((offer) => parts.verifyOffer(offer, source)));
		if (datasheet.length === 0 && offers.some((offer) => offer.ok)) return [];
		const offerProblem = offers.length === 0 ? ["no offer (price and stock) is recorded"] : offers.flatMap((offer) => offer.problems);
		problems.push(`${source.mpn}: ${[...datasheet, ...offerProblem].join("; ")}`);
	}
	return problems;
}

function selectionCheck(parts: Parts): CheckDefinition {
	return define("parts.selection", "Core components selected", "Every core component of the feature is a part record with a stored datasheet and an evidence-backed offer.", async (context) => {
		const feature = /^concept:(.+)$/.exec(context.stageKey)?.[1];
		if (!feature || !/^[a-z0-9][a-z0-9-]*$/.test(feature)) return { issues: [error("no-feature", `stage "${context.stageKey}" names no feature (expected concept:<feature>)`)], couldNotRun: true };
		const file = join(context.project.concept, feature, "components.json");
		const path = toProjectRelative(context.project, file);
		const issues: CheckIssue[] = [];
		const components = await readProjectJson<ConceptComponent[]>(context.project, file, issues);
		if (components === undefined) return { issues };
		if (Array.isArray(components) && components.length === 0) {
			// A feature without a circuit (outline, mounting) may add no purchased part at all.
			const features = await readJson<FeatureEntry[]>(join(context.project.spec, "features.json")).catch(() => undefined);
			if (Array.isArray(features) && features.find((entry) => entry.id === feature)?.circuit === false) {
				return { issues, summary: `${feature} has no circuit (spec/features.json) and adds no purchased part` };
			}
		}
		if (!Array.isArray(components) || components.length === 0) return { issues: [error("invalid-components", `${path} must be a non-empty array of components`, path)] };
		for (const [index, component] of components.entries()) {
			const label = `component ${index + 1} (${component?.role ?? "no role"})`;
			if (typeof component?.role !== "string" || typeof component.ipn !== "string" || typeof component.reason !== "string" || !(component.quantity > 0)) {
				issues.push(error("invalid-component", `${label}: needs role, quantity > 0, ipn and reason`, path));
				continue;
			}
			const record = await parts.get(component.ipn);
			if (!record) {
				issues.push(error("unknown-part", `${label}: no part record ${component.ipn}`, path));
				continue;
			}
			for (const problem of await sourcingProblems(parts, record)) issues.push(error("unsourced-part", `${label}, ${record.ipn}: ${problem}`, path));
		}
		return { issues, summary: issues.length === 0 ? `${components.length} component(s), each with datasheet and verified offer` : undefined };
	});
}

async function bomLineIssues(parts: Parts, line: BomLine, quantityBuilt: number, path: string): Promise<CheckIssue[]> {
	const issues: CheckIssue[] = [];
	const record = await parts.get(line.ipn);
	if (!record) return [error("unknown-part", `${line.ipn}: no such part record`, path)];
	const source = record.sources.find((candidate) => candidate.mpn === line.mpn && candidate.manufacturer === line.manufacturer);
	if (!source) return [error("unknown-source", `${line.ipn}: the record has no source ${line.manufacturer} ${line.mpn}`, path)];
	for (const problem of await parts.verifyDatasheet(source.datasheet)) issues.push(error("datasheet", `${line.ipn} (${line.mpn}): ${problem}`, path));
	if (!line.offerEvidence) return [...issues, error("no-offer", `${line.ipn} (${line.mpn}): no evidence-backed offer — price and stock are unverified`, path)];
	const offer = (source.offers ?? []).find((candidate) => candidate.evidence === line.offerEvidence && candidate.distributor === line.distributor && candidate.unitPrice === line.unitPrice);
	if (!offer) return [...issues, error("offer-not-recorded", `${line.ipn} (${line.mpn}): the BOM price ${line.unitPrice} ${line.currency} from ${line.distributor} (evidence ${line.offerEvidence}) is not an offer recorded on the part`, path)];
	const verdict = await parts.verifyOffer(offer, source);
	for (const problem of verdict.problems) issues.push(error("offer-evidence", `${line.ipn} (${line.mpn}): ${problem}`, path));
	if (verdict.ageDays > MAX_OFFER_AGE_DAYS) issues.push(error("offer-stale", `${line.ipn} (${line.mpn}): the offer was seen ${verdict.ageDays} days ago (limit ${MAX_OFFER_AGE_DAYS}); fetch the page again`, path));
	if (line.priceSeenAt !== offer.seenAt || line.currency !== offer.currency || (line.stock ?? null) !== (offer.stock ?? null)) issues.push(error("offer-mismatch", `${line.ipn}: the BOM line does not repeat its offer (currency, stock or time differ); rebuild the BOM`, path));
	const needed = line.quantity * quantityBuilt;
	if (offer.stock === undefined) {
		const message = `${line.ipn} (${line.mpn}): the offer from ${offer.distributor} states no stock, so availability of the ${needed} piece(s) needed is unverified; list this line as a gate item`;
		issues.push({ code: "stock-unknown", severity: "warning", message, at: { path, anchor: { kind: "text", quote: line.ipn } } });
	}
	else if (offer.stock < needed) issues.push(error("insufficient-stock", `${line.ipn} (${line.mpn}): ${offer.distributor} had ${offer.stock} in stock, the build needs ${needed} (${line.quantity} × ${quantityBuilt} boards); record an offer from a distributor that has enough, or pick another source`, path));
	// Generic part numbers follow from the specification, so a generic part cannot duplicate another one.
	if (line.isNewPart && !record.generic && !record.creationNote) {
		const alternatives = await parts.alternatives(record);
		if (alternatives.length > 0) issues.push(error("no-creation-note", `${line.ipn} is a new part without a creationNote although the library has fitting parts: ${alternatives.map((a) => a.record.ipn).join(", ")}`, path));
	}
	return issues;
}

function validBom(bom: unknown): bom is ProjectBom {
	const candidate = bom as ProjectBom | undefined;
	return (
		candidate?.schema === 1 &&
		typeof candidate.project === "string" &&
		Number.isInteger(candidate.quantityBuilt) &&
		candidate.quantityBuilt > 0 &&
		Array.isArray(candidate.lines) &&
		typeof candidate.totals === "object" &&
		candidate.totals !== null &&
		candidate.lines.every((line) => typeof line?.ipn === "string" && line.quantity > 0 && typeof line.mpn === "string" && typeof line.manufacturer === "string")
	);
}

function bomCheck(parts: Parts): CheckDefinition {
	return define("parts.bom", "BOM backed by evidence", "Every BOM line has a part record, a stored datasheet and a price whose stored evidence still verifies and is at most 30 days old; a stated stock covers the build; totals are correct.", async (context) => {
		const file = join(context.project.concept, "bom.json");
		const path = toProjectRelative(context.project, file);
		const issues: CheckIssue[] = [];
		const bom = await readProjectJson<ProjectBom>(context.project, file, issues);
		if (bom === undefined) return { issues };
		if (!validBom(bom) || bom.lines.length === 0) return { issues: [error("invalid-bom", `${path} is not a ProjectBom with at least one line (build it with bom_build)`, path)] };
		for (const line of bom.lines) issues.push(...(await bomLineIssues(parts, line, bom.quantityBuilt, path)));
		const totals = bomTotals(bom.lines);
		const sameCost = totals.unitCost === undefined ? bom.totals.unitCost === undefined : bom.totals.unitCost !== undefined && Math.abs(totals.unitCost - bom.totals.unitCost) < 1e-6;
		if (!sameCost || totals.currency !== bom.totals.currency || totals.lineCount !== bom.totals.lineCount || totals.newParts !== bom.totals.newParts || totals.reusedParts !== bom.totals.reusedParts) {
			issues.push(error("totals", `BOM totals are ${JSON.stringify(bom.totals)} but the lines give ${JSON.stringify(totals)}`, path));
		}
		return { issues, summary: issues.length === 0 ? `${bom.lines.length} line(s), unit cost ${totals.unitCost} ${totals.currency}` : undefined, data: { totals } as JsonValue };
	});
}

function bomMatchCheck(parts: Parts): CheckDefinition {
	return define("parts.bom-match", "Schematic matches the approved BOM", "Every schematic component in the BOM carries the IPN of a part record, and the approved BOM's parts are all placed.", async (context) => {
		const schematic = toProjectRelative(context.project, context.project.kicadSchematic);
		const issues: CheckIssue[] = [];
		const bom = await readProjectJson<ProjectBom>(context.project, join(context.project.concept, "bom.json"), issues);
		const components = await schematicComponents(parts.kicad, context.project);
		const placed = new Set<string>();
		const known = new Map<string, boolean>();
		for (const component of components) {
			if (component.ipn === "") {
				issues.push({ ...error("no-ipn", `${component.ref} (${component.value}) has no ${PART_FIELDS.ipn} field`), at: { path: schematic, anchor: { kind: "ref", ref: component.ref } } });
				continue;
			}
			if (!known.has(component.ipn)) known.set(component.ipn, (await parts.get(component.ipn)) !== undefined);
			if (!known.get(component.ipn)) issues.push({ ...error("unknown-part", `${component.ref}: ${PART_FIELDS.ipn} "${component.ipn}" names no part record`), at: { path: schematic, anchor: { kind: "ref", ref: component.ref } } });
			placed.add(component.ipn);
		}
		const approved = new Set((bom?.lines ?? []).map((line) => line.ipn));
		for (const ipn of [...approved].sort()) if (!placed.has(ipn)) issues.push(error("missing-from-schematic", `${ipn} is in the approved BOM but no schematic component carries it`, schematic));
		if (bom) for (const ipn of [...placed].sort()) if (!approved.has(ipn)) issues.push(warning("not-in-bom", `${ipn} is placed in the schematic but is not in the approved BOM`, schematic));
		return { issues, summary: issues.length === 0 ? `${components.length} component(s), ${placed.size} part number(s), all in the approved BOM` : undefined };
	});
}

async function snapshotHash(project: ProjectPaths, item: LibraryItemRef, symbols: ReadonlyMap<string, string>): Promise<string | undefined> {
	if (item.kind === "symbol") return symbols.get(item.name);
	const file = snapshotFile(project, item);
	if (!existsSync(file)) return undefined;
	return item.kind === "model3d" ? sha256File(file) : libraryItemHash("footprint", await readFile(file, "utf8"));
}

function librarySyncCheck(parts: Parts): CheckDefinition {
	return define("parts.library-sync", "Project library snapshot intact", "kicad/lib/ holds exactly what lock.json names, every used part has its items there, and every schematic symbol resolves to the snapshot.", async (context) => {
		const project = context.project;
		const lockPath = toProjectRelative(project, project.kicadLibLock);
		const lock = await readLock(project);
		if (!lock) return { issues: [error("no-lock", `${lockPath} does not exist; run library_sync`, lockPath)] };
		const issues: CheckIssue[] = [];
		const paths = snapshotPaths(project);
		const symbols = new Map<string, string>();
		if (existsSync(paths.symbols)) for (const node of symbolNodes(await readFile(paths.symbols, "utf8"))) symbols.set(String(value(node, 0)?.value ?? ""), itemNodeHash(node));

		const locked = new Set<string>();
		for (const item of lock.items) {
			locked.add(`${item.kind}:${item.name}`);
			const file = toProjectRelative(project, snapshotFile(project, item));
			const actual = await snapshotHash(project, item, symbols);
			if (actual === undefined) issues.push(error("snapshot-missing", `${item.kind} ${item.name} is in the lock but not in ${file}`, file));
			else if (actual !== item.contentHash) issues.push(error("snapshot-changed", `${item.kind} ${item.name} in ${file} differs from the locked content; edit the library item and run library_sync, never the snapshot`, file));
		}

		const use = await schematicUse(project);
		for (const ipn of [...new Set([...lock.parts.map((part) => part.ipn), ...use.ipns])].sort()) {
			const record = await parts.get(ipn);
			if (!record) {
				issues.push(error("unknown-part", `part ${ipn} is used by the design but has no record`, lockPath));
				continue;
			}
			if (!lock.parts.some((part) => part.ipn === ipn)) issues.push(error("part-not-synced", `part ${ipn} is placed in the schematic but is not in the lock; run library_sync`, lockPath));
			for (const item of await partItems(parts, record)) if (!locked.has(`${item.kind}:${item.name}`)) issues.push(error("item-missing", `part ${ipn} needs ${item.kind} ${item.name}, which is not in the snapshot (create it in the library, then library_sync)`, lockPath));
		}
		const schematic = toProjectRelative(project, project.kicadSchematic);
		for (const libId of [...use.libIds].sort()) {
			const [nickname, name = ""] = libId.split(":");
			if (nickname !== EISLER_LIB_NICKNAME || !symbols.has(name)) issues.push(error("unresolved-symbol", `schematic symbol ${libId} is not in the project snapshot (${EISLER_LIB_NICKNAME}:<name> from kicad/lib)`, schematic));
		}
		return { issues, summary: issues.length === 0 ? `${lock.items.length} item(s) of ${lock.parts.length} part(s) match the lock` : undefined };
	});
}

async function newestRelease(project: ProjectPaths): Promise<ReleaseManifest | undefined> {
	let names: string[] = [];
	try {
		names = (await readdir(project.release)).filter((name) => !name.startsWith("."));
	} catch (failure) {
		if ((failure as NodeJS.ErrnoException).code !== "ENOENT") throw failure;
	}
	let newest: ReleaseManifest | undefined;
	for (const name of names) {
		const manifest = await readJson<ReleaseManifest>(join(project.release, name, "manifest.json"));
		if (manifest?.revision && manifest.createdAt && (!newest || manifest.createdAt > newest.createdAt)) newest = manifest;
	}
	return newest;
}

function usageRecordedCheck(parts: Parts): CheckDefinition {
	return define("parts.usage-recorded", "Release usage recorded", "The newest release has its bom/bom.json and a `released` usage entry for every line.", async (context) => {
		const project = context.project;
		const manifest = await newestRelease(project);
		if (!manifest) return { issues: [error("no-release", "no release manifest exists; run release_build")] };
		const file = join(project.release, manifest.revision, "bom", "bom.json");
		const path = toProjectRelative(project, file);
		const bom = await readJson<ProjectBom>(file);
		if (!bom) return { issues: [error("no-release-bom", `${path} does not exist; run parts_record_release for revision ${manifest.revision}`, path)] };
		const issues: CheckIssue[] = [];
		for (const line of bom.lines) {
			const recorded = (await parts.usage(line.ipn)).some((entry) => entry.event === "released" && entry.project === project.slug && entry.release === manifest.revision);
			if (!recorded) issues.push(error("usage-missing", `${line.ipn}: no released usage entry for revision ${manifest.revision}; run parts_record_release`, path));
		}
		return { issues, summary: issues.length === 0 ? `release ${manifest.revision}: ${bom.lines.length} part(s) recorded` : undefined };
	});
}

/** `parts.selection`, `parts.bom`, `parts.bom-match`, `parts.library-sync`, `parts.usage-recorded`. */
export function createChecks(parts: Parts): CheckDefinition[] {
	return [selectionCheck(parts), bomCheck(parts), bomMatchCheck(parts), librarySyncCheck(parts), usageRecordedCheck(parts)];
}
