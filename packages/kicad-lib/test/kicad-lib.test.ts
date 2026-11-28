import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { libraryPaths, projectPaths, workspacePaths } from "@eisler/contracts";
import type { LibraryChange, ToolContext, ToolResult } from "@eisler/contracts";
import { composeSymbolLibrary, libraryItemHash, serialize } from "@eisler/kicad-core";
import { createKicadRunner, kicadCorpus } from "@eisler/kicad-runner";
import { describe, expect, it } from "vitest";
import {
	buildFootprint,
	buildPackageModel,
	buildSymbol,
	checks,
	contentHash,
	createToolPackage,
	footprintFacts,
	footprintModel,
	itemFrame,
	lintFootprint,
	lintSymbol,
	pinPadAgreement,
	previewBoard,
	readFootprint,
	readSymbolLibrary,
	renderModelGlb,
	stepBoundingBox,
	symbolModel,
	uncomputedProperties,
	writeFootprint,
	writeModel,
	writeStep,
} from "../src/index.js";
import type { FootprintOptions, FootprintSpec, SymbolSpec, SymbolSpecPin } from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const corpus = kicadCorpus();
const kicad = createKicadRunner();

/** Fresh scratch directory under the package: the Flatpak sandbox cannot see /tmp. */
function scratch(name: string): string {
	const dir = path.join(here, "../.tmp/test", name);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	return dir;
}

const withoutGenerator = (text: string): string => text.split("\n").filter((line) => !/^\t\(generator(_version)? /.test(line)).join("\n");

const pin = (number: string, name: string, electrical: SymbolSpecPin["electrical"], side: SymbolSpecPin["side"], group?: string): SymbolSpecPin => ({ number, name, electrical, side, ...(group ? { group } : {}) });

const DUAL: SymbolSpec = {
	name: "DUAL16",
	reference: "U",
	description: "Dual driver, 16 pins, test part",
	keywords: "dual test",
	units: [
		{ name: "A", pins: [pin("1", "IN1+", "input", "left", "in"), pin("2", "IN1-", "input", "left", "in"), pin("3", "~{EN1}", "input", "left", "ctl"), pin("4", "OUT1", "output", "right"), pin("5", "FB1", "passive", "right"), pin("6", "VCC", "power_in", "top"), pin("7", "GND", "power_in", "bottom"), pin("8", "NC", "no_connect", "right", "nc")] },
		{ name: "B", pins: [pin("9", "IN2+", "input", "left"), pin("10", "IN2-", "input", "left"), pin("11", "~{EN2}", "input", "left"), pin("12", "OUT2", "output", "right"), pin("13", "FB2", "passive", "right"), pin("14", "VDD", "power_in", "top"), pin("15", "VSS", "power_in", "bottom"), pin("16", "SDA/GPIO3", "bidirectional", "right")] },
	],
};
const RESISTOR: SymbolSpec = { name: "R", reference: "R", description: "Resistor", keywords: "R res", graphic: "resistor", units: [{ pins: [pin("1", "", "passive", "top"), pin("2", "", "passive", "bottom")] }] };
const GROUND: SymbolSpec = { name: "GND", reference: "#PWR", description: "Power symbol creating the net GND", power: true, units: [{ pins: [] }] };
const INDUCTOR: SymbolSpec = { name: "L", reference: "L", description: "Inductor", graphic: "inductor", units: [{ pins: [pin("1", "", "passive", "top"), pin("2", "", "passive", "bottom")] }] };
const NMOS: SymbolSpec = { name: "Q_NMOS", reference: "Q", description: "N-channel MOSFET", graphic: "nmos", units: [{ pins: [pin("1", "G", "input", "left"), pin("2", "S", "passive", "right"), pin("3", "D", "passive", "right")] }] };
const SYMBOLS = [DUAL, RESISTOR, GROUND, INDUCTOR, NMOS];

const CHIP: [FootprintSpec, FootprintOptions] = [
	{ kind: "chip", name: "R_0603_1608Metric", bodyMm: { l: 1.6, w: 0.8, h: 0.45 }, terminalMm: { length: 0.3 }, pad: { x: 0.8, y: 0.95, pitch: 1.65 } },
	{ description: "Chip resistor, 0603 (1608 metric)", tags: "resistor" },
];
const SOIC: [FootprintSpec, FootprintOptions] = [
	{ kind: "gullwing-dual", name: "SOIC-8_3.9x4.9mm_P1.27mm", pins: 8, pitch: 1.27, body: { l: 4.9, w: 3.9, h: 1.75 }, span: 4.95, pad: { x: 1.95, y: 0.6 } },
	{ description: "SOIC, 8 pin, 3.9 x 4.9 mm body, 1.27 mm pitch", datasheet: "https://www.analog.com/media/en/package-pcb-resources/package/pkg_pdf/soic_narrow-r/r_8.pdf" },
];
const QFN: [FootprintSpec, FootprintOptions] = [
	{ kind: "quad", name: "QFN-24-1EP_4x4mm_P0.5mm_EP2.6x2.6mm", pinsPerSide: [6, 6], pitch: 0.5, body: { l: 4, w: 4, h: 0.9 }, span: [3.875, 3.875], pad: { x: 0.825, y: 0.25 }, leadless: true, thermalPad: { x: 2.6, y: 2.6, pasteGrid: [2, 2] } },
	{ description: "QFN, 24 pin, 4 x 4 mm, 0.5 mm pitch, exposed pad 2.6 x 2.6 mm" },
];
const HEADER: [FootprintSpec, FootprintOptions] = [{ kind: "header-tht", name: "PinHeader_2x04_P2.54mm_Vertical", rows: 4, cols: 2, pitch: 2.54, drill: 1.0, pad: 1.7, body: { l: 10.16, w: 5.08, h: 8.5 } }, { description: "Pin header, 2 x 4, 2.54 mm" }];
const HOLE: [FootprintSpec, FootprintOptions] = [{ kind: "mounting-hole", name: "MountingHole_3.2mm_M3", drill: 3.2, plated: false, keepout: 6.4 }, { description: "Mounting hole, M3, unplated" }];
const FOOTPRINTS = [CHIP, SOIC, QFN, HEADER, HOLE];

/** `count` stock footprints spread over the libraries (deterministic). */
function sampleFootprints(root: string, count: number): string[] {
	const libs = readdirSync(root).filter((name) => name.endsWith(".pretty")).sort();
	const step = Math.floor(libs.length / count);
	return Array.from({ length: count }, (_, i) => {
		const lib = path.join(root, libs[i * step] as string);
		const files = readdirSync(lib).filter((name) => name.endsWith(".kicad_mod")).sort();
		return path.join(lib, files[Math.floor(files.length / 2)] as string);
	});
}

describe("pure functions", () => {
	it("builders are deterministic and their output passes lint with zero issues (acceptance 8)", () => {
		expect(uncomputedProperties()).toEqual([]);
		for (const spec of SYMBOLS) {
			expect(serialize(buildSymbol(spec))).toBe(serialize(buildSymbol(structuredClone(spec))));
			expect(lintSymbol(symbolModel(buildSymbol(spec))), spec.name).toEqual([]);
		}
		for (const [spec, options] of FOOTPRINTS) {
			expect(serialize(buildFootprint(spec, options))).toBe(serialize(buildFootprint(structuredClone(spec), options)));
			expect(lintFootprint(footprintModel(buildFootprint(spec, options))), spec.name).toEqual([]);
		}
		const ground = symbolModel(buildSymbol(GROUND));
		expect(ground.flags.power).toBe(true);
		expect(ground.properties.Reference).toBe("#PWR");
		expect(ground.pins).toMatchObject([{ number: "1", name: "GND", electrical: "power_in", length: 0 }]);
	});

	it("lays out the land patterns the specs describe", () => {
		const soic = footprintModel(buildFootprint(...SOIC));
		expect(soic.pads.map((pad) => pad.number)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
		expect(soic.pads[0]?.at.x).toBeLessThan(0);
		expect(soic.pads[0]?.at.y).toBeLessThan(0);
		expect(soic.pads[7]?.at).toEqual({ x: -(soic.pads[0]?.at.x as number), y: soic.pads[0]?.at.y });
		// Datasheet values come back exactly (fp.pad-grid is 0.001 mm): no 4.96 span, no 1.27 / 1.28 pitches.
		expect(footprintFacts(soic).summary).toMatchObject({ padCount: 8, pitch: 1.27, rowSpanX: 4.95, rowSpanY: 3.81, bodyX: 3.9, bodyY: 4.9 });
		expect(soic.pads.slice(0, 4).map((pad) => pad.at.y)).toEqual([-1.905, -0.635, 0.635, 1.905]);
		expect(footprintFacts(footprintModel(buildFootprint(...CHIP))).summary).toMatchObject({ padCount: 2, pitch: 1.65, rowSpanX: 1.65 });

		const qfn = footprintModel(buildFootprint(...QFN));
		expect(footprintFacts(qfn).summary).toMatchObject({ padCount: 25, distinctPadNumbers: 25, pasteOnlyPads: 4, pitch: 0.5 });
		const header = footprintModel(buildFootprint(...HEADER));
		expect(header.attr).toBe("through_hole");
		expect(header.pads.find((pad) => pad.number === "1")?.at).toEqual({ x: 0, y: 0 });
		expect(header.pads.find((pad) => pad.number === "2")?.at).toEqual({ x: 2.54, y: 0 });
	});

	it("lint flags an off-grid pin, a duplicate pin number and a thin silkscreen; pinPadAgreement reports a missing pad (acceptance 6)", () => {
		const text = composeSymbolLibrary([buildSymbol(DUAL)]).replace("(at -12.7 2.54 0)", "(at -12.7 2.5 0)").replace('(number "2"', '(number "1"');
		const broken = readSymbolLibrary(text).symbols[0];
		const rules = lintSymbol(broken as NonNullable<typeof broken>).map((issue) => issue.ruleId);
		expect(rules).toContain("sym.pin-grid");
		expect(rules).toContain("sym.pin-number-unique");

		const thin = readFootprint(serialize(buildFootprint(...SOIC)).replaceAll("(width 0.15)", "(width 0.12)"));
		expect(lintFootprint(thin).map((issue) => issue.ruleId)).toEqual(["fp.silk-line-width"]);
		const unmarked = readFootprint(serialize(buildFootprint(...SOIC)).replace(/\t\(fp_circle[\s\S]*?\n\t\)\n/, ""));
		expect(lintFootprint(unmarked).map((issue) => issue.ruleId)).toEqual(["fp.pin1-silk"]);

		const agreement = pinPadAgreement(symbolModel(buildSymbol(DUAL)), footprintModel(buildFootprint(...SOIC)));
		expect(agreement.missingPads).toEqual(["9", "10", "11", "12", "13", "14", "15", "16"]);
		expect(agreement.unusedPads).toEqual([]);
		expect(pinPadAgreement(symbolModel(buildSymbol(RESISTOR)), footprintModel(buildFootprint(...CHIP)))).toEqual({ missingPads: [], unusedPads: [] });
	});

	it("box symbols stay centred on the origin whatever the top and bottom pins are (review M2)", () => {
		const left = [pin("1", "A", "input", "left"), pin("2", "B", "input", "left"), pin("3", "C", "input", "left")];
		const cases: [SymbolSpecPin[], SymbolSpec["style"]?][] = [
			[[...left, pin("4", "VBUS_IN", "power_in", "top"), pin("5", "GND", "power_in", "bottom")]],
			[[left[0] as SymbolSpecPin, pin("4", "VCC_IO_1V8", "power_in", "top"), pin("5", "GND", "power_in", "bottom")]],
			[[...left, pin("4", "VDDIO", "power_in", "top")]],
			[[...left, pin("4", "PGND", "power_in", "bottom"), pin("5", "AGND", "power_in", "bottom")]],
			[[pin("4", "VERY_LONG_NAME_X", "power_in", "top"), pin("5", "G", "power_in", "bottom")]],
			[[...left, pin("4", "D", "input", "left")], { pinPitchMm: 5.08 }],
		];
		cases.forEach(([pins, style], index) => {
			const symbol = symbolModel(buildSymbol({ name: `BOX${index}`, reference: "U", description: "Centring test", units: [{ pins }], ...(style ? { style } : {}) }));
			expect(symbol.pins.length, `case ${index}`).toBe(pins.length);
			expect(lintSymbol(symbol), `case ${index}`).toEqual([]);
		});
	});

	it("never drops a pin and never guesses polarity (review M3, M4)", () => {
		const spec = (overrides: Partial<SymbolSpec>, pins: unknown[]): SymbolSpec => ({ name: "X1", reference: "U", description: "Test", units: [{ pins: pins as SymbolSpecPin[] }], ...overrides });
		expect(() => buildSymbol(spec({}, [{ number: "1", name: "A", electrical: "input", side: "north" }]))).toThrow(/side "north"/);
		expect(() => buildSymbol(spec({}, [{ number: "1", name: "A", electrical: "input" }]))).toThrow(/side undefined/);
		expect(() => buildSymbol(spec({}, [{ number: "1", name: "A", electrical: "input", side: "left", shape: "wavy" }]))).toThrow(/shape "wavy"/);
		expect(() => buildSymbol(spec({}, [{ number: "1", name: "A", electrical: "in", side: "left" }]))).toThrow(/electrical type "in"/);
		const pinless = readSymbolLibrary(composeSymbolLibrary([buildSymbol(spec({}, [pin("1", "A", "input", "left")]))]).replace(/\t\t\(symbol "X1_1_1"[\s\S]*?\n\t\t\)\n/, "")).symbols[0];
		expect(pinless?.pins).toEqual([]);
		expect(lintSymbol(pinless as NonNullable<typeof pinless>).map((issue) => issue.ruleId)).toContain("lib.symbol.no-pins");

		// The cathode is on the left and the positive plate at the top whichever number and position the spec gives them.
		for (const pins of [[pin("1", "A", "passive", "left"), pin("2", "K", "passive", "right")], [pin("2", "K", "passive", "left"), pin("1", "A", "passive", "right")]]) {
			const diode = symbolModel(buildSymbol(spec({ name: "D_Test", reference: "D", graphic: "schottky" }, pins)));
			expect(diode.pins.find((entry) => entry.name === "K")).toMatchObject({ number: "2", at: { x: -5.08, y: 0 } });
			expect(diode.pins.find((entry) => entry.name === "A")).toMatchObject({ number: "1", at: { x: 5.08, y: 0 } });
			expect(lintSymbol(diode)).toEqual([]);
		}
		const capacitor = symbolModel(buildSymbol(spec({ name: "C_Polarized", reference: "C", graphic: "capacitor-polarized" }, [pin("2", "-", "passive", "top"), pin("1", "+", "passive", "bottom")])));
		expect(capacitor.pins.find((entry) => entry.name === "+")?.at).toEqual({ x: 0, y: 5.08 });
		expect(lintSymbol(capacitor)).toEqual([]);
		expect(() => buildSymbol(spec({ reference: "D", graphic: "led" }, [pin("1", "", "passive", "left"), pin("2", "", "passive", "right")]))).toThrow(/by name, not by order/);
		expect(() => buildSymbol(spec({ reference: "D", graphic: "diode" }, [pin("1", "K", "passive", "left"), pin("2", "K", "passive", "right")]))).toThrow(/by name, not by order/);
		expect(() => buildSymbol(spec({ reference: "C", graphic: "capacitor-polarized" }, [pin("1", "", "passive", "top"), pin("2", "", "passive", "bottom")]))).toThrow(/named "\+"/);

		// A diode whose named pins were swapped by hand is caught by lint, and so is a footprint without a description.
		const good = composeSymbolLibrary([buildSymbol(spec({ name: "D_Test", reference: "D", graphic: "diode" }, [pin("1", "K", "passive", "left"), pin("2", "A", "passive", "right")]))]);
		const reversed = readSymbolLibrary(good.replace('(name "K"', '(name "@"').replace('(name "A"', '(name "K"').replace('(name "@"', '(name "A"')).symbols[0];
		expect(lintSymbol(reversed as NonNullable<typeof reversed>).map((issue) => issue.ruleId)).toEqual(["lib.symbol.polarity-orientation"]);
		const undescribed = readFootprint(serialize(buildFootprint(...SOIC)).replace(/\(descr "[^"]*"\)/, '(descr "")'));
		expect(lintFootprint(undescribed).map((issue) => issue.ruleId)).toEqual(["lib.footprint.description"]);
	});

	it("writes STEP whose bounding box matches the solids", () => {
		const solids = buildPackageModel(SOIC[0]);
		const text = writeStep(solids, { productName: "SOIC-8" });
		expect(writeStep(solids, { productName: "SOIC-8" })).toBe(text);
		const box = stepBoundingBox(text);
		expect(box.min.z).toBe(0);
		expect(box.max.z).toBe(1.75);
		expect(box.max.y - box.min.y).toBeCloseTo(4.9, 6);
		expect(box.max.x).toBeCloseTo(-box.min.x, 6);
		expect(box.max.x).toBeGreaterThan(1.95);
		expect(contentHash("model3d", text)).toMatch(/^[0-9a-f]{64}$/);
	});
});

describe.skipIf(!corpus)("against KiCad 10 and the stock corpus", () => {
	const stock = corpus as NonNullable<typeof corpus>;

	it("reads stock symbol libraries, resolving extends (acceptance 1)", () => {
		for (const name of ["Device", "Regulator_Linear"]) {
			const { version, symbols } = readSymbolLibrary(readFileSync(path.join(stock.symbols, `${name}.kicad_sym`), "utf8"));
			expect(version).toBeGreaterThan(20200000);
			expect(symbols.length).toBeGreaterThan(100);
			expect(symbols.filter((symbol) => symbol.pins.length === 0).map((symbol) => symbol.name), name).toEqual([]);
			if (name === "Regulator_Linear") expect(symbols.some((symbol) => symbol.extends !== undefined)).toBe(true);
			if (name !== "Device") continue;
			const r = symbols.find((symbol) => symbol.name === "R");
			expect(r?.pins).toMatchObject([
				{ number: "1", electrical: "passive", at: { x: 0, y: 3.81 }, angle: 270 },
				{ number: "2", electrical: "passive", at: { x: 0, y: -3.81 }, angle: 90 },
			]);
		}
	});

	it("reads stock footprints: pad counts equal the file's (acceptance 4)", () => {
		for (const file of sampleFootprints(stock.footprints, 20)) {
			const text = readFileSync(file, "utf8");
			expect(readFootprint(text).pads.length, file).toBe(text.match(/\(pad /g)?.length ?? 0);
		}
	});

	it("symbols load in KiCad, and KiCad's re-save changes only the generator line and no hash (acceptance 2, 9)", async () => {
		const dir = scratch("symbols");
		const library = path.join(dir, "ours.kicad_sym");
		const text = composeSymbolLibrary(SYMBOLS.map(buildSymbol));
		writeFileSync(library, text);
		const svgs = await kicad.symbolSvg(library, path.join(dir, "svg"));
		expect(svgs.map((file) => path.basename(file)).sort()).toEqual(["DUAL16_unit1.svg", "DUAL16_unit2.svg", "GND_unit1.svg", "L_unit1.svg", "Q_NMOS_unit1.svg", "R_unit1.svg"]);

		await kicad.upgrade(library, { force: true });
		const saved = readFileSync(library, "utf8");
		expect(saved).not.toBe(text);
		expect(withoutGenerator(saved)).toBe(withoutGenerator(text));

		for (const spec of SYMBOLS) {
			const single = path.join(dir, `${spec.name}.kicad_sym`);
			const ours = composeSymbolLibrary([buildSymbol(spec)]);
			writeFileSync(single, ours);
			await kicad.upgrade(single, { force: true });
			const hash = contentHash("symbol", ours);
			expect(hash).toBe(libraryItemHash("symbol", ours));
			expect(contentHash("symbol", readFileSync(single)), spec.name).toBe(hash);
		}
	});

	it("footprints load in KiCad, and KiCad's re-save changes only the generator lines and no hash (acceptance 3, 9)", async () => {
		const dir = scratch("footprints");
		const pretty = path.join(dir, "ours.pretty");
		mkdirSync(pretty);
		const texts = new Map<string, string>();
		for (const [spec, options] of FOOTPRINTS) {
			texts.set(spec.name, serialize(buildFootprint(spec, options)));
			writeFileSync(path.join(pretty, `${spec.name}.kicad_mod`), texts.get(spec.name) as string);
		}
		const svgs = await kicad.footprintSvg(pretty, path.join(dir, "svg"));
		expect(svgs.length).toBe(FOOTPRINTS.length);

		await kicad.upgrade(pretty, { force: true });
		for (const [name, ours] of texts) {
			const saved = readFileSync(path.join(pretty, `${name}.kicad_mod`), "utf8");
			expect(saved, name).not.toBe(ours);
			expect(withoutGenerator(saved), name).toBe(withoutGenerator(ours));
			expect(contentHash("footprint", saved), name).toBe(contentHash("footprint", ours));
			expect(contentHash("footprint", ours)).toBe(libraryItemHash("footprint", ours));
		}

		const stockChip = readFootprint(readFileSync(path.join(stock.footprints, "Resistor_SMD.pretty", "R_0603_1608Metric.kicad_mod"), "utf8"));
		const chip = readFootprint(texts.get("R_0603_1608Metric") as string);
		for (const pad of chip.pads) {
			const reference = stockChip.pads.find((entry) => entry.number === pad.number);
			expect(Math.abs(pad.at.x - (reference?.at.x as number))).toBeLessThanOrEqual(0.01);
			expect(Math.abs(pad.at.y - (reference?.at.y as number))).toBeLessThanOrEqual(0.01);
			expect(pad.size).toEqual(reference?.size);
		}
	});

	it("KiCad's board STEP export includes a model written by writeStep (acceptance 5)", async () => {
		const dir = scratch("step");
		mkdirSync(path.join(dir, "lib", "3d"), { recursive: true });
		const [spec, options] = SOIC;
		const model = writeStep(buildPackageModel(spec), { productName: spec.name });
		writeFileSync(path.join(dir, "lib", "3d", `${spec.name}.step`), model);
		const board = path.join(dir, "preview.kicad_pcb");
		writeFileSync(board, previewBoard(buildFootprint(spec, options)));
		const exported = await kicad.boardStep(board, path.join(dir, "board.step"));
		expect(exported.warnings).toEqual([]);
		const text = readFileSync(exported.file, "utf8");
		expect(text).toContain(`PRODUCT('${spec.name}'`);
		expect(text.match(/MANIFOLD_SOLID_BREP/g)?.length).toBeGreaterThan(buildPackageModel(spec).length);
	});

	it("renderModelGlb exports the footprint with its model as GLB; itemFrame gives no frame it cannot prove", async () => {
		const library = libraryPaths(workspacePaths(scratch("glb")));
		const [spec, options] = SOIC;
		await writeFootprint(library, spec, options);
		const outDir = path.join(library.root, ".cache", "glb");
		await expect(renderModelGlb({ library, name: spec.name, kicad, outDir })).rejects.toThrow(/3D model "SOIC-8.*not found/);
		await writeModel(library, spec.name, buildPackageModel(spec));
		const glb = await renderModelGlb({ library, name: spec.name, kicad, outDir });
		expect(glb).toBe(path.join(outDir, `${spec.name}.glb`));
		const bytes = readFileSync(glb);
		expect(bytes.subarray(0, 4).toString("latin1")).toBe("glTF");
		const scene = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString("utf8")) as { meshes?: unknown[] };
		expect(scene.meshes?.length, "board and model meshes").toBeGreaterThanOrEqual(2);
		expect(itemFrame("footprint", serialize(buildFootprint(spec, options)))).toBeUndefined();
	});

	it("write tools are idempotent and commit once; library.lint checks the project snapshot (acceptance 7)", async () => {
		const root = scratch("workspace");
		const workspace = workspacePaths(root);
		const library = libraryPaths(workspace);
		const project = projectPaths(workspace, "demo");
		const recorded: { change: Omit<LibraryChange, "at" | "commit">; paths: readonly string[] }[] = [];
		// Behaves like parts.recordChange: commits only paths with uncommitted content, null when they are clean.
		const committed = new Map<string, string>();
		let failCommits = false;
		const tools = createToolPackage({
			kicad,
			recordChange: async (change, paths) => {
				for (const file of paths) expect(existsSync(file), `${file} is on disk before recordChange`).toBe(true);
				if (failCommits) throw new Error("commit failed (simulated)");
				const dirty = paths.filter((file) => committed.get(file) !== readFileSync(file, "hex"));
				if (dirty.length === 0) return null;
				for (const file of dirty) committed.set(file, readFileSync(file, "hex"));
				recorded.push({ change, paths });
				return "0123456789abcdef";
			},
		});
		const context: ToolContext = { project, library, stageKey: "schematic", caller: { role: "generator", model: "faux/test" }, signal: new AbortController().signal, progress: () => undefined };
		const call = (name: string, args: unknown): Promise<ToolResult> => {
			const tool = tools.tools.find((entry) => entry.name === name);
			if (!tool) throw new Error(`no tool ${name}`);
			return tool.execute(args as never, context);
		};
		expect(tools.tools.map((tool) => tool.name)).toEqual(["sym_create", "sym_inspect", "fp_create", "fp_inspect", "model_create", "model_inspect", "lib_list"]);

		const writes: [string, unknown, string, string][] = [
			["sym_create", DUAL, "symbol:DUAL16", path.join(library.symbols, "DUAL16.kicad_sym")],
			["fp_create", { spec: SOIC[0], options: SOIC[1] }, `footprint:${SOIC[0].name}`, path.join(library.footprints, `${SOIC[0].name}.kicad_mod`)],
			["model_create", { footprint: SOIC[0] }, `model3d:${SOIC[0].name}`, path.join(library.models, `${SOIC[0].name}.step`)],
		];
		for (const [name, args, subject, file] of writes) {
			const before = recorded.length;
			const first = await call(name, args);
			expect(first.isError, first.text).toBeFalsy();
			expect(first.changed).toEqual([{ path: `library:${path.relative(library.root, file)}` }]);
			expect(recorded.length).toBe(before + 1);
			expect(recorded[before]).toMatchObject({ change: { action: "create", subject, by: { role: "generator" }, project: "demo" }, paths: [file] });
			const bytes = readFileSync(file);
			const second = await call(name, args);
			expect(second.isError, second.text).toBeFalsy();
			expect(second.text).toContain("unchanged");
			expect(second.changed).toBeUndefined();
			expect(recorded.length).toBe(before + 1);
			expect(readFileSync(file).equals(bytes)).toBe(true);
			if (name === "model_create") continue;
			expect(first.images?.length, `${name} render: ${first.text}`).toBeGreaterThan(0);
			expect(first.text).toContain("Lint: clean");
		}

		// A write whose commit fails leaves the file on disk; the identical retry must get it committed (review M1).
		failCommits = true;
		const uncommitted = await call("sym_create", RESISTOR);
		expect(uncommitted.isError).toBe(true);
		const resistorFile = path.join(library.symbols, "R.kicad_sym");
		expect(existsSync(resistorFile)).toBe(true);
		failCommits = false;
		const before = recorded.length;
		const retried = await call("sym_create", RESISTOR);
		expect(retried.isError, retried.text).toBeFalsy();
		expect(retried.text).toContain("left it uncommitted; now committed");
		expect(retried.changed).toEqual([{ path: "library:symbols/R.kicad_sym" }]);
		expect(recorded.slice(before)).toMatchObject([{ change: { subject: "symbol:R" }, paths: [resistorFile] }]);
		expect((await call("sym_create", RESISTOR)).text).toContain("unchanged (");
		expect(recorded.length).toBe(before + 1);
		rmSync(resistorFile);
		// Malformed arguments come back as messages that name the missing field (review m3).
		expect((await call("sym_create", { name: "X1", reference: "U", description: "no units" })).text).toContain("needs `units`");
		expect((await call("fp_create", { spec: SOIC[0] })).text).toContain("needs `options`");
		expect((await call("fp_create", { spec: { kind: "blob", name: "X1" }, options: SOIC[1] })).text).toContain("unknown kind");
		expect(recorded.length).toBe(before + 1);

		const inspected = await call("model_inspect", { name: SOIC[0].name, footprint: SOIC[0].name });
		expect(inspected.isError, inspected.text).toBeFalsy();
		expect(inspected.images?.length, inspected.text).toBe(2);
		expect((inspected.data as { boundingBox: { max: { z: number } } }).boundingBox.max.z).toBe(1.75);
		expect((await call("lib_list", {})).data).toEqual({ source: "library", symbols: ["DUAL16"], footprints: [SOIC[0].name], models: [SOIC[0].name] });
		const refused = await call("sym_inspect", { name: "../../etc/passwd" });
		expect(refused.isError).toBe(true);

		// A project snapshot laid out the way parts.syncProjectLibrary writes it (PLAN §5.6).
		const check = checks.find((entry) => entry.id === "library.lint");
		const run = async () => (check as NonNullable<typeof check>).run({ project, library, stageKey: "schematic", signal: new AbortController().signal });
		expect(await run()).toMatchObject({ status: "pass", issues: [{ code: "lib.empty-snapshot", severity: "info" }] });
		mkdirSync(path.join(project.kicadLib, "3d"), { recursive: true });
		writeFileSync(path.join(project.kicadLib, "eisler.kicad_sym"), composeSymbolLibrary([buildSymbol(DUAL), buildSymbol(GROUND)]));
		cpSync(library.footprints, path.join(project.kicadLib, "eisler.pretty"), { recursive: true });
		expect(await run()).toMatchObject({ status: "fail", issues: [{ code: "lib.footprint.model-missing" }] });
		cpSync(library.models, path.join(project.kicadLib, "3d"), { recursive: true });
		expect(await run()).toMatchObject({ status: "pass", issues: [], counts: { error: 0, warning: 0 }, stageKey: "schematic" });
		const footprintFile = path.join(project.kicadLib, "eisler.pretty", `${SOIC[0].name}.kicad_mod`);
		writeFileSync(footprintFile, readFileSync(footprintFile, "utf8").replaceAll("(width 0.15)", "(width 0.12)"));
		const failed = await run();
		expect(failed.status).toBe("fail");
		expect(failed.issues.map((issue) => issue.code)).toEqual(["fp.silk-line-width"]);
		expect((await call("fp_inspect", { name: SOIC[0].name, source: "project", layers: ["F.Cu", "F.SilkS"] })).text).toContain("fp.silk-line-width");
	});
});
