/**
 * Canned data for mock mode, the tests and the fixture server (`dev/serve-fixture.ts`). Only type imports and no
 * relative imports, so Node can load this file directly.
 */
import type {
	AvailableModel,
	AgentActivity,
	AnalysisRun,
	AnalysisSummary,
	ArtifactEntry,
	Budgets,
	CheckResult,
	DecisionEntry,
	Escalation,
	EvidenceRecord,
	Feedback,
	FindingResponse,
	GatePackage,
	HealthResponse,
	LibraryItemStatus,
	PartRecord,
	ProgressRecord,
	ProjectBom,
	ProjectSummary,
	ReleaseStatus,
	Review,
	RunEvent,
	RunState,
	StageMetrics,
	StageProgress,
	StageRequirement,
	StageState,
	StatusReport,
	TranscriptItem,
	UnsettledCheck,
	UpstreamChange,
} from "@eisler/contracts";

export const SLUG = "usb-pd-source";
const T0 = "2026-11-28T09:00:00.000Z";
const at = (minutes: number): string => new Date(Date.parse(T0) + minutes * 60_000).toISOString();
const HASH = "3f6c1d0a9b7e4f52a8c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2";

/** What the server says while nothing is configured. */
export const NO_MODEL = "No model is configured: sign in with your Claude subscription on the Models page of the web UI.";

/** Names as a model catalog lists them; the mock sign-in offers these. */
export const models: readonly AvailableModel[] = [
	{ provider: "anthropic", modelId: "mock-large-2", name: "Mock Large 2" },
	{ provider: "anthropic", modelId: "mock-large-1", name: "Mock Large 1" },
	{ provider: "anthropic", modelId: "mock-small-1", name: "Mock Small 1" },
];

export const health: HealthResponse = { ok: true, version: "0.1.0", kicad: { available: true, version: "10.0.5" }, ngspice: { available: true, version: "45" }, models: "faux" };

export const stages: StageRequirement[] = [
	{ stage: "intake", title: "Intake", artifacts: [{ pattern: "spec/spec.md", kind: "spec", description: "Derived specification" }], checks: ["harness.artifacts"], critics: ["blind"] },
	{ stage: "concept", title: "Concept", perFeature: true, artifacts: [{ pattern: "concept/{item}/proposal.md", kind: "proposal", description: "Proposal" }], checks: ["sim.current", "parts.bom"], critics: ["blind", "design-review"] },
	{ stage: "concept-integration", title: "Concept integration", artifacts: [{ pattern: "concept/bom.json", kind: "bom", description: "Bill of materials" }], checks: ["parts.bom", "harness.budgets"], critics: ["blind", "design-review"] },
	{ stage: "gate", title: "Your approval", artifacts: [{ pattern: "gate/package.json", kind: "gate-package", description: "Gate package" }], checks: [], critics: [] },
	{ stage: "library", title: "Library", artifacts: [{ pattern: "kicad/lib/lock.json", kind: "other", description: "Library snapshot lock of every BOM part" }], checks: ["library.lint", "verification.status", "library.coverage"], critics: ["blind"] },
	{ stage: "schematic", title: "Schematic", artifacts: [{ pattern: "kicad/{slug}.kicad_sch", kind: "schematic", description: "Schematic" }], checks: ["kicad.erc", "parts.status"], critics: ["blind", "design-review"] },
	{ stage: "pcb-setup", title: "Board setup", artifacts: [{ pattern: "kicad/{slug}.kicad_pcb", kind: "board", description: "Board with outline and stackup" }], checks: ["kicad.board-loads", "fab.rules"], critics: ["blind"] },
	{ stage: "placement", title: "Placement", artifacts: [{ pattern: "kicad/{slug}.kicad_pcb", kind: "board", description: "Placed board" }], checks: ["kicad.drc-placement", "kicad.parity"], critics: ["blind", "design-review"], upstream: ["schematic"] },
	{ stage: "routing", title: "Routing", artifacts: [{ pattern: "kicad/{slug}.kicad_pcb", kind: "board", description: "Routed board" }], checks: ["kicad.drc", "kicad.parity", "fab.rules"], critics: ["blind", "design-review"], upstream: ["placement"] },
	{ stage: "release", title: "Release", artifacts: [{ pattern: "release/*/manifest.json", kind: "release-manifest", description: "Manufacturing outputs" }], checks: ["release.complete"], critics: ["blind"] },
	{ stage: "report", title: "Report", artifacts: [{ pattern: "report/index.html", kind: "report", description: "Slideshow" }], checks: ["report.valid"], critics: ["blind"], blindRole: "report-critic" },
];

const passed = (key: string, stage: StageState["stage"], title: string, conversation: number, extra: Partial<StageState> = {}): StageState => ({
	key,
	stage,
	title,
	status: "passed",
	iteration: 1,
	checks: [],
	reviews: [
		{ critic: "blind", verdict: "accept", blocking: 0, total: 1 },
		{ critic: "design-review", verdict: "accept", blocking: 0, total: 2 },
	],
	conversations: [{ role: "generator", conversationId: conversation, active: false }],
	startedAt: at(conversation),
	endedAt: at(conversation + 6),
	...extra,
});

/**
 * Routing's failing check items (unconnected items and DRC errors) after each round: the series of the first USB-PD
 * run. Rounds 9 and 10 did not improve (67 → 67), so the harness called in the critics to diagnose the stall.
 */
export const routingHistory: readonly number[] = [201, 161, 129, 117, 99, 99, 76, 70, 67, 67];

export const routingProgress: StageProgress = { kind: "checkpoint", defects: 67, best: 67, bestIteration: 9, history: routingHistory, class: "frozen", flatRounds: 0, injections: 1, action: "critics" };

/** A run in the middle of routing: every earlier state is on screen, including an owner-accepted stage. */
export const runStages: StageState[] = [
	passed("intake", "intake", "Intake", 1, { checks: [{ checkId: "harness.artifacts", status: "pass" }], reviews: [{ critic: "blind", verdict: "accept", blocking: 0, total: 0 }] }),
	passed("concept:power-stage", "concept", "Concept: power stage", 3, { item: "power-stage", iteration: 2, checks: [{ checkId: "sim.current", status: "pass" }, { checkId: "parts.bom", status: "pass" }] }),
	passed("concept:pd-controller", "concept", "Concept: PD controller", 6, { item: "pd-controller", checks: [{ checkId: "sim.current", status: "pass" }, { checkId: "parts.bom", status: "pass" }] }),
	passed("concept-integration", "concept-integration", "Concept integration", 9, { checks: [{ checkId: "parts.bom", status: "pass" }, { checkId: "harness.budgets", status: "pass" }] }),
	{ key: "gate", stage: "gate", title: "Your approval", status: "passed", iteration: 1, checks: [], reviews: [], conversations: [], startedAt: at(40), endedAt: at(55) },
	passed("library", "library", "Library", 10, {
		iteration: 4,
		checks: [{ checkId: "library.lint", status: "pass" }, { checkId: "verification.status", status: "pass", summary: "every item is at least datasheet-verified or unsettled (1 item needs an in-person check)" }, { checkId: "library.coverage", status: "pass" }],
		reviews: [{ critic: "blind", verdict: "accept", blocking: 0, total: 1 }],
		progress: { kind: "checkpoint", defects: 0, best: 0, bestIteration: 4, history: [9, 4, 4, 0], class: "improving", flatRounds: 0, injections: 0, action: "pass" },
		startedAt: at(56),
		endedAt: at(96),
	}),
	passed("schematic", "schematic", "Schematic", 12, {
		iteration: 8,
		checks: [{ checkId: "kicad.erc", status: "pass", summary: "0 errors, 2 warnings" }, { checkId: "parts.status", status: "pass" }],
		progress: { kind: "checkpoint", defects: 0, best: 0, bestIteration: 8, history: [5, 3, 3, 3, 1, 0], class: "improving", flatRounds: 0, injections: 0, action: "pass" },
	}),
	{
		key: "pcb-setup",
		stage: "pcb-setup",
		title: "Board setup",
		status: "accepted",
		iteration: 3,
		checks: [{ checkId: "kicad.board-loads", status: "pass" }, { checkId: "fab.rules", status: "pass" }],
		reviews: [{ critic: "blind", verdict: "revise", blocking: 1, total: 2 }],
		conversations: [{ role: "generator", conversationId: 16, active: false }, { role: "blind-critic", conversationId: 17, active: false }],
		startedAt: at(120),
		endedAt: at(150),
	},
	passed("placement", "placement", "Placement", 19, { iteration: 2, checks: [{ checkId: "kicad.drc-placement", status: "pass" }, { checkId: "kicad.parity", status: "pass" }] }),
	{
		key: "routing",
		stage: "routing",
		title: "Routing",
		status: "reviewing",
		iteration: 10,
		progress: routingProgress,
		checks: [{ checkId: "kicad.drc", status: "fail", summary: "67 unconnected items, 1 clearance violation" }, { checkId: "kicad.parity", status: "pass" }, { checkId: "fab.rules", status: "pass" }],
		reviews: [{ critic: "blind", verdict: "revise", blocking: 2, total: 3 }, { critic: "design-review", verdict: "pending", blocking: 0, total: 0 }],
		conversations: [{ role: "generator", conversationId: 22, active: true }, { role: "blind-critic", conversationId: 24, active: false }, { role: "design-review-critic", conversationId: 25, active: true }],
		startedAt: at(210),
	},
];

/** The only kind of escalation a design problem no longer raises: the stage hit the cost cap the owner set. */
export const escalation: Escalation = {
	id: "ESC-0001",
	stageKey: "routing",
	reason: "budget",
	summary: "Routing reached the $40.00 per-stage cost limit (limits.stageCostUsd in eisler.config.json) in round 14. Its best round is 12 with 24 failing check items; the latest has 27.",
	open: [{ path: `kicad/${SLUG}.kicad_pcb`, anchor: { kind: "region", x: 118, y: 62, width: 14, height: 10, layer: "F.Cu" } }, { path: "checks/routing/14/kicad.drc.json" }],
	raisedAt: at(300),
};

/** An escalation as runs recorded before 2026-11-30 raised it: a round limit. Such runs must still read. */
export const oldEscalation: Escalation = {
	id: "ESC-0002",
	stageKey: "routing",
	reason: "iteration-limit",
	summary: "After five rounds the blind critic still reports that the VBUS output loop encloses 62 mm² where the layout plan allowed 40 mm². The generator moved C14 twice; the remaining gap is set by the connector position.",
	open: [{ path: "reviews/routing/5/blind.json" }],
	raisedAt: at(300),
};

export type MockScenario = "running" | "awaiting-gate" | "awaiting-human" | "idle" | "completed";

export function runState(project: string, scenario: MockScenario = "running"): RunState {
	const base = { project, costUsd: 18.42, startedAt: T0, updatedAt: at(240) };
	switch (scenario) {
		case "idle":
			return { project, status: "idle", stages: [], costUsd: 0, updatedAt: T0 };
		case "awaiting-gate":
			return { ...base, status: "awaiting-gate", costUsd: 6.1, currentStage: "gate", gate: { open: true, round: 1 }, stages: [...runStages.slice(0, 4), { ...runStages[4]!, status: "awaiting-human", endedAt: undefined }] };
		case "awaiting-human": {
			const progress: StageProgress = { kind: "checkpoint", defects: 27, best: 24, bestIteration: 12, history: [...routingHistory, 61, 24, 30, 27], class: "regressed", flatRounds: 2, injections: 1, action: "continue" };
			return { ...base, status: "awaiting-human", currentStage: "routing", gate: { open: false, round: 1 }, escalation, stages: runStages.map((stage) => (stage.key === "routing" ? { ...stage, status: "escalated", iteration: 14, progress } : stage)) };
		}
		case "completed": {
			const progress: StageProgress = { kind: "checkpoint", defects: 0, best: 0, bestIteration: 20, history: [...routingHistory, 61, 53, 42, 40, 40, 27, 24, 9, 2, 0], class: "improving", flatRounds: 0, injections: 0, action: "pass" };
			return { ...base, status: "completed", gate: { open: false, round: 1 }, stages: runStages.map((stage) => (stage.key === "routing" ? { ...stage, status: "passed", iteration: 20, progress, endedAt: at(260) } : stage)) };
		}
		default:
			return { ...base, status: "running", currentStage: "routing", gate: { open: false, round: 1 }, stages: runStages };
	}
}

export const projects: (ProjectSummary & { scenario: MockScenario })[] = [
	{ schema: 1, slug: SLUG, name: "USB-PD source, 100 W", createdAt: T0, status: "running", currentStage: "routing", updatedAt: at(240), scenario: "running" },
	{ schema: 1, slug: "bench-supply", name: "Bench supply front end", createdAt: at(-900), status: "awaiting-gate", currentStage: "gate", updatedAt: at(180), scenario: "awaiting-gate" },
	{ schema: 1, slug: "led-driver", name: "LED driver, 4 channels", createdAt: at(-3000), status: "awaiting-human", currentStage: "routing", updatedAt: at(120), scenario: "awaiting-human" },
];

export const feedback: Feedback[] = [
	{
		id: "F-0001",
		target: { path: `kicad/${SLUG}.kicad_pcb`, anchor: { kind: "point", x: 101.6, y: 78.7, layer: "F.Cu" } },
		text: "Keep this corner clear: the flight-controller stack has a standoff here.",
		author: "Owner",
		status: "addressed",
		createdAt: at(200),
		routedTo: "placement",
		deliveredTo: "placement",
		resolution: { note: "Moved C7 and R12 2 mm inwards and added a 4 mm keep-out around the standoff position.", at: at(206), decisionId: "D-0019" },
	},
	{
		id: "F-0002",
		target: { path: "concept/power-stage/proposal.md", anchor: { kind: "text", quote: "four-switch buck-boost", line: 12 } },
		text: "Is a four-switch stage needed if the input never drops below 8 V? Explain against a plain buck for the 5 V rail.",
		status: "delivered",
		createdAt: at(236),
		routedTo: "concept",
		deliveredTo: "routing",
	},
];

export const gatePackage: GatePackage = {
	schema: 1,
	project: SLUG,
	round: 1,
	summary:
		"A 100 W USB-PD source on a 30.5 mm drone stack: a four-switch buck-boost stage (TPS55288) under a TPS25750 PD controller, 8 V to 25.2 V in, 5/9/15 V at 3 A and 20 V at 5 A out. Estimated $14.82 per board at 10 against a $18 target; the board needs 742 mm² of the 930 mm² available.",
	items: [
		// `decisionIds` is not a contract field; real packages carry it, and the gate folds G-02 into G-01 by it.
		{ ...{ decisionIds: ["D-0007"] }, id: "G-01", kind: "decision", feature: "power-stage", title: "Four-switch buck-boost with TPS55288", proposal: "Use one TPS55288 buck-boost converter for all four output voltages.", rationale: "The 6S pack sags below 20 V under load, so 20 V out needs boost as well as buck.", evidence: [{ path: "concept/power-stage/proposal.md" }, { path: "library:datasheets/ti/tps55288.pdf", anchor: { kind: "page", page: 24 } }] },
		{ ...{ decisionIds: ["D-0001", "D-0007"] }, id: "G-02", kind: "assumption", feature: "power-stage", title: "Ambient up to 45 °C with prop wash", proposal: "Size the thermal budget for 45 °C ambient and 1 m/s airflow.", rationale: "The brief does not state an ambient; a drone bay in summer is the assumed worst case.", evidence: [{ path: "analysis/thermal-inductor" }] },
		{ id: "G-03", kind: "decision", feature: "pd-controller", title: "TPS25750D as PD controller", proposal: "Use TPS25750D with its internal power path disabled; the buck-boost output feeds VBUS through a single back-to-back FET.", rationale: "It configures the TPS55288 over I²C without firmware." },
		{ id: "G-04", kind: "question", feature: "pd-controller", title: "No data lines on the connector", proposal: "Leave D+/D− unconnected: power only, no USB 2.0 data.", rationale: "The brief asks for a source; a hub or passthrough was not mentioned." },
		{ id: "G-05", kind: "bom", title: "Inductor stock unknown", proposal: "Keep the XAL7070-472 although no stock figure could be read from the distributor page.", rationale: "It is the only 4.7 µH part under 7.5 mm that meets the 12 A saturation current.", evidence: [{ path: "concept/bom.json" }] },
		{ id: "G-06", kind: "budget", title: "Cost $14.82 against $18 target", proposal: "Accept the BOM at $14.82 per board (parts $10.62, fabrication and assembly $4.20) for 10 boards." },
	],
	bom: { path: "concept/bom.json" },
	estimatedUnitCost: { value: 14.82, currency: "USD", quantity: 10 },
	createdAt: at(40),
	feedback: [],
};

const bomLine = (ipn: string, quantity: number, value: string, description: string, manufacturer: string, mpn: string, unitPrice: number | undefined, stock: number | undefined, status: ReleaseStatus, isNewPart: boolean, evidence?: string): ProjectBom["lines"][number] => ({
	ipn,
	quantity,
	value,
	description,
	manufacturer,
	mpn,
	...(unitPrice === undefined ? {} : { unitPrice, currency: "USD", distributor: "DigiKey", offerEvidence: evidence, priceSeenAt: at(20) }),
	...(stock === undefined ? {} : { stock }),
	status,
	isNewPart,
});

export const bom: ProjectBom = {
	schema: 1,
	project: SLUG,
	quantityBuilt: 10,
	lines: [
		bomLine("ICS-00012", 1, "TPS55288", "36 V 16 A buck-boost converter, I²C", "Texas Instruments", "TPS55288RPMR", 3.92, 1840, "datasheet-verified", true, "E-4f2a9c1b7d3e6a50"),
		bomLine("ICS-00013", 1, "TPS25750D", "USB-C PD controller", "Texas Instruments", "TPS25750DRJKR", 2.71, 5210, "datasheet-verified", true, "E-9b1c33d27a8e4f10"),
		bomLine("IND-00004", 1, "4.7 µH", "Shielded power inductor 12 A", "Coilcraft", "XAL7070-472MEC", 2.18, undefined, "draft", true, "E-0d77aa21c5b94e63"),
		bomLine("CAP-1210-22U0-25V", 6, "22 µF", "MLCC X7R 25 V 1210", "Murata", "GRM32ER71E226KE15L", 0.21, 48200, "prototype-proven", false, "E-6a5d0b9e12f3c478"),
		bomLine("RES-0603-10K0-F", 4, "10k", "Thick film 1 % 0603", "Yageo", "RC0603FR-0710KL", 0.004, 1200000, "production", false, "E-1c2d3e4f5a6b7c8d"),
		bomLine("CON-00007", 1, "USB-C", "USB Type-C receptacle, 16 pin, 5 A", "GCT", "USB4105-GF-A", 0.74, 9100, "datasheet-verified", false, "E-77e1f02b3c4d5a69"),
	],
	totals: { unitCost: 10.62, currency: "USD", lineCount: 6, newParts: 3, reusedParts: 3 },
	generatedAt: at(38),
};

export const budgets: Budgets = {
	schema: 1,
	cost: { targetUnit: 18, estimatedUnit: 14.82, otherUnit: 4.2, currency: "USD", quantity: 10 },
	area: { availableMm2: 930, requiredMm2: 742, basis: "sum of courtyards × 1.6 routing factor" },
	thermal: { ambientC: 45, analyses: ["thermal-inductor"] },
	notes: "Area excludes the four M3 mounting holes and their keep-outs.",
};

const revision: AnalysisRun["revision"] = { commit: "4c1e9a7", inputsHash: HASH, dirty: false };

export const analysisRuns: AnalysisRun[] = [
	{
		schema: 1,
		analysisId: "buck-inductor-ripple",
		runId: "20261128T091500Z-3f6c1d0a",
		status: "ok",
		revision,
		startedAt: at(15),
		durationMs: 410,
		command: ["node", "calc.mjs"],
		toolVersion: "node 26.13.1",
		outputs: [{ name: "ripple_pp", value: 2.31, unit: "A", description: "Peak-to-peak inductor ripple at 25.2 V in, 5 V out" }, { name: "i_peak", value: 6.16, unit: "A" }],
		assertions: [{ id: "ripple-below-40pct", description: "Ripple below 40 % of 6 A full load", pass: true, actual: 2.31, limit: "≤ 2.4 A" }],
		series: [],
		sources: [{ document: "datasheets/ti/tps55288.pdf", page: 24, locator: "Equation 12" }],
		log: "log.txt",
	},
];

export const analyses: AnalysisSummary[] = [
	{
		definition: { schema: 1, id: "buck-inductor-ripple", kind: "calculation", title: "Inductor ripple current", purpose: "Shows the 4.7 µH inductor keeps ripple under 40 % at the worst-case input.", entry: "calc.mjs", runtime: "node", inputs: { vin_max: { value: 25.2, unit: "V", source: "brief: 6S LiPo" }, l: { value: 4.7e-6, unit: "H" } }, dependsOn: ["concept/power-stage/components.json"], stageKey: "concept:power-stage" },
		latest: analysisRuns[0],
		stale: false,
		runCount: 2,
	},
	{
		definition: { schema: 1, id: "thermal-inductor", kind: "thermal", title: "Inductor temperature rise", purpose: "Estimates the inductor's temperature at 20 V 5 A in 45 °C ambient.", entry: "thermal.json", runtime: "builtin-thermal", inputs: {}, dependsOn: [], stageKey: "concept:power-stage" },
		latest: { ...analysisRuns[0]!, analysisId: "thermal-inductor", runId: "20261128T092000Z-3f6c1d0a", outputs: [{ name: "t_inductor", value: 96, unit: "°C" }], assertions: [{ id: "below-125", description: "Below the 125 °C rating", pass: true, actual: 96, limit: "≤ 125 °C" }], sources: [] },
		stale: true,
		runCount: 1,
	},
	{ definition: { schema: 1, id: "vbus-droop", kind: "spice", title: "", purpose: "", entry: "", runtime: "ngspice", inputs: {}, dependsOn: [] }, loadError: "definition.json is not valid JSON (line 14: unexpected end of input)", stale: true, runCount: 0 },
];

const BOARD = `kicad/${SLUG}.kicad_pcb`;

/** Routing's DRC in a stalled round: the same items fail as in the round before. */
const routingDrc = (iteration: number, minutes: number): CheckResult => ({
	checkId: "kicad.drc",
	stageKey: "routing",
	iteration,
	title: "Design rule check",
	status: "fail",
	summary: "67 unconnected items, 1 clearance violation",
	issues: [
		{ code: "clearance", severity: "error", message: "Clearance 0.12 mm between track on VBUS and pad 3 of U2 (minimum 0.15 mm)", at: { path: BOARD, anchor: { kind: "point", x: 112.4, y: 66.1, layer: "F.Cu" } } },
		{ code: "unconnected_items", severity: "error", message: "66 more unconnected items: R9 pads 1–2 (nets FB, VOUT_SENSE) and 64 on the GND pour island under U1", at: { path: BOARD, anchor: { kind: "ref", ref: "R9" } } },
		{ code: "track_dangling", severity: "warning", message: "Track has an unconnected end", at: { path: BOARD, anchor: { kind: "point", x: 96.2, y: 71.5, layer: "B.Cu" } } },
	],
	counts: { error: 67, warning: 1, info: 0, excluded: 0 },
	startedAt: at(minutes),
	durationMs: 3400,
	tool: "kicad-cli 10.0.5 pcb drc",
});

export const checks: { stageKey: string; iteration: number; result: CheckResult }[] = [
	{ stageKey: "routing", iteration: 9, result: routingDrc(9, 222) },
	{ stageKey: "routing", iteration: 10, result: routingDrc(10, 232) },
	{
		stageKey: "routing",
		iteration: 10,
		result: { checkId: "kicad.parity", stageKey: "routing", iteration: 10, title: "Schematic parity", status: "pass", summary: "Board matches the schematic", issues: [], counts: { error: 0, warning: 0, info: 0, excluded: 0 }, startedAt: at(233), durationMs: 2100, tool: "kicad-cli 10.0.5 pcb drc --schematic-parity" },
	},
	{
		stageKey: "library",
		iteration: 4,
		result: {
			checkId: "verification.status",
			stageKey: "library",
			iteration: 4,
			title: "Library release status",
			status: "pass",
			summary: "every item is at least datasheet-verified or unsettled (1 item needs an in-person check)",
			issues: [{ code: "unsettled", severity: "warning", message: "footprint L_Coilcraft_XAL7070 is draft: its datasheet assigns no pin 1; check it in person on the first article", at: { path: "library:footprints/eisler.pretty/L_Coilcraft_XAL7070.kicad_mod" } }],
			counts: { error: 0, warning: 1, info: 0, excluded: 0 },
			startedAt: at(92),
			durationMs: 800,
			tool: "eisler verification",
		},
	},
	{
		stageKey: "schematic",
		iteration: 8,
		result: {
			checkId: "kicad.erc",
			stageKey: "schematic",
			iteration: 8,
			title: "Electrical rule check",
			status: "pass",
			summary: "0 errors, 1 warning",
			issues: [{ code: "pin_not_driven", severity: "warning", message: "Input pin EN of U1 is not driven by an output", at: { path: `kicad/${SLUG}.kicad_sch`, anchor: { kind: "point", x: 120.65, y: 85.09, sheet: "/" } } }],
			counts: { error: 0, warning: 1, info: 0, excluded: 0 },
			startedAt: at(110),
			durationMs: 1900,
			tool: "kicad-cli 10.0.5 sch erc",
		},
	},
];

const reviewer = (role: Review["reviewer"]["role"], conversationId: number): Review["reviewer"] => ({ role, model: "faux/critic", conversationId });

export const reviews: Review[] = [
	{
		schema: 1,
		stageKey: "routing",
		iteration: 10,
		critic: "blind",
		verdict: "revise",
		summary: "Why routing is stuck at 67 items: R9 sits outside the board outline, so its nets cannot be routed, and the VBUS output loop blocks the channel past C14.",
		findings: [
			{ id: "B1", severity: "major", title: "VBUS output loop encloses 62 mm²", detail: "C14 sits 9 mm from the switch node, so the hot loop is half again as large as the 40 mm² in the layout plan.", recommendation: "Move C14 beside Q3 and return through the inner ground plane.", at: [{ path: BOARD, anchor: { kind: "region", x: 118, y: 62, width: 14, height: 10, layer: "F.Cu" } }] },
			{ id: "B2", severity: "blocker", title: "R9 is placed 9 mm outside the board outline", detail: "Its two pads can never be reached, which leaves FB and VOUT_SENSE unconnected in every round since placement.", recommendation: "Place R9 beside U1 pin 4, where the layout plan puts the feedback divider.", at: [{ path: BOARD, anchor: { kind: "ref", ref: "R9" } }] },
			{ id: "B3", severity: "note", title: "Silkscreen polarity mark on D2 is under the part", detail: "It will not be visible after assembly." },
		],
		inputs: [BOARD, "concept/layout-plan.md", "checks/routing/10/kicad.drc.json"],
		reviewer: reviewer("blind-critic", 24),
		createdAt: at(236),
	},
	{
		schema: 1,
		stageKey: "placement",
		iteration: 1,
		critic: "blind",
		verdict: "revise",
		summary: "The input capacitors are too far from the switches for the planned loop area.",
		findings: [{ id: "B1", severity: "blocker", title: "C14 is 9 mm from Q3", detail: "The output hot loop cannot be closed under the 40 mm² of the layout plan with C14 there.", recommendation: "Move C14 beside Q3.", at: [{ path: BOARD, anchor: { kind: "ref", ref: "C14" } }] }],
		inputs: [BOARD],
		reviewer: reviewer("blind-critic", 20),
		createdAt: at(176),
	},
	{
		schema: 1,
		stageKey: "placement",
		iteration: 1,
		critic: "design-review",
		verdict: "accept",
		summary: "The placement follows the recorded plan; no objections to the decisions taken.",
		findings: [{ id: "R1", severity: "minor", title: "I²C pull-ups far from the controller", detail: "They work where they are; closer would shorten the stubs." }],
		inputs: ["reviews/placement/1/package.md"],
		reviewer: reviewer("design-review-critic", 21),
		createdAt: at(178),
	},
];

export const responses: { stageKey: string; iteration: number; responses: FindingResponse[] }[] = [
	{ stageKey: "placement", iteration: 2, responses: [{ critic: "blind", iteration: 1, findingId: "B1", action: "fixed", note: "C14 now sits beside Q3; the planned loop measures 31 mm²." }] },
];

const generator = { role: "generator", model: "faux/generator", conversationId: 22 } as const;

export const decisions: DecisionEntry[] = [
	{ id: "D-0001", key: "assume-ambient", kind: "assumption", stageKey: "intake", title: "Ambient temperature", decision: "Design for 45 °C ambient with 1 m/s airflow.", rationale: "The brief gives no ambient; a drone bay in summer is the worst case considered.", author: { ...generator, conversationId: 1 }, createdAt: at(4) },
	{ id: "D-0007", key: "topology", kind: "decision", stageKey: "concept:power-stage", title: "Four-switch buck-boost", decision: "One TPS55288 stage produces every output voltage.", rationale: "20 V out with a sagging 6S pack needs boost; a second converter would not fit the area budget.", alternatives: [{ option: "Buck only", rejectedBecause: "cannot hold 20 V below about 21.5 V input" }], evidence: [{ path: "analysis/buck-inductor-ripple" }], author: { ...generator, conversationId: 3 }, createdAt: at(22) },
	{ id: "D-0015", key: "gate-1", kind: "human", stageKey: "gate", title: "Gate round 1 approved", decision: "The owner approved the concept as proposed.", rationale: "Recorded from the gate decision.", author: { role: "human", name: "Owner" }, createdAt: at(55) },
	{ id: "D-0019", key: "standoff-keepout", kind: "decision", stageKey: "placement", title: "Keep-out for the stack standoff", decision: "A 4 mm keep-out at (101.6, 78.7).", rationale: "Owner feedback F-0001.", evidence: [{ path: `kicad/${SLUG}.kicad_pcb`, anchor: { kind: "point", x: 101.6, y: 78.7 } }], author: generator, createdAt: at(206) },
	{ id: "D-0021", key: "vin-pour", kind: "decision", stageKey: "routing", title: "VIN as a pour on two layers", decision: "VIN is a 4 mm pour on F.Cu and In1.Cu.", rationale: "5 A on a 0.3 mm track of 1 oz copper would rise about 60 °C.", author: generator, createdAt: at(230) },
];

const metric = (stageKey: string, iterations: number, costUsd: number, wallMinutes: number, outcome: StageMetrics["outcome"], extra: Partial<StageMetrics> = {}): StageMetrics => ({
	stageKey,
	iterations,
	checkRuns: iterations * 2,
	checkFailures: {},
	findings: { blind: { minor: 1 } },
	toolCalls: 20 * iterations,
	toolErrors: 0,
	usage: [
		{ role: "generator", model: "faux/generator", inputTokens: 120_000 * iterations, outputTokens: 9_000 * iterations, cacheReadTokens: 96_000 * iterations, cacheWriteTokens: 14_000 * iterations, costUsd: costUsd * 0.8 },
		{ role: "blind-critic", model: "faux/critic", inputTokens: 30_000 * iterations, outputTokens: 2_500 * iterations, cacheReadTokens: 12_000 * iterations, cacheWriteTokens: 9_000 * iterations, costUsd: costUsd * 0.2 },
	],
	costUsd,
	wallMs: wallMinutes * 60_000,
	feedbackItems: 0,
	outcome,
	startedAt: T0,
	...extra,
});

export const metrics: StageMetrics[] = [
	metric("intake", 1, 0.42, 3, "passed"),
	metric("concept:power-stage", 2, 2.9, 14, "passed", { checkFailures: { "parts.bom": 1 }, findings: { blind: { major: 1, minor: 2 }, "design-review": { minor: 1 } } }),
	metric("concept:pd-controller", 1, 1.6, 8, "passed"),
	metric("concept-integration", 1, 1.18, 6, "passed"),
	metric("library", 4, 3.1, 31, "passed", { checkFailures: { "verification.status": 3 }, findings: { blind: { minor: 1 } }, progress: [9, 4, 4, 0], stallActions: 0, compactions: 0 }),
	metric("schematic", 2, 2.2, 11, "stopped", { toolErrors: 3 }),
	metric("schematic", 6, 4.4, 24, "passed", { checkFailures: { "kicad.erc": 4 }, findings: { blind: { blocker: 1, major: 2, minor: 3 }, "design-review": { major: 1, note: 2 } }, toolErrors: 4, progress: [5, 3, 3, 3, 1, 0], stallActions: 1, compactions: 1 }),
	metric("pcb-setup", 3, 1.9, 12, "accepted", { findings: { blind: { major: 1, minor: 1 } } }),
	metric("placement", 2, 3.82, 19, "passed", { findings: { blind: { minor: 2 }, "design-review": { minor: 1 } }, feedbackItems: 1, progress: [1, 0], stallActions: 0, compactions: 0 }),
];

export const transcript: TranscriptItem[] = Array.from({ length: 130 }, (_, index): TranscriptItem => {
	const entryId = index + 1;
	if (entryId === 1) return { entryId, role: "system", text: "You route the board for the USB-PD source. Route the most critical nets first: power, then the switch node, then signals.", at: at(210) };
	if (entryId % 3 === 2) return { entryId, role: "assistant", text: `Routing step ${Math.ceil(entryId / 3)}: placing the VBUS pour and checking clearance to the switch node before moving on.`, at: at(210 + index / 6) };
	if (entryId % 3 === 0) return { entryId, role: "tool", text: `pcb_route_track net=VBUS layer=F.Cu width=1.2\n→ ok, 14.2 mm added, 0 clearance violations`, tool: { name: "pcb_route_track", isError: entryId === 60 }, at: at(210 + index / 6) };
	return { entryId, role: "user", text: "Continue. The deterministic checks run when you yield.", at: at(210 + index / 6) };
});

const itemStatus = (kind: LibraryItemStatus["kind"], name: string, status: ReleaseStatus, evidence: string[]): LibraryItemStatus => ({ kind, name, status, contentHash: HASH, evidence, updatedAt: at(30) });

export const parts: (PartRecord & { status: ReleaseStatus; usageCount: number })[] = [
	{
		schema: 1,
		ipn: "ICS-00012",
		class: "ICS",
		generic: false,
		description: "36 V 16 A four-switch buck-boost converter with I²C",
		value: "TPS55288",
		parameters: { vinMax: 36, switchCurrent: 16, package: "VQFN-HR-26" },
		symbol: "TPS55288",
		footprint: "VQFN-HR-26_4x3.5mm",
		model3d: "VQFN-HR-26_4x3.5mm",
		sources: [{ manufacturer: "Texas Instruments", mpn: "TPS55288RPMR", preferred: true, datasheet: { document: "datasheets/ti/tps55288.pdf", page: 1 }, offers: [{ distributor: "DigiKey", sku: "296-TPS55288RPMRCT-ND", unitPrice: 3.92, currency: "USD", quantity: 10, stock: 1840, evidence: "E-4f2a9c1b7d3e6a50", quote: "10 $3.92000 1,840 In Stock", seenAt: at(20) }] }],
		creationNote: "No existing buck-boost controller in the library covers 20 V at 5 A.",
		createdAt: at(18),
		createdBy: { role: "generator", model: "faux/generator", conversationId: 3 },
		lifecycle: "active",
		status: "datasheet-verified",
		usageCount: 1,
	},
	{
		schema: 1,
		ipn: "RES-0603-10K0-F",
		class: "RES",
		generic: true,
		description: "Resistor 10 kΩ 1 % 0603",
		value: "10k",
		parameters: { resistance: 10000, tolerance: 0.01, power: 0.1 },
		symbol: "R",
		footprint: "R_0603_1608Metric",
		model3d: "R_0603_1608Metric",
		sources: [{ manufacturer: "Yageo", mpn: "RC0603FR-0710KL", offers: [] }],
		createdAt: at(-9000),
		createdBy: { role: "generator" },
		lifecycle: "active",
		status: "production",
		usageCount: 4,
	},
	{
		schema: 1,
		ipn: "IND-00004",
		class: "IND",
		generic: false,
		description: "Shielded power inductor 4.7 µH 12 A",
		value: "4.7 µH",
		parameters: { inductance: 4.7e-6, saturationCurrent: 12 },
		symbol: "L",
		footprint: "L_Coilcraft_XAL7070",
		sources: [{ manufacturer: "Coilcraft", mpn: "XAL7070-472MEC", offers: [{ distributor: "DigiKey", unitPrice: 2.18, currency: "USD", quantity: 10, evidence: "E-0d77aa21c5b94e63", quote: "10 $2.18000", seenAt: at(20) }] }],
		createdAt: at(19),
		createdBy: { role: "generator", conversationId: 3 },
		lifecycle: "active",
		status: "draft",
		usageCount: 1,
	},
];

const INDUCTOR_DATASHEET = "datasheets/coilcraft/xal7070.pdf";
const INDUCTOR_RECORD = "V-footprint-L_Coilcraft_XAL7070-0001";

/** What the verifier of the inductor footprint could not settle from any stored document. */
export const inductorPin1: UnsettledCheck = { id: "footprint.pin1", reason: "The datasheet assigns no pin 1 and shows no polarity mark (pages 1–3 searched)", recordId: INDUCTOR_RECORD };

export const partItems: Record<string, LibraryItemStatus[]> = {
	"ICS-00012": [itemStatus("symbol", "TPS55288", "datasheet-verified", ["V-symbol-TPS55288-0001"]), itemStatus("footprint", "VQFN-HR-26_4x3.5mm", "datasheet-verified", ["V-footprint-VQFN-HR-26_4x3.5mm-0001"]), itemStatus("model3d", "VQFN-HR-26_4x3.5mm", "datasheet-verified", ["V-model3d-VQFN-HR-26_4x3.5mm-0001"])],
	"RES-0603-10K0-F": [itemStatus("symbol", "R", "production", ["V-symbol-R-0001", "A-symbol-R-0001"]), itemStatus("footprint", "R_0603_1608Metric", "production", ["V-footprint-R_0603_1608Metric-0001"]), itemStatus("model3d", "R_0603_1608Metric", "production", [])],
	"IND-00004": [itemStatus("symbol", "L", "prototype-proven", ["V-symbol-L-0001"]), { ...itemStatus("footprint", "L_Coilcraft_XAL7070", "draft", [INDUCTOR_RECORD]), unsettled: [inductorPin1] }],
};

export const itemEvidence: EvidenceRecord[] = [
	{
		schema: 1,
		id: "V-symbol-TPS55288-0001",
		type: "verification",
		item: { kind: "symbol", name: "TPS55288" },
		contentHash: HASH,
		datasheet: { document: "datasheets/ti/tps55288.pdf", page: 4, locator: "Table 5-1" },
		checks: [
			{ id: "symbol.pin-map", description: "Every pin number has the datasheet's name", expected: "26 pins, names per Table 5-1", observed: "26 pins, all names match", source: { document: "datasheets/ti/tps55288.pdf", page: 4, locator: "Table 5-1" }, pass: true },
			{ id: "symbol.pin-types", description: "Electrical types match the pin functions", expected: "SW1/SW2 power output, FB input", observed: "as expected", source: { document: "datasheets/ti/tps55288.pdf", page: 5 }, pass: true },
		],
		verdict: "pass",
		verifier: { role: "library-verifier", model: "faux/verifier", conversationId: 5 },
		author: { role: "generator", conversationId: 3 },
		createdAt: at(26),
	},
	{
		schema: 1,
		id: INDUCTOR_RECORD,
		type: "verification",
		item: { kind: "footprint", name: "L_Coilcraft_XAL7070" },
		contentHash: HASH,
		datasheet: { document: INDUCTOR_DATASHEET, page: 2, locator: "Recommended land pattern" },
		checks: [
			{ id: "footprint.land-pattern", description: "Pads match the recommended land pattern", expected: "2 pads 2.0 × 6.6 mm at 5.6 mm pitch", observed: "2 pads 2.0 × 6.6 mm at 5.6 mm pitch", source: { document: INDUCTOR_DATASHEET, page: 2, locator: "Recommended land pattern" }, pass: true },
			{ id: "footprint.pin1", description: "Pin 1 is where the datasheet puts it", expected: "pin 1 as the manufacturer marks it", observed: inductorPin1.reason, source: { document: INDUCTOR_DATASHEET, page: 1 }, pass: false, undeterminable: true },
		],
		verdict: "unsettled",
		verifier: { role: "library-verifier", model: "faux/verifier", conversationId: 11 },
		author: { role: "generator", conversationId: 10 },
		createdAt: at(80),
	},
];

export const statusReport: StatusReport = {
	project: SLUG,
	generatedAt: at(238),
	overall: "draft",
	parts: [
		{ ipn: "IND-00004", refs: ["L1"], value: "4.7 µH", symbol: partItems["IND-00004"]![0]!, footprint: partItems["IND-00004"]![1]!, lowest: "draft", outOfDate: false },
		{ ipn: "ICS-00012", refs: ["U1"], value: "TPS55288", symbol: partItems["ICS-00012"]![0]!, footprint: partItems["ICS-00012"]![1]!, model3d: partItems["ICS-00012"]![2]!, lowest: "datasheet-verified", outOfDate: false },
	],
	otherItems: [],
	counts: { draft: 1, "datasheet-verified": 3, "prototype-proven": 1, production: 0 },
	unsettled: [{ kind: "footprint", name: "L_Coilcraft_XAL7070", contentHash: HASH, checks: [inductorPin1] }],
};

const entry = (path: string, kind: ArtifactEntry["kind"], title: string, stage: string, sources?: string[]): ArtifactEntry => ({ path, kind, title, stage, updatedAt: at(200), bytes: 18_400, sha256: HASH, ...(sources ? { sources } : {}) });

export const artifacts: ArtifactEntry[] = [
	entry("brief.md", "brief", "Brief", "intake"),
	entry("spec/spec.md", "spec", "Derived specification", "intake", ["brief.md"]),
	entry("concept/power-stage/proposal.md", "proposal", "Power stage proposal", "concept:power-stage", ["spec/spec.md", "library:datasheets/ti/tps55288.pdf"]),
	entry("concept/power-stage/block-diagram.mmd", "block-diagram", "Power stage block diagram", "concept:power-stage"),
	entry("concept/bom.json", "bom", "Bill of materials", "concept-integration"),
	entry("concept/budgets.json", "budget", "Budgets", "concept-integration"),
	entry("gate/package.json", "gate-package", "Gate package", "gate"),
	entry(`kicad/${SLUG}.kicad_sch`, "schematic", "Schematic", "schematic"),
	entry(`kicad/${SLUG}.kicad_pcb`, "board", "Board", "routing", [`kicad/${SLUG}.kicad_sch`]),
	entry("analysis/buck-inductor-ripple", "analysis", "Inductor ripple current", "concept:power-stage", ["analysis/buck-inductor-ripple/calc.mjs"]),
	entry("release/A/gerbers", "gerber-set", "Gerbers, revision A", "release"),
	entry("release/A/3d/usb-pd-source.step", "step", "Board 3D model", "release"),
	entry("release/A/drawings/schematic.pdf", "drawing", "Schematic PDF", "release"),
	entry("decisions/log.jsonl", "decision-log", "Decision log", "routing"),
	entry("library:datasheets/ti/tps55288.pdf", "datasheet", "TPS55288 datasheet", "concept:power-stage"),
];

const say = (conversationId: number, role: AgentActivity["role"], text: string): RunEvent => ({ type: "activity", activity: { conversationId, role, stageKey: "routing", kind: "text", text } });
const tool = (conversationId: number, role: AgentActivity["role"], kind: "tool-start" | "tool-end", name: string, summary: string, isError = false): RunEvent => ({ type: "activity", activity: { conversationId, role, stageKey: "routing", kind, tool: { name, summary, isError } } });

const routing = (): StageState => runStages.find((stage) => stage.key === "routing")!;
const progressOf = ({ kind, defects, best, bestIteration, history, class: roundClass, flatRounds, injections, action }: ProgressRecord): StageProgress => ({ kind, defects, best, bestIteration, history, class: roundClass, flatRounds, injections, action });
const pendingReviews: StageState["reviews"] = [
	{ critic: "blind", verdict: "pending", blocking: 0, total: 0 },
	{ critic: "design-review", verdict: "pending", blocking: 0, total: 0 },
];

/** Round 11 of routing, after the critics' diagnosis: 67 → 61 failing items, so the stall is over. */
export const round11: ProgressRecord = {
	stageKey: "routing",
	iteration: 11,
	kind: "checkpoint",
	defects: 61,
	best: 61,
	bestIteration: 11,
	history: [...routingHistory, 61],
	class: "improving",
	flatRounds: 0,
	injections: 0,
	action: "continue",
	closed: 9,
	opened: 3,
	changed: true,
	recurring: [],
	at: at(246),
};

/**
 * What the event stream plays in mock mode: the critics' diagnosis of routing's stall, the generator's next round
 * and its progress record, ending as round 12 starts.
 */
export const script: RunEvent[] = [
	say(25, "design-review-critic", "Reading the review package: layer plan, critical loops, the decisions taken since placement."),
	tool(25, "design-review-critic", "tool-start", "pcb_measure_loop", "net=VBUS"),
	tool(25, "design-review-critic", "tool-end", "pcb_measure_loop", "62.1 mm² enclosed"),
	say(25, "design-review-critic", "The recorded plan allows 40 mm² for the output loop. The generator's package does not explain the difference."),
	{ type: "stage", stage: { ...routing(), reviews: [{ critic: "blind", verdict: "revise", blocking: 2, total: 3 }, { critic: "design-review", verdict: "revise", blocking: 1, total: 2 }] } },
	{ type: "stage", stage: { ...routing(), status: "generating", iteration: 11, checks: routing().checks.map((check) => ({ ...check, status: "pending" as const })), reviews: pendingReviews } },
	say(22, "generator", "The critics found R9 outside the outline and the VBUS loop blocking the channel past C14. Moving R9 first, then C14 beside Q3."),
	tool(22, "generator", "tool-start", "pcb_move_footprint", "R9 → (104.2, 70.5)"),
	tool(22, "generator", "tool-end", "pcb_move_footprint", "moved, 2 nets to route"),
	tool(22, "generator", "tool-start", "pcb_route_track", "net=VBUS layer=F.Cu width=1.2"),
	tool(22, "generator", "tool-end", "pcb_route_track", "clearance violation near U2 pad 3", true),
	tool(22, "generator", "tool-start", "pcb_route_track", "net=VBUS layer=F.Cu width=1.0"),
	tool(22, "generator", "tool-end", "pcb_route_track", "8.4 mm added, 0 violations"),
	{ type: "artifacts", changed: [{ path: `kicad/${SLUG}.kicad_pcb` }] },
	{ type: "feedback", feedback: { ...feedback[1]!, status: "addressed", resolution: { note: "Added the comparison to the proposal: a buck alone cannot hold 20 V below 21.5 V input.", at: at(244) } } },
	{ type: "stage", stage: { ...routing(), status: "checking", iteration: 11, reviews: pendingReviews } },
	{ type: "progress", record: round11 },
	{
		type: "stage",
		stage: {
			...routing(),
			status: "generating",
			iteration: 12,
			progress: progressOf(round11),
			checks: [{ checkId: "kicad.drc", status: "fail", summary: "61 unconnected items" }, { checkId: "kicad.parity", status: "pass" }, { checkId: "fab.rules", status: "pass" }],
			reviews: [],
		},
	},
];

/** Routing asks placement for a change it cannot make itself: the request, and the stages it moves. */
export const reopenPlacement: UpstreamChange = {
	from: "routing",
	to: "placement",
	items: [
		{ what: "Move U3 2 mm towards the board edge", why: "Its pins 9–16 face J1's locked pads with no room for a track between them" },
		{ what: "Rotate C21 by 90°", why: "It closes the only channel from U3 to the inner layers" },
	],
	evidence: ["checks/routing/12/kicad.drc.json"],
	decisionId: "D-0024",
	requestedAt: at(262),
};

/** Round 12 of routing: no gain, and the generator asked for placement to change. */
const round12: ProgressRecord = { ...round11, iteration: 12, history: [...round11.history, 61], class: "frozen", flatRounds: 1, injections: 1, action: "upstream", closed: 0, opened: 0, at: at(262) };

/** Played after `script` by the tests: routing reopens placement, which works again while routing waits. */
export const reopenScript: RunEvent[] = [
	{ type: "progress", record: round12 },
	{ type: "upstream", change: reopenPlacement },
	{ type: "stage", stage: { ...runStages.find((stage) => stage.key === "placement")!, status: "generating", iteration: 3, endedAt: undefined } },
	{ type: "stage", stage: { ...routing(), status: "pending", iteration: 12, progress: progressOf(round12), reviews: [], conversations: routing().conversations.map((conversation) => ({ ...conversation, active: false })) } },
];
