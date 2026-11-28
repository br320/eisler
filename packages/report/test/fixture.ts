import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { libraryPaths, projectPaths, workspacePaths } from "@eisler/contracts";
import type { AnalysisDefinition, AnalysisRun, AnalysisSummary, CheckContext, LibraryItemStatus, LibraryPaths, ProjectPaths, StatusReport, ToolContext } from "@eisler/contracts";
import { appendJsonl, initProject, initWorkspace, writeJson } from "@eisler/store";
import type { ReportDeps } from "../src/index.js";

const TMP = join(dirname(fileURLToPath(import.meta.url)), "..", ".tmp");
const RUN_ID = "20261127T101500Z-1a2b3c4d";
const AT = "2026-11-27T10:15:00Z";

export interface Fixture {
	readonly project: ProjectPaths;
	readonly library: LibraryPaths;
	readonly deps: ReportDeps;
	readonly runId: string;
	readonly toolContext: ToolContext;
	readonly checkContext: CheckContext;
}

function crc32(data: Buffer): number {
	let crc = ~0;
	for (const byte of data) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
	}
	return ~crc >>> 0;
}

/** A small valid PNG of one colour, standing in for a KiCad render. */
function png(width: number, height: number, rgb: readonly [number, number, number]): Buffer {
	const chunk = (type: string, data: Buffer): Buffer => {
		const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
		const length = Buffer.alloc(4);
		length.writeUInt32BE(data.length);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(body));
		return Buffer.concat([length, body, crc]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 2, 0, 0, 0], 8);
	const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [...rgb]).flat())]);
	const pixels = Buffer.concat(Array.from({ length: height }, () => row));
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}

function drawing(title: string, body: string): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" font-family="sans-serif"><rect width="640" height="400" fill="#fdfcf8"/><text x="20" y="34" font-size="18" fill="#333">${title}</text>${body}</svg>\n`;
}

const SCHEMATIC_SVG = drawing(
	"Sheet 1: power stage",
	`<g fill="none" stroke="#3a6ea5" stroke-width="2"><rect x="230" y="130" width="150" height="130"/><path d="M60 170H230M380 170H470M470 170v60M470 290v40H60M520 170h70"/><path d="M470 230l-12 20h24zM458 250h24"/><path d="M470 170q8-14 16 0t16 0 16 0"/></g><g font-size="13" fill="#333"><text x="270" y="200">U1 buck</text><text x="62" y="160">VIN 8–25.2 V</text><text x="540" y="160">VBUS</text></g>`,
);
const BOARD_SVG = (title: string, colour: string): string =>
	drawing(
		title,
		`<rect x="170" y="60" width="300" height="300" rx="26" fill="#12402b" stroke="#c8a24a" stroke-width="3"/><g fill="#f6f4ef"><circle cx="205" cy="95" r="12"/><circle cx="435" cy="95" r="12"/><circle cx="205" cy="325" r="12"/><circle cx="435" cy="325" r="12"/></g><g fill="none" stroke="${colour}" stroke-width="5" stroke-linecap="round"><path d="M240 150h120v70h60M240 270h90v-60M330 300h80"/></g><g fill="#1b1b1b" stroke="#ddd"><rect x="280" y="170" width="70" height="60"/><rect x="230" y="255" width="36" height="24"/><rect x="380" y="255" width="44" height="50"/></g>`,
	);
const CHART_SVG = drawing(
	"Inductor current over one switching period",
	`<g stroke="#bbb"><path d="M70 340H600M70 60V340"/></g><path d="M70 250L250 110L330 250L510 110L590 250" fill="none" stroke="#c9712f" stroke-width="3"/><g font-size="12" fill="#555"><text x="560" y="360">time (µs)</text><text x="76" y="76">I_L (A)</text></g>`,
);

function itemStatus(kind: LibraryItemStatus["kind"], name: string, status: LibraryItemStatus["status"]): LibraryItemStatus {
	return { kind, name, status, contentHash: "a".repeat(64), evidence: status === "draft" ? [] : [`V-${kind}-${name}-0001`], updatedAt: AT };
}

/** Analyses exactly as stored on disk, the way the `sim` package will list them. */
function fakeAnalyses(project: ProjectPaths): ReportDeps["analyses"] {
	const runs = async (id: string): Promise<AnalysisRun[]> => {
		const dir = join(project.analysis, id, "runs");
		const names = (await readdir(dir).catch(() => [] as string[])).filter((name) => existsSync(join(dir, name, "result.json"))).sort();
		return Promise.all(names.map(async (name) => JSON.parse(await readFile(join(dir, name, "result.json"), "utf8")) as AnalysisRun));
	};
	return {
		async list(): Promise<AnalysisSummary[]> {
			const ids = (await readdir(project.analysis).catch(() => [] as string[])).sort();
			return Promise.all(
				ids.map(async (id) => {
					const definition = JSON.parse(await readFile(join(project.analysis, id, "definition.json"), "utf8")) as AnalysisDefinition;
					const all = await runs(id);
					const latest = all.at(-1);
					return { definition, ...(latest === undefined ? {} : { latest }), stale: false, runCount: all.length };
				}),
			);
		},
		runs: (_project, id) => runs(id),
	};
}

function fakeLibrary(project: ProjectPaths): ReportDeps["library"] {
	const unused = (): never => {
		throw new Error("not used by the report");
	};
	const report: StatusReport = {
		project: project.slug,
		generatedAt: AT,
		overall: "draft",
		parts: [
			{ ipn: "ICS-00012", refs: ["U1"], value: "TPS55288", symbol: itemStatus("symbol", "TPS55288", "datasheet-verified"), footprint: itemStatus("footprint", "QFN-26", "datasheet-verified"), lowest: "datasheet-verified", outOfDate: false },
			{ ipn: "IND-00004", refs: ["L1"], value: "4u7", symbol: itemStatus("symbol", "L", "prototype-proven"), footprint: itemStatus("footprint", "IND-7x7", "draft"), lowest: "draft", outOfDate: false },
			{ ipn: "CAP-0805-22U0-K", refs: ["C1", "C2", "C3"], value: "22u", symbol: itemStatus("symbol", "C", "prototype-proven"), footprint: itemStatus("footprint", "C0805", "prototype-proven"), lowest: "prototype-proven", outOfDate: false },
		],
		otherItems: [{ ...itemStatus("symbol", "GND", "datasheet-verified"), outOfDate: false }],
		counts: { draft: 1, "datasheet-verified": 3, "prototype-proven": 3, production: 0 },
	};
	return { listParts: unused, getPart: unused, getItem: unused, attest: unused, statusReport: async () => report };
}

async function text(project: ProjectPaths, path: string, content: string | Buffer): Promise<void> {
	await mkdir(dirname(join(project.root, path)), { recursive: true });
	await writeFile(join(project.root, path), content);
}

/** Writes a project with every kind of file the report reads, under `packages/report/.tmp/<name>/`. */
export async function createFixture(name: string): Promise<Fixture> {
	const root = join(TMP, name);
	await rm(root, { recursive: true, force: true });
	const workspace = workspacePaths(root);
	await initWorkspace(workspace);
	const library = libraryPaths(workspace);
	const project = projectPaths(workspace, "usb-pd-source");
	const brief = "I want a USB-PD source for my drone bench. It runs from anything between 8 V and a 6S LiPo, gives 5, 9 and 15 V at 3 A and 20 V at 5 A, and fits where a 30x30 flight controller goes. Keep parts under 30 dollars a board.";
	await initProject(project, { name: "USB-PD source", brief });
	const json = (path: string, value: unknown): Promise<void> => writeJson(join(project.root, path), value);
	const slug = project.slug;

	await text(project, "spec/spec.md", "# Specification\n\nA buck-boost USB-PD source on a 36 x 36 mm board.\n");
	await json("spec/assumptions.json", [
		{ id: "A-01", statement: "The board is cooled by still air at up to 40 °C.", basis: "The brief names a bench, not an airframe.", risk: "In a closed frame the converter runs hotter than estimated." },
		{ id: "A-02", statement: "One USB-C receptacle is enough.", basis: "The brief asks for a source, singular.", risk: "A second port needs a second power stage." },
	]);
	await json("spec/questions.json", [{ id: "Q-1", question: "Must the 20 V / 5 A profile work down to 8 V input?", default: "Yes, with reduced efficiency.", impact: "Sets the inductor saturation current." }]);
	await json("spec/features.json", [
		{ id: "power-stage", title: "Buck-boost power stage", summary: "Converts 8 to 25.2 V into the negotiated bus voltage at up to 100 W." },
		{ id: "usb-pd", title: "USB-PD controller", summary: "Negotiates 5, 9, 15 and 20 V contracts and sets the power stage." },
	]);

	await text(project, "concept/block-diagram.mmd", 'flowchart LR\n  bat["Battery<br/>8 to 25.2 V"] --> prot[Input protection]\n  prot --> conv[Buck-boost stage]\n  conv -->|VBUS| port([USB-C receptacle])\n  pd[PD controller] -. I2C .-> conv\n  port -->|CC1, CC2| pd\n');
	await text(project, "concept/power-stage/proposal.md", "# Power stage\n\nA four-switch buck-boost controller with integrated FETs covers the whole input range with one inductor.\n\n## Details\n");
	await text(project, "concept/power-stage/block-diagram.mmd", "flowchart TD\n  VIN --> U1[TPS55288]\n  U1 --> L1[4.7 uH]\n  L1 --> U1\n  U1 --> VBUS\n");
	await json("concept/power-stage/components.json", [
		{ role: "buck-boost converter", quantity: 1, ipn: "ICS-00012", reason: "Integrated FETs, I2C-set output, 100 W capable.", analyses: ["buck-inductor-ripple"] },
		{ role: "power inductor", quantity: 1, ipn: "IND-00004", reason: "Saturation current above the peak found by the ripple calculation." },
	]);
	await text(project, "concept/usb-pd/proposal.md", "# USB-PD\n\nA standalone PD source controller advertises the four fixed contracts.\n");
	await json("concept/usb-pd/components.json", [{ role: "PD source controller", quantity: 1, ipn: "ICS-00013", reason: "Source-only, no firmware needed." }]);

	await writeJson(join(library.evidence, "E-0123456789abcdef.json"), { id: "E-0123456789abcdef", url: "https://distributor.example/tps55288", retrievedAt: AT, snapshot: "evidence/E-0123456789abcdef.html", sha256: "b".repeat(64), contentType: "text/html", httpStatus: 200, provider: "web-fetch" });
	await mkdir(join(library.datasheets, "ti"), { recursive: true });
	await writeFile(join(library.datasheets, "ti", "tps55288.pdf"), "%PDF-1.4 stand-in\n");
	const line = (ipn: string, mpn: string, quantity: number, unitPrice: number, isNewPart: boolean, status: StatusReport["overall"]) => ({
		ipn, quantity, value: mpn, description: mpn, manufacturer: "Texas Instruments", mpn, unitPrice, currency: "USD", stock: 1200, distributor: "Distributor", offerEvidence: "E-0123456789abcdef", priceSeenAt: AT, status, isNewPart,
	});
	const bom = {
		schema: 1, project: slug, quantityBuilt: 10,
		lines: [line("ICS-00012", "TPS55288RPMR", 1, 4.86, true, "datasheet-verified"), line("IND-00004", "XAL7070-472", 1, 3.12, true, "draft"), line("CAP-0805-22U0-K", "GRM21BR61E226", 3, 0.41, false, "prototype-proven")],
		totals: { unitCost: 9.21, currency: "USD", lineCount: 3, newParts: 2, reusedParts: 1 }, generatedAt: AT,
	};
	await json("concept/bom.json", bom);
	await json("concept/budgets.json", { schema: 1, cost: { targetUnit: 30, estimatedUnit: 14.71, otherUnit: 5.5, currency: "USD", quantity: 10 }, area: { availableMm2: 1296, requiredMm2: 812, basis: "Sum of courtyards times 1.6 for routing." }, thermal: { ambientC: 40, analyses: ["buck-inductor-ripple"] } });
	await json("gate/package.json", {
		schema: 1, project: slug, round: 1, summary: "One buck-boost stage and a PD source controller.",
		items: [
			{ id: "G-1", kind: "decision", feature: "power-stage", title: "Single buck-boost stage", proposal: "Use one four-switch converter for all contracts." },
			{ id: "A-01", kind: "assumption", title: "Still air at 40 °C", proposal: "Size the thermal budget for a bench." },
			{ id: "G-3", kind: "risk", title: "Inductor footprint is a draft", proposal: "Proceed; inspect the first board's solder joints." },
		],
		bom: { path: "concept/bom.json" }, estimatedUnitCost: { value: 14.71, currency: "USD", quantity: 10 }, createdAt: AT,
	});
	await json("gate/decision.json", { round: 1, action: "approve", note: "Go ahead. Keep the inductor under 7 mm tall.", decidedBy: "owner", decidedAt: AT });

	const analysis = "analysis/buck-inductor-ripple";
	const datasheet = { document: "datasheets/ti/tps55288.pdf", page: 24, locator: "Equation 8" };
	await json(`${analysis}/definition.json`, {
		schema: 1, id: "buck-inductor-ripple", kind: "calculation", title: "Inductor ripple and peak current", purpose: "Shows the 4.7 µH inductor keeps ripple below 40 % and stays out of saturation at 20 V, 5 A from an 8 V input.",
		entry: "calc.mjs", runtime: "node", inputs: { fsw: { value: 400000, unit: "Hz", source: datasheet }, inductance: { value: 4.7e-6, unit: "H", source: "concept/power-stage/components.json" } }, dependsOn: [], stageKey: "concept:power-stage",
	} satisfies AnalysisDefinition);
	await text(project, `${analysis}/calc.mjs`, "// ripple = Vin * D / (L * fsw)\n");
	await json(`${analysis}/runs/${RUN_ID}/result.json`, {
		schema: 1, analysisId: "buck-inductor-ripple", runId: RUN_ID, status: "ok", revision: { commit: null, dirty: false, inputsHash: "c".repeat(64) }, startedAt: AT, durationMs: 41, command: ["node", "calc.mjs"],
		outputs: [{ name: "ripple_pp", value: 2.553, unit: "A", description: "Peak-to-peak inductor ripple" }, { name: "i_peak", value: 14.28, unit: "A", description: "Peak inductor current" }, { name: "duty", value: 0.6, description: "Boost duty cycle" }],
		assertions: [{ id: "ripple", description: "Ripple below 40 % of average inductor current", pass: true, actual: 0.196, limit: "< 0.4" }, { id: "isat", description: "Peak current below inductor saturation", pass: true, actual: 14.28, limit: "< 17.5 A" }],
		series: [{ id: "il", title: "Inductor current over one switching period", x: { label: "time", unit: "µs" }, y: { label: "current", unit: "A" }, data: "il.csv", plot: "il.svg" }],
		sources: [datasheet], log: "log.txt",
	} satisfies AnalysisRun);
	await text(project, `${analysis}/runs/${RUN_ID}/il.csv`, "t,i\n0,11.7\n1.5,14.28\n2.5,11.7\n");
	await text(project, `${analysis}/runs/${RUN_ID}/il.svg`, CHART_SVG);

	const check = (checkId: string, title: string, status: string, summary: string, counts: object, issues: object[] = []) => ({ checkId, title, status, summary, issues, counts, startedAt: AT, durationMs: 900, tool: "kicad-cli 10.0.5" });
	await json("checks/schematic/02/kicad.erc.json", check("kicad.erc", "Electrical rules check", "pass", "0 errors, 2 warnings", { error: 0, warning: 2, info: 0, excluded: 1 }, [{ code: "lib_symbol_mismatch", severity: "warning", message: "Symbol differs from library" }]));
	await json("checks/routing/03/kicad.drc.json", check("kicad.drc", "Design rules check", "pass", "0 violations, 0 unconnected", { error: 0, warning: 0, info: 0, excluded: 0 }));
	await json("checks/routing/03/pcb.fab-rules.json", check("pcb.fab-rules", "Fab house rules", "pass", "All minimums meet the fab profile", { error: 0, warning: 0, info: 0, excluded: 0 }));
	await json("checks/pcb-setup/01/pcb.outline.json", check("pcb.outline", "Board outline", "pass", "Closed outline 36 x 36 mm, four M3 holes on 30.5 mm", { error: 0, warning: 0, info: 0, excluded: 0 }));

	const review = (iteration: number, critic: string, verdict: string, findings: object[]) => ({ schema: 1, stageKey: "schematic", iteration, critic, verdict, summary: "", findings, inputs: ["kicad/"], reviewer: { role: critic === "blind" ? "blind-critic" : "design-review-critic", conversationId: iteration * 10 }, createdAt: AT });
	await json("reviews/schematic/01/blind.json", review(1, "blind", "revise", [{ id: "B1", severity: "major", title: "No bulk capacitance at the input connector", detail: "Hot-plugging a 6S pack rings above the absolute maximum." }]));
	await json("reviews/schematic/01/design-review.json", review(1, "design-review", "accept", []));
	await json("reviews/schematic/01/responses.json", [{ critic: "blind", iteration: 1, findingId: "B1", action: "fixed", note: "Added a 100 µF electrolytic and a TVS at the input." }]);
	await json("reviews/schematic/02/blind.json", review(2, "blind", "accept", [{ id: "B1", severity: "minor", title: "Test point on VBUS would ease bring-up", detail: "" }]));
	await json("reviews/schematic/02/design-review.json", review(2, "design-review", "accept", []));

	const decision = (id: string, kind: string, stageKey: string, title: string, extra: object) => ({ id, key: id, kind, stageKey, title, decision: title, rationale: "", author: { role: kind === "human" ? "human" : "generator" }, createdAt: AT, ...extra });
	await appendJsonl(project.decisionLog, decision("D-0001", "decision", "concept:power-stage", "Use a four-switch buck-boost with integrated FETs", {
		decision: "One TPS55288 covers every contract from 8 to 25.2 V input.", rationale: "The input range straddles the 9 V and 15 V outputs, so a buck alone cannot do it; integrated FETs save board area that the 36 mm outline does not have.",
		alternatives: [{ option: "Buck followed by boost", rejectedBecause: "Two inductors do not fit the area budget." }, { option: "Controller with external FETs", rejectedBecause: "More area and a harder layout for no efficiency gain at 100 W." }],
		evidence: [{ path: `${analysis}/definition.json` }, datasheet],
	}));
	await appendJsonl(project.decisionLog, decision("D-0002", "assumption", "intake", "Still air at 40 °C", { rationale: "Bench use." }));
	await appendJsonl(project.decisionLog, decision("D-0003", "human", "gate", "Concept approved at the gate", { decision: "Approved, with the inductor limited to 7 mm height.", rationale: "The owner accepted the proposal as presented." }));

	const metrics = (stageKey: string, iterations: number, costUsd: number, wallMs: number, findings: object, checkFailures: object) => ({ stageKey, iterations, checkRuns: iterations * 4, checkFailures, findings, toolCalls: iterations * 37, toolErrors: iterations, usage: [], costUsd, wallMs, feedbackItems: stageKey === "routing" ? 1 : 0, outcome: "passed", startedAt: AT, endedAt: AT });
	await appendJsonl(project.metrics, metrics("intake", 1, 0.84, 240_000, {}, {}));
	await appendJsonl(project.metrics, metrics("concept:power-stage", 2, 3.1, 1_260_000, { blind: { major: 1 } }, { "sim.analyses": 1 }));
	await appendJsonl(project.metrics, metrics("schematic", 2, 6.42, 2_700_000, { blind: { major: 1, minor: 1 } }, { "kicad.erc": 3 }));
	await appendJsonl(project.metrics, metrics("routing", 4, 18.9, 9_480_000, { blind: { major: 2 }, "design-review": { minor: 3 } }, { "kicad.drc": 7 }));
	await json("feedback/F-0001.json", { id: "F-0001", target: { path: `kicad/${slug}.kicad_pcb`, anchor: { kind: "ref", ref: "J1" } }, text: "Move the connector flush with the board edge.", status: "addressed", createdAt: "2026-11-27T16:40:00Z", routedTo: "placement", resolution: { note: "Moved J1 1.2 mm outward.", at: AT } });

	await text(project, `kicad/${slug}.kicad_sch`, "(kicad_sch (version 20260306))\n");
	await text(project, `kicad/${slug}.kicad_pcb`, "(kicad_pcb (version 20260206))\n");
	await json("kicad/lib/lock.json", { schema: 1, libraryCommit: null, syncedAt: AT, parts: [], items: [] });
	await text(project, "pcb/plan.md", "# Board plan\n\nFour layers: signal, ground, power, signal. The input and output hot loops stay on the top layer over an unbroken ground plane.\n");
	await text(project, "pcb/placement.md", "# Placement\n\nConnector and mounting holes first.\n");
	await text(project, "report/assets/sch-1.svg", SCHEMATIC_SVG);
	await text(project, "report/assets/placement.svg", BOARD_SVG("Placement, top side", "none"));
	await text(project, "report/assets/board-top-copper.svg", BOARD_SVG("Top copper", "#c8a24a"));

	const release = "release/A";
	const files = [
		[`${release}/gerbers/${slug}-F_Cu.gtl`, "gerber", "F.Cu"], [`${release}/gerbers/${slug}-B_Cu.gbl`, "gerber", "B.Cu"], [`${release}/drill/${slug}-PTH.drl`, "drill"], [`${release}/assembly/${slug}-pos.csv`, "position"],
		[`${release}/bom/${slug}-bom.csv`, "bom"], [`${release}/drawings/${slug}-fab.pdf`, "fab-drawing"], [`${release}/3d/${slug}-top.png`, "render"], [`${release}/${slug}-A.zip`, "archive"],
	] as const;
	for (const [path] of files) await text(project, path, path.endsWith(".png") ? png(96, 96, [18, 64, 43]) : `stand-in for ${path}\n`);
	await json(`${release}/manifest.json`, {
		schema: 1, project: slug, revision: "A", createdAt: AT, kicadVersion: "10.0.5", commit: "4f2a9c1d7e3b5a6088aa00112233445566778899",
		inputs: [{ path: `kicad/${slug}.kicad_pcb`, sha256: "d".repeat(64) }, { path: `kicad/${slug}.kicad_sch`, sha256: "e".repeat(64) }],
		files: files.map(([path, role, layer]) => ({ path, role, ...(layer === undefined ? {} : { layer }), sha256: "f".repeat(64), bytes: 20480 })),
		warnings: ["STEP export skipped two bodies that only have VRML models."],
	});
	await json(`${release}/bom/bom.json`, bom);

	const signal = new AbortController().signal;
	return {
		project, library, runId: RUN_ID,
		deps: { analyses: fakeAnalyses(project), library: fakeLibrary(project) },
		toolContext: { project, library, stageKey: "report", caller: { role: "generator" }, signal, progress: () => undefined },
		checkContext: { project, library, stageKey: "report", signal },
	};
}
