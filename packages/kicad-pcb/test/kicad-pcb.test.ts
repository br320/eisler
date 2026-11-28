import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CheckContext, CheckIssue, CheckResult } from "@eisler/contracts";
import { libraryPaths, workspacePaths } from "@eisler/contracts";
import { serialize } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import { checkData } from "@eisler/kicad-runner";
import { createBoardEditor, createChecks, createToolPackage, describeBoard, netConnectivity, openBoard, withDrcFeedback } from "../src/index.js";
import { Board } from "../src/board.js";
import { boardProject, corpus, DEMO_BOARD, demoProject, deps, emptyProject, kicad, scratch, TMP } from "./fixture.js";

const withoutGenerator = (text: string): string => text.replace(/\(generator "[^"]*"\)/, "(generator)");
const parity = (result: CheckResult): readonly CheckIssue[] => result.issues.filter((_, index) => checkData(result)?.violations[index]?.list === "schematic_parity");
const ofType = (result: CheckResult, type: string): readonly CheckIssue[] => result.issues.filter((issue) => issue.code === type);

const M3_SQUARE = {
	shape: { kind: "rect" as const, x: 100, y: 100, w: 36, h: 36, cornerRadius: 4 },
	cutouts: [[102.75, 102.75], [133.25, 102.75], [102.75, 133.25], [133.25, 133.25]].map(([x, y]) => ({ kind: "circle" as const, center: { x: x as number, y: y as number }, radius: 1.6 })),
};

describe.skipIf(!corpus)("kicad-pcb against KiCad 10", () => {
	it("reads the demo board and round-trips it untouched", async () => {
		const copy = path.join(scratch("read"), "pic_programmer.kicad_pcb");
		cpSync(DEMO_BOARD, copy);
		const board = await openBoard(copy);
		expect(board.footprints()).toHaveLength(63);
		expect(board.tracks()).toHaveLength(370);
		expect(board.vias()).toHaveLength(6);
		expect(board.zones()).toHaveLength(1);
		expect(board.outline().closed).toBe(true);
		expect(board.outline().bbox).toEqual({ x1: 73.66, y1: 40.64, x2: 233.68, y2: 139.7 });
		expect(board.copperLayers()).toEqual(["F.Cu", "B.Cu"]);
		const loaded = await Board.load(copy);
		expect(loaded.text()).toBe(readFileSync(DEMO_BOARD, "utf8"));
		expect(await loaded.save()).toBe(false);
	});

	it("creates boards KiCad re-saves unchanged, with a closed outline", async () => {
		for (const copperLayers of [2, 4] as const) {
			const project = emptyProject(`create-${copperLayers}`);
			const editor = createBoardEditor(project, deps());
			expect((await editor.createBoard({ copperLayers, thicknessMm: 1.6, title: "Test", revision: "A" })).changed).toBe(true);
			expect((await editor.setOutline(M3_SQUARE)).changed).toBe(true);
			expect((await editor.createBoard({ copperLayers, thicknessMm: 1.6, title: "Test", revision: "A" })).changed).toBe(false);
			expect((await editor.setOutline(M3_SQUARE)).changed).toBe(false);
			const written = readFileSync(project.kicadBoard, "utf8");
			await kicad().upgrade(project.kicadBoard, { force: true });
			expect(withoutGenerator(readFileSync(project.kicadBoard, "utf8"))).toBe(withoutGenerator(written));
			const board = await openBoard(project.kicadBoard);
			expect(board.copperLayers()).toHaveLength(copperLayers);
			expect(board.outline().closed).toBe(true);
			expect(board.outline().loops).toHaveLength(5);
			const stats = await kicad().boardStats(project.kicadBoard);
			expect(stats.hasOutline).toBe(true);
			expect(stats.widthMm).toBeCloseTo(36, 3);
			expect(stats.heightMm).toBeCloseTo(36, 3);
			// 36 × 36 less what the four rounded corners cut off; KiCad's figure does not subtract the holes.
			expect(Math.abs((stats.areaMm2 ?? 0) - (36 * 36 - (4 - Math.PI) * 16))).toBeLessThan(0.1);
		}
	});

	it("brings the schematic onto the board with clean parity, idempotently", async () => {
		const project = await demoProject("sync");
		const editor = createBoardEditor(project, deps());
		await editor.createBoard({ copperLayers: 2, thicknessMm: 1.6 });
		await editor.setOutline({ shape: { kind: "rect", x: 50, y: 40, w: 160, h: 100 } });
		const first = await editor.syncFromSchematic();
		expect(first.added).toHaveLength(63);
		const drc = await kicad().drc(project.kicadBoard, { parity: true });
		expect(drc.status).not.toBe("error");
		expect(parity(drc).map((issue) => issue.message)).toEqual([]);
		const second = await editor.syncFromSchematic();
		expect(second).toMatchObject({ changed: false, added: [], removed: [], netChanges: 0 });
		expect(ofType(drc, "lib_footprint_issues")).toEqual([]);

		// A symbol that disappears from the schematic takes its footprint with it.
		const schematic = readFileSync(project.kicadSchematic, "utf8");
		const start = schematic.indexOf("\n\t(symbol", schematic.indexOf('(lib_symbols'));
		const r1 = schematic.indexOf('(property "Reference" "R1"');
		const begin = schematic.lastIndexOf("\n\t(symbol\n", r1);
		const end = schematic.indexOf("\n\t)\n", r1) + "\n\t)".length;
		expect(start).toBeGreaterThan(0);
		writeFileSync(project.kicadSchematic, schematic.slice(0, begin) + schematic.slice(end));
		const third = await editor.syncFromSchematic();
		expect(third.removed).toEqual(["R1"]);
		expect((await openBoard(project.kicadBoard)).footprints()).toHaveLength(62);

		// A library footprint corrected after the sync reaches the board, at the pose the part has there.
		const r9 = async () => (await openBoard(project.kicadBoard)).footprints().find((footprint) => footprint.ref === "R9");
		await editor.place([{ ref: "R9", at: { x: 80, y: 60 }, rotation: 45, side: "back", lock: true }]);
		await editor.zone({ net: "GND", layers: ["B.Cu"], outline: [{ x: 60, y: 100 }, { x: 70, y: 100 }, { x: 70, y: 110 }, { x: 60, y: 110 }], name: "resave" });
		await editor.fillZones(); // KiCad saves the board, rewriting the part at 45°
		expect(await editor.syncFromSchematic()).toMatchObject({ changed: false, warnings: [] });
		const libraryFile = path.join(project.kicadLib, "eisler.pretty", `${(await r9())?.libId.split(":")[1]}.kicad_mod`);
		writeFileSync(libraryFile, readFileSync(libraryFile, "utf8").replace(/(\(pad "1"[\s\S]*?\(size )1\.6 1\.6\)/, "$12 2)"));
		const refreshed = await editor.syncFromSchematic();
		expect(refreshed.changed).toBe(true);
		expect(refreshed.warnings.filter((warning) => /replaced by the library's version/.test(warning))).toHaveLength(20);
		expect(await r9()).toMatchObject({ at: { x: 80, y: 60 }, rotation: 45, side: "back", locked: true });
		expect((await r9())?.pads.find((pad) => pad.number === "1")?.size).toEqual({ x: 2, y: 2 });
		expect(ofType(await kicad().drc(project.kicadBoard, { parity: true, relativeTo: project.root }), "lib_footprint_mismatch")).toEqual([]);
		expect(await editor.syncFromSchematic()).toMatchObject({ changed: false, warnings: [] });
	});

	it("routes a net by hand with DRC feedback, and refuses a pad of another net", async () => {
		const project = await boardProject("route");
		const editor = createBoardEditor(project, deps());
		const net = "Net-(D8-A)";
		await editor.place([{ ref: "R9", at: { x: 80, y: 60 } }, { ref: "D8", at: { x: 110, y: 60 } }]);
		const routed = await withDrcFeedback(project, deps(), { net }, async () => {
			const first = await editor.route({ net, layer: "F.Cu", widthMm: 0.25, points: ["R9.2", { x: 95, y: 60 }], key: "d8a-top" });
			await editor.via({ net, at: { x: 95, y: 60 }, key: "d8a-via" });
			await editor.route({ net, layer: "B.Cu", widthMm: 0.25, points: [{ x: 95, y: 60 }, { x: 95, y: 65 }, { x: 112.54, y: 65 }, "D8.2"], key: "d8a-bottom" });
			return first;
		});
		expect(routed.result).toMatchObject({ changed: true, segments: 1, lengthMm: 4.84 });
		expect(routed.drc.unconnected).toBe(0);
		expect(routed.drc.added.map((issue) => issue.message)).toEqual([]);
		expect(routed.drc.unconnectedAfter).toBe(routed.drc.unconnectedBefore - 1);
		expect(netConnectivity(await Board.load(project.kicadBoard)).find((entry) => entry.name === net)?.airwires).toEqual([]);

		// The same calls again change nothing; a keyed route is replaced, not duplicated.
		expect((await editor.route({ net, layer: "F.Cu", widthMm: 0.25, points: ["R9.2", { x: 95, y: 60 }], key: "d8a-top" })).changed).toBe(false);
		expect((await editor.via({ net, at: { x: 95, y: 60 }, key: "d8a-via" })).changed).toBe(false);
		const tracksBefore = (await openBoard(project.kicadBoard)).tracks().length;
		await editor.route({ net, layer: "B.Cu", widthMm: 0.25, points: [{ x: 95, y: 60 }, { x: 95, y: 65 }, { x: 112.54, y: 65 }, "D8.2"], key: "d8a-bottom" });
		expect((await openBoard(project.kicadBoard)).tracks()).toHaveLength(tracksBefore);

		// 0.1 mm beside the bottom track, another net: the delta names the clearance violation.
		const tool = (name: string) => createToolPackage(deps()).tools.find((entry) => entry.name === name) as unknown as { execute(args: unknown, context: unknown): Promise<{ text: string; isError?: boolean; images?: { path: string }[]; data?: { drc?: { added: { code: string }[] } } }> };
		const context = { project, library: libraryPaths(workspacePaths(path.join(TMP, "route"))), stageKey: "routing", caller: { role: "generator" }, signal: new AbortController().signal, progress: () => undefined };
		const close = await tool("pcb_route").execute({ net: "Net-(D9-A)", layer: "B.Cu", widthMm: 0.25, points: [{ x: 97, y: 65.35 }, { x: 110, y: 65.35 }], render: true }, context);
		expect(close.isError).toBeUndefined();
		expect(close.data?.drc?.added.map((issue) => issue.code)).toContain("clearance");
		expect(close.text).toMatch(/\+ \[error\] clearance at \(/);
		expect(close.images?.[0]?.path).toMatch(/\.png$/);
		expect(readFileSync(close.images?.[0]?.path as string).subarray(1, 4).toString()).toBe("PNG");

		const refused = await tool("pcb_route").execute({ net, layer: "F.Cu", points: ["R9.1", "D8.2"] }, context);
		expect(refused.isError).toBe(true);
		expect(refused.text).toMatch(/Pad R9\.1 is on net ".+", not "Net-\(D8-A\)"/);

		// The read tools answer from the same board.
		expect((await tool("pcb_list_pads").execute({ ref: "D8" }, context)).text).toContain('D8.2 net "Net-(D8-A)" at (112.54, 60)');
		expect((await tool("pcb_measure").execute({ a: "R9.2", b: "D8.2" }, context)).text).toMatch(/centres 22\.38 mm apart/);
		expect((await tool("pcb_describe").execute({ net }, context)).text).toMatch(/3 track segment|4 track segment/);
		expect((await tool("pcb_airwires").execute({}, context)).text).toMatch(/open connection\(s\) in \d+ net/);
		const render = await tool("pcb_render").execute({ around: "D8", marginMm: 6, airwires: true }, context);
		expect(render.isError).toBeUndefined();
		expect((await tool("pcb_render").execute({ out: "/etc/x.png" }, context)).isError).toBe(true);
		const summary = await describeBoard(project, deps());
		expect(summary.outline).toMatchObject({ widthMm: 160, heightMm: 100, areaMm2: 16000, closed: true });
		expect(summary.footprints.filter((footprint) => footprint.placed).map((footprint) => footprint.ref)).toEqual(["D8", "R9"]);
	});

	it("pours a zone that KiCad fills, and keeps annotations stable through a KiCad save", async () => {
		const project = await boardProject("zone");
		const editor = createBoardEditor(project, deps());
		await editor.place([{ ref: "D8", at: { x: 110, y: 60 } }, { ref: "C2", at: { x: 70, y: 100 }, lock: true }]);
		const edits = [
			() => editor.zone({ net: "GND", layers: ["B.Cu"], outline: "board", name: "gnd-bottom" }),
			() => editor.keepout({ name: "antenna", layers: ["F.Cu", "B.Cu"], outline: [{ x: 190, y: 45 }, { x: 205, y: 45 }, { x: 205, y: 60 }, { x: 190, y: 60 }], no: ["tracks", "copperpour"] }),
			() => editor.text({ key: "rev", text: "REV A", at: { x: 60, y: 45 }, layer: "F.SilkS" }),
			() => editor.text({ key: "back", text: "BOTTOM", at: { x: 60, y: 50 }, layer: "B.SilkS", sizeMm: 1.5, rotation: 90 }),
			() => editor.dimension({ key: "width", from: { x: 50, y: 40 }, to: { x: 210, y: 40 }, offsetMm: -5 }),
			() => editor.dimension({ key: "height", from: { x: 50, y: 40 }, to: { x: 50, y: 140 }, offsetMm: 5 }),
			() => editor.moveRefText({ ref: "D8", at: { x: 111, y: 55 }, rotation: 0 }),
			() => editor.via({ net: "GND", at: { x: 150, y: 100 } }),
			() => editor.route({ net: "GND", layer: "F.Cu", points: ["D8.1", { x: 110, y: 70 }, { x: 120, y: 80 }] }),
		];
		for (const edit of edits) expect((await edit()).changed).toBe(true);
		const filled = await withDrcFeedback(project, deps(), { net: "GND" }, () => editor.fillZones());
		expect(filled.result.changed).toBe(true);
		expect(readFileSync(project.kicadBoard, "utf8")).toContain("(filled_polygon");
		expect(filled.drc.added.filter((issue) => issue.severity === "error").map((issue) => issue.message)).toEqual([]);
		expect(filled.drc.unconnectedAfter).toBeLessThan(filled.drc.unconnectedBefore);
		const gnd = netConnectivity(await Board.load(project.kicadBoard)).find((net) => net.name === "GND");
		expect(gnd?.groups.find((group) => group.includes("D8.1"))).toContain("C2.2");
		expect((await editor.fillZones()).changed).toBe(false);

		// KiCad has now re-saved the board in its own order and form: every edit must still be a no-op.
		for (const edit of edits) expect((await edit()).changed).toBe(false);
		await expect(editor.place([{ ref: "C2", at: { x: 71, y: 100 } }])).rejects.toThrow(/C2 is locked/);
		expect((await editor.remove({ net: "GND", kinds: ["track", "via"] })).removed).toBe(3);
		expect((await editor.remove({ net: "GND", kinds: ["track", "via"] })).changed).toBe(false);
		await expect(editor.remove({})).rejects.toThrow(/at least one of/);
	});

	it("flips a footprint to the back exactly as pcbnew does", async () => {
		const project = await boardProject("flip");
		const editor = createBoardEditor(project, deps());
		await editor.place([{ ref: "D8", at: { x: 110, y: 60 } }, { ref: "R9", at: { x: 80, y: 60 }, rotation: 90 }, { ref: "U3", at: { x: 140, y: 80 }, rotation: 180 }]);
		const oracle = path.join(TMP, "flip", "oracle.kicad_pcb");
		const script = path.join(TMP, "flip", "flip.py");
		writeFileSync(script, ["import pcbnew, sys", "board = pcbnew.LoadBoard(sys.argv[1])", "for fp in board.GetFootprints():", "    if fp.GetReference() in sys.argv[3:]:", "        fp.Flip(fp.GetPosition(), pcbnew.FLIP_DIRECTION_LEFT_RIGHT)", "pcbnew.SaveBoard(sys.argv[2], board)", ""].join("\n"));
		execFileSync(path.join(TMP, "../../../bin/kicad-python"), [script, project.kicadBoard, oracle, "D8", "R9", "U3"], { stdio: "pipe" });

		const flipped = await withDrcFeedback(project, deps(), {}, () => editor.place([{ ref: "D8", at: { x: 110, y: 60 }, side: "back" }, { ref: "R9", at: { x: 80, y: 60 }, side: "back" }, { ref: "U3", at: { x: 140, y: 80 }, side: "back" }]));
		expect(flipped.result.placements.map((placement) => [placement.ref, placement.side, placement.rotation])).toEqual([["D8", "back", 180], ["R9", "back", 90], ["U3", "back", 0]]);
		const [mine, theirs] = [await Board.load(project.kicadBoard), await Board.load(oracle)];
		// KiCad sorts a footprint's graphics when it saves; compare the items as a set. The LED's `(point …)` is left
		// out: pcbnew 10.0.5 writes it at a wrong, absolute position after a flip.
		const items = (board: Board, ref: string): string[] => (board.footprintNode(ref)?.children ?? []).map((entry) => serialize(entry as List, { style: "compact" })).filter((text) => !text.startsWith("(point")).sort();
		for (const ref of ["D8", "R9", "U3"]) expect(items(mine, ref)).toEqual(items(theirs, ref));
		expect(flipped.drc.added.filter((issue) => issue.severity === "error").map((issue) => issue.message)).toEqual([]);
		expect(parity(await kicad().drc(project.kicadBoard, { parity: true })).map((issue) => issue.message)).toEqual([]);

		// And back again: the front placement is restored.
		await editor.place([{ ref: "R9", at: { x: 80, y: 60 }, side: "front" }]);
		expect((await openBoard(project.kicadBoard)).footprints().find((footprint) => footprint.ref === "R9")).toMatchObject({ side: "front", rotation: 90 });
	});

	it("keeps the fab rules in force and notices when KiCad would ignore them", async () => {
		const project = await boardProject("rules");
		const editor = createBoardEditor(project, deps());
		const wide = { name: "Wide", trackWidthMm: 0.4, clearanceMm: 0.5, viaDiameterMm: 0.8, viaDrillMm: 0.4 };
		await expect(editor.setRules({ netClasses: [{ ...wide, trackWidthMm: 0.1 }] })).rejects.toThrow(/below the fab minimum 0\.1397 mm \(fab rule trace\.outer-1oz\.min-width\)/);
		await expect(editor.setRules({ netClasses: [{ ...wide, viaDrillMm: 0.155 }] })).rejects.toThrow(/hole\.aspect-ratio/);
		await expect(editor.setRules({ netClasses: [wide], extraRules: '(rule "loose" (constraint clearance (min 0.1mm)))' })).rejects.toThrow(/rule "loose" sets clearance without a \(condition/);
		await expect(editor.setRules({ netClasses: [wide], extraRules: '(rule "broken" (constraint clearance (min 0.1mm))' })).rejects.toThrow(/not valid KiCad rule syntax/);
		// A condition does not make a rule harmless: it replaces the fab minimum for what it matches.
		const forWide = (rest: string): string => `(rule "r" (condition "A.NetClass == 'Wide'") ${rest})`;
		await expect(editor.setRules({ netClasses: [wide], extraRules: forWide("(constraint edge_clearance (min 0.01mm))") })).rejects.toThrow(/edge_clearance \(min 0\.01mm\) is below the fab minimum 0\.381 mm \(fab rule edge\.copper-inner\)/);
		await expect(editor.setRules({ netClasses: [wide], extraRules: forWide("(constraint hole_size (min 0.2mm))") })).rejects.toThrow(/below the fab minimum 0\.4572 mm/);
		await expect(editor.setRules({ netClasses: [wide], extraRules: forWide("(constraint clearance (min 8mil)) (severity ignore)") })).rejects.toThrow(/\(severity ignore\)/);
		// A rule file KiCad cannot parse (unknown constraint) passes our syntax check but not the probe.
		await expect(editor.setRules({ netClasses: [wide], extraRules: '(rule "odd" (condition "A.NetClass == \'Wide\'") (constraint no_such_constraint (min 1mm)))' })).rejects.toThrow(/KiCad did not apply custom rule/);

		const rules = { netClasses: [wide], assignments: [{ pattern: "Net-(D8-A)", netClass: "Wide" }], extraRules: '(rule "wide-edge" (condition "A.NetClass == \'Wide\'") (constraint edge_clearance (min 1mm)))' };
		expect((await editor.setRules(rules)).changed).toBe(true);
		expect((await editor.setRules(rules)).changed).toBe(false);
		const written = JSON.parse(readFileSync(project.kicadProject, "utf8")) as { net_settings: { classes: Record<string, unknown>[] }; board: { design_settings: { rules: Record<string, number> } } };
		expect(written.net_settings.classes.map((entry) => entry.name)).toEqual(["Default", "Wide"]);
		for (const entry of written.net_settings.classes) expect(Object.keys(entry)).toHaveLength(17);
		expect(written.board.design_settings.rules.min_track_width).toBe(0.1397);

		// 0.3 mm between a Wide track and another net: allowed by the fab, not by the 0.5 mm class.
		await editor.route({ net: "Net-(D8-A)", layer: "F.Cu", widthMm: 0.4, points: [{ x: 100, y: 60 }, { x: 120, y: 60 }] });
		await editor.route({ net: "Net-(D9-A)", layer: "F.Cu", widthMm: 0.2, points: [{ x: 100, y: 60.6 }, { x: 120, y: 60.6 }] });
		const drc = await kicad().drc(project.kicadBoard, { parity: false });
		expect(ofType(drc, "clearance").map((issue) => issue.message).join("\n")).toMatch(/clearance 0\.5000 mm; actual 0\.3000 mm/);

		const context: CheckContext = { project, library: libraryPaths(workspacePaths(path.join(TMP, "rules"))), stageKey: "pcb-setup", signal: new AbortController().signal };
		const run = async (id: string): Promise<CheckResult> => (createChecks(deps()).find((check) => check.id === id) as { run(context: CheckContext): Promise<CheckResult> }).run(context);
		const fabRules = await run("pcb.fab-rules");
		expect(fabRules.issues.filter((issue) => issue.severity === "error").map((issue) => issue.message)).toEqual([]);
		expect(fabRules.status).toBe("pass");
		expect((await run("pcb.outline")).status).toBe("pass");
		const stackup = await run("pcb.stackup");
		expect(stackup.status).toBe("pass");
		expect(stackup.issues.map((issue) => issue.code)).toEqual(["fab-stackups-unknown"]);

		const projectText = readFileSync(project.kicadProject, "utf8");
		writeFileSync(project.kicadProject, projectText.replace('"min_clearance": 0.1524', '"min_clearance": 0.1'));
		const lowered = await run("pcb.fab-rules");
		expect(lowered.status).toBe("fail");
		expect(lowered.issues.map((issue) => issue.message).join("\n")).toMatch(/min_clearance is 0\.1 mm, below the fab minimum 0\.1524 mm \(fab rule trace\.outer-1oz\.min-space\)/);
		writeFileSync(project.kicadProject, projectText);

		const rulesFile = project.kicadBoard.replace(".kicad_pcb", ".kicad_dru");
		const rulesText = readFileSync(rulesFile, "utf8");
		writeFileSync(rulesFile, `${rulesText}(rule "loose-edge" (condition "A.NetClass == 'Wide'") (constraint edge_clearance (min 0.01mm)))\n`);
		const loosened = await run("pcb.fab-rules");
		expect(loosened.status).toBe("fail");
		expect(loosened.issues.map((issue) => issue.code)).toContain("rule-below-fab");
		writeFileSync(rulesFile, rulesText);
		writeFileSync(rulesFile, `${readFileSync(rulesFile, "utf8")}(rule "typo" (condition "A.NetClass == 'Wide'") (constraint no_such_constraint (min 1mm)))\n`);
		const ignored = await run("pcb.fab-rules");
		expect(ignored.status).toBe("fail");
		expect(ignored.issues.map((issue) => issue.code)).toContain("rules-not-applied");
	});
});
