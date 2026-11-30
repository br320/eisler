import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { statusRank } from "@eisler/contracts";
import type { AgentIdentity, AttestationRecord, EvidenceRecord, LibraryItemRef, LibraryItemStatus, LibraryPaths, LibraryService, ProjectPaths, ReleaseStatus, SourceRef, StatusReport, VerificationCheck } from "@eisler/contracts";
import { modelReference, previewBoard, readFootprint } from "@eisler/kicad-lib";
import type { ItemFacts, LintIssue } from "@eisler/kicad-lib";
import type { KicadRunner } from "@eisler/kicad-runner";
import { section, sectionRule } from "@eisler/knowledge";
import type { ChecklistItem, ItemClass } from "@eisler/knowledge";
import { partItems } from "@eisler/parts";
import type { Parts } from "@eisler/parts";
import { readJson, stableStringify, writeFileAtomic, writeJson } from "@eisler/store";
import { assess, describeItem } from "./assess.js";
import type { Assessment, Pairing } from "./assess.js";
import { deriveStatus, readRecords, recordContent, recordDir, recordFileName, recordId, statusFile, verificationOutcome } from "./records.js";
import type { StoredRecord, StoredVerificationRecord } from "./records.js";
import { buildStatusReport, sameReport, statusReportFile } from "./report.js";
import { readWaivers, withWaivers } from "./waivers.js";

export interface VerificationOptions {
	library: LibraryPaths;
	parts: Parts;
	kicad: KicadRunner;
	/** Lowest status a design may use; default `datasheet-verified`. */
	minimumStatus?: ReleaseStatus;
	now?: () => Date;
}

export interface Dossier {
	item: LibraryItemRef;
	contentHash: string;
	status: LibraryItemStatus;
	facts: ItemFacts;
	lint: LintIssue[];
	/** Item classes that selected the checklist (`power-symbol`, `mechanical-footprint`, …). */
	classes: ItemClass[];
	/** Deterministic agreement with the items this one is used with: symbol ↔ footprint pads, footprint ↔ model fit. */
	pairings: Pairing[];
	checklist: ChecklistItem[];
	usedByParts: string[];
	datasheets: SourceRef[];
	/** Absolute paths of PNG renders under `<library>/.cache/verification/`. */
	renders: string[];
	/** Limits of the facts above, and renders that could not be made. */
	notes: string[];
}

export interface SubmitVerificationInput {
	item: LibraryItemRef;
	/** The datasheet the item was compared with. Omit only for an item whose checklist needs none (a power symbol). */
	datasheet?: SourceRef;
	checks: VerificationCheck[];
	notes?: string;
	verifier: AgentIdentity;
	author: AgentIdentity;
	/** Hash of the content the verifier looked at (`Dossier.contentHash`). When given and the item has changed since, the record does not promote. */
	contentHash?: string;
}

export interface SubmitVerificationResult {
	record: StoredVerificationRecord;
	status: LibraryItemStatus;
	promoted: boolean;
	refusedBecause?: string[];
}

export interface Verification {
	readonly library: LibraryPaths;
	readonly minimumStatus: ReleaseStatus;
	/** The parts database this verification writes through. */
	readonly parts: Parts;
	/** Current status. Recomputes the content hash; a changed item is reported (and persisted) as `draft`. */
	status(item: LibraryItemRef): Promise<LibraryItemStatus>;
	evidence(item: LibraryItemRef): Promise<EvidenceRecord[]>;
	/** What a verifier needs: extracted facts, lint result, pairings, the class-specific checklist, renders. */
	dossier(item: LibraryItemRef, options?: { renderDir?: string; renders?: boolean }): Promise<Dossier>;
	/** Stores a verifier's record and, if it passes every rule, promotes the item to `datasheet-verified`. */
	submitVerification(input: SubmitVerificationInput): Promise<SubmitVerificationResult>;
	/** A person's attestation (web UI only). Grants `prototype-proven` or `production`. Throws when a rule is not met. */
	attest: LibraryService["attest"];
	statusReport(project: ProjectPaths): Promise<StatusReport>;
	/** Writes `release/<revision>/status-report.json` (stable JSON) and returns what is on disk. Idempotent. */
	writeStatusReport(project: ProjectPaths, revision: string): Promise<StatusReport>;
	/** Items of the given parts that are below `minimumStatus`. */
	outstanding(ipns: readonly string[]): Promise<{ ipn: string; item: LibraryItemRef; status: ReleaseStatus }[]>;
}

/** Prefix of a source that cites a knowledge-base section instead of a datasheet: `kb:design.connectors-mounting`. */
export const KNOWLEDGE_REF_PREFIX = "kb:";

function isKnowledgeRef(ref: SourceRef): boolean {
	return ref.document.startsWith(KNOWLEDGE_REF_PREFIX);
}

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Problems of a knowledge-base citation: the section must exist and, for a check, `locator` must name one of its
 * numbered rules ("rule 2"); a quote, when given, must be in that rule.
 */
function knowledgeRefProblems(ref: SourceRef, needsRule: boolean): string[] {
	const id = ref.document.slice(KNOWLEDGE_REF_PREFIX.length);
	if (section(id) === undefined) return [`${ref.document} names no knowledge-base section (kb_search lists them, e.g. kb:design.connectors-mounting)`];
	if (!needsRule && ref.locator === undefined) return [];
	const number = /^rule\s+(\d+)$/i.exec(ref.locator?.trim() ?? "")?.[1];
	if (number === undefined) return [`${ref.document}: locator must name the rule, as "rule N" (got ${ref.locator === undefined ? "none" : `"${ref.locator}"`})`];
	const rule = sectionRule(id, Number(number));
	if (rule === undefined) return [`${ref.document} has no rule ${number} in its Rules list`];
	if (ref.quote !== undefined && !collapse(rule).includes(collapse(ref.quote))) return [`${ref.document} rule ${number} does not contain the quoted text "${ref.quote}"`];
	return [];
}

/** `VerificationRecord.datasheet` of a record for an item whose checklist needs no datasheet. */
export const NO_DATASHEET: SourceRef = { document: "" };

const HARNESS: AgentIdentity = { role: "harness" };
const REVISION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RENDER_DPI = 300;
/** A footprint is a few millimetres across: at 300 dpi its pin-1 marking and silkscreen are a handful of pixels. */
const FOOTPRINT_RENDER_DPI = 1200;
const STATUS_FIELDS = (status: LibraryItemStatus): string => stableStringify({ kind: status.kind, name: status.name, status: status.status, contentHash: status.contentHash, evidence: status.evidence, unsettled: status.unsettled });
/** An undeterminable check's `observed` must name what was searched, with page numbers: "pages 1-3", "p. 2". */
const PAGES_NAMED = /\b(?:pages?|pp?\.)\s*\d/i;

/** Why a check may not be recorded as undeterminable; undefined when it may. */
function undeterminableProblem(check: VerificationCheck, entry: ChecklistItem): string | undefined {
	if (entry.mayBeUndeterminable !== true) return "is marked undeterminable, but this checklist item must be settled from the documents (only items marked \"may be undeterminable\" allow it): compare it, or fail it saying what differs or could not be confirmed";
	if (check.pass) return "is marked undeterminable and passed at once: an undeterminable check has pass false";
	if (!PAGES_NAMED.test(check.observed)) return `is undeterminable, so observed must say what was searched, naming the pages (e.g. "datasheet pages 1-3 and the drawing on page 2 searched: no contact is numbered or marked + or -"); got "${check.observed}"`;
	return undefined;
}

const isoTime = (date: Date): string => date.toISOString().replace(/\.\d{3}Z$/, "Z");
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function insideDirectory(directory: string, file: string): boolean {
	const path = relative(resolve(directory), resolve(file));
	return path !== "" && !path.startsWith("..") && !isAbsolute(path);
}

class LibraryVerification implements Verification {
	readonly library: LibraryPaths;
	readonly minimumStatus: ReleaseStatus;
	readonly parts: Parts;
	readonly #parts: Parts;
	readonly #kicad: KicadRunner;
	readonly #now: () => Date;
	/** Status and record writes of this process run one after another (read tools may call `status()` in parallel). */
	#queue: Promise<unknown> = Promise.resolve();
	/** Status files (path + content) this process has seen committed, so a plain read asks git once per item state. */
	readonly #committed = new Set<string>();

	constructor(options: VerificationOptions) {
		this.library = options.library;
		this.minimumStatus = options.minimumStatus ?? "datasheet-verified";
		this.parts = options.parts;
		this.#parts = options.parts;
		this.#kicad = options.kicad;
		this.#now = options.now ?? (() => new Date());
	}

	#serial<T>(work: () => Promise<T>): Promise<T> {
		const run = this.#queue.then(work, work);
		this.#queue = run.catch(() => undefined);
		return run;
	}

	// ── status ──

	// The public methods are arrow properties: the app passes them on their own (`libraryService(parts, v.statusReport, v.attest)`).

	status = (item: LibraryItemRef): Promise<LibraryItemStatus> => this.#serial(async () => (await this.#syncStatus(item, HARNESS)).status);

	/**
	 * Brings `status/<kind>/<name>.json` in line with the item's current content and its records, and commits it
	 * together with `alsoCommit` (a record just written). The file is what `parts.itemStatus` reads; the records
	 * are what decides.
	 */
	async #syncStatus(item: LibraryItemRef, by: AgentIdentity, change?: { summary: string; alsoCommit: string[] }): Promise<{ status: LibraryItemStatus; changed: boolean }> {
		const ref: LibraryItemRef = { kind: item.kind, name: item.name };
		const contentHash = await this.#parts.itemHash(ref);
		if (contentHash === undefined) throw new Error(`library ${describeItem(ref)} does not exist (${this.#parts.itemFile(ref)})`);
		const file = statusFile(this.library, ref);
		const stored = await readJson<LibraryItemStatus>(file);
		const derived = deriveStatus((await readRecords(this.library, ref)).map((entry) => entry.record), contentHash);
		const wanted = { ...ref, status: derived.status, contentHash, evidence: derived.evidence, ...(derived.unsettled ? { unsettled: derived.unsettled } : {}) };
		const subject = `${ref.kind}:${ref.name}`;

		if (stored === undefined && derived.status === "draft" && derived.unsettled === undefined) {
			// A never-verified item has no status file. The time is the file's, so repeated reads agree.
			if (change) await this.#parts.recordChange({ action: "create", subject, summary: change.summary, by }, change.alsoCommit);
			return { status: { ...wanted, updatedAt: isoTime((await stat(this.#parts.itemFile(ref))).mtime) }, changed: false };
		}
		const committedKey = (status: LibraryItemStatus): string => `${file}\n${stableStringify(status)}`;
		if (stored !== undefined && STATUS_FIELDS(stored) === STATUS_FIELDS({ ...wanted, updatedAt: "" })) {
			// Also commits a status file that an interrupted earlier call wrote and did not commit (nothing happens when it is committed).
			if (change) await this.#parts.recordChange({ action: "create", subject, summary: change.summary, by }, [...change.alsoCommit, file]);
			else if (!this.#committed.has(committedKey(stored))) await this.#parts.recordChange({ action: "status", subject, summary: `status ${stored.status} committed after an interrupted write`, by }, [file]);
			this.#committed.add(committedKey(stored));
			return { status: stored, changed: false };
		}
		const status: LibraryItemStatus = { ...wanted, updatedAt: isoTime(this.#now()) };
		await writeJson(file, status);
		const reset = stored !== undefined && stored.contentHash !== contentHash;
		const summary = change?.summary ?? (reset ? `content changed; status reset (was ${stored.status})` : `status file brought in line with the records: ${status.status}`);
		await this.#parts.recordChange({ action: "status", subject, summary, by }, [...(change?.alsoCommit ?? []), file]);
		this.#committed.add(committedKey(status));
		return { status, changed: true };
	}

	evidence = async (item: LibraryItemRef): Promise<EvidenceRecord[]> => (await readRecords(this.library, item)).map((entry) => entry.record);

	// ── dossier ──

	dossier = async (item: LibraryItemRef, options: { renderDir?: string; renders?: boolean } = {}): Promise<Dossier> => {
		const assessment = await assess(this.#parts, item);
		const status = await this.status(item);
		const notes = [...assessment.notes];
		let renders: string[] = [];
		if (options.renders !== false) {
			const dir = options.renderDir ?? join(this.library.root, ".cache", "verification", item.kind, item.name);
			const made = await this.#render(assessment, dir);
			renders = made.files;
			notes.push(...made.failures);
		}
		const { item: ref, contentHash, facts, lint, classes, pairings, checklist, usedByParts, datasheets } = assessment;
		return { item: ref, contentHash, status, facts, lint, classes, pairings, checklist, usedByParts, datasheets, renders, notes };
	};

	/** Renders what the kind allows; a failed render is reported in the dossier notes, never hidden. */
	async #render(assessment: Assessment, dir: string): Promise<{ files: string[]; failures: string[] }> {
		const files: string[] = [];
		const failures: string[] = [];
		const attempt = async (what: string, render: () => Promise<string[]>): Promise<void> => {
			try {
				files.push(...(await render()));
			} catch (error) {
				failures.push(`Render of ${what} failed, so it could not be looked at: ${message(error)}`);
			}
		};
		const { item, file } = assessment;
		const rasterize = (svgs: string[], dpi = RENDER_DPI): Promise<string[]> => Promise.all(svgs.map((svg) => this.#kicad.rasterize(svg, svg.replace(/\.svg$/, ".png"), { dpi })));
		if (item.kind === "symbol") {
			await attempt(`symbol ${item.name}`, async () => rasterize(await this.#kicad.symbolSvg(file, dir, { symbol: item.name })));
			return { files, failures };
		}
		if (item.kind === "footprint") {
			await attempt(`footprint ${item.name}`, async () => rasterize(await this.#kicad.footprintSvg(dirname(file), dir, { footprint: item.name }), FOOTPRINT_RENDER_DPI));
		}
		// Footprint with its model, from above and at an angle: the only way to judge the model's orientation.
		const scenes = item.kind === "footprint" ? assessment.pairings.filter((pairing) => pairing.with.kind === "model3d").map((pairing) => ({ footprint: item.name, model: pairing.with.name })) : assessment.pairings.map((pairing) => ({ footprint: pairing.with.name, model: item.name }));
		for (const scene of scenes) {
			await attempt(`footprint ${scene.footprint} with model ${scene.model}`, () => this.#renderScene(scene.footprint, scene.model, join(dir, `3d-${scene.footprint}`)));
		}
		return { files, failures };
	}

	async #renderScene(footprintName: string, modelName: string, dir: string): Promise<string[]> {
		const footprintFile = this.#parts.itemFile({ kind: "footprint", name: footprintName });
		const stepFile = this.#parts.itemFile({ kind: "model3d", name: modelName });
		if (!existsSync(footprintFile)) throw new Error(`footprint ${footprintName} does not exist`);
		if (!existsSync(stepFile)) throw new Error(`model ${modelName} does not exist`);
		const footprint = readFootprint(await readFile(footprintFile, "utf8"));
		await mkdir(join(dir, "lib", "3d"), { recursive: true });
		await copyFile(stepFile, join(dir, "lib", "3d", `${modelName}.step`));
		const board = join(dir, "preview.kicad_pcb");
		await writeFileAtomic(board, previewBoard(footprint.node, { modelPath: modelReference(modelName) }));
		const top = await this.#kicad.boardRender(board, join(dir, `${modelName}-top.png`), { side: "top", width: 1000, height: 800 });
		const angled = await this.#kicad.boardRender(board, join(dir, `${modelName}-iso.png`), { side: "top", rotate: "-45,0,30", width: 1000, height: 800 });
		return [top, angled];
	}

	// ── verification records ──

	submitVerification = (input: SubmitVerificationInput): Promise<SubmitVerificationResult> => this.#serial(() => this.#submit(input));

	async #submit(input: SubmitVerificationInput): Promise<SubmitVerificationResult> {
		const assessment = await assess(this.#parts, input.item);
		const item = assessment.item;
		const { checks, datasheet, refusals, unsettled } = await this.#judge(input, assessment);
		const content: Omit<StoredVerificationRecord, "id" | "createdAt"> = {
			schema: 1,
			type: "verification",
			item,
			// The hash the verifier looked at; a record for other content never counts for the current one.
			contentHash: input.contentHash ?? assessment.contentHash,
			datasheet,
			checks,
			verdict: refusals.length > 0 ? "fail" : unsettled.length > 0 ? "unsettled" : "pass",
			...(input.notes === undefined || input.notes === "" ? {} : { notes: input.notes }),
			verifier: input.verifier,
			author: input.author,
			...(refusals.length === 0 ? {} : { refusedBecause: refusals }),
		};
		const before = deriveStatus((await readRecords(this.library, item)).map((entry) => entry.record), assessment.contentHash).status;
		const { record, file } = await this.#store<StoredVerificationRecord>(content);
		const outcome =
			record.verdict === "pass" ? "passed" : record.verdict === "unsettled" ? `unsettled: no stored document settles ${unsettled.map((check) => check.id).join(", ")}` : `failed: ${refusals[0] ?? ""}`;
		const { status } = await this.#syncStatus(item, input.verifier, { summary: `verification ${record.id} ${outcome}`.slice(0, 300), alsoCommit: [file] });
		return {
			record,
			status,
			promoted: record.verdict === "pass" && statusRank(status.status) > statusRank(before),
			...(refusals.length === 0 ? {} : { refusedBecause: refusals }),
		};
	}

	/**
	 * Applies promotion rules 1–7 and returns the checks and datasheet as they are stored, the rules not met, and the
	 * checks validly recorded as undeterminable (they decide between `pass` and `unsettled` when no rule failed).
	 */
	async #judge(input: SubmitVerificationInput, assessment: Assessment): Promise<{ checks: VerificationCheck[]; datasheet: SourceRef; refusals: string[]; unsettled: VerificationCheck[] }> {
		const refusals: string[] = [];
		const { item, checklist } = assessment;
		const what = describeItem(item);

		// (1) independence
		const { verifier, author } = input;
		if (verifier.role !== "library-verifier") refusals.push(`the verifier's role is "${verifier.role}", not library-verifier`);
		if (verifier.conversationId === undefined) refusals.push("the verifier has no conversation id, so its independence from the author cannot be shown");
		else if (verifier.conversationId === author.conversationId) refusals.push(`verifier and author are the same conversation (${verifier.conversationId}): an item cannot be verified by the agent that authored it`);

		// (2) the content that was looked at is the current content
		if (input.contentHash !== undefined && input.contentHash !== assessment.contentHash) {
			refusals.push(`${what} changed since it was looked at: the record is for content ${input.contentHash.slice(0, 12)}…, the file now has ${assessment.contentHash.slice(0, 12)}…; read the dossier again`);
		}

		// (3) every checklist item exactly once, nothing else
		const byId = new Map<string, number>();
		for (const check of input.checks) byId.set(check.id, (byId.get(check.id) ?? 0) + 1);
		const known = new Map(checklist.map((entry) => [entry.id, entry]));
		const missing = checklist.filter((entry) => !byId.has(entry.id)).map((entry) => entry.id);
		if (missing.length > 0) refusals.push(`checklist item(s) not covered: ${missing.join(", ")}`);
		const repeated = [...byId].filter(([, count]) => count > 1).map(([id]) => id);
		if (repeated.length > 0) refusals.push(`checklist item(s) given more than once: ${repeated.join(", ")}`);
		const unknown = [...byId.keys()].filter((id) => !known.has(id));
		if (unknown.length > 0) refusals.push(`not checklist item(s) of this ${item.kind}${assessment.classes.length > 0 ? ` (${assessment.classes.join(", ")})` : ""}: ${unknown.join(", ")}`);

		// (4) datasheet items cite a page of a datasheet stored in the library; a board feature's may cite the
		// knowledge-base rule it was built from instead (it has no manufacturer datasheet)
		const boardFeature = assessment.classes.includes("board-feature");
		const needsDatasheet = checklist.some((entry) => entry.needsDatasheet) && !boardFeature;
		const datasheet = input.datasheet ?? NO_DATASHEET;
		if (boardFeature && input.datasheet !== undefined) {
			const problems = isKnowledgeRef(datasheet) ? knowledgeRefProblems(datasheet, false) : await this.#datasheetProblems(datasheet);
			for (const problem of problems) refusals.push(`datasheet: ${problem}`);
		}
		const soundness = new Map<string, Promise<string[]>>();
		const problemsOf = (ref: SourceRef, page?: number): Promise<string[]> => {
			const key = `${ref.document}\n${ref.sha256 ?? ""}\n${page ?? ""}`;
			let pending = soundness.get(key);
			if (!pending) soundness.set(key, (pending = this.#datasheetProblems(ref, page)));
			return pending;
		};
		let datasheetUnsound = false;
		if (needsDatasheet) {
			if (input.datasheet === undefined) refusals.push("no datasheet is named, and this checklist has items that must be compared with one");
			else for (const problem of await problemsOf(datasheet)) refusals.push(`datasheet: ${problem}`);
			datasheetUnsound = input.datasheet !== undefined && (await problemsOf(datasheet)).length > 0;
		}
		const checks: VerificationCheck[] = [];
		for (const check of input.checks) {
			const entry = known.get(check.id);
			// A check that cites the record's datasheet without repeating the hash means those bytes.
			const source: SourceRef = check.source.sha256 === undefined && datasheet.sha256 !== undefined && check.source.document === datasheet.document ? { ...check.source, sha256: datasheet.sha256 } : check.source;
			const { undeterminable, ...plain } = check;
			checks.push({ ...plain, description: entry?.description ?? check.description, source, ...(undeterminable === true ? { undeterminable } : {}) });
			if (!entry?.needsDatasheet) continue;
			if (isKnowledgeRef(source)) {
				if (!boardFeature) refusals.push(`${check.id}: cites ${source.document}, but a knowledge-base rule stands in for a datasheet only on a board feature (no part uses it); ${what} is used by ${assessment.usedByParts.join(", ") || "a part"} or is not one, so cite its datasheet`);
				else for (const problem of knowledgeRefProblems(source, true)) refusals.push(`${check.id}: ${problem}`);
			} else if (boardFeature && (source.document === "" || source.page === undefined)) {
				refusals.push(`${check.id}: cite the knowledge-base rule the board feature was built from (document "kb:<section>", locator "rule N") or a page of a stored drawing`);
			} else if (!source.document) refusals.push(`${check.id}: no datasheet document is cited`);
			else if (source.page === undefined) refusals.push(`${check.id}: no datasheet page is cited`);
			else if (datasheetUnsound && source.document === datasheet.document && source.sha256 === datasheet.sha256) continue; // said once, above
			else for (const problem of await problemsOf(source, source.page)) refusals.push(`${check.id}: ${problem}`);
		}

		// (5) every check passes — except one no stored document can settle, recorded as undeterminable on a checklist
		// item that allows it; such checks make the record `unsettled` instead of `pass`
		const unsettled: VerificationCheck[] = [];
		for (const check of input.checks) {
			const entry = known.get(check.id);
			if (check.undeterminable === true && entry !== undefined) {
				const problem = undeterminableProblem(check, entry);
				if (problem === undefined) unsettled.push(check);
				else refusals.push(`${check.id} ${problem}`);
			} else if (check.pass !== true) refusals.push(`${check.id} failed: expected ${check.expected || "(not stated)"}, observed ${check.observed || "(not stated)"}`);
		}

		// (6) lint: an error blocks, and so does a rule that could not be checked
		const blocking = assessment.lint.filter((issue) => issue.severity !== "warning");
		if (blocking.length > 0) refusals.push(`library lint: ${blocking.map((issue) => `${issue.ruleId}${issue.severity === "not-checked" ? " (not checked)" : ""}: ${issue.message}`).join("; ")}`);

		// (7) deterministic pairing — a symbol's pins on the pads of every part using it; a model on its footprint
		if (item.kind !== "footprint") for (const pairing of assessment.pairings) refusals.push(...pairing.problems);

		return { checks, datasheet, refusals, unsettled };
	}

	async #datasheetProblems(ref: SourceRef, page?: number): Promise<string[]> {
		if (isAbsolute(ref.document) || !insideDirectory(this.library.datasheets, resolve(this.library.root, ref.document))) {
			return [`${ref.document} is not a datasheet stored in the library (datasheets/…); store it with datasheet_add`];
		}
		const problems = await this.#parts.verifyDatasheet(ref);
		if (problems.length > 0 || page === undefined) return problems;
		if (!Number.isInteger(page) || page < 1) return [`page ${page} is not a page number`];
		try {
			const text = await this.#parts.datasheetText(ref, { from: page, to: page });
			return text.length === 0 ? [`${ref.document} has no page ${page}`] : [];
		} catch (error) {
			return [`page ${page} of ${ref.document} could not be read: ${message(error)}`];
		}
	}

	/** Appends a record unless one with the same content exists (a repeated or replayed call). */
	async #store<R extends StoredRecord>(content: Omit<R, "id" | "createdAt"> & Pick<StoredRecord, "item" | "type">): Promise<{ record: R; file: string }> {
		const existing = await readRecords(this.library, content.item);
		const wanted = recordContent(content);
		const at = existing.findLastIndex((entry) => recordContent(entry.record) === wanted);
		const same = existing[at];
		// A later verification of the same content with another outcome (a finding after a pass, a pass after an
		// unsettled record, …) has overruled that record: the same content submitted again is a new verification, not a
		// replay. A record refused on procedure only changes no status, so it is never stored twice.
		const sameOutcome = same?.record.type === "verification" ? verificationOutcome(same.record) : "none";
		const overruled =
			sameOutcome !== "none" &&
			existing.slice(at + 1).some((entry) => entry.record.type === "verification" && entry.record.contentHash === content.contentHash && verificationOutcome(entry.record) !== "none" && verificationOutcome(entry.record) !== sameOutcome);
		if (same && !overruled) return { record: same.record as R, file: same.file };
		const number = (existing.at(-1)?.number ?? 0) + 1;
		const record = { ...content, id: recordId(content.type, content.item, number), createdAt: isoTime(this.#now()) } as unknown as R;
		const file = join(recordDir(this.library, content.item), recordFileName(number));
		await writeJson(file, record);
		return { record, file };
	}

	// ── attestation ──

	attest: LibraryService["attest"] = (input) => this.#serial(() => this.#attest(input));

	async #attest(input: Omit<AttestationRecord, "schema" | "id" | "type" | "contentHash" | "createdAt">): Promise<LibraryItemStatus> {
		const item: LibraryItemRef = { kind: input.item.kind, name: input.item.name };
		const what = describeItem(item);
		if (input.attestedBy?.role !== "human") throw new Error(`only a person can attest ${what}: the attestation comes from role "${String(input.attestedBy?.role)}"`);
		if (input.grants !== "prototype-proven" && input.grants !== "production") throw new Error(`an attestation grants prototype-proven or production, not "${String(input.grants)}"`);
		if (typeof input.statement !== "string" || input.statement.trim() === "") throw new Error(`the attestation of ${what} needs a statement naming the board it was built and tested on`);
		const { status: current } = await this.#syncStatus(item, HARNESS);
		const required: ReleaseStatus = input.grants === "production" ? "prototype-proven" : "datasheet-verified";
		const content: Omit<AttestationRecord, "id" | "createdAt"> = {
			schema: 1,
			type: "attestation",
			item,
			contentHash: current.contentHash,
			grants: input.grants,
			statement: input.statement.trim(),
			...(input.project ? { project: input.project } : {}),
			...(input.boardRevision ? { boardRevision: input.boardRevision } : {}),
			attestedBy: input.attestedBy,
		};
		// An unsettled item passed every check a document can settle; the in-person check is what settles the rest.
		const settledInPerson = input.grants === "prototype-proven" && (current.unsettled?.length ?? 0) > 0;
		if (statusRank(current.status) < statusRank(required) && !settledInPerson) {
			throw new Error(`${what} is ${current.status}; ${input.grants} needs it to be ${required} first (or, for prototype-proven, unsettled: verified except facts no document settles), for its current content`);
		}
		const { record, file } = await this.#store<AttestationRecord>(content);
		return (await this.#syncStatus(item, input.attestedBy, { summary: `attestation ${record.id}: ${input.grants}`, alsoCommit: [file] })).status;
	}

	// ── designs ──

	/** The design's status report, with the owner's waivers in effect (`waivers`). */
	statusReport = async (project: ProjectPaths): Promise<StatusReport> => {
		const report = await buildStatusReport({ parts: this.#parts, kicad: this.#kicad, status: this.status, now: this.#now }, project);
		return withWaivers(report, await readWaivers(project), this.minimumStatus);
	};

	writeStatusReport = async (project: ProjectPaths, revision: string): Promise<StatusReport> => {
		if (!REVISION_NAME.test(revision)) throw new Error(`"${revision}" is not a release revision name (letters, digits, ".", "_", "-")`);
		const file = statusReportFile(project, revision);
		const fresh = await this.statusReport(project);
		const onDisk = await readJson<StatusReport>(file).catch(() => undefined);
		if (onDisk !== undefined && sameReport(onDisk, fresh)) return onDisk;
		await writeJson(file, fresh);
		return fresh;
	};

	outstanding = async (ipns: readonly string[]): Promise<{ ipn: string; item: LibraryItemRef; status: ReleaseStatus }[]> => {
		const below: { ipn: string; item: LibraryItemRef; status: ReleaseStatus }[] = [];
		for (const ipn of [...new Set(ipns)].sort()) {
			const record = await this.#parts.get(ipn);
			if (!record) throw new Error(`no part record ${ipn}`);
			for (const item of await partItems(this.#parts, record)) {
				const status = existsSync(this.#parts.itemFile(item)) ? (await this.status(item)).status : "draft";
				if (statusRank(status) < statusRank(this.minimumStatus)) below.push({ ipn, item, status });
			}
		}
		return below;
	};
}

export function createVerification(options: VerificationOptions): Verification {
	return new LibraryVerification(options);
}
