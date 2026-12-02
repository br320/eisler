// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { GateItem, TranscriptItem } from "@eisler/contracts";
import { cardItemIds, firstSentence, gateCards } from "../src/gateCards.js";
import { searchPalette, type PaletteEntry } from "../src/palette.js";
import { argsSummary, readerRounds, roundCounts } from "../src/transcriptModel.js";

/** The shape of the second usb-pd-source run's gate package (ids, kinds, links; texts shortened). */
function item(id: string, kind: GateItem["kind"], decisionIds: string[], evidence: string[], feature?: string): GateItem {
	return { id, kind, title: id, proposal: "…", ...(feature ? { feature } : {}), ...{ decisionIds }, evidence: evidence as unknown as GateItem["evidence"] };
}
const THERMAL = "analysis/mt-thermal/runs/20261202T030648Z-e46ef51c/result.json";
const AREA = "analysis/ci-area-mass/runs/20261202T031643Z-6bead926/result.json";
const PACKAGE: GateItem[] = [
	item("G-OUTLINE", "decision", ["D-0188", "D-0169"], [AREA], "mechanics-thermal"),
	item("G-MASS", "decision", ["D-0188", "D-0100"], [AREA], "mechanics-thermal"),
	item("G-STACKUP", "decision", ["D-0109", "D-0108", "D-0126", "D-0193"], [THERMAL], "mechanics-thermal"),
	item("G-COST-BOARD", "assumption", ["D-0129", "D-0109"], ["E-359dcf1141e743c4"], "mechanics-thermal"),
	item("G-A-ENV", "assumption", ["D-0193", "D-0110"], ["spec/assumptions.json", THERMAL]),
	item("G-A-SPIKES", "assumption", ["D-0061", "D-0063"], ["analysis/pi-esc-spike"], "power-input"),
	item("G-RISK-THERMAL", "risk", ["D-0110", "D-0126", "D-0163", "D-0193"], [THERMAL], "buck-boost-converter"),
	item("G-RISK-ROUTING", "risk", ["D-0188", "D-0122"], [AREA]),
	item("G-RISK-EMC", "risk", ["D-0111", "D-0126"], ["spec/spec.md R-EMC-01, R-EMC-02"]),
];

describe("gate cards", () => {
	it("folds the assumptions and risks that rest on a decision's log entries into that decision, once", () => {
		const cards = gateCards(PACKAGE);
		const byLead = new Map(cards.map((card) => [card.lead.id, cardItemIds(card)]));
		// The thermal margin appeared as a decision, an assumption and two risks: now one card.
		expect(byLead.get("G-STACKUP")).toEqual(["G-STACKUP", "G-COST-BOARD", "G-A-ENV", "G-RISK-THERMAL", "G-RISK-EMC"]);
		// Ties go to the earlier decision; a decision is never folded into another.
		expect(byLead.get("G-OUTLINE")).toEqual(["G-OUTLINE", "G-RISK-ROUTING"]);
		expect(byLead.get("G-MASS")).toEqual(["G-MASS"]);
		// Nothing shares a log entry with it: it stays its own card.
		expect(byLead.get("G-A-SPIKES")).toEqual(["G-A-SPIKES"]);
		expect(cards.flatMap(cardItemIds).sort()).toEqual(PACKAGE.map((entry) => entry.id).sort());
		expect(cards.find((card) => card.lead.id === "G-STACKUP")?.folded.find((entry) => entry.item.id === "G-A-ENV")?.shared).toEqual(["D-0193", THERMAL]);
	});

	it("keeps the summary's first sentence whole across decimal numbers", () => {
		expect(firstSentence("Costs USD 38.47 per board. Then more.")).toBe("Costs USD 38.47 per board.");
	});
});

describe("conversation reader", () => {
	const entry = (entryId: number, role: TranscriptItem["role"], text: string, tool?: string, isError?: boolean): TranscriptItem => ({ entryId, role, text, ...(tool ? { tool: { name: tool, ...(isError ? { isError } : {}) } } : {}) });
	const items: TranscriptItem[] = [
		entry(1, "user", "# Stage brief: concept integration — project `x`\n\n## Goal"),
		entry(2, "assistant", 'Fresh start.\n[tool call list_files {}]\n[tool call read_file {"path":"concept/bom.json"}]'),
		entry(3, "tool", "a b", "list_files"),
		entry(4, "tool", "no such file", "read_file", true),
		entry(5, "user", "The conversation history before this point was compacted into the following summary:\n…"),
		entry(6, "user", '# Stage "Concept integration" (concept-integration) is not accepted yet — round 2\nCheck status: …'),
		entry(7, "assistant", '[tool call run_checks {"checks":["parts.bom"]}]'),
		entry(8, "tool", "parts.bom: pass", "run_checks"),
	];

	it("makes a round of each harness message and pairs every tool call with its result", () => {
		const rounds = readerRounds(items);
		expect(rounds.map((round) => [round.title, round.gateRound])).toEqual([
			["The task", undefined],
			["Round 2: not accepted yet", 2],
		]);
		const first = rounds[0]?.steps ?? [];
		expect(first.map((step) => step.kind)).toEqual(["answer", "compaction"]);
		const answer = first[0];
		if (answer?.kind !== "answer") throw new Error("no answer step");
		expect(answer.prose).toBe("Fresh start.");
		expect(answer.calls.map((call) => [call.name, call.result?.entryId])).toEqual([
			["list_files", 3],
			["read_file", 4],
		]);
		expect(roundCounts(rounds[0] as (typeof rounds)[number])).toEqual({ answers: 1, tools: 2, checks: 0, errors: 1 });
		expect(roundCounts(rounds[1] as (typeof rounds)[number])).toEqual({ answers: 0, tools: 1, checks: 2, errors: 0 });
		expect(argsSummary('{"path":"concept/bom.json"}')).toBe("concept/bom.json");
	});
});

describe("palette search", () => {
	const entries: PaletteEntry[] = [
		{ kind: "decision", title: "Thermal margin of D-0193 restated", id: "D-0201", to: "/a" },
		{ kind: "decision", title: "Board stackup", id: "D-0193", to: "/b" },
		{ kind: "stage", title: "Concept: mechanics-thermal", id: "concept:mechanics-thermal", to: "/c" },
	];

	it("puts an exact id first and needs every word to match", () => {
		expect(searchPalette(entries, "d-0193").map((entry) => entry.to)).toEqual(["/b", "/a"]);
		expect(searchPalette(entries, "thermal mechanics").map((entry) => entry.to)).toEqual(["/c"]);
	});
});
