import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ProjectPaths, ToolContext } from "@eisler/contracts";
import { serialize } from "@eisler/kicad-core";
import type { Netlist } from "@eisler/kicad-runner";
import { describe, expect, test } from "vitest";
import { createSchematicEditor, createToolPackage, describeSchematic, findSpace, listPins, ObstructionError, openProjectSchematics, openSchematic } from "../src/index.js";
import type { Changed, Rotation, SchematicEditor } from "../src/index.js";
import { corpus, DEMO, deps, freshProject } from "./fixture.js";

const withKicad = describe.skipIf(!corpus);

/** `{ "GND": ["D1.1", "J1.3"] }` with nodes sorted, for exact comparison. */
function netMap(netlist: Netlist): Record<string, string[]> {
	return Object.fromEntries(netlist.nets.map((net) => [net.name, net.nodes.map((node) => `${node.ref}.${node.pin}`).sort()]).sort(([a], [b]) => String(a).localeCompare(String(b))));
}

function schematicTexts(project: ProjectPaths): Record<string, string> {
	const files = readdirSync(project.kicad).filter((name) => name.endsWith(".kicad_sch"));
	return Object.fromEntries(files.map((name) => [name, readFileSync(path.join(project.kicad, name), "utf8")]));
}

/** The acceptance design: connector, two resistors, an LED, power symbols, wires, one label, and a child sheet. */
async function buildDesign(editor: SchematicEditor): Promise<Changed[]> {
	const results: Changed[] = [];
	const step = async (call: Promise<Changed>): Promise<void> => void results.push(await call);
	await step(editor.createProject({ title: "Acceptance", company: "Eisler", revision: "A" }));
	await step(editor.addSymbol({ ref: "J1", ipn: "CON-HDR-1X03", at: { x: 50.8, y: 76.2 }, mirror: "y" }));
	await step(editor.addSymbol({ ref: "R1", ipn: "RES-0603-1K00", at: { x: 76.2, y: 73.66 }, rotation: 90 }));
	await step(editor.addSymbol({ ref: "D1", ipn: "LED-0603-RED", at: { x: 96.52, y: 73.66 }, rotation: 180 }));
	await step(editor.addSymbol({ ref: "R2", ipn: "RES-0603-1K00", at: { x: 76.2, y: 96.52 } }));
	await step(editor.connect({ from: "J1.1", to: "R1.1" }));
	await step(editor.connect({ from: "R1.2", to: "D1.A" }));
	await step(editor.addPower({ net: "GND", at: "D1.K" }));
	await step(editor.connect({ from: "J1.3", to: { x: 73.66, y: 78.74 } }));
	await step(editor.addPower({ net: "GND", at: { x: 73.66, y: 78.74 } }));
	// Hung below the wire and clear of GND: upright, its text would print over the SIG label, which is reported.
	await step(editor.addPower({ net: "PWR_FLAG", at: { x: 66.04, y: 78.74 }, rotation: 180 }));
	await step(editor.label({ net: "SIG", at: "J1.2" }));
	await step(editor.label({ net: "SIG", at: "R2.1" }));
	await step(editor.addPower({ net: "GND", at: "R2.2" }));
	await step(editor.addText({ text: "LED indicator", at: { x: 50.8, y: 60.96 }, key: "block-title" }));
	// Child sheet: two unannotated resistors in series from the hierarchical pin to ground.
	await step(editor.addSheet({ name: "led", at: { x: 127, y: 60.96 } }));
	await step(editor.addSymbol({ ref: "R?", ipn: "RES-0603-1K00", sheet: "led", at: { x: 76.2, y: 50.8 } }));
	await step(editor.addSymbol({ ref: "R?", ipn: "RES-0603-1K00", sheet: "led", at: { x: 76.2, y: 71.12 } }));
	await step(editor.annotate());
	await step(editor.label({ net: "DRIVE", at: "R3.1", kind: "hierarchical", shape: "input" }));
	await step(editor.connect({ from: "R3.2", to: "R4.1" }));
	await step(editor.addPower({ net: "GND", at: "R4.2" }));
	await step(editor.label({ net: "SIG", at: "led.DRIVE" }));
	await step(editor.setTitleBlock({ sheet: "led", title: "LED driver" }));
	return results;
}

const EXPECTED_NETS = {
	"/SIG": ["J1.2", "R2.1", "R3.1"],
		GND: ["D1.1", "J1.3", "R2.2", "R4.2"],
	"Net-(D1-A)": ["D1.2", "R1.2"],
	"Net-(J1-Pin_1)": ["J1.1", "R1.1"],
	"Net-(R3-Pad2)": ["R3.2", "R4.1"],
};

withKicad("reading KiCad 10 files", () => {
	test("the demo sheets read with the counts in the file and round-trip unchanged", async () => {
		const file = path.join(DEMO, "pic_programmer.kicad_sch");
		const doc = await openSchematic(file);
		expect([doc.symbols().length, doc.wires().length, doc.junctions().length, doc.labels().length]).toEqual([105, 131, 26, 10]);
		expect(doc.sheets().map((sheet) => [sheet.name, sheet.file, sheet.pins.length])).toEqual([["pic_sockets", "pic_sockets.kicad_sch", 4]]);
		expect(serialize(doc.root)).toBe(readFileSync(file, "utf8"));
		const child = await openSchematic(path.join(DEMO, "pic_sockets.kicad_sch"));
		expect(child.labels().filter((label) => label.kind === "hierarchical")).toHaveLength(4);
		expect(child.symbols().every((symbol) => symbol.pins.length > 0)).toBe(true);
		expect(serialize(child.root)).toBe(readFileSync(path.join(DEMO, "pic_sockets.kicad_sch"), "utf8"));
	});
});

withKicad("building a schematic from nothing", () => {
	const project = corpus ? freshProject("acceptance") : (undefined as never);
	const environment = deps();
	const editor = createSchematicEditor(project, environment);

	test("KiCad's netlist has exactly the intended nets and ERC has no errors (wires, label, power, hierarchy)", async () => {
		const results = await buildDesign(editor);
		expect(results.every((result) => result.changed)).toBe(true);
		expect(results.flatMap((result) => result.warnings)).toEqual([]);

		const netlist = await environment.kicad.netlist(project.kicadSchematic);
		expect(netMap(netlist)).toEqual(EXPECTED_NETS);
		const child = netlist.components.filter((component) => component.sheetPath === "/led/").map((component) => component.ref);
		expect(child.sort()).toEqual(["R3", "R4"]);
		expect(netlist.components.find((component) => component.ref === "R1")?.fields).toMatchObject({ IPN: "RES-0603-1K00", MPN: "RC0603FR-071KL", Manufacturer: "Yageo" });
		expect(netlist.components.find((component) => component.ref === "R1")?.footprint).toBe("eisler:R_0603_1608Metric");

		const erc = await environment.kicad.erc(project.kicadSchematic);
		expect(erc.issues.filter((issue) => issue.severity === "error")).toEqual([]);
		expect(erc.issues.map((issue) => issue.code).filter((code) => code.startsWith("lib_symbol"))).toEqual([]);
	});

	test("running the same build again changes no file", async () => {
		const before = schematicTexts(project);
		const results = await buildDesign(editor);
		expect(results.filter((result) => result.changed)).toEqual([]);
		expect(schematicTexts(project)).toEqual(before);
	});

	test("KiCad re-saves the files unchanged apart from the generator line", async () => {
		const copy = path.join(project.root, "resaved");
		cpSync(project.kicad, copy, { recursive: true });
		for (const [name, text] of Object.entries(schematicTexts(project))) {
			await environment.kicad.upgrade(path.join(copy, name), { force: true });
			expect(readFileSync(path.join(copy, name), "utf8")).toBe(text.replace('(generator "eisler")', '(generator "eeschema")'));
		}
	});

	test("a wire forced across a component body is refused and nothing is written", async () => {
		const before = schematicTexts(project);
		// Via points fix the route, so the router does not look for a way around.
		const attempt = editor.connect({ from: { x: 76.2, y: 66.04 }, to: { x: 76.2, y: 81.28 }, via: [{ x: 76.2, y: 73.66 }] });
		await expect(attempt).rejects.toBeInstanceOf(ObstructionError);
		await expect(attempt).rejects.toMatchObject({ obstruction: { kind: "body", what: "R1" } });
		await expect(editor.connect({ from: { x: 55.88, y: 68.58 }, to: { x: 55.88, y: 83.82 }, via: [{ x: 55.88, y: 76.2 }] })).rejects.toMatchObject({ obstruction: { kind: "pin", what: "J1.1" } });
		expect(schematicTexts(project)).toEqual(before);
	});

	test("find-space returns a rectangle that overlaps nothing", async () => {
		const box = await findSpace(project, { w: 40, h: 30 });
		expect(box).toBeDefined();
		if (!box) return;
		const { root } = await openProjectSchematics(project);
		const inside = (point: { x: number; y: number }): boolean => point.x >= box.x1 && point.x <= box.x2 && point.y >= box.y1 && point.y <= box.y2;
		const points = [...root.symbols().flatMap((symbol) => [symbol.at, ...symbol.pins.map((pin) => pin.at)]), ...root.wires().flatMap((wire) => [wire.from, wire.to]), ...root.labels().map((label) => label.at)];
		expect(points.filter(inside)).toEqual([]);
		const sheet = root.sheets()[0];
		expect(sheet && box.x1 < sheet.at.x + sheet.size.w && sheet.at.x < box.x2 && box.y1 < sheet.at.y + sheet.size.h && sheet.at.y < box.y2).toBe(false);
		expect(box.x2 - box.x1).toBeCloseTo(40);
		await expect(findSpace(project, { w: 400, h: 30 })).resolves.toBeUndefined();
	});

	test("describe lists a floating pin and a part without IPN; the tools report errors as results", async () => {
		await editor.addSymbol({ ref: "R9", symbol: "R", at: { x: 152.4, y: 127 } });
		await editor.addSymbol({ ref: "U1", ipn: "IC-LM358", at: { x: 101.6, y: 127 }, unit: 1 });
		await editor.noConnect({ pin: "U1.1" });
		const summary = await describeSchematic(project, environment);
		expect(summary.unconnectedPins).toEqual(expect.arrayContaining(["R9.1", "R9.2", "U1.2", "U1.3"]));
		expect(summary.unconnectedPins).not.toContain("U1.1");
		expect(summary.unconnectedPins).not.toContain("R1.1");
		expect(summary.missingIpn).toEqual(["R9"]);
		expect(summary.nets.find((net) => net.name === "/SIG")?.nodes.sort()).toEqual(EXPECTED_NETS["/SIG"]);
		expect(summary.sheets.map((sheet) => [sheet.name, sheet.symbolCount])).toEqual([["/", 10], ["/led/", 3]]);
		expect((await listPins(project, environment, "J1")).map((pin) => [pin.pin, pin.net])).toEqual([["J1.1", "Net-(J1-Pin_1)"], ["J1.2", "/SIG"], ["J1.3", "GND"]]);

		const tools = createToolPackage(environment).tools;
		const context = { project, signal: new AbortController().signal, progress: () => undefined } as unknown as ToolContext;
		const call = (name: string, args: unknown) => (tools.find((tool) => tool.name === name) as { execute(args: unknown, context: ToolContext): Promise<{ text: string; isError?: boolean; images?: { path: string }[]; changed?: { path: string }[] }> }).execute(args, context);
		expect(tools.map((tool) => tool.name)).toHaveLength(21);
		const missing = await call("sch_add_power", { net: "+3V3", at: { x: 25.4, y: 25.4 } });
		expect(missing.isError).toBe(true);
		expect(missing.text).toContain('library_sync({ extraSymbols: ["+3V3"] })');
		const refused = await call("sch_connect", { from: { x: 76.2, y: 66.04 }, to: { x: 76.2, y: 81.28 }, via: [{ x: 76.2, y: 73.66 }] });
		expect(refused).toMatchObject({ isError: true, data: { obstruction: { what: "R1" } } });
		const moved = await call("sch_move_symbol", { ref: "R9", at: { x: 157.48, y: 127 }, render: true });
		expect(moved.isError).toBeUndefined();
		expect(moved.changed?.[0]?.path).toBe("kicad/demo.kicad_sch");
		expect(moved.images?.[0] && existsSync(moved.images[0].path)).toBe(true);
		expect((await call("sch_describe", {})).text).toContain("Unconnected pins: ");
	});
});

withKicad("orientation", () => {
	test("every rotation, with one symbol mirrored, gives the same netlist", async () => {
		const environment = deps();
		const nets: Record<string, string[]>[] = [];
		for (const rotation of [0, 90, 180, 270] as Rotation[]) {
			const project = freshProject(`rotation-${rotation}`);
			const editor = createSchematicEditor(project, environment);
			await editor.createProject({ title: `Rotation ${rotation}` });
			await editor.addSymbol({ ref: "J1", ipn: "CON-HDR-1X03", at: { x: 50.8, y: 50.8 }, rotation });
			await editor.addSymbol({ ref: "R1", ipn: "RES-0603-1K00", at: { x: 101.6, y: 50.8 }, rotation });
			await editor.addSymbol({ ref: "D1", ipn: "LED-0603-RED", at: { x: 152.4, y: 50.8 }, rotation, mirror: rotation === 90 ? "y" : "x" });
			await editor.addSymbol({ ref: "U1", ipn: "IC-LM358", at: { x: 50.8, y: 101.6 }, rotation, mirror: "y" });
			for (const [net, pins] of Object.entries({ A: ["J1.1", "R1.1", "U1.3"], B: ["R1.2", "D1.A", "U1.1"], C: ["J1.2", "U1.-"] })) {
				for (const pin of pins) await editor.label({ net, at: pin });
			}
			for (const pin of ["J1.3", "D1.K"]) await editor.addPower({ net: "GND", at: pin });
			nets.push(netMap(await environment.kicad.netlist(project.kicadSchematic)));
		}
		expect(nets[0]).toEqual({ "/A": ["J1.1", "R1.1", "U1.3"], "/B": ["D1.2", "R1.2", "U1.1"], "/C": ["J1.2", "U1.2"], GND: ["D1.1", "J1.3"] });
		for (const other of nets.slice(1)) expect(other).toEqual(nets[0]);
	});
});

withKicad("editing what exists", () => {
	test("move with dragged wires, T-junctions, and removals leave a consistent drawing", async () => {
		const project = freshProject("edits");
		const editor = createSchematicEditor(project, deps());
		const root = async () => (await openProjectSchematics(project)).root;
		await editor.createProject({ title: "Edits" });
		await editor.addSymbol({ ref: "R1", ipn: "RES-0603-1K00", at: { x: 50.8, y: 50.8 } });
		await editor.addSymbol({ ref: "R2", ipn: "RES-0603-1K00", at: { x: 50.8, y: 76.2 } });
		await editor.connect({ from: "R1.2", to: "R2.1" });
		await editor.label({ net: "X", at: "R1.1" });

		const moved = await editor.moveSymbol({ ref: "R2", at: { x: 50.8, y: 81.28 }, dragWires: true });
		expect(moved.warnings).toEqual([]);
		expect((await root()).wires().map((wire) => [wire.from.y, wire.to.y])).toContainEqual([54.61, 77.47]);

		// A wire ending on the middle of another splits it and gets a junction; a fourth wire there is refused.
		await editor.connect({ from: { x: 50.8, y: 66.04 }, to: { x: 63.5, y: 66.04 } });
		expect((await root()).junctions()).toEqual([{ x: 50.8, y: 66.04 }]);
		expect((await root()).wires()).toHaveLength(4);
		await expect(editor.connect({ from: { x: 38.1, y: 66.04 }, to: { x: 50.8, y: 66.04 } })).rejects.toMatchObject({ obstruction: { kind: "four-way" } });

		await editor.removeWire({ at: { x: 58.42, y: 66.04 } });
		expect((await root()).junctions()).toEqual([]);
		await editor.removeLabel({ net: "X" });
		expect((await root()).labels()).toEqual([]);
		expect((await root()).wires()).toHaveLength(2); // the stub sch_label drew is gone, so no wire dangles
		const removed = await editor.removeSymbol({ ref: "R1", cascade: true });
		expect(removed.warnings).toHaveLength(1); // the wire on to R2 is kept and reported
		expect((await root()).symbols().map((symbol) => symbol.ref)).toEqual(["R2"]);
		expect((await root()).wires()).toHaveLength(2); // the label's stub went with the label
		await editor.setFields({ ref: "R2", value: "2k2", dnp: true, fields: { "Sim.Device": "R" } });
		expect((await root()).symbols()[0]).toMatchObject({ value: "2k2", dnp: true, fields: { "Sim.Device": "R", IPN: "RES-0603-1K00" } });
		expect((await deps().kicad.loadCheck(project.kicadSchematic)).status).toBe("pass");
	});
});

withKicad("guards against silent connections and half-written projects", () => {
	test("a second power net, a stub onto a neighbour and a pin dropped on a pin or wire are refused or reported", async () => {
		const project = freshProject("guards");
		const environment = deps();
		const editor = createSchematicEditor(project, environment);
		await editor.createProject({ title: "Guards", paper: "A3" });
		expect((await editor.createProject({ title: "Guards" })).changed).toBe(false); // paper stays A3

		await editor.addSymbol({ ref: "R1", ipn: "RES-0603-1K00", at: { x: 50.8, y: 50.8 } });
		const onPin = await editor.addSymbol({ ref: "R2", ipn: "RES-0603-1K00", at: { x: 50.8, y: 58.42 } });
		expect(onPin.warnings.join(" ")).toContain("Pin R2.1 sits exactly on pin R1.2");
		await editor.connect({ from: { x: 76.2, y: 40.64 }, to: { x: 101.6, y: 40.64 } });
		const onWire = await editor.addSymbol({ ref: "R5", ipn: "RES-0603-1K00", at: { x: 88.9, y: 44.45 } });
		expect(onWire.warnings.join(" ")).toContain("Pin R5.1 sits on the middle of a wire");

		await editor.addPower({ net: "GND", at: "R2.2" });
		const before = schematicTexts(project);
		await expect(editor.addPower({ net: "+5V", at: "R2.2" })).rejects.toThrow(/short the nets "GND".*"\+5V"/);
		await editor.addPower({ net: "+5V", at: { x: 127, y: 76.2 } });
		await editor.addPower({ net: "GND", at: { x: 139.7, y: 76.2 } });
		const twoRails = schematicTexts(project);
		await expect(editor.connect({ from: { x: 127, y: 76.2 }, to: { x: 139.7, y: 76.2 } })).rejects.toThrow(/short the nets/);
		expect(schematicTexts(project)).toEqual(twoRails);
		expect(twoRails).not.toEqual(before);

		await editor.addSymbol({ ref: "R3", ipn: "RES-0603-1K00", at: { x: 101.6, y: 101.6 }, rotation: 90 });
		await editor.addSymbol({ ref: "R4", ipn: "RES-0603-1K00", at: { x: 111.76, y: 101.6 }, rotation: 90 });
		await expect(editor.label({ net: "X", at: "R3.2" })).rejects.toMatchObject({ obstruction: { kind: "pin", what: "R4.1" } });
		await expect(editor.label({ net: "X", at: "R3.2", stubMm: 0 })).resolves.toMatchObject({ changed: true });

		const netlist = netMap(await environment.kicad.netlist(project.kicadSchematic));
		expect(netlist.GND).toEqual(["R2.2"]);
		expect(netlist["+5V"]).toBeUndefined(); // on no pin; above all not merged with GND
		expect((await editor.removeSymbol({ ref: "R9" })).changed).toBe(false); // removing what is gone is not an error
	});

	test("an interrupted sch_add_sheet is repaired by running it again, whichever file was written", async () => {
		const project = freshProject("crash");
		const environment = deps();
		const editor = createSchematicEditor(project, environment);
		await editor.createProject({ title: "Crash" });
		const rootBefore = readFileSync(project.kicadSchematic, "utf8");
		const addSheet = () => editor.addSheet({ name: "late", at: { x: 127, y: 50.8 } });
		await addSheet();
		const complete = schematicTexts(project);
		const childFile = path.join(project.kicad, "late.kicad_sch");

		rmSync(childFile); // the parent was written, the child was not
		await expect(describeSchematic(project, environment)).rejects.toThrow(/sch_add_sheet/);
		expect((await addSheet()).files).toEqual(["kicad/late.kicad_sch"]);
		expect(schematicTexts(project)).toEqual(complete);

		writeFileSync(project.kicadSchematic, rootBefore); // the child was written, the parent was not
		await addSheet();
		expect(schematicTexts(project)).toEqual(complete);
		expect((await environment.kicad.loadCheck(project.kicadSchematic)).status).toBe("pass");
	});

	test("write tools anchor their change on the sheet path KiCad uses, at the written position", async () => {
		const project = freshProject("anchors");
		const environment = deps();
		const tools = createToolPackage(environment).tools;
		const context = { project, signal: new AbortController().signal, progress: () => undefined } as unknown as ToolContext;
		const call = async (name: string, args: unknown) => {
			const tool = tools.find((candidate) => candidate.name === name) as { execute(args: unknown, context: ToolContext): Promise<{ text: string; isError?: boolean; changed?: unknown[] }> };
			const result = await tool.execute(args, context);
			expect(result.isError, result.text).toBeUndefined();
			return result.changed;
		};
		await call("sch_create_project", { title: "Anchors" });
		expect(await call("sch_add_sheet", { name: "Power Stage", at: { x: 200, y: 50.8 } })).toEqual([
			{ path: "kicad/demo.kicad_sch", anchor: { kind: "point", x: 199.39, y: 50.8, sheet: "/" } },
			{ path: "kicad/power-stage.kicad_sch" },
		]);
		await call("sch_add_sheet", { name: "inner", parent: "Power Stage", at: { x: 50.8, y: 50.8 } });
		const inner = (x: number, y: number) => [{ path: "kicad/inner.kicad_sch", anchor: { kind: "point", x, y, sheet: "/Power Stage/inner/" } }];
		expect(await call("sch_add_symbol", { ref: "R10", ipn: "RES-0603-1K00", sheet: "inner", at: { x: 101.6, y: 101.6 } })).toEqual(inner(101.6, 101.6));
		expect(await call("sch_move_symbol", { ref: "R10", at: { x: 104.14, y: 101.6 } })).toEqual(inner(104.14, 101.6));
		expect(await call("sch_add_power", { net: "GND", at: "R10.2" })).toEqual(inner(104.14, 107.95));
		expect(await call("sch_label", { net: "N", at: "R10.1" })).toEqual(inner(104.14, 95.25));
	});
});
