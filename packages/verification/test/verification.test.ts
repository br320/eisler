import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { libraryPaths, projectPaths, waiverKey, workspacePaths } from "@eisler/contracts";
import type { AgentDelegate, AgentIdentity, CheckResult, LibraryItemKind, LibraryItemRef, LibraryItemStatus, LibraryLock, LibraryPaths, ProjectPaths, SourceRef, StatusReport, ToolContext, ToolResult, VerificationCheck } from "@eisler/contracts";
import { buildPackageModel, footprintClasses, readFootprint, readSymbolFile, symbolClasses, writeFootprint, writeModel, writeSymbol } from "@eisler/kicad-lib";
import type { FootprintOptions, FootprintSpec, SymbolSpec, SymbolSpecPin } from "@eisler/kicad-lib";
import { createKicadRunner } from "@eisler/kicad-runner";
import { checklist } from "@eisler/knowledge";
import { libraryService, openParts, syncProjectLibrary } from "@eisler/parts";
import type { Parts } from "@eisler/parts";
import { appendJsonl, initProject, initWorkspace, openVersionStore, readJson, writeJson } from "@eisler/store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createChecks, createToolPackage, createVerification, deriveStatus, modelFit, sameReport } from "../src/index.js";
import type { StoredRecord, StoredVerificationRecord, Verification } from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const AUTHOR: AgentIdentity = { role: "generator", model: "faux/generator", conversationId: 1 };
const VERIFIER: AgentIdentity = { role: "library-verifier", model: "faux/verifier", conversationId: 2 };
const OWNER: AgentIdentity = { role: "human", name: "Owner" };

const pin = (number: string, name: string, electrical: SymbolSpecPin["electrical"], side: SymbolSpecPin["side"]): SymbolSpecPin => ({ number, name, electrical, side });
const twoPins = [pin("1", "", "passive", "top"), pin("2", "", "passive", "bottom")];
const boxPins = (count: number): SymbolSpecPin[] => Array.from({ length: count }, (_, index) => pin(String(index + 1), `P${index + 1}`, "passive", index < count / 2 ? "left" : "right"));

const SYMBOLS: SymbolSpec[] = [
	{ name: "R", reference: "R", description: "Resistor", graphic: "resistor", units: [{ pins: twoPins }] },
	{ name: "C", reference: "C", description: "Capacitor", graphic: "capacitor", units: [{ pins: twoPins }] },
	{ name: "OPA", reference: "U", description: "Dual op amp", units: [{ pins: boxPins(8) }] },
	{ name: "NINE", reference: "U", description: "Nine pin device", units: [{ pins: boxPins(9) }] },
	{ name: "GND", reference: "#PWR", description: "Power symbol creating the net GND", power: true, units: [{ pins: [] }] },
];
const chip = (name: string): [FootprintSpec, FootprintOptions] => [{ kind: "chip", name, bodyMm: { l: 1.6, w: 0.8, h: 0.45 }, terminalMm: { length: 0.3 }, pad: { x: 0.8, y: 0.95, pitch: 1.65 } }, { description: "Chip, 0603 (1608 metric)" }];
const R_0603 = chip("R_0603_1608Metric");
const C_0603 = chip("C_0603_1608Metric");
const SOIC: [FootprintSpec, FootprintOptions] = [
	{ kind: "gullwing-dual", name: "SOIC-8_3.9x4.9mm_P1.27mm", pins: 8, pitch: 1.27, body: { l: 4.9, w: 3.9, h: 1.75 }, span: 4.95, pad: { x: 1.95, y: 0.6 } },
	{ description: "SOIC, 8 pin, 3.9 x 4.9 mm body, 1.27 mm pitch" },
];

const item = (kind: LibraryItemKind, name: string): LibraryItemRef => ({ kind, name });
const SYM_R = item("symbol", "R");
const SYM_C = item("symbol", "C");
const SYM_OPA = item("symbol", "OPA");
const SYM_GND = item("symbol", "GND");
const FP_C = item("footprint", C_0603[0].name);
const MODEL_C = item("model3d", C_0603[0].name);

/** A valid PDF with one line of text per page (pdftotext must find the pages a check cites). */
function makePdf(pages: readonly string[]): Buffer {
	const objects: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
	for (const [index, text] of pages.entries()) {
		const stream = `BT /F1 14 Tf 72 720 Td (${text}) Tj ET`;
		objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`);
		objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
	}
	let body = "%PDF-1.4\n";
	const offsets: number[] = [];
	for (const [index, object] of objects.entries()) {
		offsets.push(body.length);
		body += `${index + 1} 0 obj\n${object}\nendobj\n`;
	}
	const xref = body.length;
	body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
	return Buffer.from(`${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, "latin1");
}

describe("status rules", () => {
	it("derives the status from the records of the current content, in order", () => {
		const base = { schema: 1 as const, item: SYM_R, contentHash: "h1", createdAt: "2026-11-28T10:00:00Z" };
		const check = (pass: boolean): VerificationCheck => ({ id: "symbol.style", description: "", expected: "", observed: "", source: { document: "dossier" }, pass });
		const pass: StoredRecord = { ...base, id: "V1", type: "verification", datasheet: { document: "" }, checks: [check(true)], verdict: "pass", verifier: VERIFIER, author: AUTHOR };
		const finding: StoredRecord = { ...pass, id: "V2", checks: [check(false)], verdict: "fail", refusedBecause: ["symbol.style failed"] };
		const procedural: StoredRecord = { ...pass, id: "V3", verdict: "fail", refusedBecause: ["checklist item(s) not covered"] };
		const selfVerified: StoredRecord = { ...pass, id: "V4", verifier: { ...VERIFIER, conversationId: AUTHOR.conversationId } };
		const proven: StoredRecord = { ...base, id: "A1", type: "attestation", grants: "prototype-proven", statement: "rev A", attestedBy: OWNER };
		const production: StoredRecord = { ...proven, id: "A2", grants: "production" };

		expect(deriveStatus([pass], "h1")).toEqual({ status: "datasheet-verified", evidence: ["V1"] });
		expect(deriveStatus([pass], "h2").status).toBe("draft");
		expect(deriveStatus([selfVerified], "h1").status).toBe("draft");
		expect(deriveStatus([pass, procedural], "h1").status).toBe("datasheet-verified");
		// A later verification that finds a fault takes the verified status back; a person's attestation stands.
		expect(deriveStatus([pass, finding], "h1")).toEqual({ status: "draft", evidence: [] });
		expect(deriveStatus([pass, proven, finding], "h1").status).toBe("prototype-proven");
		expect(deriveStatus([production, proven], "h1").status).toBe("draft");
		expect(deriveStatus([pass, production], "h1")).toEqual({ status: "datasheet-verified", evidence: ["V1"] });
		expect(deriveStatus([pass, proven, production], "h1")).toEqual({ status: "production", evidence: ["V1", "A1", "A2"] });
		expect(deriveStatus([pass, { ...proven, attestedBy: AUTHOR }], "h1").status).toBe("datasheet-verified");

		// Unsettled: draft with the checks listed; the newest counting verification decides; a procedural refusal
		// changes nothing; a person's first-article check grants prototype-proven.
		const open: VerificationCheck = { ...check(false), id: "footprint.pin1-marking", undeterminable: true, observed: "pages 1-2 searched" };
		const unsettled: StoredRecord = { ...pass, id: "V5", checks: [check(true), open], verdict: "unsettled" };
		expect(deriveStatus([unsettled], "h1")).toEqual({ status: "draft", evidence: ["V5"], unsettled: [{ id: "footprint.pin1-marking", reason: "pages 1-2 searched", recordId: "V5" }] });
		expect(deriveStatus([unsettled, pass], "h1")).toEqual({ status: "datasheet-verified", evidence: ["V1"] });
		expect(deriveStatus([pass, unsettled], "h1")).toMatchObject({ status: "draft", evidence: ["V5"] });
		expect(deriveStatus([unsettled, finding], "h1")).toEqual({ status: "draft", evidence: [] });
		expect(deriveStatus([unsettled, procedural], "h1").unsettled).toHaveLength(1);
		expect(deriveStatus([unsettled, proven], "h1")).toEqual({ status: "prototype-proven", evidence: ["V5", "A1"] });
		expect(deriveStatus([{ ...unsettled, verifier: { ...VERIFIER, conversationId: AUTHOR.conversationId } }], "h1")).toEqual({ status: "draft", evidence: [] });
	});
});

describe("verification (library under packages/verification/.tmp)", () => {
	let library: LibraryPaths;
	let project: ProjectPaths;
	let parts: Parts;
	let v: Verification;
	let datasheet: SourceRef;
	let drawing: SourceRef;
	let clock = Date.parse("2026-11-28T10:00:00Z");

	const classesOf = async (ref: LibraryItemRef) => (ref.kind === "symbol" ? symbolClasses(await readSymbolFile(parts.itemFile(ref))) : ref.kind === "footprint" ? footprintClasses(readFootprint(readFileSync(parts.itemFile(ref), "utf8"))) : []);
	/** One passing check per checklist id, datasheet items citing page 1. */
	const passingChecks = async (ref: LibraryItemRef, as: LibraryItemRef = ref): Promise<VerificationCheck[]> =>
		checklist(as.kind, await classesOf(as)).map((entry) => ({
			id: entry.id,
			description: entry.description,
			expected: "as the datasheet shows",
			observed: "the same",
			source: entry.needsDatasheet ? { document: datasheet.document, page: 1, locator: "Table 1" } : { document: "dossier" },
			pass: true,
		}));
	const verify = async (ref: LibraryItemRef) => v.submitVerification({ item: ref, datasheet, checks: await passingChecks(ref), verifier: VERIFIER, author: AUTHOR });
	const toolContext = (caller: AgentIdentity, delegatedBy?: AgentIdentity): ToolContext => ({ project, library, stageKey: "schematic", caller, ...(delegatedBy ? { delegatedBy } : {}), signal: new AbortController().signal, progress: () => undefined });
	const callTool = (name: string, args: unknown, context: ToolContext): Promise<ToolResult> => {
		const tool = createToolPackage(v).tools.find((candidate) => candidate.name === name);
		if (!tool) throw new Error(`no tool ${name}`);
		return (tool.execute as (a: unknown, c: ToolContext) => Promise<ToolResult>)(args, context);
	};
	const runCheckOn = (target: ProjectPaths, stageKey: string, id = "verification.status"): Promise<CheckResult> => {
		const check = createChecks(v).find((candidate) => candidate.id === id);
		if (!check) throw new Error(`no check ${id}`);
		return check.run({ project: target, library, stageKey, signal: new AbortController().signal });
	};
	const runCheck = (stageKey: string): Promise<CheckResult> => runCheckOn(project, stageKey);
	const codes = (result: CheckResult): string[] => [...new Set(result.issues.map((issue) => issue.code))].sort();

	beforeAll(async () => {
		const root = path.join(here, "../.tmp/workspace");
		rmSync(root, { recursive: true, force: true });
		mkdirSync(root, { recursive: true });
		const workspace = workspacePaths(root);
		await initWorkspace(workspace);
		library = libraryPaths(workspace);
		project = projectPaths(workspace, "demo");
		await initProject(project, { name: "Demo", brief: "a test board" });
		const kicad = createKicadRunner();
		parts = await openParts({ library, versions: openVersionStore(library.root), kicad });
		v = createVerification({ library, parts, kicad, now: () => new Date((clock += 1000)) });

		for (const spec of SYMBOLS) await writeSymbol(library, spec);
		for (const [spec, options] of [R_0603, C_0603, SOIC]) await writeFootprint(library, spec, options);
		for (const [spec] of [R_0603, C_0603, SOIC]) await writeModel(library, spec.name, buildPackageModel(spec));
		await parts.recordChange({ action: "create", subject: "fixtures", summary: "test items built with kicad-lib", by: { role: "harness" } }, [library.symbols, library.footprints, library.models]);

		const source = { manufacturer: "Acme", mpn: "X1" };
		const record = (ipn: string, cls: "RES" | "CAP" | "ICS", symbol: string, footprint: string, model3d?: string) =>
			parts.save({ ipn, class: cls, generic: false, description: `${symbol} test part`, value: symbol, parameters: {}, symbol, footprint, ...(model3d ? { model3d } : {}), sources: [source], lifecycle: "active", creationNote: "test fixture" }, AUTHOR);
		await record("RES-00001", "RES", "R", R_0603[0].name, R_0603[0].name);
		await record("CAP-00001", "CAP", "C", C_0603[0].name, C_0603[0].name);
		await record("ICS-00001", "ICS", "OPA", SOIC[0].name, SOIC[0].name);
		await record("ICS-00002", "ICS", "NINE", SOIC[0].name);
		const pdf = path.join(root, "x1.pdf");
		writeFileSync(pdf, makePdf(["Acme X1 pin table and package drawing", "Recommended land pattern"]));
		datasheet = await parts.addDatasheet({ ...source, file: pdf }, AUTHOR);
		const drawingPdf = path.join(root, "pkg.pdf");
		writeFileSync(drawingPdf, makePdf(["Acme package drawing D0008A"]));
		drawing = await parts.addDatasheet({ manufacturer: "Acme", mpn: "PKG-D0008A", file: drawingPdf }, AUTHOR);
	});

	afterAll(async () => {
		await parts?.close();
	});

	it("promotes a draft on a complete record from an independent verifier, with status file, record, changelog line and commit (1)", async () => {
		expect((await v.status(SYM_OPA)).status).toBe("draft");
		const commitsBefore = (await parts.changelog()).length;
		const result = await verify(SYM_OPA);
		expect(result).toMatchObject({ promoted: true, record: { id: "V-symbol-OPA-0001", verdict: "pass", author: AUTHOR, verifier: VERIFIER } });
		expect(result.refusedBecause).toBeUndefined();
		expect(result.status).toMatchObject({ status: "datasheet-verified", evidence: ["V-symbol-OPA-0001"], contentHash: await parts.itemHash(SYM_OPA) });
		expect(await readJson(path.join(library.verification, "symbol", "OPA", "0001.json"))).toEqual(result.record);
		expect(await readJson(path.join(library.status, "symbol", "OPA.json"))).toEqual(result.status);
		// parts honours the file this package wrote.
		expect((await parts.itemStatus(SYM_OPA)).status).toBe("datasheet-verified");
		const log = await parts.changelog();
		expect(log.length).toBe(commitsBefore + 1);
		expect(log.at(-1)).toMatchObject({ action: "status", subject: "symbol:OPA", by: VERIFIER });
		expect(log.at(-1)?.commit).toMatch(/^[0-9a-f]{40}$/);

		// The same record again stores nothing and commits nothing.
		const again = await verify(SYM_OPA);
		expect(again.record.id).toBe("V-symbol-OPA-0001");
		expect((await v.evidence(SYM_OPA)).length).toBe(1);
		expect((await parts.changelog()).length).toBe(commitsBefore + 1);
	});

	it("refuses each broken rule, stores the failing record and leaves the item a draft (2)", async () => {
		const good = await passingChecks(SYM_R);
		const submit = (change: Partial<Parameters<Verification["submitVerification"]>[0]>) => v.submitVerification({ item: SYM_R, datasheet, checks: good, verifier: VERIFIER, author: AUTHOR, ...change });
		const firstCited = good.findIndex((check) => check.source.page !== undefined);
		const cases: [string, Partial<Parameters<Verification["submitVerification"]>[0]>, RegExp][] = [
			["same conversation", { verifier: { ...VERIFIER, conversationId: AUTHOR.conversationId } }, /same conversation/],
			["missing checklist item", { checks: good.slice(1) }, /not covered: symbol\.datasheet-identity/],
			["check without a page", { checks: good.map((check, index) => (index === firstCited ? { ...check, source: { document: datasheet.document } } : check)) }, /no datasheet page is cited/],
			["datasheet hash not in the library", { datasheet: { ...datasheet, sha256: "0".repeat(64) } }, /datasheet: .*hash differs/],
			["page beyond the document", { checks: good.map((check, index) => (index === firstCited ? { ...check, source: { ...check.source, page: 9 } } : check)) }, /has no page 9/],
			["one failing check", { checks: good.map((check, index) => (index === 2 ? { ...check, pass: false, observed: "pin 2 is named B" } : check)) }, /failed: expected .* observed pin 2 is named B/],
			["stale content hash", { contentHash: "f".repeat(64) }, /changed since it was looked at/],
		];
		for (const [name, change, reason] of cases) {
			const result = await submit(change);
			expect(result.promoted, name).toBe(false);
			expect(result.record.verdict, name).toBe("fail");
			expect(result.refusedBecause?.join("\n"), name).toMatch(reason);
			expect(result.refusedBecause?.length, name).toBe(1);
			expect(result.status.status, name).toBe("draft");
			expect((await readJson<StoredVerificationRecord>(path.join(library.verification, "symbol", "R", `${result.record.id.slice(-4)}.json`)))?.refusedBecause, name).toEqual(result.refusedBecause);
		}
		expect(existsSync(path.join(library.status, "symbol", "R.json"))).toBe(false);

		// A symbol whose part's footprint lacks a pad: nine pins on an eight-pad SOIC.
		const nine = await verify(item("symbol", "NINE"));
		expect(nine.promoted).toBe(false);
		expect(nine.refusedBecause).toEqual([expect.stringMatching(/pin\(s\) 9 have no pad of that number on footprint SOIC-8/)]);
		expect(await openVersionStore(library.root).isDirty()).toBe(false);
	});

	it("promotes a power symbol on its own short checklist and refuses that record for an ordinary symbol (7)", async () => {
		const powerList = checklist("symbol", ["power-symbol"]);
		expect(powerList.some((entry) => entry.needsDatasheet)).toBe(false);
		const checks = await passingChecks(SYM_GND);
		expect(checks.map((check) => check.id)).toEqual(powerList.map((entry) => entry.id));
		const power = await v.submitVerification({ item: SYM_GND, checks, verifier: VERIFIER, author: AUTHOR });
		expect(power).toMatchObject({ promoted: true, status: { status: "datasheet-verified" } });

		const ordinary = await v.submitVerification({ item: SYM_C, checks: await passingChecks(SYM_C, SYM_GND), verifier: VERIFIER, author: AUTHOR });
		expect(ordinary.promoted).toBe(false);
		expect(ordinary.refusedBecause?.join("\n")).toMatch(/not covered: symbol\.datasheet-identity, symbol\.pin-count/);
		expect(ordinary.refusedBecause?.join("\n")).toMatch(/not checklist item\(s\) of this symbol: symbol\.power-symbol-pin/);
	});

	it("lets only a person attest, and production only after prototype-proven (4)", async () => {
		const attest = (grants: "prototype-proven" | "production", attestedBy: AgentIdentity, target = SYM_OPA) => v.attest({ item: target, grants, statement: "Built on demo rev A, 5 boards, all outputs measured", project: "demo", boardRevision: "A", attestedBy });
		await expect(attest("prototype-proven", AUTHOR)).rejects.toThrow(/only a person can attest/);
		await expect(attest("production", OWNER)).rejects.toThrow(/needs it to be prototype-proven first/);
		await expect(attest("prototype-proven", OWNER, SYM_R)).rejects.toThrow(/symbol R is draft/);
		await expect(v.attest({ item: SYM_OPA, grants: "prototype-proven", statement: " ", attestedBy: OWNER })).rejects.toThrow(/statement/);

		const proven = await attest("prototype-proven", OWNER);
		expect(proven).toMatchObject({ status: "prototype-proven", evidence: ["V-symbol-OPA-0001", "A-symbol-OPA-0002"] });
		expect((await attest("prototype-proven", OWNER)).evidence).toEqual(proven.evidence);
		expect((await attest("production", OWNER)).status).toBe("production");
		expect((await parts.changelog({ subject: "symbol:OPA" })).at(-1)).toMatchObject({ action: "status", by: OWNER });
	});

	it("gives the verifier nothing from the caller, and no generator tool can set a status (6)", async () => {
		const pack = createToolPackage(v);
		const delegate = pack.delegates?.[0] as unknown as AgentDelegate<{ kind: string; name: string }>;
		expect(delegate).toMatchObject({ name: "library_verify", role: "library-verifier" });
		const schema = delegate.parameters as { properties: object; required: string[]; additionalProperties: boolean };
		expect(Object.keys(schema.properties).sort()).toEqual(["kind", "name"]);
		expect(schema.additionalProperties).toBe(false);

		const brief = await delegate.brief({ kind: "footprint", name: SOIC[0].name }, toolContext(AUTHOR));
		for (const entry of checklist("footprint", [])) expect(brief).toContain(entry.id);
		expect(brief).toMatch(/\| number \| type \| shape \| x \| y \|/);
		expect(brief).toContain("| 8 | smd |");
		expect(brief).toContain(`contentHash "${await parts.itemHash(item("footprint", SOIC[0].name))}"`);
		expect(brief).toContain(datasheet.document);
		expect(brief).toMatch(/with model3d SOIC-8_3\.9x4\.9mm_P1\.27mm \(part ICS-00001\): agrees/);
		if (existsSync(path.join(here, "../../../bin/kicad-cli"))) expect(brief).toMatch(/library:\.cache\/verification\/footprint\/SOIC-8[^\n]*\.png/);

		// Generators get read tools and the report writer only; the two verifier tools are closed to them.
		const offeredToGenerator = pack.tools.filter((tool) => tool.roles === undefined || tool.roles.includes("generator")).map((tool) => tool.name);
		expect(offeredToGenerator.sort()).toEqual(["library_outstanding", "library_status", "status_report", "status_report_write"]);
		const args = { kind: "symbol", name: "C", contentHash: await parts.itemHash(SYM_C), datasheet: { document: datasheet.document }, checks: (await passingChecks(SYM_C)).map((check) => ({ id: check.id, expected: check.expected, observed: check.observed, pass: true, ...(check.source.page ? { page: 1 } : {}) })) };
		// One check was made against a second stored document (a separate package drawing): named by path only.
		const elsewhere = args.checks.findLast((check) => "page" in check) as { id: string; document?: string };
		elsewhere.document = drawing.document;
		expect(await callTool("verification_submit", args, toolContext(AUTHOR, AUTHOR))).toMatchObject({ isError: true, text: expect.stringMatching(/called by role generator/) });
		expect(await callTool("verification_submit", args, toolContext(VERIFIER))).toMatchObject({ isError: true, text: expect.stringMatching(/does not come from a verifier started by library_verify/) });
		expect((await v.status(SYM_C)).status).toBe("draft");

		// Through the delegate path: no record yet → not complete; then the verifier submits and collect reports it.
		const verifier = { ...VERIFIER, conversationId: 7 };
		expect(await delegate.collect({ kind: "symbol", name: "C" }, toolContext(AUTHOR), verifier)).toMatchObject({ isError: true, text: expect.stringMatching(/did not complete/) });
		const submitted = await callTool("verification_submit", args, toolContext(verifier, AUTHOR));
		expect(submitted.isError).toBeFalsy();
		const collected = await delegate.collect({ kind: "symbol", name: "C" }, toolContext(AUTHOR), verifier);
		expect(collected).toMatchObject({ data: { verdict: "pass", status: { status: "datasheet-verified" } } });
		expect(collected.isError).toBeFalsy();
		const stored = (await v.evidence(SYM_C)).at(-1) as StoredVerificationRecord;
		expect(stored).toMatchObject({ author: AUTHOR, verifier, datasheet });
		expect(stored.checks[0]?.source).toMatchObject({ document: datasheet.document, sha256: datasheet.sha256, page: 1 });
		expect(stored.checks.find((check) => check.id === elsewhere.id)?.source).toEqual({ document: drawing.document, sha256: drawing.sha256, page: 1 });
	});

	it("reports a design's statuses, writes the release report and checks both (5)", async () => {
		// RES: everything prototype-proven. ICS: OPA is production, footprint and model verified. CAP: footprint and model still drafts.
		const resItems = [SYM_R, item("footprint", R_0603[0].name), item("model3d", R_0603[0].name)];
		for (const ref of [...resItems, item("footprint", SOIC[0].name), item("model3d", SOIC[0].name)]) expect((await verify(ref)).refusedBecause, `${ref.kind} ${ref.name}`).toBeUndefined();
		for (const ref of resItems) await v.attest({ item: ref, grants: "prototype-proven", statement: "Built on demo rev A", attestedBy: OWNER });

		const ipns = ["RES-00001", "CAP-00001", "ICS-00001"];
		await writeJson(path.join(project.concept, "bom.json"), { schema: 1, project: "demo", quantityBuilt: 1, lines: [{ ipn: "RES-00001", quantity: 2, refs: ["R2", "R1"] }, { ipn: "CAP-00001", quantity: 1, refs: ["C1"] }, { ipn: "ICS-00001", quantity: 1, refs: ["U1"] }] });
		const synced = await syncProjectLibrary(parts, project, { ipns, extraItems: [SYM_GND] });
		expect(synced.missing).toEqual([]);

		const report = await v.statusReport(project);
		expect(report.overall).toBe("draft");
		expect(report.counts).toEqual({ draft: 2, "datasheet-verified": 4, "prototype-proven": 3, production: 1 });
		expect(report.parts.map((part) => [part.ipn, part.lowest, part.outOfDate, part.refs])).toEqual([
			["CAP-00001", "draft", false, ["C1"]],
			["ICS-00001", "datasheet-verified", false, ["U1"]],
			["RES-00001", "prototype-proven", false, ["R1", "R2"]],
		]);
		expect(report.parts[1]).toMatchObject({ symbol: { status: "production" }, footprint: { status: "datasheet-verified" }, model3d: { evidence: ["V-model3d-SOIC-8_3.9x4.9mm_P1.27mm-0001"] } });
		expect(report.otherItems).toMatchObject([{ kind: "symbol", name: "GND", status: "datasheet-verified", outOfDate: false }]);
		expect({ ...(await v.statusReport(project)), generatedAt: "" }).toEqual({ ...report, generatedAt: "" });
		// The wiring the app uses: the methods are passed on their own, and a draft file that is only touched changes nothing.
		const draftFile = parts.itemFile(FP_C);
		utimesSync(draftFile, new Date(), new Date(Date.parse("2031-01-01T00:00:00Z")));
		expect(sameReport(await libraryService(parts, v.statusReport, v.attest).statusReport(project), report)).toBe(true);
		expect(await v.outstanding(ipns)).toEqual([
			{ ipn: "CAP-00001", item: FP_C, status: "draft" },
			{ ipn: "CAP-00001", item: MODEL_C, status: "draft" },
		]);

		// Symbols are all verified, so the schematic stage passes; placement needs the draft footprint.
		expect((await runCheck("schematic")).status).toBe("pass");
		const placement = await runCheck("placement");
		expect(placement.status).toBe("fail");
		expect(placement.issues).toMatchObject([
			{ code: "below-minimum-status", message: expect.stringMatching(/footprint C_0603_1608Metric is draft.*used by CAP-00001/) },
			{ code: "below-minimum-status", message: expect.stringMatching(/model3d C_0603_1608Metric is draft/) },
		]);
		expect((await callTool("library_outstanding", {}, toolContext(AUTHOR))).text).toMatch(/2 item\(s\) below datasheet-verified:\n- footprint C_0603_1608Metric: draft/);

		for (const ref of [FP_C, MODEL_C]) expect((await verify(ref)).refusedBecause, `${ref.kind} ${ref.name}`).toBeUndefined();
		expect(codes(await runCheck("release"))).toEqual(["status-report-missing"]);
		const written = await callTool("status_report_write", { revision: "A" }, toolContext(AUTHOR));
		expect(written.changed).toEqual([{ path: "release/A/status-report.json" }]);
		const file = path.join(project.release, "A", "status-report.json");
		const onDisk = await readJson<StatusReport>(file);
		expect(onDisk).toMatchObject({ overall: "datasheet-verified", project: "demo" });
		expect((await v.writeStatusReport(project, "A")).generatedAt).toBe(onDisk?.generatedAt);
		expect((await runCheck("release")).status).toBe("pass");
		rmSync(file);
		expect(codes(await runCheck("release"))).toEqual(["status-report-missing"]);
		await v.writeStatusReport(project, "A");

		// The library copy changes: one part out of date, its footprint a draft again, the written report stale.
		const footprintFile = parts.itemFile(FP_C);
		writeFileSync(footprintFile, readFileSync(footprintFile, "utf8").replace("Chip, 0603 (1608 metric)", "Chip, 0603 (1608 metric), reworked"));
		const after = await v.statusReport(project);
		expect(after.parts.filter((part) => part.outOfDate).map((part) => part.ipn)).toEqual(["CAP-00001"]);
		expect(after.parts[0]?.footprint.status).toBe("draft");
		expect(codes(await runCheck("release"))).toEqual(["below-minimum-status", "snapshot-out-of-date", "status-report-stale"]);
	});

	it("resets an edited item to draft, keeps the old evidence on disk and fails the status check (3)", async () => {
		expect((await v.status(SYM_OPA)).status).toBe("production");
		const file = parts.itemFile(SYM_OPA);
		writeFileSync(file, readFileSync(file, "utf8").replace("Dual op amp", "Dual op amp, pin 3 renamed"));
		const status = await v.status(SYM_OPA);
		expect(status).toMatchObject({ status: "draft", evidence: [], contentHash: await parts.itemHash(SYM_OPA) });
		expect(await readJson<LibraryItemStatus>(path.join(library.status, "symbol", "OPA.json"))).toEqual(status);
		expect((await parts.changelog({ subject: "symbol:OPA" })).at(-1)).toMatchObject({ action: "status", summary: expect.stringMatching(/content changed; status reset/) });
		expect((await v.evidence(SYM_OPA)).length).toBe(3);
		expect(await v.status(SYM_OPA)).toEqual(status);

		const check = await runCheck("schematic");
		expect(check.status).toBe("fail");
		expect(check.issues.map((issue) => issue.message).join("\n")).toMatch(/symbol OPA is draft, below the required datasheet-verified \(used by ICS-00001\)/);
		// A person cannot attest the new content before it is verified again.
		await expect(v.attest({ item: SYM_OPA, grants: "prototype-proven", statement: "Built on demo rev A", attestedBy: OWNER })).rejects.toThrow(/is draft/);
	});

	it("compares a model's bounding box with the footprint (deterministic model pairing)", async () => {
		const footprint = readFootprint(readFileSync(parts.itemFile(item("footprint", R_0603[0].name)), "utf8"));
		const step = readFileSync(parts.itemFile(item("model3d", SOIC[0].name)), "utf8");
		expect(modelFit(readFileSync(parts.itemFile(item("model3d", R_0603[0].name)), "utf8"), "R", footprint)).toEqual([]);
		expect(modelFit(step, "SOIC", footprint).join("\n")).toMatch(/reaches outside the body and pads/);
	});
	it("verifies a board feature against the knowledge-base rule it was built from, and only a board feature", async () => {
		const hole = item("footprint", "MountingHole_3.2mm_M3_NPTH");
		await writeFootprint(library, { kind: "mounting-hole", name: hole.name, drill: 3.2, plated: false, keepout: 6.5 }, { description: "M3 mounting hole, NPTH 3.2 mm (kb design.connectors-mounting rules 2 and 3)" });
		await parts.recordChange({ action: "create", subject: "footprint:MountingHole", summary: "mounting hole", by: { role: "harness" } }, [parts.itemFile(hole)]);
		const dossier = await v.dossier(hole, { renders: false });
		expect(dossier.classes).toContain("board-feature");
		expect(dossier.checklist.some((entry) => ["footprint.pad-numbering", "footprint.thermal-pad", "footprint.pin1-marking"].includes(entry.id))).toBe(false);

		const citing = (ref: LibraryItemRef, cite: SourceRef, as = dossier.checklist): VerificationCheck[] =>
			as.map((entry) => ({ id: entry.id, description: "", expected: "per the rule", observed: "the same", source: entry.needsDatasheet ? cite : { document: "dossier" }, pass: true }));
		const rule = (locator: string, quote?: string): SourceRef => ({ document: "kb:design.connectors-mounting", locator, ...(quote ? { quote } : {}) });
		const submit = (ref: LibraryItemRef, checks: VerificationCheck[]) => v.submitVerification({ item: ref, checks, verifier: VERIFIER, author: AUTHOR });

		const wrongRule = await submit(hole, citing(hole, rule("rule 42")));
		expect(wrongRule.refusedBecause?.join("\n")).toMatch(/has no rule 42/);
		expect((await submit(hole, citing(hole, rule("rule 2", "M3 3.2 mm")))).refusedBecause).toBeUndefined();
		expect((await v.status(hole)).status).toBe("datasheet-verified");

		// A footprint a part uses still needs its datasheet: the rule does not stand in for it.
		const used = item("footprint", SOIC[0].name);
		const refused = await submit(used, citing(used, rule("rule 2"), checklist("footprint")));
		expect(refused.refusedBecause?.join("\n")).toMatch(/no datasheet is named[\s\S]*stands in for a datasheet only on a board feature/);
	});

	it("lets an owner's waiver, and only a person's, turn a below-minimum item into a warning for its content", async () => {
		const waived = projectPaths(workspacePaths(path.join(here, "../.tmp/workspace")), "waived");
		await initProject(waived, { name: "Waived", brief: "a waiver test" });
		await syncProjectLibrary(parts, waived, { ipns: ["CAP-00001"] });
		const run = (): Promise<CheckResult> => (createChecks(v)[0] as ReturnType<typeof createChecks>[number]).run({ project: waived, library, stageKey: "placement", signal: new AbortController().signal });
		const before = await run();
		expect(before.issues.filter((issue) => issue.severity === "error").map((issue) => issue.code)).toEqual(["below-minimum-status"]);
		// The remedy no longer sends anything to the owner: a fact no document settles is recorded as undeterminable.
		expect(before.issues[0]?.message).toMatch(/records it as undeterminable/);
		expect(before.issues[0]?.message).not.toMatch(/owner/);

		const target = { kind: FP_C.kind, name: FP_C.name, contentHash: (await v.status(FP_C)).contentHash };
		const entry = (id: string, author: AgentIdentity) => ({ id, key: waiverKey(target), kind: "exclusion", stageKey: "placement", title: "accept", decision: "accept", rationale: "pads to be checked on a sample", waives: target, author, createdAt: "2026-11-29T12:00:00Z" });
		await appendJsonl(waived.decisionLog, entry("D-0001", AUTHOR));
		expect((await run()).status).toBe("fail");

		await appendJsonl(waived.decisionLog, entry("D-0002", { role: "human", name: "Owner" }));
		const after = await run();
		expect(after.status).toBe("pass");
		expect(after.issues).toMatchObject([{ code: "owner-waiver", severity: "warning", message: expect.stringMatching(/accepted by the owner for this design: pads to be checked on a sample \(D-0002\)/) }]);
		expect((await v.statusReport(waived)).waivers).toMatchObject([{ name: FP_C.name, decisionId: "D-0002", decidedBy: "Owner" }]);

		const file = parts.itemFile(FP_C);
		writeFileSync(file, readFileSync(file, "utf8").replace("reworked", "reworked again"));
		await syncProjectLibrary(parts, waived, { ipns: ["CAP-00001"] });
		expect((await run()).issues.map((issue) => issue.code)).toEqual(["below-minimum-status"]);
		expect((await v.statusReport(waived)).waivers).toBeUndefined();
	});

	it("checks before the schematic that the library covers the BOM, and reports status from the BOM until there is a lock (library.coverage)", async () => {
		const target = projectPaths(workspacePaths(path.join(here, "../.tmp/workspace")), "coverage");
		await initProject(target, { name: "Coverage", brief: "a library stage test" });
		const bom = (ipns: string[]) => writeJson(path.join(target.concept, "bom.json"), { schema: 1, project: "coverage", quantityBuilt: 1, lines: ipns.map((ipn) => ({ ipn, quantity: 1 })) });
		const coverage = (): Promise<CheckResult> => runCheckOn(target, "library", "library.coverage");
		expect(codes(await coverage())).toEqual(["missing-bom"]);

		// A part number without a record, and a record whose footprint is not in the library.
		await parts.save({ ipn: "CAP-00002", class: "CAP", generic: false, description: "0805 test part", value: "C", parameters: {}, symbol: "C", footprint: "C_0805_2012Metric", sources: [], lifecycle: "active", creationNote: "test fixture" }, AUTHOR);
		await bom(["ICS-00002", "ICS-09999", "CAP-00002"]);
		const missing = await coverage();
		expect(missing.status).toBe("fail");
		expect(missing.issues.map((issue) => [issue.code, issue.message])).toEqual([
			["missing-item", expect.stringMatching(/^part CAP-00002: footprint C_0805_2012Metric is not in the library/)],
			["missing-record", expect.stringMatching(/^part ICS-09999 in concept\/bom\.json has no part record/)],
		]);

		// ICS-00002 names no model: the one its footprint references is its model. No lock yet: the library is enough.
		await bom(["ICS-00002"]);
		const unlocked = await coverage();
		expect(unlocked.status).toBe("pass");
		expect(unlocked.summary).toMatch(/all 3 symbol, footprint and model item\(s\) are in the library \(no lock yet\)/);
		// verification.status in the library stage works from the BOM without a lock; later stages need the lock.
		expect(codes(await runCheckOn(target, "schematic"))).toEqual(["missing-lock"]);
		const atLibrary = await runCheckOn(target, "library");
		expect(codes(atLibrary)).toEqual(["below-minimum-status", "pin-pad-mismatch"]);
		expect(atLibrary.issues.find((issue) => issue.code === "below-minimum-status")?.message).toMatch(/^symbol NINE is draft/);

		// The snapshot holds the footprint's model; then an out-of-date and a missing lock entry are errors.
		await syncProjectLibrary(parts, target, { ipns: ["ICS-00002"] });
		const lock = (await readJson<LibraryLock>(target.kicadLibLock)) as LibraryLock;
		expect(lock.items.map((entry) => `${entry.kind}:${entry.name}`)).toEqual([`footprint:${SOIC[0].name}`, `model3d:${SOIC[0].name}`, "symbol:NINE"]);
		expect((await coverage()).status).toBe("pass");
		await writeJson(target.kicadLibLock, { ...lock, items: lock.items.filter((entry) => entry.kind !== "symbol").map((entry) => (entry.kind === "model3d" ? { ...entry, contentHash: "0".repeat(64) } : entry)) });
		const stale = await coverage();
		expect(codes(stale)).toEqual(["lock-out-of-date", "not-locked"]);
		expect(stale.issues.every((issue) => issue.message.startsWith("part ICS-00002: "))).toBe(true);
	});

	it("records facts no document settles as unsettled: the item stays draft, is usable with a warning, and only flagged checklist items allow it", async () => {
		const fp = item("footprint", "D_0603_1608Metric");
		const model = item("model3d", fp.name);
		const [spec] = chip(fp.name);
		await writeFootprint(library, spec, { description: "Diode, 0603 (1608 metric), pad 1 cathode" });
		await writeModel(library, fp.name, buildPackageModel(spec));
		await parts.recordChange({ action: "create", subject: `footprint:${fp.name}`, summary: "diode footprint and model", by: { role: "harness" } }, [parts.itemFile(fp), parts.itemFile(model)]);
		await parts.save({ ipn: "DIO-00001", class: "DIO", generic: false, description: "polarised test part", value: "D", parameters: {}, symbol: "R", footprint: fp.name, sources: [{ manufacturer: "Acme", mpn: "X1", datasheet }], lifecycle: "active", creationNote: "test fixture" }, AUTHOR);

		const flagged = checklist("footprint").filter((entry) => entry.mayBeUndeterminable === true).map((entry) => entry.id);
		expect(flagged).toEqual(["footprint.pad-numbering", "footprint.pin1-marking"]);
		const searched = "datasheet pages 1-2 searched: the drawing numbers no terminal and marks no polarity";
		const open = (check: VerificationCheck): VerificationCheck => ({ ...check, pass: false, undeterminable: true, observed: searched });
		const checks = (await passingChecks(fp)).map((check) => (flagged.includes(check.id) ? open(check) : check));
		const submit = (list: VerificationCheck[]) => v.submitVerification({ item: fp, datasheet, checks: list, verifier: VERIFIER, author: AUTHOR });

		// Refused: on a checklist item a document must settle, and without the pages searched.
		const pitch = await submit(checks.map((check) => (check.id === "footprint.pad-pitch" ? open(check) : check)));
		expect(pitch.record.verdict).toBe("fail");
		expect(pitch.refusedBecause).toEqual([expect.stringMatching(/^footprint\.pad-pitch is marked undeterminable, but this checklist item must be settled from the documents/)]);
		const vague = await submit(checks.map((check) => (check.id === "footprint.pin1-marking" ? { ...check, observed: "not shown" } : check)));
		expect(vague.refusedBecause).toEqual([expect.stringMatching(/^footprint\.pin1-marking is undeterminable, so observed must say what was searched, naming the pages/)]);
		expect(existsSync(path.join(library.status, "footprint", `${fp.name}.json`))).toBe(false);

		// Accepted through the verifier's tool: verdict unsettled, not an error; the item is a draft listing both checks.
		const verifier = { ...VERIFIER, conversationId: 11 };
		const args = {
			kind: "footprint",
			name: fp.name,
			contentHash: await parts.itemHash(fp),
			datasheet: { document: datasheet.document },
			checks: checks.map((check) => ({ id: check.id, expected: check.expected, observed: check.observed, pass: check.pass, ...(check.undeterminable ? { undeterminable: true } : {}), ...(check.source.page ? { page: check.source.page } : {}) })),
		};
		const submitted = await callTool("verification_submit", args, toolContext(verifier, AUTHOR));
		expect(submitted).toMatchObject({ data: { verdict: "unsettled", promoted: false } });
		expect(submitted.isError).toBeFalsy();
		const delegate = createToolPackage(v).delegates?.[0] as unknown as AgentDelegate<{ kind: string; name: string }>;
		const collected = await delegate.collect({ kind: "footprint", name: fp.name }, toolContext(AUTHOR), verifier);
		expect(collected.isError).toBeFalsy();
		expect(collected.text).toMatch(/in-person check on the first article/);
		const recordId = (submitted.data as { recordId: string }).recordId;
		const status = await v.status(fp);
		expect(status).toMatchObject({ status: "draft", evidence: [recordId], unsettled: flagged.map((id) => ({ id, reason: searched, recordId })) });
		expect(await readJson(path.join(library.status, "footprint", `${fp.name}.json`))).toEqual(status);
		expect((await parts.itemStatus(fp)).unsettled).toHaveLength(2);

		// A design that uses it: placement passes with one warning naming the checks; the status report lists them.
		const target = projectPaths(workspacePaths(path.join(here, "../.tmp/workspace")), "unsettled");
		await initProject(target, { name: "Unsettled", brief: "an unsettled item" });
		expect((await verify(model)).refusedBecause).toBeUndefined(); // its datasheet comes from the part whose footprint references it
		await syncProjectLibrary(parts, target, { ipns: ["DIO-00001"] });
		const placement = await runCheckOn(target, "placement");
		expect(placement.status).toBe("pass");
		expect(placement.issues).toMatchObject([{ code: "unsettled", severity: "warning", message: expect.stringMatching(/footprint\.pad-numbering, footprint\.pin1-marking must be checked in person on the first article/) }]);
		expect((await v.statusReport(target)).unsettled).toEqual([{ kind: "footprint", name: fp.name, contentHash: status.contentHash, checks: status.unsettled }]);

		// A later finding clears the list and the check fails; unsettled again, then a person's first-article check.
		const finding = await submit(checks.map((check) => (check.id === "footprint.pad-size" ? { ...check, pass: false, observed: "pads 0.5 mm too long" } : check)));
		expect(finding.status).toMatchObject({ status: "draft", evidence: [] });
		expect(finding.status.unsettled).toBeUndefined();
		expect((await runCheckOn(target, "placement")).status).toBe("fail");
		const again = await submit(checks);
		expect(again.record.verdict).toBe("unsettled");
		const proven = await v.attest({ item: fp, grants: "prototype-proven", statement: "first article of rev A: the cathode band is over pad 1", attestedBy: OWNER });
		expect(proven).toMatchObject({ status: "prototype-proven", evidence: [again.record.id, expect.stringMatching(/^A-footprint-/)] });
		expect(proven.unsettled).toBeUndefined();
	});
});
