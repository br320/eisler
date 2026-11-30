import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryPaths, projectPaths, workspacePaths } from "@eisler/contracts";
import type { CheckContext, CheckDefinition, CheckResult, ProjectPaths, ToolContext } from "@eisler/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { checkData, createChecks, createKicadRunner, createToolPackage, kicadCorpus } from "../src/index.js";
import type { KicadRunner } from "../src/index.js";

const corpus = kicadCorpus();
const scratch = join(dirname(fileURLToPath(import.meta.url)), "..", ".tmp", "test");
const kicad = createKicadRunner();
const checks = createChecks(kicad);

/** Copies the stock `pic_programmer` demo into a fresh workspace and returns its paths as an Eisler project. */
function demoProject(name: string): ProjectPaths {
	const workspace = workspacePaths(join(scratch, name));
	rmSync(workspace.root, { recursive: true, force: true });
	const paths = projectPaths(workspace, "pic-programmer");
	mkdirSync(paths.root, { recursive: true });
	cpSync(join(corpus?.app ?? "", "demos", "pic_programmer"), paths.kicad, { recursive: true });
	// The demo keeps its own file names; only the three KiCad paths differ from a generated Eisler project.
	return {
		...paths,
		kicadProject: join(paths.kicad, "pic_programmer.kicad_pro"),
		kicadSchematic: join(paths.kicad, "pic_programmer.kicad_sch"),
		kicadBoard: join(paths.kicad, "pic_programmer.kicad_pcb"),
	};
}

function contextFor(project: ProjectPaths, stageKey: string): CheckContext {
	return { project, library: libraryPaths(workspacePaths(join(project.root, "..", ".."))), stageKey, signal: new AbortController().signal };
}

function runCheck(id: string, project: ProjectPaths, stageKey = "placement"): Promise<CheckResult> {
	const check = checks.find((candidate) => candidate.id === id);
	if (!check) throw new Error(`no check ${id}`);
	return check.run(contextFor(project, stageKey));
}

/** Rewrites one flag of the symbol instance with the given reference, e.g. `(dnp no)` → `(dnp yes)`. */
function setSymbolFlag(file: string, ref: string, from: string, to: string): void {
	const text = readFileSync(file, "utf8");
	const reference = text.indexOf(`(property "Reference" "${ref}"`);
	const flag = text.indexOf(from, text.lastIndexOf("\n\t(symbol", reference));
	if (reference < 0 || flag < 0 || flag > reference) throw new Error(`no ${from} on symbol ${ref} in ${file}`);
	writeFileSync(file, text.slice(0, flag) + to + text.slice(flag + from.length));
}

/** Removes the first top-level `(token …)` block from a KiCad file, as KiCad 10 formats it. */
function deleteFirstBlock(file: string, token: string): void {
	const text = readFileSync(file, "utf8");
	const block = new RegExp(`\\n\\t\\(${token}\\n[\\s\\S]*?\\n\\t\\)`).exec(text);
	if (!block) throw new Error(`no (${token} …) block in ${file}`);
	writeFileSync(file, text.slice(0, block.index) + text.slice(block.index + block[0].length));
}

describe.skipIf(!corpus)("kicad-runner against KiCad 10 and the pic_programmer demo", () => {
	let project: ProjectPaths;
	beforeAll(() => {
		project = demoProject("main");
	});

	it("reports KiCad 10 and refuses paths outside the sandbox before starting KiCad", async () => {
		expect(await kicad.version()).toMatch(/^10\./);
		await expect(kicad.erc("/tmp/nowhere/x.kicad_sch")).rejects.toThrow(/path outside the KiCad sandbox/);
		await expect(kicad.schematicPdf(project.kicadSchematic, "/tmp/out.pdf")).rejects.toThrow(/path outside the KiCad sandbox/);
	});

	it("runs ERC: the demo passes with 44 warnings on the sheet, a deleted wire fails it", async () => {
		const clean = await runCheck("kicad.erc", project);
		expect(clean.status).toBe("pass");
		expect(clean.counts).toMatchObject({ error: 0, warning: 44 });
		expect(clean.rawReport).toBe(".eisler/kicad/kicad.erc.json");
		expect(existsSync(join(project.root, clean.rawReport ?? ""))).toBe(true);
		expect(clean.stageKey).toBe("placement");
		const details = checkData(clean)?.violations ?? [];
		clean.issues.forEach((issue, index) => {
			const anchor = issue.at?.anchor;
			const uuid = details[index]?.items[0]?.uuid;
			expect(uuid).toMatch(/^[0-9a-f-]{36}$/);
			expect(anchor?.kind === "point" ? anchor.uuid : undefined).toBe(uuid);
		});
		for (const issue of clean.issues) {
			expect(issue.at?.path).toBe("kicad/pic_programmer.kicad_sch");
			const anchor = issue.at?.anchor;
			if (anchor?.kind !== "point") throw new Error(`expected a point anchor, got ${JSON.stringify(anchor)}`);
			expect(anchor.x).toBeGreaterThan(0);
			expect(anchor.x).toBeLessThan(297);
			expect(anchor.y).toBeGreaterThan(0);
			expect(anchor.y).toBeLessThan(210);
		}

		const broken = demoProject("erc-broken");
		deleteFirstBlock(broken.kicadSchematic, "wire");
		const failed = await kicad.erc(broken.kicadSchematic);
		expect(failed.status).toBe("fail");
		expect(failed.issues.some((issue) => issue.code === "pin_not_connected" && issue.severity === "error")).toBe(true);
	});

	it("runs DRC: the demo passes, a deleted segment leaves an unconnected item that placement DRC ignores", async () => {
		const clean = await kicad.drc(project.kicadBoard, { parity: true });
		expect(clean.status).toBe("pass");
		expect(clean.counts.warning).toBe(41);

		const broken = demoProject("drc-broken");
		deleteFirstBlock(broken.kicadBoard, "segment");
		const failed = await runCheck("kicad.drc", broken);
		expect(failed.status).toBe("fail");
		expect(checkData(failed)?.violations.some((violation) => violation.list === "unconnected_items")).toBe(true);
		expect((await runCheck("kicad.drc-placement", broken)).status).toBe("pass");
		expect((await runCheck("kicad.parity", broken)).counts).toMatchObject({ error: 0, warning: 0 });
	});

	it("fails parity when board and schematic differ, and says error when the schematic cannot be compared", async () => {
		const differs = demoProject("parity-differs");
		const schematic = readFileSync(differs.kicadSchematic, "utf8");
		// KiCad reports the resulting missing/extra footprint as warnings (its default parity severity).
		writeFileSync(differs.kicadSchematic, schematic.replace('(reference "R1")', '(reference "R?")'));
		const parity = await runCheck("kicad.parity", differs);
		expect(parity.status).toBe("fail");
		expect(parity.issues.map((issue) => issue.code).sort()).toEqual(["extra_footprint", "missing_footprint"]);
		expect(checkData(parity)?.violations[0]).toMatchObject({ severity: "error", reportedSeverity: "warning" });
		expect((await runCheck("kicad.drc-placement", differs)).status).toBe("fail");

		rmSync(differs.kicadSchematic);
		expect((await runCheck("kicad.parity", differs)).status).toBe("error");
		expect((await runCheck("kicad.drc-placement", differs)).status).toBe("error");
	});

	it("says error, not pass, when KiCad cannot load a file", async () => {
		const bad = join(project.kicad, "broken.kicad_pcb");
		writeFileSync(bad, "(garbage");
		expect((await kicad.loadCheck(bad)).status).toBe("error");
		expect((await kicad.drc(bad)).status).toBe("error");
		expect((await kicad.erc(join(project.kicad, "missing.kicad_sch"))).status).toBe("error");
		rmSync(bad);
		// A KiCad that cannot start or runs out of time is a check that did not run, not an exception.
		expect((await createKicadRunner({ cli: join(project.kicad, "no-such-kicad-cli") }).erc(project.kicadSchematic)).status).toBe("error");
		const impatient = createKicadRunner({ timeoutMs: 100 });
		expect((await impatient.drc(project.kicadBoard)).summary).toMatch(/timed out/);
		expect((await impatient.loadCheck(project.kicadBoard)).status).toBe("error");
		expect((await runCheck("kicad.sch-loads", project)).status).toBe("pass");
		expect((await runCheck("kicad.pcb-loads", project)).status).toBe("pass");
	});

	it("fails silkscreen problems KiCad only warns about, naming the parts, on the placement DRC run", async () => {
		const silk = demoProject("silk");
		let drcRuns = 0;
		const counting: KicadRunner = { ...kicad, drc: (board, options) => ((drcRuns += 1), kicad.drc(board, options)) };
		const counted = createChecks(counting);
		const run = (id: string): Promise<CheckResult> => (counted.find((check) => check.id === id) as CheckDefinition).run(contextFor(silk, "placement"));
		// The demo's 41 warnings are library lookups, not silkscreen.
		expect((await run("kicad.silkscreen")).status).toBe("pass");
		expect(drcRuns).toBe(1);

		// The demo rates silkscreen items as errors; an Eisler project keeps KiCad's default, warning.
		const settings = JSON.parse(readFileSync(silk.kicadProject, "utf8")) as { board: { design_settings: { rule_severities: Record<string, string> } } };
		for (const type of ["silk_overlap", "silk_over_copper"]) settings.board.design_settings.rule_severities[type] = "warning";
		writeFileSync(silk.kicadProject, JSON.stringify(settings, null, 2));
		// A large silkscreen text across the board lands on other silkscreen and on pads.
		const board = readFileSync(silk.kicadBoard, "utf8");
		const text = '\t(gr_text "SILKSCREEN OVER PARTS" (at 150 95 0) (layer "F.SilkS") (uuid "5d1e1a4e-0000-4000-8000-000000000001") (effects (font (size 5 5) (thickness 0.8))))\n';
		writeFileSync(silk.kicadBoard, board.slice(0, board.lastIndexOf(")")) + text + ")\n");
		const placement = await run("kicad.drc-placement");
		expect(placement.status).toBe("pass");
		const result = await run("kicad.silkscreen");
		expect(drcRuns).toBe(2);
		expect(result.rawReport).toBe(".eisler/kicad/kicad.drc-placement.json");
		expect(result.status).toBe("fail");
		expect(new Set(result.issues.map((issue) => issue.code))).toEqual(new Set(["silk_overlap", "silk_over_copper"]));
		expect(result.issues.every((issue) => issue.severity === "error")).toBe(true);
		expect(checkData(result)?.violations.every((violation) => violation.reportedSeverity === "warning")).toBe(true);
		expect(result.issues.filter((issue) => /^[A-Z]+\d+(, [A-Z]+\d+)*: /.test(issue.message)).length).toBeGreaterThan(0);
		expect(result.summary).toMatch(/silkscreen problem\(s\) .*most involved: [A-Z]+\d+ ×\d+/);
	});

	it("exports the netlist and board statistics as data", async () => {
		const netlist = await kicad.netlist(project.kicadSchematic);
		expect(netlist.components.length).toBeGreaterThanOrEqual(60);
		const c1 = netlist.components.find((component) => component.ref === "C1");
		expect(c1).toMatchObject({ value: "100µF", libId: "pic_programmer:CP", sheetPath: "/" });
		expect(netlist.nets.find((net) => net.name === "GND")?.nodes.length).toBeGreaterThan(5);
		// The board's (path …) of each footprint must be derivable: first unit of a multi-unit part, sheet uuids for a sub-sheet part.
		const board = readFileSync(project.kicadBoard, "utf8");
		const u2 = netlist.components.find((component) => component.ref === "U2");
		const c6 = netlist.components.find((component) => component.ref === "C6");
		expect(u2?.unitUuids.length).toBe(4);
		expect(u2?.uuid).toBe(u2?.unitUuids[0]);
		expect(c6).toMatchObject({ sheetPath: "/pic_sockets/", sheetUuidPath: "/00000000-0000-0000-0000-00004804a5e2/" });
		for (const component of [u2, c6]) expect(board).toContain(`(path "${component?.footprintPath}")`);

		expect(c1).toMatchObject({ dnp: false, excludeFromBom: false, excludeFromBoard: false });

		const stats = await kicad.boardStats(project.kicadBoard);
		expect(stats).toMatchObject({ hasOutline: true, widthMm: 160.02, heightMm: 99.06, thicknessMm: 1.6, minTrackWidthMm: 0.35 });

		// No outline and nothing to measure: nulls, not an exception and not KiCad's 2147.4836 mm placeholder.
		const empty = join(project.kicad, "empty.kicad_pcb");
		writeFileSync(empty, '(kicad_pcb (version 20241229) (generator "pcbnew") (generator_version "9.0") (general (thickness 1.6)) (paper "A4") (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (25 "Edge.Cuts" user)) (setup) (net 0 ""))\n');
		expect(await kicad.boardStats(empty)).toMatchObject({ hasOutline: false, widthMm: null, areaMm2: null, minTrackWidthMm: null, minClearanceMm: null, minDrillMm: null, thicknessMm: 1.6 });
		rmSync(empty);
	});

	it("reports DNP and exclusion flags of netlist components; the BOM can leave DNP parts out", async () => {
		const flagged = demoProject("flags");
		setSymbolFlag(flagged.kicadSchematic, "R1", "(dnp no)", "(dnp yes)");
		setSymbolFlag(flagged.kicadSchematic, "R2", "(in_bom yes)", "(in_bom no)");
		setSymbolFlag(flagged.kicadSchematic, "R3", "(on_board yes)", "(on_board no)");
		const { components } = await kicad.netlist(flagged.kicadSchematic);
		const flags = (ref: string) => {
			const component = components.find((candidate) => candidate.ref === ref);
			return [component?.dnp, component?.excludeFromBom, component?.excludeFromBoard];
		};
		expect(flags("R1")).toEqual([true, false, false]);
		expect(flags("R2")).toEqual([false, true, false]);
		expect(flags("R3")).toEqual([false, false, true]);
		expect(flags("R4")).toEqual([false, false, false]);
		// KiCad leaves power symbols out of the netlist, so there is nothing to flag as power.
		expect(components.some((component) => component.ref.startsWith("#"))).toBe(false);

		const bomRefs = async (excludeDnp: boolean) => {
			const out = join(flagged.root, "bom.csv");
			await kicad.bom(flagged.kicadSchematic, out, { fields: ["Reference"], labels: ["Ref"], excludeDnp });
			return readFileSync(out, "utf8").split("\n").map((line) => line.replaceAll('"', "").trim());
		};
		expect(await bomRefs(false)).toContain("R1");
		const withoutDnp = await bomRefs(true);
		expect(withoutDnp).not.toContain("R1");
		expect(withoutDnp).toContain("R3");
	});

	it("renders and rasterises: schematic PDF page and a footprint SVG become PNGs", async () => {
		const out = join(scratch, "renders");
		rmSync(out, { recursive: true, force: true });
		const pdf = await kicad.schematicPdf(project.kicadSchematic, join(out, "sch.pdf"));
		expect(statSync(await kicad.rasterize(pdf, join(out, "sch-1.png"), { page: 1 })).size).toBeGreaterThan(1000);

		const footprints = await kicad.footprintSvg(join(project.kicad, "libs", "pic_programmer_fp.pretty"), join(out, "fp"), { footprint: "TO-92" });
		expect(footprints).toEqual([join(out, "fp", "TO-92.svg")]);
		expect(statSync(await kicad.rasterize(footprints[0] ?? "", join(out, "fp", "TO-92.png"))).size).toBeGreaterThan(500);

		const sheets = await kicad.schematicSvg(project.kicadSchematic, join(out, "sheets"));
		expect(sheets.map((sheet) => sheet.sheet)).toEqual(["/", "pic_sockets"]);
		expect((await kicad.symbolSvg(join(project.kicad, "pic_programmer.kicad_sym"), join(out, "sym"), { symbol: "R" })).length).toBe(1);
	});

	it("plots the board in file coordinates without the drawing sheet", async () => {
		const file = await kicad.boardSvg(project.kicadBoard, join(scratch, "renders", "edge.svg"), { layers: ["Edge.Cuts"], fitToBoard: false });
		const svg = readFileSync(file, "utf8");
		expect(svg).toContain('viewBox="0.0000 0.0000 297.0022 210.0072"');
		expect(svg).not.toContain("<text");
		// The first thing drawn is the outline, at the board file's own millimetres.
		expect(/<path d="M([\d.]+) ([\d.]+)/.exec(svg)?.slice(1).map(Number)).toEqual([73.66, 40.64]);

		const withSheet = readFileSync(await kicad.boardSvg(project.kicadBoard, join(scratch, "renders", "edge-sheet.svg"), { layers: ["Edge.Cuts"], drawingSheet: true }), "utf8");
		expect(withSheet).toContain("<text");

		// Drill marks: on by default on every layer, even one with nothing else on it; drillMarks: false removes them.
		const plot = async (name: string, options: { layers: string[]; drillMarks?: boolean }) =>
			readFileSync(await kicad.boardSvg(project.kicadBoard, join(scratch, "renders", name), options), "utf8");
		const drill = '<circle cx="110.4900" cy="78.8670" r="0.6000" />';
		const paste = await plot("paste.svg", { layers: ["F.Paste"] });
		const pasteBare = await plot("paste-bare.svg", { layers: ["F.Paste"], drillMarks: false });
		expect(paste).toContain(drill);
		expect(pasteBare).not.toContain("<circle");
		expect(pasteBare.length).toBeLessThan(paste.length / 5);
		const body = (svg: string) => svg.replace(/<title>[\s\S]*?<\/title>/, "");
		expect(body(await plot("cu-marks.svg", { layers: ["F.Cu"], drillMarks: true }))).toBe(body(await plot("cu.svg", { layers: ["F.Cu"] })));
	});

	it("render tools write only under report/assets/ and .eisler/renders/", async () => {
		const tool = createToolPackage(kicad).tools.find((candidate) => candidate.name === "render_board");
		const toolContext: ToolContext = { ...contextFor(project, "placement"), caller: { role: "generator" }, progress: () => undefined };
		const render = (args: { out?: string }) => tool?.execute({ layers: ["Edge.Cuts"], dpi: 72, ...args } as never, toolContext);

		const inReport = await render({ out: "report/assets/x.png" });
		expect(inReport?.isError).toBeFalsy();
		expect(statSync(join(project.root, "report", "assets", "x.png")).size).toBeGreaterThan(100);
		expect(inReport?.changed).toEqual([{ path: "report/assets/x.png" }]);

		const byDefault = await render({});
		expect(byDefault?.changed).toBeUndefined();
		expect(byDefault?.images?.[0]?.path).toMatch(/\.eisler\/renders\/render_board-[0-9a-f]{10}\.png$/);
		expect(existsSync(byDefault?.images?.[0]?.path ?? "")).toBe(true);

		for (const out of ["kicad/x.png", "report/assets/../../kicad/x.png", join(project.root, "report", "assets", "x.png"), "report/assets/x.svg"]) {
			const refused = await render({ out });
			expect(refused?.isError, out).toBe(true);
			expect(refused?.text).toMatch(/out must be/);
		}
		expect(existsSync(join(project.kicad, "x.png"))).toBe(false);
	});

	it("builds a complete release; release.complete notices a deleted gerber and a changed design", async () => {
		const release = demoProject("release");
		const tool = createToolPackage(kicad).tools.find((candidate) => candidate.name === "release_build");
		const toolContext: ToolContext = { ...contextFor(release, "release"), caller: { role: "generator" }, progress: () => undefined };
		const built = await tool?.execute({ revision: "A" } as never, toolContext);
		expect(built?.isError).toBeFalsy();
		// The demo's STEP export cannot include VRML bodies; the release must say so.
		expect(built?.text).toMatch(/Warnings:\n- STEP export: /);

		const manifest = JSON.parse(readFileSync(join(release.release, "A", "manifest.json"), "utf8")) as Awaited<ReturnType<typeof kicad.release>>;
		const roles = new Set(manifest.files.map((file) => file.role));
		for (const role of ["gerber", "drill", "position", "bom", "fab-drawing", "assembly-drawing", "schematic-pdf", "step", "netlist", "render", "job", "archive"]) {
			expect(roles.has(role as never), role).toBe(true);
		}
		expect(manifest.files.filter((file) => file.role === "gerber").map((file) => file.layer).sort()).toEqual(
			["B.Cu", "B.Mask", "B.Paste", "B.SilkS", "Edge.Cuts", "F.Cu", "F.Mask", "F.Paste", "F.SilkS"],
		);
		expect((await runCheck("release.complete", release, "release")).status).toBe("pass");
		// DRC in the release stage refills zones; the release already did, so the inputs must still match.
		expect((await runCheck("kicad.drc", release, "release")).status).toBe("pass");
		expect((await runCheck("release.complete", release, "release")).status).toBe("pass");

		const gerber = manifest.files.find((file) => file.layer === "F.Cu");
		rmSync(join(release.root, gerber?.path ?? ""));
		const incomplete = await runCheck("release.complete", release, "release");
		expect(incomplete.status).toBe("fail");
		expect(incomplete.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(["missing-file", "missing-copper-layer"]));

		await kicad.release(release, "A");
		expect((await runCheck("release.complete", release, "release")).status).toBe("pass");

		// A build that fails part-way keeps the release it was meant to replace and leaves nothing half-built.
		const schematic = readFileSync(release.kicadSchematic, "utf8");
		writeFileSync(release.kicadSchematic, "(garbage");
		await expect(kicad.release(release, "A")).rejects.toThrow();
		await expect(kicad.release(release, "B")).rejects.toThrow();
		writeFileSync(release.kicadSchematic, schematic);
		expect(readdirSync(release.release)).toEqual(["A"]);
		expect((await runCheck("release.complete", release, "release")).status).toBe("pass");

		const manifestFile = join(release.release, "A", "manifest.json");
		const manifestText = readFileSync(manifestFile, "utf8");
		writeFileSync(manifestFile, manifestText.slice(0, 200));
		expect((await runCheck("release.complete", release, "release")).issues.map((issue) => issue.code)).toContain("unreadable-manifest");
		writeFileSync(manifestFile, manifestText);
		deleteFirstBlock(release.kicadBoard, "segment");
		expect((await runCheck("release.complete", release, "release")).issues.map((issue) => issue.code)).toContain("input-changed");
	});
});
