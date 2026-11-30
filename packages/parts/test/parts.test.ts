import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { libraryPaths, projectPaths, workspacePaths } from "@eisler/contracts";
import type { AgentIdentity, CheckContext, CheckResult, LibraryItemStatus, LibraryPaths, ProjectBom, ProjectPaths, ToolContext, ToolResult, VersionStore } from "@eisler/contracts";
import { libraryItemHash } from "@eisler/kicad-core";
import { createKicadRunner, kicadCorpus } from "@eisler/kicad-runner";
import type { KicadRunner } from "@eisler/kicad-runner";
import { styleRules } from "@eisler/knowledge";
import { initProject, initWorkspace, openVersionStore, readJsonl, sha256File, writeJson } from "@eisler/store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBom, createChecks, createToolPackage, genericIpn, genericRecordFields, openParts, parseGenericIpn, readLock, recordRelease, syncProjectLibrary } from "../src/index.js";
import type { GenericSpec, Parts } from "../src/index.js";
import { installLibraryFixtures, makePdf, scratch, startServer, writeSchematic } from "./fixtures.js";
import type { TestServer } from "./fixtures.js";

const GENERATOR: AgentIdentity = { role: "generator", model: "faux/generator" };
const R10K: GenericSpec = { class: "RES", package: "0603", resistanceOhm: 10_000, tolerancePct: 1 };
const C100N: GenericSpec = { class: "CAP", package: "0603", capacitanceF: 100e-9, tolerancePct: 10, voltageV: 50, dielectric: "X7R" };

describe("part numbers", () => {
	it("computes generic part numbers, inverts them and rejects values the scheme cannot hold", () => {
		expect(genericIpn(R10K)).toBe("RES-0603-10K0-F");
		expect(genericIpn({ class: "RES", package: "0402", resistanceOhm: 4700, tolerancePct: 5 })).toBe("RES-0402-4K70-J");
		expect(genericIpn(C100N)).toBe("CAP-0603-100N-K-50V-X7R");
		expect(genericIpn({ ...C100N, capacitanceF: 4.7e-6, voltageV: 6.3 })).toBe("CAP-0603-4U70-K-6V3-X7R");
		expect(genericIpn({ ...R10K, resistanceOhm: 10, powerW: 0.25, tcrPpm: 25 })).toBe("RES-0603-10R0-F-0W25-25PPM");
		expect(genericIpn({ ...R10K, resistanceOhm: 1e6, powerW: 0.1, tcrPpm: 100 })).toBe("RES-0603-1M00-F");
		for (const ipn of ["RES-0603-10K0-F", "RES-0402-4K70-J", "CAP-0603-100N-K-50V-X7R", "CAP-0603-4U70-K-6V3-X7R", "RES-0603-10R0-F-0W25-25PPM", "RES-1206-100K-B"]) {
			expect(genericIpn(parseGenericIpn(ipn))).toBe(ipn);
		}
		expect(parseGenericIpn("CAP-0603-4U70-K-6V3-X7R")).toMatchObject({ capacitanceF: 4.7e-6, voltageV: 6.3, tolerancePct: 10 });
		expect(() => genericIpn({ ...R10K, resistanceOhm: 10_250 })).toThrow(/three significant digits/);

		// A 0 Ω jumper has no tolerance segment; capacitance below 1 pF is written 0Pnn.
		const halfPico: GenericSpec = { class: "CAP", package: "0402", capacitanceF: 0.5e-12, tolerancePct: 5, voltageV: 50, dielectric: "C0G" };
		expect(genericIpn({ class: "RES", package: "0402", resistanceOhm: 0 })).toBe("RES-0402-0R00");
		expect(genericIpn({ class: "RES", package: "0402", resistanceOhm: 0, tolerancePct: 1 })).toBe("RES-0402-0R00");
		expect(parseGenericIpn("RES-0402-0R00")).toEqual({ class: "RES", package: "0402", resistanceOhm: 0 });
		expect(genericIpn(parseGenericIpn("RES-0603-0R00-0W25"))).toBe("RES-0603-0R00-0W25");
		expect(genericRecordFields({ class: "RES", package: "0402", resistanceOhm: 0 })).toMatchObject({ value: "0R", parameters: { resistance: 0 } });
		expect(genericIpn(halfPico)).toBe("CAP-0402-0P50-J-50V-C0G");
		expect(parseGenericIpn("CAP-0402-0P50-J-50V-C0G")).toEqual(halfPico);
		expect(genericIpn({ ...halfPico, capacitanceF: 0.1e-12 })).toBe("CAP-0402-0P10-J-50V-C0G");
		expect(() => genericIpn({ ...halfPico, capacitanceF: 0.05e-12 })).toThrow(/below 0.1 pF/);
		expect(() => genericIpn({ class: "RES", package: "0402", resistanceOhm: 100 })).toThrow(/tolerancePct is required/);
		expect(() => parseGenericIpn("RES-0402-0R00-F")).toThrow();
		expect(() => parseGenericIpn("CAP-0402-0P05-J-50V-C0G")).toThrow();
		expect(() => parseGenericIpn("RES-0603-10K-F")).toThrow();

		// The value code agrees with the knowledge base's part-number rule.
		const rule = styleRules().find((candidate) => candidate.id === "iec.value-code");
		const pattern = new RegExp(String((rule?.check as { value?: string } | undefined)?.value));
		for (const ipn of ["RES-0603-10K0-F", "RES-0603-1M00-F", "RES-0603-10R0-F", "CAP-0603-100N-K-50V-X7R", "CAP-0603-4P70-J-50V-C0G", "RES-0402-0R00", "CAP-0402-0P50-J-50V-C0G"]) expect(ipn.split("-")[2]).toMatch(pattern);
	});
});

const corpus = kicadCorpus();

describe.skipIf(!corpus)("parts library (needs KiCad 10 and its stock corpus for fixtures)", () => {
	let library: LibraryPaths;
	let project: ProjectPaths;
	let versions: VersionStore;
	let kicad: KicadRunner;
	let parts: Parts;
	let server: TestServer;
	let tools: Map<string, (args: unknown, context?: Partial<ToolContext>) => Promise<ToolResult>>;
	const pdf = makePdf(["RC0603 thick film chip resistor datasheet", "Dimensions: L 1.6 mm W 0.8 mm"]);

	const toolContext = (): ToolContext => ({ project, library, stageKey: "concept:power", caller: GENERATOR, signal: new AbortController().signal, progress: () => undefined });
	const checkContext = (stageKey: string): CheckContext => ({ project, library, stageKey, signal: new AbortController().signal });
	const runCheck = (id: string, stageKey: string, using: Parts = parts): Promise<CheckResult> => {
		const check = createChecks(using).find((candidate) => candidate.id === id);
		if (!check) throw new Error(`no check ${id}`);
		return check.run(checkContext(stageKey));
	};
	const call = (name: string, args: unknown): Promise<ToolResult> => {
		const tool = tools.get(name);
		if (!tool) throw new Error(`no tool ${name}`);
		return tool(args);
	};
	const codes = (result: CheckResult): string[] => result.issues.map((issue) => issue.code);

	beforeAll(async () => {
		process.env.EISLER_ALLOW_LOCAL_FETCH = "1";
		const workspace = workspacePaths(scratch("workspace"));
		await initWorkspace(workspace);
		library = libraryPaths(workspace);
		project = projectPaths(workspace, "demo");
		await initProject(project, { name: "Demo", brief: "a test board" });
		versions = openVersionStore(library.root);
		kicad = createKicadRunner();
		if (!corpus) throw new Error("no corpus");
		installLibraryFixtures(corpus, library);
		parts = await openParts({ library, versions, kicad });
		await parts.recordChange({ action: "create", subject: "fixtures", summary: "stock items as test fixtures", by: { role: "harness" } }, [library.symbols, library.footprints, library.models]);
		tools = new Map(createToolPackage(parts).tools.map((tool) => [tool.name, (args: unknown) => (tool.execute as (a: unknown, c: ToolContext) => Promise<ToolResult>)(args, toolContext())]));
		server = await startServer(pdf);
	});

	afterAll(async () => {
		await parts?.close();
		await server?.close();
	});

	const resistor = (spec: GenericSpec, overrides: { symbol?: string; footprint?: string } = {}) => ({
		ipn: genericIpn(spec),
		class: spec.class,
		generic: true,
		...genericRecordFields(spec),
		symbol: overrides.symbol ?? "R",
		footprint: overrides.footprint ?? "R_0603_1608Metric",
		model3d: "R_0603_1608Metric",
		sources: [],
		lifecycle: "active" as const,
	});

	it("saves a record once, logs the change and commits with the agent's role", async () => {
		const before = (await parts.changelog()).length;
		const first = await parts.save(resistor(R10K), GENERATOR, { project: "demo" });
		const second = await parts.save(resistor(R10K), GENERATOR, { project: "demo" });
		expect(first.changed).toBe(true);
		expect(first.commit).toMatch(/^[0-9a-f]{40}$/);
		expect(second).toMatchObject({ changed: false, commit: null });
		const log = await parts.changelog();
		expect(log.length).toBe(before + 1);
		expect(log.at(-1)).toMatchObject({ action: "create", subject: "RES-0603-10K0-F", commit: first.commit, project: "demo" });
		expect(log[0]).toMatchObject({ subject: "library" });
		expect(log[0]?.commit).toMatch(/^[0-9a-f]{40}$/);
		const [latest] = await versions.log({ limit: 1 });
		expect(latest).toMatchObject({ commit: first.commit, role: "generator", model: "faux/generator" });
		expect(await versions.isDirty()).toBe(false);
	});

	it("ranks the used, higher-status part first and refuses a duplicate specific part without a note", async () => {
		// Same value three ways: verified items and used; draft symbol but used once; tighter tolerance, draft footprint, unused.
		await parts.save(resistor({ ...R10K, tcrPpm: 25 }, { symbol: "R_Precision" }), GENERATOR);
		await parts.save(resistor({ ...R10K, tolerancePct: 0.5 }, { footprint: "R_0603_HandSolder" }), GENERATOR);
		await parts.save(resistor({ ...R10K, tolerancePct: 5 }), GENERATOR);
		for (const item of [{ kind: "symbol", name: "R" }, { kind: "footprint", name: "R_0603_1608Metric" }, { kind: "model3d", name: "R_0603_1608Metric" }] as const) {
			const status: LibraryItemStatus = { ...item, status: "datasheet-verified", contentHash: (await parts.itemHash(item)) ?? "", evidence: ["V-test-0001"], updatedAt: "2026-11-01T00:00:00Z" };
			await writeJson(path.join(library.status, item.kind, `${item.name}.json`), status);
		}
		await parts.recordChange({ action: "status", subject: "fixtures", summary: "fixture statuses", by: { role: "harness" } }, [library.status]);
		await parts.recordUsage({ ipn: "RES-0603-10K0-F", project: "alpha", quantity: 4, refs: [], event: "selected" });
		await parts.recordUsage({ ipn: "RES-0603-10K0-F", project: "beta", quantity: 2, refs: [], event: "selected" });
		await parts.recordUsage({ ipn: "RES-0603-10K0-F", project: "beta", quantity: 2, refs: [], event: "selected" });
		await parts.recordUsage({ ipn: "RES-0603-10K0-F-25PPM", project: "alpha", quantity: 1, refs: [], event: "selected" });
		expect((await parts.usage("RES-0603-10K0-F")).length).toBe(2);

		const found = await parts.search({ class: "RES", parameters: { resistance: 10_000, tolerance: 0.01 }, package: "0603" });
		expect(found.map((candidate) => candidate.record.ipn)).toEqual(["RES-0603-10K0-F", "RES-0603-10K0-F-25PPM", "RES-0603-10K0-D"]);
		expect(found[0]).toMatchObject({ status: "datasheet-verified", usageCount: 2 });
		expect(found[0]?.why.join(" ")).toMatch(/status datasheet-verified.*used 2 time/);
		expect(found[2]?.why.join(" ")).toMatch(/tolerance 0.005 is better than the requested 0.01/);
		expect((await parts.statusOf("RES-0603-10K0-D")).lowest).toBe("draft");

		// A status set for other content does not carry over.
		const modelStatus = path.join(library.status, "model3d", "R_0603_1608Metric.json");
		const verified = readFileSync(modelStatus);
		writeFileSync(modelStatus, JSON.stringify({ kind: "model3d", name: "R_0603_1608Metric", status: "production", contentHash: "0".repeat(64), evidence: [], updatedAt: "2026-11-01T00:00:00Z" }));
		expect((await parts.statusOf("RES-0603-10K0-F")).lowest).toBe("draft");
		writeFileSync(modelStatus, verified);

		const diode = { class: "DIO", description: "Schottky 30 V 1 A SOD-123", value: "B130", parameters: { voltageRating: 30, currentRating: 1, package: "SOD-123" }, symbol: "D_Schottky", footprint: "D_SOD-123", manufacturer: "Diodes Inc", mpn: "B130LAW-7-F" };
		const created = await call("parts_create", diode);
		expect(created.isError).toBeFalsy();
		expect(created.text).toContain("DIO-00001");
		const again = await call("parts_create", diode);
		expect(again.text).toMatch(/Reusing the existing part DIO-00001/);
		const rival = { ...diode, value: "SS13", manufacturer: "Onsemi", mpn: "SS13FL" };
		const refused = await call("parts_create", rival);
		expect(refused.isError).toBe(true);
		expect(refused.text).toMatch(/Refused.*DIO-00001/s);
		const noted = await call("parts_create", { ...rival, creationNote: "B130 is end of life at the preferred distributor" });
		expect(noted.text).toContain("DIO-00002");
		expect((await parts.get("DIO-00002"))?.creationNote).toMatch(/end of life/);
		const reusedGeneric = await call("parts_create", { generic: R10K });
		expect(reusedGeneric.text).toMatch(/Reusing the existing part RES-0603-10K0-F/);

		// Two features selecting the same new part at the same moment: one record, the second call reuses it.
		const tvs = { class: "DIO", description: "TVS 24 V SMB", value: "SMBJ24A", parameters: { voltageRating: 24, package: "SMB" }, symbol: "D_TVS", footprint: "D_SMB", manufacturer: "Littelfuse", mpn: "SMBJ24A", creationNote: "a TVS, not a Schottky" };
		const pair = await Promise.all([call("parts_create", tvs), call("parts_create", tvs)]);
		expect(pair.filter((result) => /Created part DIO-00003/.test(result.text))).toHaveLength(1);
		expect(pair.filter((result) => /Reusing the existing part DIO-00003/.test(result.text))).toHaveLength(1);
		expect(await parts.get("DIO-00004")).toBeUndefined();
	});

	it("accepts prices only with stored, unaltered evidence that contains the quote", async () => {
		const ipn = "RES-0603-10K0-F";
		await call("parts_add_source", { ipn, manufacturer: "Yageo", mpn: "RC0603FR-0710KL" });
		const head = await versions.head();
		const fetched = await call("source_fetch", { url: `${server.url}/product` });
		expect(fetched.isError).toBeFalsy();
		expect(fetched.text).toContain("100 | $0.012");
		expect(fetched.text).not.toContain("9.99");
		const evidence = (fetched.data as { id: string; snapshot: string; sha256: string }).id;
		const stored = await parts.evidence(evidence);
		expect(stored).toMatchObject({ httpStatus: 200, provider: "web-fetch", url: `${server.url}/product` });
		const snapshot = path.join(library.root, stored?.snapshot ?? "");
		expect(await sha256File(snapshot)).toBe(stored?.sha256);
		expect(await versions.head()).not.toBe(head);
		expect(await versions.isDirty()).toBe(false);
		// The same bytes again: one record, one more sighting.
		await call("source_fetch", { url: `${server.url}/product` });
		expect((await parts.evidence(evidence))?.seen?.length).toBe(2);

		const offer = { ipn, mpn: "RC0603FR-0710KL", distributor: "TestDist", unitPrice: 0.012, currency: "USD", quantity: 100, stock: 12500, evidence, quote: "100 | $0.012 | In Stock: 12,500" };
		expect((await call("parts_add_offer", { ...offer, quote: "$9.99" })).text).toMatch(/quote does not occur/);
		expect((await call("parts_add_offer", { ...offer, unitPrice: 0.01 })).text).toMatch(/does not show the unit price/);
		expect((await call("parts_add_offer", { ...offer, evidence: "E-0000000000000000" })).text).toMatch(/not stored in the library/);
		// Stock is evidence too; the price break is not the price; the page must be about the part it prices.
		expect((await call("parts_add_offer", { ...offer, stock: 9_999_999 })).text).toMatch(/does not show the stock 9999999/);
		expect((await call("parts_add_offer", { ...offer, quote: "100 | $0.012" })).text).toMatch(/does not show the stock 12500/);
		expect((await call("parts_add_offer", { ...offer, unitPrice: 100, stock: undefined, quote: "100 | $0.012" })).text).toMatch(/is the price break, not the unit price/);
		expect((await call("parts_add_offer", { ...offer, ipn: "DIO-00001", mpn: "B130LAW-7-F" })).text).toMatch(/does not mention B130LAW-7-F/);
		expect((await call("source_text", { evidence, find: "in stock" })).text).toMatch(/In Stock: 12,500/);
		const blocked = await call("source_fetch", { url: `${server.url}/blocked` });
		expect(blocked.isError).toBe(true);
		expect((await call("parts_add_offer", { ...offer, evidence: (blocked.data as { id: string }).id, quote: "$0.012" })).text).toMatch(/HTTP 403/);
		expect((await parts.get(ipn))?.sources[0]?.offers ?? []).toEqual([]);
		expect((await call("source_fetch", { url: "file:///etc/passwd" })).isError).toBe(true);

		const accepted = await call("parts_add_offer", offer);
		expect(accepted.isError).toBeFalsy();
		const recorded = (await parts.get(ipn))?.sources[0]?.offers?.[0];
		expect(recorded?.seenAt).toBe((await parts.evidence(evidence))?.retrievedAt);

		// Datasheets: the PDF is stored with its hash; an HTML answer is refused.
		expect((await call("datasheet_add", { manufacturer: "Yageo", mpn: "RC0603FR-0710KL", url: `${server.url}/fake.pdf` })).text).toMatch(/did not return a PDF/);
		const added = await call("datasheet_add", { manufacturer: "Yageo", mpn: "RC0603FR-0710KL", url: `${server.url}/ds.pdf` });
		expect(added.isError).toBeFalsy();
		const datasheet = (await parts.get(ipn))?.sources[0]?.datasheet;
		expect(datasheet?.document).toBe("datasheets/Yageo/RC0603FR-0710KL.pdf");
		expect(await sha256File(path.join(library.root, datasheet?.document ?? ""))).toBe(datasheet?.sha256);
		expect(existsSync(path.join(library.datasheets, "Yageo", "RC0603FR-0710KL.meta.json"))).toBe(true);
		const commits = (await versions.log()).length;
		await call("datasheet_add", { manufacturer: "Yageo", mpn: "RC0603FR-0710KL", url: `${server.url}/ds.pdf` });
		expect((await parts.get(ipn))?.sources[0]?.datasheet).toEqual(datasheet);
		// Only the evidence record (a new sighting) changed.
		expect((await versions.log()).length).toBe(commits + 1);

		// Concept checks on a one-line BOM.
		const built = await call("bom_build", { lines: [{ ipn, quantity: 4 }], quantityBuilt: 25 });
		expect(built.isError).toBeFalsy();
		const bom = JSON.parse(readFileSync(path.join(project.concept, "bom.json"), "utf8")) as ProjectBom;
		expect(bom.lines[0]).toMatchObject({ unitPrice: 0.012, offerEvidence: evidence, mpn: "RC0603FR-0710KL", isNewPart: true });
		expect(bom.totals).toMatchObject({ unitCost: 0.048, currency: "USD", lineCount: 1, newParts: 1, reusedParts: 0 });
		expect((await call("bom_build", { lines: [{ ipn, quantity: 4 }], quantityBuilt: 25 })).changed).toBeUndefined();
		expect((await parts.usage(ipn)).filter((entry) => entry.project === "demo").length).toBe(1);
		expect((await runCheck("parts.bom", "concept-integration")).status).toBe("pass");
		mkdirSync(path.join(project.concept, "power"), { recursive: true });
		await writeJson(path.join(project.concept, "power", "components.json"), [{ role: "pull-up", quantity: 4, ipn, reason: "standard value" }, { role: "rectifier", quantity: 1, ipn: "DIO-00001", reason: "low drop" }]);
		const selection = await runCheck("parts.selection", "concept:power");
		expect(selection.status).toBe("fail");
		expect(selection.issues.every((issue) => issue.message.includes("DIO-00001"))).toBe(true);

		// An offer that looks 31 days old fails.
		const later = await openParts({ library, versions, kicad, now: () => new Date(Date.now() + 31 * 86_400_000) });
		expect(codes(await runCheck("parts.bom", "concept-integration", later))).toEqual(["offer-stale"]);
		await later.close();

		// A snapshot edited by hand fails the line.
		const original = readFileSync(snapshot);
		writeFileSync(snapshot, original.toString("utf8").replace("$0.012", "$0.002"));
		const tampered = await runCheck("parts.bom", "concept-integration");
		expect(tampered.status).toBe("fail");
		expect(tampered.issues[0]?.message).toMatch(/altered/);
		writeFileSync(snapshot, original);
		expect((await runCheck("parts.bom", "concept-integration")).status).toBe("pass");

		// More boards than the stated stock covers: the line fails.
		const bomFile = path.join(project.concept, "bom.json");
		const approved = readFileSync(bomFile);
		await writeJson(bomFile, { ...bom, quantityBuilt: 5000 });
		expect(codes(await runCheck("parts.bom", "concept-integration"))).toEqual(["insufficient-stock"]);
		writeFileSync(bomFile, approved);

		// An offer that states no stock: a warning that steers the generator to a gate item, pointing at the line.
		await parts.addOffer(ipn, "RC0603FR-0710KL", { distributor: "NoStockDist", unitPrice: 0.012, currency: "USD", quantity: 100, evidence, quote: "100 | $0.012" }, GENERATOR);
		const { stock: _stock, ...unstocked } = { ...bom.lines[0], distributor: "NoStockDist" };
		await writeJson(bomFile, { ...bom, lines: [unstocked] });
		const unknownStock = await runCheck("parts.bom", "concept-integration");
		expect(unknownStock.status).toBe("pass");
		expect(unknownStock.issues).toMatchObject([{ code: "stock-unknown", severity: "warning", at: { anchor: { kind: "text", quote: ipn } } }]);
		expect(unknownStock.issues[0]?.message).toMatch(/list this line as a gate item/);
		writeFileSync(bomFile, approved);

		// 31 days on, a part reused from the library: a recent offer beats the outdated cheaper break, and a
		// new sighting of the same distributor's page retires that distributor's outdated breaks.
		const reuse = await openParts({ library, versions, kicad, now: () => new Date(Date.now() + 31 * 86_400_000) });
		await reuse.fetchEvidence(`${server.url}/product`, { by: GENERATOR });
		const fresh = { distributor: "OtherDist", unitPrice: 0.1, currency: "USD", quantity: 1, stock: 12500, evidence, quote: "1 | $0.10 … In Stock: 12,500" };
		await reuse.addOffer(ipn, "RC0603FR-0710KL", fresh, GENERATOR);
		expect((await buildBom(reuse, [{ ipn, quantity: 4 }], { project: "demo", quantityBuilt: 25 })).lines[0]).toMatchObject({ unitPrice: 0.1, distributor: "OtherDist" });
		const kept = await reuse.addOffer(ipn, "RC0603FR-0710KL", { ...fresh, distributor: "TestDist" }, GENERATOR);
		expect(kept.sources[0]?.offers?.map((entry) => `${entry.distributor} ${entry.unitPrice}`)).toEqual(["NoStockDist 0.012", "OtherDist 0.1", "TestDist 0.1"]);
		await reuse.close();
	});

	it("snapshots the library into the project, idempotently, in a form KiCad accepts", async () => {
		await parts.save({ ipn: genericIpn(C100N), class: "CAP", generic: true, ...genericRecordFields(C100N), symbol: "C", footprint: "C_0603_1608Metric", sources: [], lifecycle: "active" }, GENERATOR);
		const ipns = ["RES-0603-10K0-F", "CAP-0603-100N-K-50V-X7R"];
		const first = await syncProjectLibrary(parts, project, { ipns, extraItems: [{ kind: "symbol", name: "GND" }] });
		expect(first.missing).toEqual([]);
		expect(first.changed).toEqual(expect.arrayContaining(["kicad/lib/eisler.kicad_sym", "kicad/lib/eisler.pretty/R_0603_1608Metric.kicad_mod", "kicad/lib/3d/R_0603_1608Metric.step", "kicad/lib/lock.json", "kicad/sym-lib-table", "kicad/fp-lib-table"]));
		expect(first.lock.items.map((item) => `${item.kind}:${item.name}`)).toEqual(["footprint:C_0603_1608Metric", "footprint:R_0603_1608Metric", "model3d:R_0603_1608Metric", "symbol:C", "symbol:GND", "symbol:R"]);
		for (const item of first.lock.items.filter((candidate) => candidate.kind !== "model3d")) {
			expect(item.contentHash).toBe(libraryItemHash(item.kind as "symbol" | "footprint", readFileSync(parts.itemFile(item), "utf8")));
		}
		expect(readFileSync(path.join(project.kicad, "sym-lib-table"), "utf8")).toContain('(name "eisler")');
		expect(readFileSync(path.join(project.kicad, "fp-lib-table"), "utf8")).toContain("${KIPRJMOD}/lib/eisler.pretty");

		const renders = path.join(project.renders, "sync-test");
		const symbolSvgs = await kicad.symbolSvg(path.join(project.kicadLib, "eisler.kicad_sym"), path.join(renders, "sym"));
		expect(symbolSvgs.length).toBe(3);
		const footprintSvgs = await kicad.footprintSvg(path.join(project.kicadLib, "eisler.pretty"), path.join(renders, "fp"));
		expect(footprintSvgs.length).toBe(2);

		// The same call again changes nothing.
		const second = await syncProjectLibrary(parts, project, { ipns, extraItems: [{ kind: "symbol", name: "GND" }] });
		expect(second.changed).toEqual([]);
		expect(second.lock).toEqual(first.lock);

		writeSchematic(project, library, [
			{ ref: "R1", symbol: "R", value: "10k", footprint: "R_0603_1608Metric", ipn: "RES-0603-10K0-F" },
			{ ref: "R2", symbol: "R", value: "10k", footprint: "R_0603_1608Metric", ipn: "RES-0603-10K0-F" },
			{ ref: "R3", symbol: "R", value: "10k", footprint: "R_0603_1608Metric", ipn: "RES-0603-10K0-F", dnp: true },
			{ ref: "C1", symbol: "C", value: "100n", footprint: "C_0603_1608Metric", ipn: "CAP-0603-100N-K-50V-X7R" },
			{ ref: "#PWR01", symbol: "GND", value: "GND" },
		]);
		// The power symbol is placed, so it survives a sync that does not name it (library_sync defaults).
		const third = await call("library_sync", {});
		expect(third.isError).toBeFalsy();
		expect((await readLock(project))?.items.some((item) => item.name === "GND")).toBe(true);
		expect((await runCheck("parts.library-sync", "schematic")).status).toBe("pass");

		const match = await runCheck("parts.bom-match", "schematic");
		expect(match.status).toBe("pass");
		expect(match.issues).toMatchObject([{ code: "not-in-bom", severity: "warning" }]);

		const footprint = path.join(project.kicadLib, "eisler.pretty", "R_0603_1608Metric.kicad_mod");
		const text = readFileSync(footprint, "utf8");
		writeFileSync(footprint, text.replace(/\(size [0-9.]+ [0-9.]+\)/, "(size 9 9)"));
		expect(codes(await runCheck("parts.library-sync", "schematic"))).toEqual(["snapshot-changed"]);
		writeFileSync(footprint, text);
	});

	it("records a release: BOM from the schematic, usage per part, and the check that proves it", async () => {
		const manifest = (revision: string, createdAt: string) => ({ schema: 1, project: "demo", revision, createdAt, kicadVersion: "10.0.5", commit: null, inputs: [], files: [] });
		await expect(recordRelease(parts, project, "A")).rejects.toThrow(/no manifest/);
		await writeJson(path.join(project.release, "A", "manifest.json"), manifest("A", "2026-11-27T10:00:00Z"));
		const released = await call("parts_record_release", { revision: "A" });
		expect(released.isError).toBeFalsy();
		const bom = JSON.parse(readFileSync(path.join(project.release, "A", "bom", "bom.json"), "utf8")) as ProjectBom;
		expect(bom.lines.map((line) => [line.ipn, line.quantity, line.refs])).toEqual([
			["CAP-0603-100N-K-50V-X7R", 1, ["C1"]],
			["RES-0603-10K0-F", 2, ["R1", "R2"]],
		]);
		expect(bom.quantityBuilt).toBe(25);
		await recordRelease(parts, project, "A");
		const usage = (await readJsonl<{ ipn: string; event: string; release?: string }>(library.usageLog)).filter((entry) => entry.event === "released");
		expect(usage.map((entry) => `${entry.ipn} ${entry.release}`)).toEqual(["CAP-0603-100N-K-50V-X7R A", "RES-0603-10K0-F A"]);
		expect((await runCheck("parts.usage-recorded", "release")).status).toBe("pass");
		await writeJson(path.join(project.release, "B", "manifest.json"), manifest("B", "2026-11-28T10:00:00Z"));
		expect(codes(await runCheck("parts.usage-recorded", "release"))).toEqual(["no-release-bom"]);
		expect(await versions.isDirty()).toBe(false);
	});

	it("rebuilds the index from the records and reads datasheets", async () => {
		const before = await parts.search({ class: "RES" });
		await parts.close();
		rmSync(library.database);
		parts = await openParts({ library, versions, kicad });
		expect((await parts.search({ class: "RES" })).map((candidate) => candidate.record.ipn)).toEqual(before.map((candidate) => candidate.record.ipn));
		expect(existsSync(library.database)).toBe(true);
		expect((await parts.search({ text: "rc0603fr" })).map((candidate) => candidate.record.ipn)).toEqual(["RES-0603-10K0-F"]);

		const datasheet = (await parts.get("RES-0603-10K0-F"))?.sources[0]?.datasheet;
		if (!datasheet) throw new Error("no datasheet");
		const pages = await parts.datasheetText(datasheet);
		expect(pages.map((page) => page.page)).toEqual([1, 2]);
		expect(pages[1]?.text).toContain("Dimensions: L 1.6 mm");
		const image = await parts.datasheetPageImage(datasheet, 2, path.join(project.renders, "ds-p2.png"));
		expect(readFileSync(image.file).subarray(1, 4).toString()).toBe("PNG");
		expect((await call("datasheet_read", { document: datasheet.document, from: 900 })).text).toMatch(/has no page 900/);

		// datasheet_page: the page's text with a grayscale image 1400 px on its long side; text only; a crop gets the
		// same pixel budget (more detail); a dpi beyond the size cap is lowered and says so; colour on request.
		const pageTool = createToolPackage(parts).tools.find((tool) => tool.name === "datasheet_page");
		const page = (args: Record<string, unknown>): Promise<ToolResult> => (pageTool?.execute as (a: unknown, c: ToolContext) => Promise<ToolResult>)({ document: datasheet.document, page: 2, ...args }, toolContext());
		const png = (result: ToolResult): { long: number; colorType: number } => {
			const header = readFileSync(result.images?.[0]?.path ?? "");
			return { long: Math.max(header.readUInt32BE(16), header.readUInt32BE(20)), colorType: header[25] ?? -1 };
		};
		const dpi = (result: ToolResult): number => (result.data as { dpi: number }).dpi;
		const full = await page({});
		expect(full.text).toContain("Dimensions: L 1.6 mm");
		expect(png(full).colorType).toBe(0);
		expect(png(full).long).toBeGreaterThan(1350);
		expect(png(full).long).toBeLessThanOrEqual(1400);
		const textOnly = await page({ image: false });
		expect(textOnly.images).toBeUndefined();
		expect(textOnly.text).toContain("Dimensions: L 1.6 mm");
		const top = await page({ crop: { x: 0, y: 0, width: 0.5, height: 0.25 } });
		expect(top.text).toContain("Dimensions");
		expect(dpi(top)).toBeGreaterThan(2 * dpi(full));
		expect(png(top).long).toBeLessThanOrEqual(1400);
		expect((await page({ crop: { x: 0, y: 0.5, width: 1, height: 0.5 }, image: false })).text).not.toContain("Dimensions");
		const fine = await page({ dpi: 600 });
		expect(png(fine).long).toBeLessThanOrEqual(2000);
		expect(fine.text).toMatch(/larger than 2000 px/);
		expect(png(await page({ color: true })).colorType).toBe(2);
		expect(await page({ crop: { x: 0.6, y: 0, width: 0.5, height: 0.5 } })).toMatchObject({ isError: true, text: expect.stringMatching(/beyond the right edge/) });
		expect(await page({ page: 3 })).toMatchObject({ isError: true, text: expect.stringMatching(/has no page 3/) });
	});

	it("completes a write whose commit never happened when the call is replayed", async () => {
		let failNextCommit = false;
		const crashing = new Proxy(versions, {
			get(target, key) {
				if (key !== "commit") return Reflect.get(target, key).bind?.(target) ?? Reflect.get(target, key);
				return (input: Parameters<VersionStore["commit"]>[0]) => {
					if (!failNextCommit) return target.commit(input);
					failNextCommit = false;
					return Promise.reject(new Error("simulated crash before the commit"));
				};
			},
		});
		const crashed = await openParts({ library, versions: crashing, kicad });
		const record = resistor({ ...R10K, resistanceOhm: 4700 });
		failNextCommit = true;
		await expect(crashed.save(record, GENERATOR, { project: "demo" })).rejects.toThrow(/simulated crash/);
		expect(await versions.isDirty()).toBe(true);

		// An unrelated change in between is logged as itself and does not swallow the interrupted one.
		const between = await crashed.fetchEvidence(`${server.url}/product`, { by: GENERATOR });
		expect((await crashed.changelog()).at(-1)).toMatchObject({ subject: `evidence/${between.id}`, commit: await versions.head() });
		expect(await crashed.changelog({ subject: record.ipn })).toEqual([]);

		const replayed = await crashed.save(record, GENERATOR, { project: "demo" });
		expect(replayed).toMatchObject({ changed: true, commit: await versions.head() });
		expect((await crashed.changelog()).at(-1)).toMatchObject({ action: "create", subject: record.ipn, project: "demo", commit: replayed.commit });
		expect((await versions.log({ path: `parts/RES/${record.ipn}.json` })).length).toBe(1);
		expect(await versions.isDirty()).toBe(false);

		failNextCommit = true;
		const used = { ipn: record.ipn, project: "demo", quantity: 2, refs: [], event: "selected" as const };
		await expect(crashed.recordUsage(used)).rejects.toThrow(/simulated crash/);
		await crashed.recordUsage(used);
		expect((await crashed.usage(record.ipn)).length).toBe(1);
		expect(await versions.isDirty()).toBe(false);
		await crashed.close();
	});
});
