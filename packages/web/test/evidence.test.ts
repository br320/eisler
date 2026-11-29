import { describe, expect, it } from "vitest";
import { groupEvidence, parseEvidence } from "../src/evidence.js";

describe("gate evidence references", () => {
	it("reads the string forms agents write and the contract's object form", () => {
		expect(parseEvidence("analysis capability-map run 20261129T012036Z-2bce07a7")).toEqual({ kind: "analysis", id: "capability-map", runId: "20261129T012036Z-2bce07a7" });
		expect(parseEvidence("analysis floorplan")).toEqual({ kind: "analysis", id: "floorplan" });
		expect(parseEvidence("evidence E-372fe1bc0e0b1b4c")).toEqual({ kind: "library", id: "E-372fe1bc0e0b1b4c" });
		expect(parseEvidence("concept/bom.json")).toEqual({ kind: "bom", path: "concept/bom.json" });
		expect(parseEvidence("concept/budgets.json")).toEqual({ kind: "budgets", path: "concept/budgets.json" });
		expect(parseEvidence({ path: "analysis/thermal-board/runs/20261128T234916Z-f21fa95d/result.json" })).toEqual({ kind: "analysis", id: "thermal-board", runId: "20261128T234916Z-f21fa95d" });
		expect(parseEvidence({ path: "library:evidence/E-6f5a54862cbef958.html" })).toEqual({ kind: "library", id: "E-6f5a54862cbef958" });
		expect(parseEvidence({ path: "kicad/x.kicad_pcb", anchor: { kind: "ref", ref: "U3" } })).toEqual({ kind: "file", ref: { path: "kicad/x.kicad_pcb", anchor: { kind: "ref", ref: "U3" } } });
		expect(parseEvidence("D-0108, the thermal decision")).toEqual({ kind: "text", text: "D-0108, the thermal decision" });
	});

	it("shows an analysis once per item, newest cited run first", () => {
		const grouped = groupEvidence([
			"analysis power-tree run 20261128T000000Z-aaaaaaaa",
			"concept/bom.json",
			{ path: "analysis/power-tree" },
			"analysis power-tree run 20261129T002531Z-631869ef",
			"analysis loss-budget run 20261128T165752Z-0b9ce5ac",
			"evidence E-372fe1bc0e0b1b4c",
			"evidence E-372fe1bc0e0b1b4c",
		]);
		expect(grouped.analyses).toEqual([
			{ id: "power-tree", runIds: ["20261129T002531Z-631869ef", "20261128T000000Z-aaaaaaaa"] },
			{ id: "loss-budget", runIds: ["20261128T165752Z-0b9ce5ac"] },
		]);
		expect(grouped.bom).toBe("concept/bom.json");
		expect(grouped.budgets).toBeUndefined();
		expect(grouped.library).toEqual(["E-372fe1bc0e0b1b4c"]);
	});
});
