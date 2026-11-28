import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KICAD_FORMAT } from "@eisler/contracts";
import {
	canonicalHash,
	child,
	composeSymbolLibrary,
	defaultNetClass,
	deterministicUuid,
	formatNumber,
	itemNodeHash,
	libraryItemHash,
	list,
	newProject,
	parse,
	patchProject,
	readLibTable,
	readProject,
	removeChildren,
	serialize,
	SexprError,
	str,
	setChild,
	stringValue,
	sym,
	symbolNodes,
	upsertLibTableEntry,
	walk,
	writeProject,
	type KicadProject,
	type List,
} from "../src/index.js";
import { DEMO, hasCorpus, KICAD_FP, KICAD_SYM, runKicadCli, sampleFootprints, scratch } from "./corpus.js";

const read = (file: string): string => readFileSync(file, "utf8");

function minimalSchematic(): List {
	return list(
		"kicad_sch",
		list("version", KICAD_FORMAT.schematic),
		list("generator", KICAD_FORMAT.generator),
		list("generator_version", KICAD_FORMAT.generatorVersion),
		list("uuid", deterministicUuid("test", "minimal-schematic")),
		list("paper", "A4"),
		list("lib_symbols"),
		list("sheet_instances", list("path", "/", list("page", "1"))),
	);
}

interface ErcReport {
	sheets: { violations: unknown[] }[];
}

function runErc(schematic: string): { status: number; violations: number } {
	const report = `${schematic}.erc.json`;
	const result = runKicadCli(["sch", "erc", "--format", "json", "--severity-all", "--exit-code-violations", "-o", report, schematic]);
	expect(existsSync(report), `kicad-cli sch erc wrote no report: ${result.output}`).toBe(true);
	const parsed = JSON.parse(read(report)) as ErcReport;
	return { status: result.status, violations: parsed.sheets.reduce((sum, sheet) => sum + sheet.violations.length, 0) };
}

describe("syntax without KiCad", () => {
	it("keeps bare tokens bare, strings quoted, numbers and unicode verbatim", () => {
		const text = '(a (layers 0x0000_0001 "F.Cu" signal) (property ki_fp_filters "R_*") (n 0.0254 1.60 -3.37 1e3) (v "100µF\\n\\"q\\" \\\\"))\n';
		const tree = parse(text);
		expect(serialize(tree, { style: "compact" })).toBe(text.trimEnd());
		expect(stringValue(child(tree, "v"))).toBe('100µF\n"q" \\');
		expect(child(tree, "n")?.children[1]).toEqual({ kind: "number", value: 1.6, raw: "1.60" });
	});

	it("reports the position of a syntax error", () => {
		const error = (() => {
			try {
				parse('(a\n  (b "x")\n  (c', { file: "x.kicad_sch" });
			} catch (caught) {
				return caught;
			}
		})();
		expect(error).toBeInstanceOf(SexprError);
		expect(error).toMatchObject({ file: "x.kicad_sch", line: 3, column: 3 });
	});

	it("formats numbers the way KiCad does and derives stable uuids", () => {
		expect([1.27, -0, 0.1 + 0.2, 1e-7, 2.5400001, 100, -3.370000].map(formatNumber)).toEqual(["1.27", "0", "0.3", "0", "2.54", "100", "-3.37"]);
		expect(deterministicUuid("sch", "R1", "pin1")).toBe(deterministicUuid("sch", "R1", "pin1"));
		expect(deterministicUuid("sch", "R1", "pin1")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(deterministicUuid("sch", "R1", "pin1")).not.toBe(deterministicUuid("sch", "R", "1pin1"));
	});

	it("edits a tree in place and idempotently", () => {
		const tree = parse('(footprint "R" (layer "F.Cu") (descr "old") (pad "1" smd) (pad "2" smd))');
		for (let i = 0; i < 2; i++) {
			setChild(tree, list("descr", "new"));
			setChild(tree, list("tags", "resistor"), { after: ["descr", "layer"] });
		}
		expect(removeChildren(tree, "pad")).toBe(2);
		expect(serialize(tree, { style: "compact" })).toBe('(footprint "R" (layer "F.Cu") (descr "new") (tags "resistor"))');
		const seen: string[] = [];
		walk(tree, (node, parents) => seen.push(`${parents.map((p) => p.tag).join("/")}>${node.tag}`));
		expect(seen).toEqual([">footprint", "footprint>layer", "footprint>descr", "footprint>tags"]);
		expect(() => sym("has space")).toThrow(RangeError);
	});

	it("keeps row flags and number spellings that an edit restates", () => {
		const table = '(fp_lib_table\n\t(version 7)\n\t(lib (name "a") (type "KiCad") (uri "x") (options "") (descr "") (disabled))\n)\n';
		const entry = { name: "a", type: "KiCad", uri: "y", options: "", descr: "" };
		const upserted = upsertLibTableEntry(table, "fp", entry);
		expect(upserted).toBe(table.replace('"x"', '"y"'));
		expect(upsertLibTableEntry(upserted, "fp", entry)).toBe(upserted);
		expect(() => readLibTable("(fp_lib_table (lib", { file: "fp-lib-table" })).toThrow(/^fp-lib-table:1:/);

		const project = readProject('{"a": 1.0, "b": [2.0, {"c": 3.0}], "d": 4.0}');
		const flat = (p: KicadProject): string => writeProject(p).replace(/\n\s*/g, " ").trim();
		expect(flat(patchProject(project, { a: 1, b: [2, { c: 3 }], d: 5 }))).toBe('{ "a": 1.0, "b": [ 2.0, { "c": 3.0 } ], "d": 5 }');
		expect(flat(patchProject(project, { b: [7, 2] }))).toBe('{ "a": 1.0, "b": [ 7, 2 ], "d": 4.0 }');
	});

	it("hashes content without the root format version, and exports the complete default net class", () => {
		const footprint = '(footprint "R" (version 20260206) (generator "eisler") (layer "F.Cu") (pad "1" smd (uuid "a")))';
		const hash = (text: string): string => canonicalHash(parse(text), { dropUuids: true });
		expect(hash(footprint.replace("20260206", "20270101"))).toBe(hash(footprint));
		expect(libraryItemHash("footprint", footprint.replace("20260206", "20270101"))).toBe(hash(footprint));
		const nested = footprint.replace('(layer "F.Cu")', '(layer "F.Cu") (model (version 1))');
		expect(hash(nested.replace("(version 1)", "(version 2)"))).not.toBe(hash(nested));

		const symbol = list("symbol", "A", list("pin_names", list("offset", 0)));
		expect(() => libraryItemHash("symbol", composeSymbolLibrary([symbol, { ...symbol, children: [str("B")] }]))).toThrow(/found 2/);
		expect(() => composeSymbolLibrary([symbol, symbol])).toThrow(/duplicate symbol name "A"/);

		expect(defaultNetClass({ name: "Power", track_width: 0.5 })).toEqual({ ...classesOf(newProject("x"))[0], name: "Power", track_width: 0.5 });
	});

	it("survives deep nesting and wraps long point lists like KiCad", () => {
		const depth = 100_000;
		expect(walkDepth(parse("(a ".repeat(depth) + ")".repeat(depth)))).toBe(depth);
		const pts = list("pts", ...Array.from({ length: 12 }, (_, i) => list("xy", sym(`${100 + i}.123456`), sym("200.123456"))));
		const lines = serialize(list("polygon", pts)).split("\n");
		// Each point is 26 columns; a fifth would start at column 107, past KiCad's limit of 99.
		expect(lines.slice(2, 5).map((line) => line.match(/\(xy/g)?.length)).toEqual([4, 4, 4]);
	});
});

function classesOf(project: KicadProject): Record<string, unknown>[] {
	return (project["net_settings"] as { classes: Record<string, unknown>[] }).classes;
}

function walkDepth(root: List): number {
	let depth = 0;
	for (let node: List | undefined = root; node !== undefined; node = node.children.find((c) => c.kind === "list")) depth++;
	return depth;
}

describe.skipIf(!hasCorpus)("KiCad 10 corpus", () => {
	it("round-trips KiCad-saved files byte for byte", () => {
		const files = [
			`${DEMO}/pic_programmer.kicad_sch`,
			`${DEMO}/pic_sockets.kicad_sch`,
			`${DEMO}/pic_programmer.kicad_pcb`,
			`${DEMO}/pic_programmer.kicad_sym`,
			`${DEMO}/fp-lib-table`,
			`${KICAD_SYM}/Device.kicad_sym`,
			`${KICAD_FP}/Resistor_SMD.pretty/R_0603_1608Metric.kicad_mod`,
		];
		for (const file of files) {
			const text = read(file);
			expect(serialize(parse(text, { file })) === text, `round trip of ${file}`).toBe(true);
		}
	});

	it("parses and writes the demo board in well under a second", () => {
		const text = read(`${DEMO}/pic_programmer.kicad_pcb`);
		const start = performance.now();
		serialize(parse(text));
		expect(performance.now() - start).toBeLessThan(1000);
	});

	it("writes footprints exactly as KiCad re-saves them and hashes their content stably", () => {
		// Stock footprints come from a generator script, not from KiCad, and about one in six is laid out
		// differently (one (xy …) per line). KiCad's own re-save is therefore the oracle for the 20 samples.
		const dir = scratch("footprints");
		const reference = `${KICAD_FP}/Resistor_SMD.pretty/R_0603_1608Metric.kicad_mod`;
		const sources = [reference, ...sampleFootprints(20)];
		const saved = path.join(dir, "saved.pretty");
		for (const source of sources) cpSync(source, path.join(saved, path.basename(source)));
		expect(runKicadCli(["fp", "upgrade", "--force", saved]).status).toBe(0);
		const again = path.join(dir, "again.pretty");
		cpSync(saved, again, { recursive: true });
		expect(runKicadCli(["fp", "upgrade", "--force", again]).status).toBe(0);

		for (const source of sources) {
			const name = path.basename(source);
			const savedText = read(path.join(saved, name));
			const tree = parse(savedText);
			expect(serialize(tree) === savedText, `round trip of re-saved ${name}`).toBe(true);
			expect(canonicalHash(parse(read(path.join(again, name))), { dropUuids: true }), `hash of ${name} after a second save`).toBe(
				canonicalHash(tree, { dropUuids: true }),
			);
			expect(libraryItemHash("footprint", read(path.join(again, name))), `library hash of ${name} after a second save`).toBe(
				libraryItemHash("footprint", savedText),
			);
		}

		// First save of a generator-written footprint: uuids and the generator tokens are ignored by the hash; the
		// two empty properties KiCad adds are content and have to be accounted for by the caller.
		const original = parse(read(reference));
		const resaved = parse(read(path.join(saved, path.basename(reference))));
		expect(canonicalHash(resaved, { dropUuids: true })).not.toBe(canonicalHash(original, { dropUuids: true }));
		expect(canonicalHash(withoutKicadSaveAdditions(resaved), { dropUuids: true })).toBe(canonicalHash(original, { dropUuids: true }));
		expect(canonicalHash(resaved)).not.toBe(canonicalHash(resaved, { dropUuids: true }));
	});

	it("composes a symbol library KiCad accepts and re-saves unchanged, with one hash per symbol", () => {
		const stock = symbolNodes(read(`${KICAD_SYM}/Device.kicad_sym`));
		const pick = (name: string): List => stock.find((node) => stringValue(node) === name) as List;
		const resistor = pick("R");
		const single = composeSymbolLibrary([resistor]);
		const pair = composeSymbolLibrary([resistor, pick("C")]);
		expect(symbolNodes(pair).map((node) => stringValue(node))).toEqual(["C", "R"]);
		expect(libraryItemHash("symbol", single)).toBe(itemNodeHash(resistor));
		expect(itemNodeHash(symbolNodes(pair)[1] as List)).toBe(itemNodeHash(resistor));

		const dir = scratch("symbols");
		const library = path.join(dir, "pair.kicad_sym");
		writeFileSync(library, pair);
		const svg = runKicadCli(["sym", "export", "svg", "-o", path.join(dir, "svg"), library]);
		expect(svg.status, svg.output).toBe(0);
		expect(readdirSync(path.join(dir, "svg")).filter((name) => name.endsWith(".svg")).length).toBeGreaterThanOrEqual(2);

		expect(runKicadCli(["sym", "upgrade", "--force", library]).status).toBe(0);
		const withoutGenerator = (text: string): string => text.replace(/^\t\(generator "[^"]*"\)\n/m, "");
		expect(read(library)).not.toBe(pair);
		expect(withoutGenerator(read(library))).toBe(withoutGenerator(pair));
	});

	it("builds a minimal schematic KiCad accepts and re-saves unchanged, with a minimal project beside it", () => {
		const dir = scratch("minimal");
		const schematic = path.join(dir, "minimal.kicad_sch");
		const ours = serialize(minimalSchematic());
		writeFileSync(schematic, ours);
		writeFileSync(path.join(dir, "minimal.kicad_pro"), writeProject(newProject("minimal")));
		expect(runErc(schematic)).toEqual({ status: 0, violations: 0 });

		expect(runKicadCli(["sch", "upgrade", "--force", schematic]).status).toBe(0);
		const withoutGenerator = (text: string): string => text.replace(/^\t\(generator "[^"]*"\)\n/m, "");
		expect(withoutGenerator(read(schematic))).toBe(withoutGenerator(ours));
	});

	it("upserts library table rows idempotently and KiCad resolves the library", () => {
		const dir = scratch("libtable");
		cpSync(DEMO, dir, { recursive: true });
		const table = path.join(dir, "fp-lib-table");
		const board = path.join(dir, "pic_programmer.kicad_pcb");
		const missingLibraries = (): string[] => {
			const report = path.join(dir, "drc.json");
			runKicadCli(["pcb", "drc", "--format", "json", "--severity-all", "-o", report, board]);
			const parsed = JSON.parse(read(report)) as { violations: { type: string; description: string }[] };
			return parsed.violations.filter((v) => v.type === "lib_footprint_issues").map((v) => v.description);
		};

		rmSync(table);
		cpSync(`${KICAD_FP}/Capacitor_THT.pretty`, path.join(dir, "libs/Capacitor_THT.pretty"), { recursive: true });
		expect(missingLibraries().some((d) => d.includes("library 'Capacitor_THT'"))).toBe(true);

		const entry = { name: "Capacitor_THT", type: "KiCad", uri: "${KIPRJMOD}/libs/Capacitor_THT.pretty", options: "", descr: "" };
		const once = upsertLibTableEntry(undefined, "fp", entry);
		expect(upsertLibTableEntry(once, "fp", entry)).toBe(once);
		expect(once).toBe(
			'(fp_lib_table\n\t(version 7)\n\t(lib (name "Capacitor_THT") (type "KiCad") (uri "${KIPRJMOD}/libs/Capacitor_THT.pretty") (options "") (descr ""))\n)\n',
		);
		writeFileSync(table, once);
		expect(missingLibraries().some((d) => d.includes("library 'Capacitor_THT'"))).toBe(false);

		// The stock sym-lib-table uses the older two-space form; an upsert rewrites it canonically and keeps its row.
		const symTable = upsertLibTableEntry(read(`${DEMO}/sym-lib-table`), "sym", { ...entry, name: "eisler", uri: "${KIPRJMOD}/lib/symbols" });
		expect(readLibTable(symTable).libs.map((lib) => lib.name)).toEqual(["pic_programmer", "eisler"]);
		expect(symTable.split("\n")[2]).toBe('\t(lib (name "pic_programmer") (type "KiCad") (uri "${KIPRJMOD}/pic_programmer.kicad_sym") (options "") (descr ""))');
	});

	it("round-trips and patches the demo project file without disturbing it", () => {
		const text = read(`${DEMO}/pic_programmer.kicad_pro`);
		const project = readProject(text);
		expect(writeProject(project)).toBe(text);
		expect(writeProject(patchProject(project, {}))).toBe(text);

		const patched = patchProject(project, { board: { design_settings: { rules: { min_clearance: 0.127 } } }, erc: { rule_severities: { pin_not_connected: "warning" } } });
		const before = text.split("\n");
		const after = writeProject(patched).split("\n");
		expect(after.length).toBe(before.length);
		expect(after.filter((line, i) => line !== before[i]).map((line) => line.trim())).toEqual(['"min_clearance": 0.127,', '"pin_not_connected": "warning",']);
		expect(writeProject(project)).toBe(text);
	});

	it("writes a new project that leaves KiCad's default clearance check on", () => {
		const dir = scratch("clearance");
		const board = path.join(dir, "gap.kicad_pcb");
		writeFileSync(board, serialize(boardWithTightGap()));
		const clearanceViolations = (project: KicadProject): string[] => {
			writeFileSync(path.join(dir, "gap.kicad_pro"), writeProject(project));
			const report = path.join(dir, "drc.json");
			rmSync(report, { force: true });
			const result = runKicadCli(["pcb", "drc", "--format", "json", "--severity-all", "-o", report, board]);
			expect(existsSync(report), `kicad-cli pcb drc wrote no report: ${result.output}`).toBe(true);
			const parsed = JSON.parse(read(report)) as { violations: { type: string; description: string }[] };
			return parsed.violations.filter((v) => v.type === "clearance").map((v) => v.description);
		};
		const project = newProject("gap");
		expect(clearanceViolations(project)).toEqual([expect.stringContaining("clearance 0.2000 mm")]);
		// The class is read, not ignored: a patched clearance is the one KiCad reports.
		const classes = (project["net_settings"] as { classes: Record<string, unknown>[] }).classes;
		const wider = patchProject(project, { net_settings: { classes: [{ ...classes[0], clearance: 0.3 }] } });
		expect(clearanceViolations(wider)).toEqual([expect.stringContaining("clearance 0.3000 mm")]);
	});

	it("writes a new project whose patched ERC severities KiCad applies", () => {
		const dir = scratch("project");
		for (const name of ["pic_programmer.kicad_sch", "pic_sockets.kicad_sch", "pic_programmer.kicad_sym", "sym-lib-table"]) {
			cpSync(`${DEMO}/${name}`, path.join(dir, name));
		}
		const severities = (project: KicadProject): string[] => {
			writeFileSync(path.join(dir, "pic_programmer.kicad_pro"), writeProject(project));
			const report = path.join(dir, "erc.json");
			runKicadCli(["sch", "erc", "--format", "json", "--severity-all", "-o", report, path.join(dir, "pic_programmer.kicad_sch")]);
			const parsed = JSON.parse(read(report)) as { sheets: { violations: { type: string; severity: string }[] }[] };
			return [...new Set(parsed.sheets.flatMap((sheet) => sheet.violations.map((v) => `${v.type}:${v.severity}`)))];
		};
		const project = newProject("pic_programmer");
		expect(severities(project)).toEqual(["footprint_link_issues:warning"]);
		expect(severities(patchProject(project, { erc: { rule_severities: { footprint_link_issues: "error" } } }))).toEqual(["footprint_link_issues:error"]);
	});
});

/** Two F.Cu tracks of different nets 0.01 mm apart: a clearance violation under any sane Default net class. */
function boardWithTightGap(): List {
	const track = (y: number, net: string): List =>
		list("segment", list("start", 20, y), list("end", 40, y), list("width", 0.2), list("layer", "F.Cu"), list("net", net), list("uuid", deterministicUuid("test", "gap", net)));
	return list(
		"kicad_pcb",
		list("version", KICAD_FORMAT.board),
		list("generator", KICAD_FORMAT.generator),
		list("generator_version", KICAD_FORMAT.generatorVersion),
		list("general", list("thickness", 1.6)),
		list("paper", "A4"),
		list("layers", list("0", "F.Cu", sym("signal")), list("2", "B.Cu", sym("signal")), list("25", "Edge.Cuts", sym("user"))),
		track(25, "A"),
		track(25.21, "B"),
	);
}

const KICAD_ADDED_PROPERTIES = new Set(["Datasheet", "Description"]);

/** Removes the empty hidden properties `fp upgrade` adds to a footprint that lacked them. */
function withoutKicadSaveAdditions(footprint: List): List {
	return {
		...footprint,
		children: footprint.children.filter(
			(item) => !(item.kind === "list" && item.tag === "property" && KICAD_ADDED_PROPERTIES.has(stringValue(item) ?? "") && stringValue(item, 1) === ""),
		),
	};
}
