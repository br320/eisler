/**
 * Hand-written records for the viewers that show Eisler's own data. They are TypeScript rather than JSON so the
 * compiler checks them against the contract types (`npm run typecheck -w @eisler/viewers`).
 */
import type { AnalysisRun, AnalysisSummary, CheckResult, DecisionEntry, Feedback, Review } from "@eisler/contracts";

const revisionA = { commit: "4f2a9c1d7e3b5a60c8d2e4f6a1b3c5d7e9f0a2b4", dirty: false, inputsHash: "9c1e7a44d2b85f30" };
const revisionB = { commit: "b81d03e6f2a4c7915d3e6f8a0b2c4d6e8f1a3b5c", dirty: true, inputsHash: "27fa0b6c93de1458" };

const rippleRun = (runId: string, startedAt: string, revision: typeof revisionA, ripple: number, peak: number): AnalysisRun => ({
	schema: 1,
	analysisId: "buck-inductor-ripple",
	runId,
	status: ripple <= 1.5 ? "ok" : "failed",
	revision,
	startedAt,
	durationMs: 412,
	command: ["node", "analysis/buck-inductor-ripple/calc.mjs", "--inputs", "analysis/buck-inductor-ripple/definition.json"],
	toolVersion: "node 26.13.1",
	outputs: [
		{ name: "ripple_current", value: ripple, unit: "A", description: "Peak-to-peak inductor ripple at maximum input voltage" },
		{ name: "peak_current", value: peak, unit: "A", description: "Inductor peak current at 5 A load" },
		{ name: "duty_cycle", value: 0.794, description: "At 25.2 V in, 20 V out" },
	],
	assertions: [
		{ id: "ripple-below-30-percent", description: "Ripple is at most 30 % of the 5 A load current", pass: ripple <= 1.5, actual: ripple, limit: "<= 1.5 A" },
		{ id: "peak-below-saturation", description: "Peak current stays below the inductor's saturation current with 20 % margin", pass: peak <= 6.8, actual: peak, limit: "<= 6.8 A" },
	],
	series: [
		{
			id: "ripple-vs-vin",
			title: "Ripple current against input voltage",
			x: { label: "Input voltage", unit: "V" },
			y: { label: "Ripple current", unit: "A" },
			data: "ripple-vs-vin.csv",
			plot: "ripple-vs-vin.svg",
		},
	],
	sources: [{ document: "library/evidence/XAL7070-103/datasheet.pdf", page: 2, locator: "Table 1", quote: "Isat 8.5 A (30 % drop)" }],
	log: "inputs ok\nL = 10 uH, fsw = 400 kHz\nripple computed over 8.0 .. 25.2 V in 44 steps\n",
});

export const analysisRuns: AnalysisRun[] = [
	rippleRun("20261126T091500Z-9c1e7a44", "2026-11-26T09:15:00Z", revisionA, 1.71, 5.86),
	rippleRun("20261127T143210Z-27fa0b6c", "2026-11-27T14:32:10Z", revisionB, 1.03, 5.52),
];

export const analysisSummary: AnalysisSummary = {
	definition: {
		schema: 1,
		id: "buck-inductor-ripple",
		kind: "calculation",
		title: "20 V buck inductor ripple and peak current",
		purpose:
			"Shows that the chosen 10 µH inductor keeps ripple under 30 % of the 5 A load across the whole input range and never approaches saturation. It fails if either limit is exceeded at any input voltage.",
		entry: "calc.mjs",
		runtime: "node",
		inputs: {
			v_in_max: { value: 25.2, unit: "V", source: "brief: 6S LiPo fully charged" },
			v_out: { value: 20, unit: "V", source: "spec R-004" },
			i_out: { value: 5, unit: "A", source: "spec R-004" },
			inductance: { value: 10e-6, unit: "H", source: { document: "library/evidence/XAL7070-103/datasheet.pdf", page: 1, locator: "Ordering table" } },
			f_sw: { value: 400000, unit: "Hz", source: { document: "library/evidence/TPS55289/datasheet.pdf", page: 18, locator: "§8.3.4", quote: "RFSW = 49.9 kΩ sets 400 kHz" } },
		},
		dependsOn: ["bom/bom.json"],
		supports: ["R-004", "A-012"],
		stageKey: "concept:usb-pd",
	},
	latest: analysisRuns[1],
	stale: true,
	runCount: 2,
};

export const checkResult: CheckResult = {
	checkId: "kicad.erc",
	stageKey: "schematic",
	iteration: 2,
	title: "Electrical rules check",
	status: "fail",
	summary: "2 errors and 2 warnings on 2 sheets; 1 issue is covered by a recorded exclusion.",
	issues: [
		{
			code: "pin_not_connected",
			severity: "error",
			message: "Pin 7 (RA5) of U3 is not connected.",
			at: { path: "design/pic_programmer.kicad_sch", anchor: { kind: "point", x: 187.96, y: 92.71, sheet: "pic_sockets", uuid: "3b1f0c52-8f7e-4a3d-9a51-1f0d6a7e2c11" } },
		},
		{
			code: "power_pin_not_driven",
			severity: "error",
			message: "Input power pin VPP of U5 is not driven by any output power pin.",
			at: { path: "design/pic_programmer.kicad_sch", anchor: { kind: "point", x: 96.52, y: 60.96, sheet: "/" } },
		},
		{ code: "lib_symbol_mismatch", severity: "warning", message: "Symbol 'LT1373' differs from the library copy.", at: { path: "design/pic_programmer.kicad_sch", anchor: { kind: "ref", ref: "U4" } } },
		{ code: "net_label_dangling", severity: "warning", message: "Label 'VPP_ON' is not connected to anything.", at: { path: "design/pic_programmer.kicad_sch", anchor: { kind: "net", net: "VPP_ON" } } },
		{ code: "pin_not_connected", severity: "error", message: "Pin 1 (NC) of J1 is not connected.", at: { path: "design/pic_programmer.kicad_sch", anchor: { kind: "ref", ref: "J1.1" } }, excluded: true },
		{ code: "erc_summary", severity: "info", message: "44 checks ran; 3 are ignored by the project settings." },
	],
	counts: { error: 2, warning: 2, info: 1, excluded: 1 },
	startedAt: "2026-11-27T14:40:02Z",
	durationMs: 1040,
	revision: revisionB,
	tool: "kicad-cli 10.0.5 sch erc",
	rawReport: ".eisler/kicad/erc.json",
};

export const review: Review = {
	schema: 1,
	stageKey: "schematic",
	iteration: 2,
	critic: "blind",
	verdict: "revise",
	summary: "The power path is sound, but the programming-voltage switch can back-feed the 5 V rail and two decoupling capacitors are missing.",
	findings: [
		{
			id: "B1",
			severity: "blocker",
			title: "VPP switch can back-feed VCC",
			detail: "With Q2 off and the target powered, current flows from VPP through R14 into VCC. Nothing blocks it.",
			recommendation: "Add a series Schottky diode at the collector of Q2 or use a high-side switch with reverse blocking.",
			at: [{ path: "design/pic_programmer.kicad_sch", anchor: { kind: "region", x: 118, y: 70, width: 34, height: 26, sheet: "/" } }],
			evidence: [{ document: "library/evidence/BC307/datasheet.pdf", page: 3, locator: "Fig. 4" }],
			relatesTo: ["R-007"],
		},
		{
			id: "B2",
			severity: "major",
			title: "No local decoupling at U2",
			detail: "The 74LS125 has no capacitor within reach of its supply pin; the nearest is C6 on the other sheet.",
			at: [{ path: "design/pic_programmer.kicad_sch", anchor: { kind: "ref", ref: "U2" } }],
		},
		{ id: "B3", severity: "minor", title: "LED resistor values differ without reason", detail: "R9, R14 and R8 drive identical LEDs with 2.2 kΩ, 470 Ω and 470 Ω.", relatesTo: ["style.consistency"] },
		{ id: "B4", severity: "note", title: "Mounting holes are not connected to ground", detail: "Acceptable for this board; stated so the choice is deliberate." },
	],
	inputs: ["design/pic_programmer.kicad_sch", "design/pic_sockets.kicad_sch", "spec/spec.md", "checks/kicad.erc.json"],
	reviewer: { role: "blind-critic", model: "faux/critic-1", conversationId: 14 },
	createdAt: "2026-11-27T14:52:40Z",
	revision: revisionB,
};

export const decisions: DecisionEntry[] = [
	{
		id: "D-0001",
		key: "concept.topology",
		kind: "decision",
		stageKey: "concept:usb-pd",
		title: "Four-switch buck-boost for the output stage",
		decision: "Use a single four-switch buck-boost converter for all output voltages.",
		rationale: "The input range (8 V to 25.2 V) straddles the 9 V, 15 V and 20 V outputs, so neither a buck nor a boost alone covers every case.",
		alternatives: [
			{ option: "Buck only", rejectedBecause: "cannot produce 20 V from an 8 V input" },
			{ option: "Two converters with a power mux", rejectedBecause: "does not fit the 30.5 mm board outline" },
		],
		evidence: [{ path: "analysis/buck-inductor-ripple/definition.json" }, { document: "library/evidence/TPS55289/datasheet.pdf", page: 1 }],
		author: { role: "generator", model: "faux/generator-1", conversationId: 3 },
		createdAt: "2026-11-26T08:58:00Z",
	},
	{
		id: "D-0002",
		key: "intake.cable",
		kind: "assumption",
		stageKey: "intake",
		title: "5 A requires an e-marked cable",
		decision: "The 20 V / 5 A contract is offered only when the cable reports 5 A capability.",
		rationale: "USB Power Delivery forbids more than 3 A on cables without an e-marker; the brief did not mention cables.",
		author: { role: "generator", model: "faux/generator-1", conversationId: 2 },
		createdAt: "2026-11-26T08:41:00Z",
	},
	{
		id: "D-0003",
		key: "schematic.erc.j1-nc",
		kind: "exclusion",
		stageKey: "schematic",
		title: "J1 pin 1 is intentionally unconnected",
		decision: "Exclude the ERC error for J1 pin 1.",
		rationale: "Pin 1 of the DB9 carries DCD, which this programmer does not use.",
		evidence: [{ path: "design/pic_programmer.kicad_sch", anchor: { kind: "ref", ref: "J1.1" } }],
		author: { role: "generator", model: "faux/generator-1", conversationId: 9 },
		createdAt: "2026-11-27T14:36:00Z",
	},
	{
		id: "D-0004",
		key: "concept.topology.v2",
		kind: "human",
		stageKey: "gate",
		title: "Owner prefers the smaller inductor",
		decision: "Keep the four-switch buck-boost, with the 7 mm inductor instead of the 10 mm part.",
		rationale: "Board height matters more than the last 2 % of efficiency.",
		supersedes: "D-0001",
		author: { role: "human", name: "Owner" },
		createdAt: "2026-11-27T10:05:00Z",
	},
];

export const feedback: Feedback[] = [
	{
		id: "F-0001",
		target: { path: "design/pic_programmer.kicad_sch", anchor: { kind: "point", x: 62.5, y: 48.2, sheet: "/" } },
		text: "Why a 7805 here? It will run hot from 12 V.",
		author: "Owner",
		status: "open",
		createdAt: "2026-11-27T15:01:00Z",
	},
];
