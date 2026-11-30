import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import { defineEislerTool, statusRank } from "@eisler/contracts";
import type { AgentDelegate, AnyEislerTool, ArtifactRef, EvidenceRecord, JsonSchema, JsonValue, LibraryItemKind, LibraryItemRef, LibraryItemStatus, LibraryPaths, SourceRef, ToolContext, ToolImage, ToolPackage, ToolResult, VerificationCheck } from "@eisler/contracts";
import type { ItemFacts } from "@eisler/kicad-lib";
import { partItems } from "@eisler/parts";
import { sha256File, toProjectRelative } from "@eisler/store";
import type { StoredVerificationRecord } from "./records.js";
import { recordDir, statusFile } from "./records.js";
import { reportItems, statusReportFile } from "./report.js";
import { KNOWLEDGE_REF_PREFIX } from "./verification.js";
import type { Dossier, SubmitVerificationResult, Verification } from "./verification.js";

const KINDS: readonly LibraryItemKind[] = ["symbol", "footprint", "model3d"];
const VERIFIER_TOOLS = ["verification_dossier", "datasheet_read", "datasheet_page", "sym_inspect", "fp_inspect", "model_inspect", "kb_checklist", "kb_read", "view_image", "verification_submit"] as const;

const ITEM_PROPERTIES = {
	kind: { type: "string", enum: [...KINDS], description: "symbol, footprint or model3d." },
	name: { type: "string", description: "Library item name (the file's base name), e.g. TPS54302 or SOIC-8_3.9x4.9mm_P1.27mm." },
} as const;
/** Exactly `kind` and `name`: the caller has no free-text channel to the verifier. */
const ITEM_SCHEMA: JsonSchema = { type: "object", properties: ITEM_PROPERTIES, required: ["kind", "name"], additionalProperties: false };

const asJson = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const libraryRef = (library: LibraryPaths, file: string): string => `library:${relative(resolve(library.root), resolve(file)).split("\\").join("/")}`;

/** Turns a thrown error into a result the model can react to. */
async function reported(work: () => Promise<ToolResult>): Promise<ToolResult> {
	try {
		return await work();
	} catch (error) {
		return { text: message(error), isError: true };
	}
}

function itemOf(args: { kind?: unknown; name?: unknown }): LibraryItemRef {
	if (!KINDS.includes(args.kind as LibraryItemKind)) throw new Error(`kind must be one of ${KINDS.join(", ")}; got "${String(args.kind)}"`);
	if (typeof args.name !== "string" || args.name === "") throw new Error("name must be the library item's name");
	return { kind: args.kind as LibraryItemKind, name: args.name };
}

// ── text ─────────────────────────────────────────────────────────────

function describeTable(facts: ItemFacts): string {
	const columns = [...new Set(facts.table.flatMap((row) => Object.keys(row)))];
	const summary = Object.entries(facts.summary).map(([key, value]) => `${key}: ${value}`).join("; ");
	const rows = facts.table.map((row) => `| ${columns.map((column) => String(row[column] ?? "")).join(" | ")} |`);
	const table = rows.length > 0 ? [`| ${columns.join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`, ...rows].join("\n") : "(no rows)";
	return summary ? `${summary}\n\n${table}` : table;
}

function describeStatus(status: LibraryItemStatus): string {
	const evidence = status.evidence.length > 0 ? `, evidence ${status.evidence.join(", ")}` : "";
	const unsettled = status.unsettled?.length ? `; unsettled, usable, to check in person on the first article: ${status.unsettled.map((check) => check.id).join(", ")}` : "";
	return `${status.kind} ${status.name}: ${status.status}${evidence}${unsettled} (content ${status.contentHash.slice(0, 12) || "missing"}…, since ${status.updatedAt})`;
}

function describeEvidence(records: readonly EvidenceRecord[]): string {
	if (records.length === 0) return "No verification or attestation records.";
	return records
		.map((record) => {
			if (record.type === "attestation") return `${record.id} ${record.createdAt}: attestation by ${record.attestedBy.name ?? record.attestedBy.role} grants ${record.grants} — ${record.statement}`;
			const refused = (record as StoredVerificationRecord).refusedBecause ?? [];
			return `${record.id} ${record.createdAt}: verification ${record.verdict} for content ${record.contentHash.slice(0, 12)}…${refused.length > 0 ? ` — ${refused.join("; ")}` : ""}`;
		})
		.join("\n");
}

/** The dossier as text: what the verifier reads, and the whole of what the brief is built from. */
export function describeDossier(dossier: Dossier, library: LibraryPaths): string {
	const { item } = dossier;
	const lint = dossier.lint.length === 0 ? "No lint issues." : dossier.lint.map((issue) => `- ${issue.severity} ${issue.ruleId}: ${issue.message}`).join("\n");
	const pairings =
		dossier.pairings.length === 0
			? "Not paired with another item (no part uses it)."
			: dossier.pairings
					.map((pairing) => {
						const via = pairing.parts.length > 0 ? ` (part ${pairing.parts.join(", ")})` : "";
						const pads = pairing.unusedPads.length > 0 ? ` Pads no symbol pin uses: ${pairing.unusedPads.join(", ")}.` : "";
						return `- with ${pairing.with.kind} ${pairing.with.name}${via}: ${pairing.problems.length === 0 ? "agrees." : pairing.problems.join("; ")}${pads}`;
					})
					.join("\n");
	// The first label is parsed by the demo's scripted verifier; a board feature's alternative source is said once, below the list.
	const checklist = dossier.checklist
		.map((entry) => `- ${entry.id}${entry.needsDatasheet ? " [needs a datasheet page]" : " [no datasheet needed]"}${entry.mayBeUndeterminable ? " [may be undeterminable]" : ""} — ${entry.description}\n  How: ${entry.how}`)
		.join("\n");
	const boardFeature = dossier.classes.includes("board-feature")
		? `\n\nThis item is a board feature: for every item marked "needs a datasheet page", a page of a stored drawing listed below or the knowledge-base rule it was built from (document "${KNOWLEDGE_REF_PREFIX}<section id>", locator "rule N") is the source.`
		: "";
	const datasheets = dossier.datasheets.length === 0 ? "None: no part that uses this item has a stored datasheet." : dossier.datasheets.map((ref) => `- document ${ref.document}${ref.sha256 ? ` (sha256 ${ref.sha256})` : ""}`).join("\n");
	const renders = dossier.renders.length === 0 ? "None." : dossier.renders.map((file) => `- ${libraryRef(library, file)}`).join("\n");
	return [
		`# ${item.kind} ${item.name}`,
		`Content hash: ${dossier.contentHash}\nCurrent status: ${dossier.status.status}\nItem class: ${dossier.classes.join(", ") || "ordinary"}\nUsed by parts: ${dossier.usedByParts.join(", ") || "none"}`,
		`## Facts extracted from the file\n${describeTable(dossier.facts)}`,
		`## Library lint\n${lint}`,
		`## Agreement with the items it is used with (computed)\n${pairings}`,
		`## Checklist\n${checklist}${boardFeature}`,
		`## Datasheets of the parts that use it\n${datasheets}`,
		`## Renders (open with view_image)\n${renders}`,
		...(dossier.notes.length > 0 ? [`## Limits of the above\n${dossier.notes.map((note) => `- ${note}`).join("\n")}`] : []),
	].join("\n\n");
}

/** When a check may be recorded as undeterminable instead of passed or failed, and what it must then say. */
const UNDETERMINABLE_RULE = [
	'6. Undeterminable: only for a checklist item marked [may be undeterminable], and only when no stored document settles the fact although it matters for this part — a polarised part whose documents number no terminal and mark no polarity (some power connectors). Then submit that check with pass: false and undeterminable: true; in observed name every document and page you searched and what they show (e.g. "datasheet pages 1-2 searched; the outline drawing and PCB layout on page 1 number no contact and mark no + or -") and what the item has; cite the page that should have shown it (page, locator).',
	"   It is not for a fact a document settles, nor for one that does not apply (interchangeable terminals, a single pad: pass and say so), nor for a page you could not read (crop it with datasheet_page; fail the check if it stays unreadable). On any other checklist item it is refused.",
	"   A record whose only non-passing checks are undeterminable is unsettled: the item stays draft, designs may use it, and every report lists those checks for an in-person check on the first article.",
].join("\n");

/** The verifier's whole context. Built from the dossier alone: nothing the calling agent wrote or thinks reaches it. */
export function verifierBrief(dossier: Dossier, library: LibraryPaths): string {
	const { item } = dossier;
	const boardFeature = dossier.classes.includes("board-feature");
	const needsDatasheet = dossier.checklist.some((entry) => entry.needsDatasheet) && !boardFeature;
	const method = boardFeature
		? [
				"1. This item is a board feature (mounting hole, test pad, fiducial, tooling hole): no part uses it and it has no manufacturer datasheet. Its reference is the knowledge-base rule it was built from, read with kb_read (for holes and test points: design.connectors-mounting), plus any stored drawing listed below (a fastener datasheet) for the dimensions that drawing gives. Its description usually names the rule.",
				`2. For every checklist item, compare the facts and the renders with the rule. Checklist items that make no sense for a board feature (pin-1 marking, pad numbering, thermal pad) are not on the list; an item that does not apply to this one (no drill on a test pad) passes with expected and observed saying so, citing the rule that defines the feature.`,
				`3. For each item record what the rule or drawing says (expected), what the item has (observed) and the source: document "${KNOWLEDGE_REF_PREFIX}<section id>" with locator "rule N" (quote optional, copied from the rule), or a stored drawing's document and page. Fail an item the rule does not settle; do not invent a requirement or pass one without a source.`,
			]
		: needsDatasheet
		? [
				"1. Open the datasheet yourself with datasheet_read (text) and datasheet_page (a page's text and image, 1400 px on its long side; pass crop, the region as fractions of the page, to read the small dimensions of a package drawing or land pattern); find the pin table, package drawing or land pattern that applies to this exact part and package.",
				"2. For every checklist item below, compare the extracted facts with what the datasheet page says. Look at the renders with view_image where the item asks for it.",
				"3. For each item record what the datasheet says (expected), what the library item has (observed), the page, and the figure or table label (locator). An item that does not apply to this package (no exposed pad, no through holes) passes with expected and observed saying so, citing the page that shows it.",
			]
		: [
				"1. This item has no datasheet: its checklist is answered from the facts, the lint result and the renders below.",
				"2. For every checklist item, compare the facts with what the item requires; look at the renders with view_image.",
				"3. For each item record what is required (expected) and what the library item has (observed).",
			];
	return [
		`You are verifying one library item independently: ${item.kind} "${item.name}". Nobody has told you it is right; assume nothing about it. Your record decides whether designs may use it.`,
		"## Method",
		[
			...method,
			`4. Finish by calling verification_submit once with kind "${item.kind}", name "${item.name}", contentHash "${dossier.contentHash}"${needsDatasheet ? ", the datasheet you used (document and sha256 as listed below)" : boardFeature ? ` (datasheet optional: "${KNOWLEDGE_REF_PREFIX}<section id>" or a stored drawing)` : ""}, and one check per checklist id — every id exactly once, no others.`,
			"5. Mark a check pass: false whenever the item differs from the datasheet or you could not confirm it; say exactly what differs. A wrong item that is passed ends up on a manufactured board. If verification_submit reports a problem with the record itself (a missing id or page), correct the record and submit again; do not change a finding to make it pass.",
			...(dossier.checklist.some((entry) => entry.mayBeUndeterminable) ? [UNDETERMINABLE_RULE] : []),
		].join("\n"),
		"You cannot edit the item. verification_dossier returns this dossier again; sym_inspect, fp_inspect and model_inspect show the item in other ways; kb_checklist and kb_read explain the checklist and the house style.",
		describeDossier(dossier, library),
	].join("\n\n");
}

/** The checks of a record that no stored document settles, one line each. */
function describeUndeterminable(record: StoredVerificationRecord): string[] {
	return record.checks.filter((check) => check.undeterminable === true).map((check) => `- ${check.id}: ${check.observed}`);
}

function describeSubmission(result: SubmitVerificationResult): string {
	const { record, status } = result;
	if (record.verdict === "pass") return `Record ${record.id} stored: every rule is met. ${status.kind} ${status.name} is now ${status.status}${result.promoted ? " (promoted)" : ""}.`;
	if (record.verdict === "unsettled") {
		return [`Record ${record.id} stored with verdict unsettled: every rule is met and every other check passed, but no stored document settles:`, ...describeUndeterminable(record), `${status.kind} ${status.name} is ${status.status}: designs may use it, and every report lists these checks for an in-person check on the first article.`].join("\n");
	}
	const reasons = (result.refusedBecause ?? []).map((reason) => `- ${reason}`).join("\n");
	return `Record ${record.id} stored with verdict fail; ${status.kind} ${status.name} is ${status.status}. Not promoted because:\n${reasons}`;
}

// ── verification_submit arguments ────────────────────────────────────

interface SubmitArgs {
	kind: LibraryItemKind;
	name: string;
	contentHash: string;
	datasheet?: { document: string; sha256?: string };
	checks: { id: string; expected: string; observed: string; pass: boolean; undeterminable?: boolean; page?: number; locator?: string; quote?: string; document?: string }[];
	notes?: string;
}

const SUBMIT_SCHEMA: JsonSchema = {
	type: "object",
	properties: {
		...ITEM_PROPERTIES,
		contentHash: { type: "string", description: "The content hash shown in the dossier you verified." },
		datasheet: {
			type: "object",
			description: "The stored datasheet the item was compared with. Omit only when no checklist item needs a datasheet, or for a board feature (then optional: its knowledge-base section, kb:<section id>).",
			properties: { document: { type: "string", description: "Library path as listed in the dossier, e.g. datasheets/TI/TPS54302.pdf; for a board feature also kb:design.connectors-mounting." }, sha256: { type: "string", description: "The document's SHA-256 as listed in the dossier." } },
			required: ["document"],
			additionalProperties: false,
		},
		checks: {
			type: "array",
			description: "One entry per checklist id, each id exactly once.",
			items: {
				type: "object",
				properties: {
					id: { type: "string", description: "Checklist item id, e.g. symbol.pin-map." },
					expected: { type: "string", description: "What the datasheet (or the rule) says." },
					observed: { type: "string", description: "What the library item has. For an undeterminable check also every document and page searched and what they show." },
					pass: { type: "boolean" },
					undeterminable: {
						type: "boolean",
						description: "Only on a checklist item marked [may be undeterminable], when no stored document settles the fact (the documents number no terminal and mark no polarity): then pass is false and observed names the pages searched. Refused on any other item.",
					},
					page: { type: "number", description: "Datasheet page the comparison was made against (from 1). Required for items that need a datasheet." },
					locator: { type: "string", description: "Figure, table or section label as printed, e.g. Table 5-1; for a knowledge-base citation the rule, e.g. rule 2." },
					quote: { type: "string", description: "Short text copied from the page." },
					document: { type: "string", description: "Only when this check used another source than `datasheet`: a stored datasheet's library path, e.g. datasheets/TI/D0008A.pdf, or for a board feature the knowledge-base section it was built from, e.g. kb:design.connectors-mounting (with locator \"rule N\")." },
				},
				required: ["id", "expected", "observed", "pass"],
				additionalProperties: false,
			},
		},
		notes: { type: "string", description: "Anything a later reader should know (datasheet revision, assumptions)." },
	},
	required: ["kind", "name", "contentHash", "checks"],
	additionalProperties: false,
};

function validateSubmit(args: SubmitArgs): void {
	if (typeof args.contentHash !== "string" || args.contentHash === "") throw new Error("contentHash is required: copy it from the dossier");
	if (!Array.isArray(args.checks)) throw new Error("checks must be a list with one entry per checklist id");
	for (const [index, check] of args.checks.entries()) {
		if (typeof check?.id !== "string" || check.id === "") throw new Error(`checks[${index}].id must be a checklist item id`);
		if (typeof check.pass !== "boolean") throw new Error(`checks[${index}] (${check.id}): pass must be true or false`);
		if (check.undeterminable !== undefined && typeof check.undeterminable !== "boolean") throw new Error(`checks[${index}] (${check.id}): undeterminable must be true or false`);
		if (typeof check.expected !== "string" || typeof check.observed !== "string") throw new Error(`checks[${index}] (${check.id}): expected and observed must be text`);
		if (check.page !== undefined && typeof check.page !== "number") throw new Error(`checks[${index}] (${check.id}): page must be a number`);
		if (check.document !== undefined && typeof check.document !== "string") throw new Error(`checks[${index}] (${check.id}): document must be the library path of a stored datasheet`);
	}
	if (args.datasheet !== undefined && typeof args.datasheet?.document !== "string") throw new Error("datasheet.document must be the library path of the stored datasheet");
}

/** A datasheet reference with the hash of the stored file when the verifier named the document only. */
async function datasheetRef(library: LibraryPaths, given: { document: string; sha256?: string }): Promise<SourceRef> {
	if (given.sha256) return { document: given.document, sha256: given.sha256 };
	const file = resolve(library.root, given.document);
	const inside = !relative(resolve(library.datasheets), file).startsWith("..");
	return inside && existsSync(file) ? { document: given.document, sha256: await sha256File(file) } : { document: given.document };
}

/**
 * What one check cites. A check that names another stored datasheet than the record's gets the hash of that
 * stored file, as the record's datasheet does: the verifier names documents by path only.
 */
async function checkSource(library: LibraryPaths, check: SubmitArgs["checks"][number], datasheet: SourceRef | undefined): Promise<SourceRef> {
	// A rule locator under a record that cites a knowledge-base section cites that section.
	const ruleOfRecord = datasheet?.document.startsWith(KNOWLEDGE_REF_PREFIX) === true && /^rule\s+\d+$/i.test(check.locator?.trim() ?? "");
	const cited = check.page !== undefined || check.document !== undefined || check.quote !== undefined || ruleOfRecord;
	// A check answered from the facts, the lint result or a render cites the dossier, not a document.
	if (!cited) return { document: "dossier", ...(check.locator ? { locator: check.locator } : {}) };
	const document = check.document ?? datasheet?.document ?? "";
	const sha256 = document === datasheet?.document ? datasheet.sha256 : document === "" ? undefined : (await datasheetRef(library, { document })).sha256;
	return {
		document,
		...(sha256 === undefined ? {} : { sha256 }),
		...(check.page === undefined ? {} : { page: check.page }),
		...(check.locator ? { locator: check.locator } : {}),
		...(check.quote ? { quote: check.quote } : {}),
	};
}

// ── the package ──────────────────────────────────────────────────────

function evidenceChanges(v: Verification, item: LibraryItemRef, recordIdText: string): ArtifactRef[] {
	const number = recordIdText.slice(recordIdText.lastIndexOf("-") + 1);
	const changed = [{ path: libraryRef(v.library, `${recordDir(v.library, item)}/${number}.json`) }];
	if (existsSync(statusFile(v.library, item))) changed.push({ path: libraryRef(v.library, statusFile(v.library, item)) });
	return changed;
}

function libraryVerify(v: Verification): AgentDelegate<{ kind: LibraryItemKind; name: string }> {
	return {
		name: "library_verify",
		description:
			"Independent datasheet verification of one library item (symbol, footprint or 3D model) you authored. A separate verifier agent that sees only the item's extracted facts, checklist, renders and stored datasheets compares it with the datasheet and records the result. pass: the item is datasheet-verified. unsettled: every check passed except facts no stored document settles (no pin 1 or polarity in the drawing); the item stays draft but designs may use it, and it is listed for an in-person check on the first article — store a document that settles them if one exists, otherwise the item is done. fail: the failing checks are returned; fix what it found with the authoring tools, then call it again. You cannot tell the verifier anything: the only arguments are the item's kind and name.",
		parameters: ITEM_SCHEMA,
		role: "library-verifier",
		tools: [...VERIFIER_TOOLS],
		async brief(args) {
			return verifierBrief(await v.dossier(itemOf(args)), v.library);
		},
		async collect(args, _context, delegate) {
			return reported(async () => {
				const item = itemOf(args);
				const mine = (await v.evidence(item)).filter((record): record is StoredVerificationRecord => record.type === "verification" && record.verifier.conversationId === delegate.conversationId);
				const record = mine.at(-1);
				if (!record) return { text: `The verification of ${item.kind} ${item.name} did not complete: the verifier ended without submitting a record. The item's status is unchanged. Call library_verify again.`, isError: true };
				const status = await v.status(item);
				const failing = record.checks.filter((check) => !check.pass && check.undeterminable !== true).map((check) => ({ id: check.id, description: check.description, expected: check.expected, observed: check.observed, source: check.source }));
				const unsettled = record.checks.filter((check) => check.undeterminable === true).map((check) => ({ id: check.id, reason: check.observed }));
				const refused = record.refusedBecause ?? [];
				const lines = [`Verification ${record.id} of ${item.kind} ${item.name}: ${record.verdict}. Status: ${status.status}.`];
				if (failing.length > 0) lines.push("Failing checks:", ...failing.map((check) => `- ${check.id}: expected ${check.expected}; observed ${check.observed}${check.source.page === undefined ? "" : ` (${check.source.document} p. ${check.source.page}${check.source.locator ? `, ${check.source.locator}` : ""})`}`));
				if (record.verdict === "unsettled") {
					lines.push("No stored document settles these checks; the item may be used and is listed for an in-person check on the first article (store a document that settles them and verify again if one exists):", ...describeUndeterminable(record));
				}
				if (refused.length > 0) lines.push("Not promoted because:", ...refused.map((reason) => `- ${reason}`));
				if (record.notes) lines.push(`Verifier's notes: ${record.notes}`);
				return {
					text: lines.join("\n"),
					data: asJson({ recordId: record.id, verdict: record.verdict, status, failing, unsettled, refusedBecause: refused }),
					changed: evidenceChanges(v, item, record.id),
					...(record.verdict === "fail" ? { isError: true } : {}),
				};
			});
		},
	};
}

export function createToolPackage(v: Verification): ToolPackage {
	const png = (path: string): ToolImage => ({ path, mimeType: "image/png" });

	const tools: AnyEislerTool[] = [
		defineEislerTool<{ kind?: LibraryItemKind; name?: string; ipn?: string }>({
			name: "library_status",
			description: "Release status (draft, datasheet-verified, prototype-proven, production) and the evidence behind it, for one library item ({ kind, name }) or for every item a part uses ({ ipn }). The status belongs to the item's current content: an edited item is a draft again.",
			effect: "read",
			parameters: { type: "object", properties: { ...ITEM_PROPERTIES, ipn: { type: "string", description: "Internal part number; reports its symbol, footprint and model." } }, additionalProperties: false },
			execute: (args) =>
				reported(async () => {
					if (args.ipn !== undefined) {
						const record = await v.parts.get(args.ipn);
						if (!record) return { text: `No part record ${args.ipn}.`, isError: true };
						const lines: string[] = [];
						const statuses: LibraryItemStatus[] = [];
						for (const item of await partItems(v.parts, record)) {
							if (!existsSync(v.parts.itemFile(item))) {
								lines.push(`${item.kind} ${item.name}: does not exist in the library yet`);
								continue;
							}
							const status = await v.status(item);
							statuses.push(status);
							lines.push(describeStatus(status));
						}
						return { text: `Part ${args.ipn}:\n${lines.join("\n")}`, data: asJson({ ipn: args.ipn, items: statuses }) };
					}
					const item = itemOf(args);
					const status = await v.status(item);
					const evidence = await v.evidence(item);
					return { text: `${describeStatus(status)}\n${describeEvidence(evidence)}`, data: asJson({ status, evidence }) };
				}),
		}),
		defineEislerTool<Record<string, never>>({
			name: "library_outstanding",
			description: "Library items this project uses that are below the minimum release status, and snapshot items that are out of date. Empty when the design may proceed.",
			effect: "read",
			parameters: { type: "object", properties: {}, additionalProperties: false },
			execute: (_args, context) =>
				reported(async () => {
					const report = await v.statusReport(context.project);
					const lower = reportItems(report).filter((entry) => statusRank(entry.status.status) < statusRank(v.minimumStatus));
					// An unsettled item is below the minimum but usable: it is listed apart from the items that still need work.
					const below = lower.filter((entry) => !entry.status.unsettled?.length);
					const unsettled = lower.filter((entry) => entry.status.unsettled?.length);
					const stale = [...report.parts.filter((part) => part.outOfDate).map((part) => `part ${part.ipn}`), ...report.otherItems.filter((item) => item.outOfDate).map((item) => `${item.kind} ${item.name}`)];
					const line = (entry: (typeof lower)[number]): string => `- ${entry.status.kind} ${entry.status.name}: ${entry.status.status}${entry.ipns.length > 0 ? ` (used by ${entry.ipns.join(", ")})` : ""}${entry.status.unsettled?.length ? `; not settled by any document: ${entry.status.unsettled.map((check) => check.id).join(", ")}` : ""}`;
					const text = [
						below.length === 0 ? `Every item this project uses is at least ${v.minimumStatus}${unsettled.length > 0 ? " or unsettled" : ""}.` : `${below.length} item(s) below ${v.minimumStatus}:\n${below.map(line).join("\n")}`,
						...(unsettled.length > 0 ? [`${unsettled.length} unsettled item(s), usable, to check in person on the first article:\n${unsettled.map(line).join("\n")}`] : []),
						...(stale.length > 0 ? [`Snapshot out of date (run library_sync): ${stale.join(", ")}`] : []),
					].join("\n");
					const usedBy = (entry: (typeof lower)[number]) => ({ ...entry.status, usedBy: entry.ipns });
					return { text, data: asJson({ minimumStatus: v.minimumStatus, below: below.map(usedBy), unsettled: unsettled.map(usedBy), outOfDate: stale }) };
				}),
		}),
		defineEislerTool<{ kind: LibraryItemKind; name: string }>({
			name: "verification_dossier",
			description: "Everything needed to verify one library item: facts extracted from the file, lint result, computed agreement with the items it is used with, the checklist for its class, stored datasheets and renders.",
			effect: "read",
			roles: ["library-verifier"],
			parameters: ITEM_SCHEMA,
			execute: (args) =>
				reported(async () => {
					const dossier = await v.dossier(itemOf(args));
					return { text: describeDossier(dossier, v.library), data: asJson(dossier), images: dossier.renders.map(png) };
				}),
		}),
		defineEislerTool<SubmitArgs>({
			name: "verification_submit",
			description:
				"Submit your verification record for one library item: one check per checklist id with what the datasheet says (expected), what the item has (observed), pass or fail, and the datasheet page. A record that meets every rule promotes the item to datasheet-verified; one whose only non-passing checks are undeterminable (allowed on items marked [may be undeterminable]) is stored as unsettled; any other record is stored with verdict fail and the reasons are returned.",
			effect: "write",
			roles: ["library-verifier"],
			parameters: SUBMIT_SCHEMA,
			execute: (args, context: ToolContext) =>
				reported(async () => {
					if (context.caller.role !== "library-verifier") return { text: `verification_submit is the library verifier's tool; it was called by role ${context.caller.role}.`, isError: true };
					if (context.delegatedBy === undefined) return { text: "verification_submit refused: this call does not come from a verifier started by library_verify, so there is no author to be independent of.", isError: true };
					const item = itemOf(args);
					validateSubmit(args);
					const datasheet = args.datasheet === undefined ? undefined : await datasheetRef(v.library, args.datasheet);
					const checks: VerificationCheck[] = [];
					for (const check of args.checks) {
						const source = await checkSource(v.library, check, datasheet);
						checks.push({ id: check.id, description: "", expected: check.expected, observed: check.observed, source, pass: check.pass, ...(check.undeterminable === true ? { undeterminable: true } : {}) });
					}
					const result = await v.submitVerification({
						item,
						...(datasheet ? { datasheet } : {}),
						checks,
						...(args.notes ? { notes: args.notes } : {}),
						verifier: context.caller,
						author: context.delegatedBy,
						contentHash: args.contentHash,
					});
					return {
						text: describeSubmission(result),
						data: asJson({ recordId: result.record.id, verdict: result.record.verdict, status: result.status, promoted: result.promoted, refusedBecause: result.refusedBecause ?? [] }),
						changed: evidenceChanges(v, item, result.record.id),
						...(result.record.verdict === "fail" ? { isError: true } : {}),
					};
				}),
		}),
		defineEislerTool<Record<string, never>>({
			name: "status_report",
			description: "This project's library status report: per part the release status of its symbol, footprint and 3D model with evidence ids, the lowest of them, whether the project snapshot is out of date; other snapshot items (power symbols); counts and the overall status; unsettled items with the checks to make in person on the first article.",
			effect: "read",
			parameters: { type: "object", properties: {}, additionalProperties: false },
			execute: (_args, context) =>
				reported(async () => {
					const report = await v.statusReport(context.project);
					const parts = report.parts.map((part) => `- ${part.ipn} (${part.refs.join(", ") || "no refs"}): ${part.lowest}${part.outOfDate ? ", snapshot out of date" : ""} — symbol ${part.symbol.name} ${part.symbol.status}, footprint ${part.footprint.name} ${part.footprint.status}${part.model3d ? `, model ${part.model3d.name} ${part.model3d.status}` : ""}`);
					const others = report.otherItems.map((item) => `- ${item.kind} ${item.name}: ${item.status}${item.outOfDate ? ", snapshot out of date" : ""}`);
					const counts = Object.entries(report.counts).map(([status, count]) => `${status} ${count}`).join(", ");
					const unsettled = (report.unsettled ?? []).map((item) => `- ${item.kind} ${item.name}: ${item.checks.map((check) => `${check.id} (${check.reason})`).join("; ")}`);
					const text = [
						`Overall: ${report.overall}. Items: ${counts}.`,
						"Parts:",
						...(parts.length > 0 ? parts : ["- none"]),
						...(others.length > 0 ? ["Other items:", ...others] : []),
						...(unsettled.length > 0 ? ["Unsettled (no stored document settles these checks; check them in person on the first article):", ...unsettled] : []),
					];
					return { text: text.join("\n"), data: asJson(report) };
				}),
		}),
		defineEislerTool<{ revision: string }>({
			name: "status_report_write",
			description: "Write the project's library status report into the release: release/<revision>/status-report.json. Call it after release_build (a rebuild removes the file). Running it again with nothing changed leaves the file as it is.",
			effect: "write",
			roles: ["generator"],
			parameters: { type: "object", properties: { revision: { type: "string", description: "Release revision, the directory name under release/ (e.g. A)." } }, required: ["revision"], additionalProperties: false },
			execute: (args, context) =>
				reported(async () => {
					if (typeof args.revision !== "string") return { text: "revision must be the release directory name", isError: true };
					const report = await v.writeStatusReport(context.project, args.revision);
					const path = toProjectRelative(context.project, statusReportFile(context.project, args.revision));
					return { text: `Wrote ${path}: overall ${report.overall}, ${report.parts.length} part(s), ${report.otherItems.length} other item(s).`, data: asJson(report), changed: [{ path }] };
				}),
		}),
	];
	return { name: "verification", tools, delegates: [libraryVerify(v) as unknown as NonNullable<ToolPackage["delegates"]>[number]] };
}
