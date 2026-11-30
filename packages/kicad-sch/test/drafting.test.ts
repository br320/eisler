import { child, children, numberValue, stringValue } from "@eisler/kicad-core";
import { describe, expect, test } from "vitest";
import { createSchematicEditor, layoutReport, openSchematic } from "../src/index.js";
import { segmentCrossesBox } from "../src/geometry.js";
import { corpus, deps, freshProject } from "./fixture.js";

const withKicad = describe.skipIf(!corpus);

withKicad("drafting tools and the layout check", () => {
	test("attach wires a part at its pin, connect routes around a body, fields keep their place, the check finds islands and overlaps", async () => {
		const environment = deps();
		const project = freshProject("drafting");
		const editor = createSchematicEditor(project, environment);
		await editor.createProject({ title: "Drafting", paper: "A4" });
		await editor.addSymbol({ ref: "U1", ipn: "IC-LM358", at: { x: 101.6, y: 101.6 }, unit: 1 });

		// A series resistor out of the output pin, and one hanging down from the inverting input, both wired.
		const series = await editor.addSymbol({ ref: "R1", ipn: "RES-0603-1K00", attach: { to: "U1.1" } });
		expect(series.attached).toContain("U1.1");
		await editor.addSymbol({ ref: "R2", ipn: "RES-0603-1K00", attach: { to: "U1.2", direction: "down" } });
		await editor.addPower({ net: "GND", at: "R2.2" });
		const nets = (await environment.kicad.netlist(project.kicadSchematic)).nets.map((net) => net.nodes.map((node) => `${node.ref}.${node.pin}`).sort());
		expect(nets).toContainEqual(expect.arrayContaining(["U1.1", "R1.1"]));
		expect(nets).toContainEqual(expect.arrayContaining(["U1.2", "R2.1"]));

		// A wire whose straight route crosses R4's body is routed around it.
		await editor.addSymbol({ ref: "R4", ipn: "RES-0603-1K00", at: { x: 152.4, y: 50.8 }, rotation: 90 });
		const routed = await editor.connect({ from: { x: 152.4, y: 40.64 }, to: { x: 152.4, y: 60.96 } });
		expect(routed.warnings.join(" ")).toContain("routed around");
		const sheet = await openSchematic(project.kicadSchematic);
		const r4 = { x1: 149.86, y1: 49.784, x2: 154.94, y2: 51.816 };
		expect(sheet.wires().filter((wire) => segmentCrossesBox(wire, r4))).toEqual([]);

		// Reference and Value placed below R1 stay below it when R1 moves.
		await editor.moveField({ ref: "R1", side: "below" });
		const fieldAt = async (): Promise<{ x: number; y: number }> => {
			const doc = await openSchematic(project.kicadSchematic);
			const node = doc.items("symbol").find((entry) => doc.placed(entry).ref === "R1");
			const property = children(node ?? { kind: "list", tag: "", children: [] }, "property").find((entry) => stringValue(entry) === "Reference");
			return { x: numberValue(child(property ?? { kind: "list", tag: "", children: [] }, "at"), 0) ?? NaN, y: numberValue(child(property ?? { kind: "list", tag: "", children: [] }, "at"), 1) ?? NaN };
		};
		const before = await fieldAt();
		const r1 = (await openSchematic(project.kicadSchematic)).symbols().find((symbol) => symbol.ref === "R1");
		await editor.moveSymbol({ ref: "R1", at: { x: (r1?.at.x ?? 0) + 2.54, y: (r1?.at.y ?? 0) + 5.08 }, dragWires: true });
		const after = await fieldAt();
		expect(after.x - before.x).toBeCloseTo(2.54);
		expect(after.y - before.y).toBeCloseTo(5.08);

		// Label soup and crowded text are found on the plot.
		await editor.addSymbol({ ref: "R5", ipn: "RES-0603-1K00", at: { x: 50.8, y: 160.02 } });
		await editor.label({ net: "NETA", at: "R5.1" });
		await editor.label({ net: "NETB", at: "R5.2" });
		await editor.addSymbol({ ref: "R7", ipn: "RES-0603-1K00", at: { x: 101.6, y: 160.02 } });
		await editor.addSymbol({ ref: "R8", ipn: "RES-0603-1K00", at: { x: 104.14, y: 160.02 } });
		const report = await layoutReport(project, environment);
		const codes = report.issues.map((issue) => `${issue.code}:${issue.key}`);
		expect(codes.some((code) => code.startsWith("label-island") && code.includes("R5"))).toBe(true);
		expect(codes.some((code) => code.startsWith("text-over-symbol") && code.includes("R7") && code.includes("R8"))).toBe(true);
		expect(report.issues.filter((issue) => issue.code === "diagonal-wire" || issue.code === "wire-over-symbol")).toEqual([]);
	}, 120_000);
});
