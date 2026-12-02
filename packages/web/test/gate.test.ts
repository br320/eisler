import { describe, expect, it } from "vitest";
import type { GateItem } from "@eisler/contracts";
import { buildCardDecision, cardChoicesOf, consolidateGate } from "../src/gate/consolidate.js";

/** Shaped like the usb-pd-source round-2 package: one thermal fact stated as a decision, an assumption and a risk. */
const item = (id: string, kind: GateItem["kind"], extra: Record<string, unknown> = {}): GateItem => ({ id, kind, title: `${id} title`, proposal: `${id} proposal`, ...extra }) as GateItem;
const items: GateItem[] = [
	item("G-STACKUP", "decision", { feature: "mechanics-thermal", decisionIds: ["D-0108", "D-0126", "D-0193"], evidence: ["analysis/mt-thermal/runs/20261202T030648Z/result.json"] }),
	item("G-DEV-D30", "decision", { feature: "battery-monitor", decisionIds: ["D-0176"], evidence: ["analysis/bm-thermal"] }),
	item("G-COST02", "decision", { title: "Assembly-fee limit R-COST-02: change from <= USD 15.00 to <= USD 21.00", decisionIds: ["D-0196"] }),
	item("G-Q1", "question", { decisionIds: ["D-0200"] }),
	// Mentions G-DEV-D30 in passing, but shares a decision and the analysis with G-STACKUP.
	item("G-A-ENV", "assumption", { proposal: "Junctions >= 20 K under their maximum (except D30, G-DEV-D30).", decisionIds: ["D-0193", "D-0110"], evidence: ["spec/assumptions.json", "analysis/mt-thermal/runs/20261202T030648Z/result.json"] }),
	item("G-RISK-THERMAL", "risk", { feature: "buck-boost-converter", decisionIds: ["D-0126", "D-0193"], evidence: ["analysis/mt-thermal"] }),
	item("G-RISK-XRAY", "risk", { basis: "the four FETs are already counted (G-COST02)" }),
	item("G-A-SPIKES", "assumption", { decisionIds: ["D-0061"], evidence: ["analysis/pi-esc-spike"] }),
];

describe("gate cards", () => {
	const cards = consolidateGate(items);
	const card = (id: string) => cards.find((entry) => entry.id === id) ?? expect.fail(`no card ${id}`);

	it("folds assumptions and risks into the decision they restate, and keeps unrelated ones on their own", () => {
		expect(card("G-STACKUP").folded.map((entry) => entry.item.id)).toEqual(["G-A-ENV", "G-RISK-THERMAL"]);
		expect(card("G-COST02").folded.map((entry) => entry.item.id)).toEqual(["G-RISK-XRAY"]);
		expect(card("G-COST02").section).toBe("requirements");
		expect(card("G-A-SPIKES").section).toBe("other");
		expect(cards.map((entry) => entry.id)).toEqual(["G-Q1", "G-COST02", "G-STACKUP", "G-DEV-D30", "G-A-SPIKES"]);
	});

	it("sends one note for every item of a changed card, and reads a stored decision back onto the card", () => {
		const choices = new Map([["G-STACKUP", { action: "change" as const, note: "More thermal margin" }]]);
		const decision = buildCardDecision(2, cards, "redirect", choices, "", "BR");
		expect(decision).toEqual({
			round: 2,
			action: "redirect",
			decidedBy: "BR",
			items: ["G-STACKUP", "G-A-ENV", "G-RISK-THERMAL"].map((id) => ({ id, action: "change", note: "More thermal margin" })),
		});
		// An owner who changed only the risk (as in an older, item-by-item gate) still sees the card as changed.
		const stored = cardChoicesOf({ round: 2, action: "redirect", items: [{ id: "G-RISK-THERMAL", action: "change", note: "rework" }] }, cards);
		expect(stored.get("G-STACKUP")).toEqual({ action: "change", note: "rework" });
		expect(stored.has("G-COST02")).toBe(false);
	});
});
