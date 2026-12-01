import { BOARD, DEMO_PROJECT, HEADER, HOLE, LED, LED_CALC, NAMES, POWER_SYMBOLS, datasheetDocument, unitCost } from "./design.js";
import type { LibraryItemSet } from "./design.js";
import { DISTRIBUTOR, PRODUCTS, offerQuote } from "./fixtures.js";
import type { DemoProductKey, FixtureServer } from "./fixtures.js";
import type { Call, StageScript, TranscriptView, Turn } from "./script.js";

/**
 * The generator's scripts, one per stage, written as data: each turn is a list of tool calls with concrete
 * arguments. They follow the tools exactly as the packages export them.
 */
const { slug, feature, revision, quantityBuilt } = DEMO_PROJECT;
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const write = (path: string, content: string): Call => ["write_file", { path, content }];

/** The id (`D-nnnn`) the decision log gave the most recent `log_decision` call of this conversation. */
function lastDecisionId(view: TranscriptView): string {
	const ids = view.results("log_decision").flatMap((text) => text.match(/D-\d{4}/) ?? []);
	return ids.at(-1) ?? "D-0001";
}

/** The closing turns of every reviewed stage: log the stage's main decision, then write the review package citing it. */
function reviewTurns(stageDir: string, decision: { key: string; title: string; decision: string; rationale: string; alternatives?: { option: string; rejectedBecause: string }[] }, body: string): Turn[] {
	return [
		[["log_decision", { kind: "decision", ...decision }]],
		(view) => [
			write(
				`reviews/${stageDir}/package.md`,
				`# Review package: ${decision.title}\n\n## Decision ${lastDecisionId(view)}\n\n${decision.decision}\n\nWhy: ${decision.rationale}\n\n${(decision.alternatives ?? []).map((alternative) => `- Rejected: ${alternative.option} — ${alternative.rejectedBecause}`).join("\n")}\n\n${body}\n`,
			),
		],
	];
}

// ── intake ───────────────────────────────────────────────────────────

const ASSUMPTIONS = [
	{ id: "A-01", statement: "The 5 V supply on the header is regulated, 4.75 V to 5.25 V.", basis: 'The brief says "5 V" and names no tolerance.', risk: "A higher supply raises the LED current; the resistor value would need to change." },
	{ id: "A-02", statement: "Ambient temperature is at most 40 °C (bench use).", basis: 'The brief says "for the bench".', risk: "The thermal estimate would have to be repeated for a hotter environment." },
	{ id: "A-03", statement: "Brightness is uncritical: any LED current between 5 mA and 15 mA is acceptable.", basis: 'The brief says "roughly 10 mA".', risk: "A tighter brightness requirement would need a tighter resistor or a current source." },
];

const intake: StageScript = {
	work: [
		[
			write(
				"spec/spec.md",
				`# Status LED board — derived specification\n\n- Supply: 5 V and ground on a two-pin 2.54 mm header (A-01).\n- Function: one red indicator LED at 5 mA to 15 mA, nominally 9 mA (A-03).\n- Mechanical: 20 mm x 15 mm, two copper layers, 1.6 mm, two unplated M2 mounting holes.\n- Environment: bench use, ambient up to 40 °C (A-02).\n- Quantity: ${quantityBuilt} boards, fabricated and assembled at JLCPCB (standard FR-4, Economic PCBA).\n- Cost: as low as is reasonable; no stated limit.\n`,
			),
			write("spec/assumptions.json", json(ASSUMPTIONS)),
			write(
				"spec/questions.json",
				json([{ id: "Q-1", question: "Should the header be vertical or right-angle?", default: "Vertical (straight) header.", impact: "A right-angle header changes the footprint and the board edge it must sit on." }]),
			),
			write("spec/features.json", json([{ id: feature, title: "LED indicator", summary: "Header, series resistor and LED: the whole function of the board." }])),
		],
		ASSUMPTIONS.map((assumption): Call => ["log_decision", { key: assumption.id, kind: "assumption", title: `${assumption.id}: ${assumption.statement}`, decision: assumption.statement, rationale: assumption.basis }]),
		...reviewTurns(
			"intake",
			{ key: "intake-scope", title: "One feature covers the whole board", decision: "The design is treated as a single feature, led-indicator.", rationale: "Header, resistor and LED form one current path; splitting them would add interfaces without adding clarity." },
			"Assumptions A-01 to A-03 are logged in the decision log; question Q-1 has a default and does not block.",
		),
	],
};

// ── concept ──────────────────────────────────────────────────────────

const CALC_SCRIPT = `import { readFileSync, writeFileSync } from "node:fs";

const inputs = JSON.parse(readFileSync(process.argv[2], "utf8"));
const supply = inputs.supply.value;
const forward = inputs.forward.value;
const resistance = inputs.resistance.value;
const currentMa = ((supply - forward) / resistance) * 1000;
const resistorMw = (currentMa / 1000) ** 2 * resistance * 1000;
writeFileSync(
	process.argv[3],
	JSON.stringify({
		outputs: [
			{ name: "led_current", value: Number(currentMa.toFixed(3)), unit: "mA", description: "(supply - forward voltage) / resistance" },
			{ name: "resistor_power", value: Number(resistorMw.toFixed(2)), unit: "mW", description: "I^2 R in the series resistor" },
		],
		assertions: [
			{ id: "current-in-range", description: "LED current is between the minimum and maximum the spec allows", pass: currentMa >= inputs.min.value && currentMa <= inputs.max.value, actual: Number(currentMa.toFixed(3)), limit: inputs.min.value + " mA to " + inputs.max.value + " mA" },
			{ id: "resistor-within-rating", description: "Resistor dissipation is below half its 100 mW rating", pass: resistorMw <= 50, actual: Number(resistorMw.toFixed(2)), limit: "<= 50 mW" },
		],
	}),
);
`;

const ledCurrentMa = ((LED_CALC.supplyV - LED_CALC.forwardV) / LED_CALC.resistanceOhm) * 1000;

function createItemCalls(set: LibraryItemSet): Call[] {
	const calls: Call[] = [["sym_create", { ...set.symbol }]];
	if (set.footprint !== undefined) calls.push(["fp_create", { spec: set.footprint.spec, options: set.footprint.options }]);
	if (set.footprint !== undefined && set.model) calls.push(["model_create", { footprint: set.footprint.spec }]);
	return calls;
}

/** Every item the concept stage creates, in the order it has them verified (footprints before the symbols and models that pair with them). */
function itemsToVerify(): { kind: string; name: string }[] {
	const items: { kind: string; name: string }[] = [];
	for (const set of [LED, HEADER, HOLE]) {
		if (set.footprint !== undefined) items.push({ kind: "footprint", name: set.footprint.spec.name });
		if (set.footprint !== undefined && set.model) items.push({ kind: "model3d", name: set.footprint.spec.name });
		items.push({ kind: "symbol", name: set.symbol.name });
	}
	for (const symbol of POWER_SYMBOLS) items.push({ kind: "symbol", name: symbol.name });
	return items;
}

function offerCall(view: TranscriptView, index: number, key: DemoProductKey, ipn: string): Call {
	const product = PRODUCTS[key];
	const evidence = /E-[0-9a-f]{16}/.exec(view.results("source_fetch")[index] ?? "")?.[0] ?? "E-missing";
	return [
		"parts_add_offer",
		{
			ipn,
			mpn: product.mpn,
			distributor: DISTRIBUTOR,
			unitPrice: "unitPrice" in product ? product.unitPrice : 0,
			currency: "USD",
			quantity: 1,
			...("stock" in product ? { stock: product.stock } : {}),
			evidence,
			quote: offerQuote(product),
		},
	];
}

function concept(fixtures: FixtureServer): StageScript {
	const dir = `concept/${feature}`;
	return {
		work: [
			// Reuse first: the library already has a verified 330 ohm 0603 resistor.
			[
				["parts_search", { class: "RES", package: "0603", parameters: { resistance: LED_CALC.resistanceOhm, tolerance: 0.01 } }],
				["parts_get", { ipn: NAMES.resistorIpn }],
			],
			[
				[
					"analysis_define",
					{
						definition: {
							id: "led-current",
							kind: "calculation",
							title: "LED current with the 330 ohm series resistor",
							purpose: "Shows that 330 ohm puts the LED current inside the 5 mA to 15 mA the spec allows; it fails if the current leaves that range or the resistor exceeds half its rating.",
							entry: "calc.mjs",
							runtime: "node",
							inputs: {
								supply: { value: LED_CALC.supplyV, unit: "V", source: "spec/spec.md, assumption A-01" },
								forward: { value: LED_CALC.forwardV, unit: "V", source: { document: datasheetDocument(PRODUCTS.led), page: 1, locator: "Forward voltage" } },
								resistance: { value: LED_CALC.resistanceOhm, unit: "ohm", source: `part ${NAMES.resistorIpn}` },
								min: { value: LED_CALC.minMa, unit: "mA", source: "spec/spec.md, assumption A-03" },
								max: { value: LED_CALC.maxMa, unit: "mA", source: "spec/spec.md, assumption A-03" },
							},
							dependsOn: [],
							supports: ["A-01", "A-03"],
						},
						files: [{ path: "calc.mjs", content: CALC_SCRIPT }],
					},
				],
				["analysis_run", { id: "led-current" }],
				[
					"thermal_estimate",
					{
						id: "led-thermal",
						title: "Temperature of the resistor and the LED",
						purpose: "Lumped estimate of the two dissipating parts at 40 °C ambient.",
						model: {
							ambientC: 40,
							parts: [
								{ ref: "R1", powerW: 0.0273, thetaJaCPerW: 400, tjMaxC: 155, source: { document: datasheetDocument(PRODUCTS.resistor), page: 1, locator: "Thermal resistance" } },
								{ ref: "D1", powerW: 0.0182, thetaJaCPerW: 450, tjMaxC: 100, source: { document: datasheetDocument(PRODUCTS.led), page: 1, locator: "Thermal resistance" } },
							],
							board: { areaMm2: BOARD.width * BOARD.height, copperLayers: 2 },
						},
						supports: ["A-02"],
					},
				],
			],
			// Everything about the new parts is fetched and stored, never recalled.
			[
				["datasheet_add", { manufacturer: PRODUCTS.led.manufacturer, mpn: PRODUCTS.led.mpn, url: fixtures.datasheetUrl("led") }],
				["datasheet_add", { manufacturer: PRODUCTS.header.manufacturer, mpn: PRODUCTS.header.mpn, url: fixtures.datasheetUrl("header") }],
				["datasheet_add", { manufacturer: PRODUCTS.hole.manufacturer, mpn: PRODUCTS.hole.mpn, url: fixtures.datasheetUrl("hole") }],
				["source_fetch", { url: fixtures.shopUrl("led") }],
				["source_fetch", { url: fixtures.shopUrl("header") }],
			],
			[...createItemCalls(LED), ...createItemCalls(HEADER), ...createItemCalls(HOLE), ...POWER_SYMBOLS.map((symbol): Call => ["sym_create", { ...symbol }])],
			[
				[
					"parts_create",
					{
						class: "DIO",
						description: "LED red 0603, 2.0 V at 10 mA",
						value: "LED red",
						parameters: { package: "0603", forwardVoltage: 2.0, currentRating: 0.02, colour: "red" },
						symbol: LED.symbol.name,
						footprint: LED.footprint?.spec.name,
						model3d: LED.footprint?.spec.name,
						manufacturer: PRODUCTS.led.manufacturer,
						mpn: PRODUCTS.led.mpn,
					},
				],
				[
					"parts_create",
					{
						class: "CON",
						description: "Pin header 1x02, 2.54 mm, vertical, through hole",
						value: "Conn 1x02",
						parameters: { package: "1x02 2.54mm THT", positions: 2, currentRating: 3 },
						symbol: HEADER.symbol.name,
						footprint: HEADER.footprint?.spec.name,
						model3d: HEADER.footprint?.spec.name,
						manufacturer: PRODUCTS.header.manufacturer,
						mpn: PRODUCTS.header.mpn,
					},
				],
			],
			(view) => [offerCall(view, 0, "led", NAMES.ledIpn), offerCall(view, 1, "header", NAMES.headerIpn)],
			// Each new item is checked by an independent verifier before a design may use it.
			...itemsToVerify().map((item): Turn => [["library_verify", item]]),
			[
				write(
					`${dir}/proposal.md`,
					`# LED indicator\n\nA red 0603 LED in series with a 330 ohm 0603 resistor across the 5 V supply from a two-pin header.\n\n- LED current: ${ledCurrentMa.toFixed(2)} mA (analysis \`led-current\`), inside the 5 mA to 15 mA of assumption A-03.\n- Resistor: ${NAMES.resistorIpn}, already in the library and datasheet-verified (reused).\n- LED ${NAMES.ledIpn} and header ${NAMES.headerIpn}: new parts, created from their datasheets and verified.\n- Two M2 mounting holes are board features, not parts: non-BOM symbol \`${NAMES.holeSymbol}\` with footprint \`${NAMES.holeFootprint}\`.\n- Thermal: analysis \`led-thermal\`; both parts stay far below their limits at 40 °C.\n`,
				),
				write(`${dir}/block-diagram.mmd`, "flowchart LR\n  J1[Header 5 V / GND] -->|+5V| R1[330 ohm]\n  R1 --> D1[Red LED]\n  D1 -->|GND| J1\n"),
				write(
					`${dir}/components.json`,
					json([
						{ role: "supply connector", quantity: 1, ipn: NAMES.headerIpn, reason: "Two-pin 2.54 mm header as the brief asks." },
						{ role: "LED series resistor", quantity: 1, ipn: NAMES.resistorIpn, reason: "330 ohm sets about 9 mA; the part is already in the library.", analyses: ["led-current", "led-thermal"] },
						{ role: "indicator LED", quantity: 1, ipn: NAMES.ledIpn, reason: "Red 0603 LED, 2.0 V forward voltage.", analyses: ["led-current", "led-thermal"] },
					]),
				),
			],
			...reviewTurns(
				`concept_${feature}`,
				{
					key: "led-resistor-value",
					title: "330 ohm series resistor",
					decision: `Use ${NAMES.resistorIpn} (330 ohm, 1 %) in series with the LED: ${ledCurrentMa.toFixed(2)} mA at 5 V.`,
					rationale: "The value is inside the allowed 5 mA to 15 mA with margin on both sides, and the part is already in the library and verified.",
					alternatives: [{ option: "270 ohm (11.1 mA)", rejectedBecause: "No such part in the library; the brightness gain is not needed (A-03)." }],
				},
				"Calculation: analysis/led-current (assertions current-in-range and resistor-within-rating pass). Thermal: analysis/led-thermal.",
			),
		],
	};
}

// ── concept integration ──────────────────────────────────────────────

/**
 * Board and assembly at JLCPCB for the build, in USD, from the fab profile's cost rules (`kb_fab_rules`). The board
 * price is the advertised floor (the real price needs the online quote); assembly is Economic PCBA, one side.
 */
const JLCPCB_COSTS = [
	{ item: "boards: from $2.00 / 5 pcs, x2 (cost.pcb-from; an advertised floor, not a quote)", usd: 4.0 },
	{ item: "Economic PCBA setup (cost.pcba-setup)", usd: 8.18 },
	{ item: "stencil (cost.pcba-stencil)", usd: 1.53 },
	{ item: `SMT: 4 joints x ${quantityBuilt} boards x $0.0016 (cost.smt-joint)`, usd: 4 * quantityBuilt * 0.0016 },
	{ item: `header: 2 joints x ${quantityBuilt} boards x $0.0164 (cost.manual-joint)`, usd: 2 * quantityBuilt * 0.0164 },
	{ item: "hand-soldering labour (cost.hand-soldering)", usd: 3.58 },
	{ item: "extended-part fees: none, R1 and D1 are taken as basic parts (cost.extended-part-fee)", usd: 0 },
] as const;
const OTHER_UNIT_COST = Number((JLCPCB_COSTS.reduce((sum, cost) => sum + cost.usd, 0) / quantityBuilt).toFixed(2));
const OTHER_COST_NOTE = `otherUnit is board fabrication plus assembly at JLCPCB for ${quantityBuilt} boards, divided by ${quantityBuilt}: ${JLCPCB_COSTS.map((cost) => `${cost.item} $${cost.usd.toFixed(2)}`).join("; ")}. Prices from the jlcpcb-standard fab profile; the DEMO parts have no LCSC numbers.`;

function conceptIntegration(): StageScript {
	const estimatedUnit = Number((unitCost() + OTHER_UNIT_COST).toFixed(4));
	return {
		work: [
			[
				[
					"bom_build",
					{
						lines: [
							{ ipn: NAMES.headerIpn, quantity: 1, refs: ["J1"] },
							{ ipn: NAMES.resistorIpn, quantity: 1, refs: ["R1"] },
							{ ipn: NAMES.ledIpn, quantity: 1, refs: ["D1"] },
						],
						quantityBuilt,
					},
				],
			],
			[
				write("concept/block-diagram.mmd", "flowchart LR\n  J1[Header 5 V / GND] -->|+5V| R1[330 ohm]\n  R1 --> D1[Red LED]\n  D1 -->|GND| J1\n  H[2 x M2 mounting hole]\n"),
				write(
					"concept/budgets.json",
					json({
						schema: 1,
						cost: { estimatedUnit, otherUnit: OTHER_UNIT_COST, currency: "USD", quantity: quantityBuilt },
						area: { availableMm2: BOARD.width * BOARD.height, requiredMm2: 95, basis: "Sum of the courtyards (header 15, resistor 4, LED 4, two holes 2 x 15) times 1.4 for routing." },
						thermal: { ambientC: 40, analyses: ["led-thermal"] },
						notes: OTHER_COST_NOTE,
					}),
				),
				write(
					"gate/package.json",
					json({
						schema: 1,
						project: slug,
						round: 1,
						summary: "One red LED with a 330 ohm resistor on a 20 x 15 mm two-layer board, fed from a two-pin header. Three BOM parts, one of them reused from the library.",
						items: [
							{ id: "G-1", kind: "decision", feature, title: "330 ohm series resistor", proposal: `Use ${NAMES.resistorIpn}: about ${ledCurrentMa.toFixed(1)} mA through the LED.`, rationale: "Inside the 5 mA to 15 mA range; the part is already verified.", evidence: [{ path: "analysis/led-current" }] },
							{ id: "G-2", kind: "assumption", title: "Regulated 5 V supply (A-01)", proposal: "Design for 4.75 V to 5.25 V on the header.", rationale: 'The brief says "5 V" without a tolerance.' },
							{ id: "G-3", kind: "assumption", title: "Bench use, 40 °C ambient (A-02)", proposal: "Use 40 °C as the ambient for the thermal estimate." },
							{ id: "G-4", kind: "question", title: "Header orientation (Q-1)", proposal: "Use a vertical header, as the default of question Q-1 says." },
							{ id: "G-5", kind: "bom", title: "Bill of materials", proposal: "Three parts per board: header, resistor, LED. Mounting holes are board features and not on the BOM.", evidence: [{ path: "concept/bom.json" }] },
							{ id: "G-6", kind: "budget", title: "Cost, area and thermal budget", proposal: `About ${estimatedUnit} USD per board at ${quantityBuilt} boards (${unitCost()} USD of parts plus ${OTHER_UNIT_COST} USD of JLCPCB board and assembly); 95 of 300 mm² used.`, evidence: [{ path: "concept/budgets.json" }] },
							{ id: "G-7", kind: "risk", feature, title: `Stock of ${NAMES.headerIpn} is not stated`, proposal: `Accept the header ${PRODUCTS.header.mpn} although the distributor page shows no stock figure; confirm the lead time before ordering.`, rationale: "parts.bom reports the line as stock-unknown; the owner decides.", evidence: [{ path: "concept/bom.json", anchor: { kind: "text", quote: NAMES.headerIpn } }] },
						],
						bom: { path: "concept/bom.json" },
						estimatedUnitCost: { value: estimatedUnit, currency: "USD", quantity: quantityBuilt },
						createdAt: `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`,
					}),
				),
			],
			...reviewTurns(
				"concept-integration",
				{ key: "holes-are-board-features", title: "Mounting holes are board features, not parts", decision: `The two M2 holes use the non-BOM symbol ${NAMES.holeSymbol} and have no part number.`, rationale: "Nothing is bought or placed for a hole; a BOM line would be noise and would need a price.", alternatives: [{ option: "A MEC part record per hole", rejectedBecause: "It would need a manufacturer, an offer and a BOM line for something that is not purchased." }] },
				"BOM: concept/bom.json. Budgets: concept/budgets.json. The header's stock is unknown and is gate item G-7.",
			),
		],
	};
}

// ── library ──────────────────────────────────────────────────────────

/**
 * The library stage: every item of the approved BOM exists and was verified in concept (the LED and the header were
 * made from their datasheets there; the resistor is reused), so it snapshots them with the board features and power
 * symbols the schematic will place.
 */
function library(): StageScript {
	const extras = { extraSymbols: [...NAMES.powerSymbols, NAMES.holeSymbol], extraFootprints: [NAMES.holeFootprint] };
	return { work: [[["library_status", { ipn: NAMES.ledIpn }], ["library_status", { ipn: NAMES.headerIpn }]], [["library_sync", extras]]] };
}

// ── schematic ────────────────────────────────────────────────────────

const SCH = {
	header: { x: 50.8, y: 73.66 },
	resistor: { x: 81.28, y: 73.66 },
	led: { x: 101.6, y: 73.66 },
	/** Where the wire from J1.2 ends and the GND symbol sits. */
	groundEnd: { x: 73.66, y: 76.2 },
	holes: [
		{ x: 50.8, y: 101.6 },
		{ x: 81.28, y: 101.6 },
	],
} as const;

function schematic(): StageScript {
	const extras = { extraSymbols: [...NAMES.powerSymbols, NAMES.holeSymbol], extraFootprints: [NAMES.holeFootprint] };
	return {
		work: [
			[
				["sch_create_project", { title: DEMO_PROJECT.name, company: "Eisler demo", revision }],
				["library_sync", extras],
			],
			[
				["sch_add_symbol", { ref: "J1", ipn: NAMES.headerIpn, at: SCH.header }],
				["sch_add_symbol", { ref: "R1", ipn: NAMES.resistorIpn, at: SCH.resistor, rotation: 90 }],
				["sch_add_symbol", { ref: "D1", ipn: NAMES.ledIpn, at: SCH.led, rotation: 180 }],
				["sch_add_symbol", { ref: "H1", symbol: NAMES.holeSymbol, at: SCH.holes[0] }],
				["sch_add_symbol", { ref: "H2", symbol: NAMES.holeSymbol, at: SCH.holes[1] }],
			],
			[
				// J1.1 is level with R1.1, so the supply is one straight wire; the rails get their symbols on the wires.
				["sch_connect", { from: "J1.1", to: "R1.1" }],
				["sch_connect", { from: "R1.2", to: "D1.A" }],
				["sch_connect", { from: "J1.2", to: SCH.groundEnd }],
				["sch_add_power", { net: "+5V", at: { x: 63.5, y: SCH.header.y } }],
				["sch_add_power", { net: "PWR_FLAG", at: { x: 71.12, y: SCH.header.y } }],
				["sch_add_power", { net: "GND", at: SCH.groundEnd }],
				["sch_add_power", { net: "PWR_FLAG", at: { x: 63.5, y: SCH.groundEnd.y }, rotation: 180 }],
				// The LED cathode is left open in this first attempt: ERC must catch it.
			],
			[["library_sync", extras]],
			...reviewTurns(
				"schematic",
				{ key: "power-flags", title: "Power flags on both rails", decision: "PWR_FLAG is placed on +5V and on GND.", rationale: "Both rails enter through a passive header pin, so no power-output pin drives them and ERC would report them as undriven." },
				"One sheet. Nets: +5V (J1.1, R1.1), GND (J1.2, D1.K), and the node between R1 and the LED anode.",
			),
		],
		rework: () => [[["sch_add_power", { net: "GND", at: "D1.K" }]]],
		onFeedback: () => [["sch_add_text", { key: "owner-note", text: "D1: power indicator, about 9 mA", at: { x: 81.28, y: 60.96 } }]],
	};
}

// ── board ────────────────────────────────────────────────────────────

function pcbSetup(): StageScript {
	return {
		work: [
			[
				["pcb_create_board", { copperLayers: 2, thicknessMm: 1.6, title: DEMO_PROJECT.name, revision }],
				["pcb_set_outline", { shape: { kind: "rect", x: BOARD.origin.x, y: BOARD.origin.y, w: BOARD.width, h: BOARD.height } }],
				["pcb_set_rules", { netClasses: [{ name: "Power", trackWidthMm: BOARD.plannedTrackMm, clearanceMm: 0.2, viaDiameterMm: 0.8, viaDrillMm: 0.4 }], assignments: [{ pattern: "+5V", netClass: "Power" }] }],
				["pcb_sync_from_schematic", { parkAt: { x: BOARD.origin.x, y: BOARD.origin.y + 30 } }],
				[
					"pcb_place",
					{
						placements: [
							{ ref: "H1", at: BOARD.holes.H1, lock: true },
							{ ref: "H2", at: BOARD.holes.H2, lock: true },
						],
						check: false,
					},
				],
				// A hole needs no designator on the silkscreen, and H1's would sit on the board edge.
				["pcb_move_ref_text", { ref: "H1", at: BOARD.holes.H1, hide: true }],
				["pcb_move_ref_text", { ref: "H2", at: BOARD.holes.H2, hide: true }],
			],
			[
				write(
					"pcb/plan.md",
					`# Board plan\n\n- Outline: ${BOARD.width} mm x ${BOARD.height} mm rectangle, origin (${BOARD.origin.x}, ${BOARD.origin.y}); two layers, 1.6 mm.\n- Mounting: H1 and H2 (M2, unplated) in opposite corners, locked.\n- Layer use: F.Cu carries the two signal tracks; GND is a pour on both layers.\n- Critical loop: none (DC, 9 mA). The only current path is +5V -> R1 -> D1 -> GND.\n- Track width: the +5V track is ${BOARD.plannedTrackMm} mm wide; the LED node may be 0.25 mm.\n- Placement order: holes, header J1 at the left edge, then R1 and D1 in a row.\n- Routing order: +5V first, then the LED node, then the ground pour.\n`,
				),
			],
			...reviewTurns(
				"pcb-setup",
				{ key: "two-layer-ground-pour", title: "Two layers with a ground pour on both", decision: "Use a two-layer 1.6 mm board; ground is a pour on F.Cu and B.Cu.", rationale: "Three nets and 9 mA need nothing more; the pour connects the through-hole header pin and the LED cathode without a track." },
				"Fab rules: the JLCPCB standard profile is applied by pcb_set_rules (project minimums and rule file). Plan: pcb/plan.md.",
			),
		],
	};
}

function placement(): StageScript {
	return {
		work: [
			[
				[
					"pcb_place",
					{
						placements: [
							{ ref: "J1", at: BOARD.header, lock: true },
							{ ref: "R1", at: BOARD.resistor },
							{ ref: "D1", at: BOARD.led, rotation: 180 },
						],
					},
				],
			],
			// The picture of the placement the report shows; taken now, before any copper is drawn.
			[["pcb_render", { out: "report/assets/placement.png", layers: ["F.Fab", "F.SilkS", "F.Cu", "Edge.Cuts"] }]],
			[
				write(
					"pcb/placement.md",
					`# Placement\n\n1. H1 (${BOARD.holes.H1.x}, ${BOARD.holes.H1.y}) and H2 (${BOARD.holes.H2.x}, ${BOARD.holes.H2.y}): locked in pcb-setup.\n2. J1 at (${BOARD.header.x}, ${BOARD.header.y}) on the left edge, pin 1 (+5V) towards the top; locked.\n3. R1 at (${BOARD.resistor.x}, ${BOARD.resistor.y}), D1 at (${BOARD.led.x}, ${BOARD.led.y}) turned 180° so its anode faces R1.\n\nAll parts are on the front side and inside the outline; no courtyards overlap.\n`,
				),
			],
			...reviewTurns(
				"placement",
				{ key: "led-orientation", title: "LED turned so the anode faces the resistor", decision: "D1 is placed at 180° so pad 2 (anode) is next to R1 pad 2.", rationale: "The LED node becomes one straight 2.8 mm track with no crossing." },
				"Record: pcb/placement.md. Order followed: pcb/plan.md (holes, header, then R1 and D1).",
			),
		],
	};
}

const P5V_BEND = { x: 105.175, y: BOARD.header.y };
const routeP5v = (widthMm: number): Call => ["pcb_route", { net: "+5V", layer: "F.Cu", widthMm, points: ["J1.1", P5V_BEND, "R1.1"], key: "p5v" }];

function routing(): StageScript {
	return {
		work: [
			[
				// First attempt: narrower than pcb/plan.md states. No check catches this; the blind critic does.
				routeP5v(BOARD.firstTrackMm),
				["pcb_route", { net: "Net-(D1-A)", layer: "F.Cu", widthMm: 0.25, points: ["R1.2", "D1.2"], key: "led-node" }],
				["pcb_zone", { net: "GND", layers: ["F.Cu", "B.Cu"], outline: "board", name: "gnd" }],
				["pcb_fill_zones", {}],
			],
			...reviewTurns(
				"routing",
				{ key: "ground-by-pour", title: "Ground connected by the pour only", decision: "J1.2 and D1.1 reach GND through the pour on both layers; there is no ground track.", rationale: "The pour reaches both pads with thermal relief and leaves the front free for the two tracks." },
				"Order: +5V, LED node, pour (pcb/plan.md). Zones are filled; DRC with parity is the check.",
			),
		],
		rework: (view) => {
			const findings = [...view.phaseText.matchAll(/^- (blind|design-review) (\S+) \((?:major|blocker), (?:round|iteration) (\d+)\)/gm)];
			if (findings.length === 0) return [[["pcb_fill_zones", {}]]];
			return [
				[routeP5v(BOARD.plannedTrackMm), ["pcb_fill_zones", {}]],
				[
					write(
						"reviews/routing/responses.json",
						json(findings.map(([, critic, findingId, iteration]) => ({ critic, iteration: Number(iteration), findingId, action: "fixed", note: `The +5V track (key p5v) is redrawn ${BOARD.plannedTrackMm} mm wide, as pcb/plan.md states; zones refilled.` }))),
					),
				],
			];
		},
	};
}

// ── release and report ───────────────────────────────────────────────

function release(): StageScript {
	return {
		work: [
			[["release_build", { revision }]],
			// Both write into release/<rev>/, which release_build replaces: they always run after it.
			[
				["parts_record_release", { revision }],
				["status_report_write", { revision }],
			],
			...reviewTurns(
				"release",
				{ key: "release-a", title: `Release revision ${revision}`, decision: `The routed board is released as revision ${revision} with the full output set.`, rationale: "DRC with parity is clean, every library item used is datasheet-verified, and the BOM is priced from stored evidence." },
				`Outputs: release/${revision}/ (gerbers, drill, position, drawings, STEP, BOM, manifest). Status: release/${revision}/status-report.json.`,
			),
		],
	};
}

function report(): StageScript {
	return {
		work: [
			[
				["render_schematic", { out: "report/assets/sch.png" }],
				["render_board", { out: "report/assets/board-top.png" }],
				["render_board_3d", { out: "report/assets/board-3d.png" }],
			],
			[["report_skeleton", {}]],
			[
				[
					"report_upsert_slide",
					{
						slide: {
							id: "why-330-ohm",
							section: "Concept",
							title: "Why 330 ohm",
							takeaway: "330 ohm puts about 9 mA through the LED, in the middle of the allowed range.",
							blocks: [
								{ kind: "steps", items: [{ title: "5 V supply minus 2.0 V forward voltage leaves 3.0 V" }, { title: "3.0 V across 330 ohm is about 9 mA" }, { title: "The allowed range is 5 mA to 15 mA" }] },
								{ kind: "link", label: "The calculation and its inputs", ref: { path: "analysis/led-current/definition.json" } },
							],
						},
					},
				],
				[
					"report_upsert_slide",
					{
						slide: {
							id: "how-the-review-helped",
							section: "Reviews",
							title: "What the review caught",
							takeaway: "The blind critic found a +5V track narrower than the board plan states; it was widened before release.",
							blocks: [{ kind: "text", markdown: "No deterministic check compares a track with the written plan. The blind critic did, the generator redrew the track at the planned width, and the second review accepted it." }],
						},
					},
				],
			],
			[["report_render", {}]],
		],
		// report.valid says which generated slides no longer match the project files: rebuild them and render again.
		rework: () => [[["report_skeleton", {}]], [["report_render", {}]]],
	};
}

/** The generator's script for a stage, or undefined when the demo has none. */
export function generatorScripts(fixtures: FixtureServer): (stage: string, item: string | undefined) => StageScript | undefined {
	const scripts: Record<string, StageScript> = {
		intake,
		concept: concept(fixtures),
		"concept-integration": conceptIntegration(),
		library: library(),
		schematic: schematic(),
		"pcb-setup": pcbSetup(),
		placement: placement(),
		routing: routing(),
		release: release(),
		report: report(),
	};
	return (stage) => scripts[stage];
}
