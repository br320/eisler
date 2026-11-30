import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { projectPaths, workspacePaths } from "@eisler/contracts";
import type { ProjectPaths } from "@eisler/contracts";
import { parse, writeLibTable } from "@eisler/kicad-core";
import { createKicadRunner, kicadCorpus } from "@eisler/kicad-runner";
import type { KicadRunner } from "@eisler/kicad-runner";
import { fabProfile } from "@eisler/knowledge";
import type { BoardDeps } from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const TMP = path.join(here, "../.tmp");
export const corpus = kicadCorpus();
export const DEMO = corpus ? path.join(corpus.app, "demos/pic_programmer") : "";
export const DEMO_BOARD = path.join(DEMO, "pic_programmer.kicad_pcb");

let runner: KicadRunner | undefined;
export const kicad = (): KicadRunner => (runner ??= createKicadRunner({ scratchDir: path.join(TMP, "runner") }));
export const deps = (): BoardDeps => ({ kicad: kicad(), fab: () => fabProfile() });

/** A fresh scratch directory under the package (the Flatpak sandbox cannot see /tmp). */
export function scratch(name: string): string {
	const dir = path.join(TMP, name);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	return dir;
}

const TEMPLATE = path.join(TMP, "fixture-template");
const FOOTPRINT_FIELD = /\(property "Footprint" "([^":]+):([^"]+)"/g;

/**
 * The stock `pic_programmer` schematic as an Eisler project: every Footprint field points at the `eisler` library
 * and the footprints it names are copied from the stock corpus into `kicad/lib/eisler.pretty/` (test data only),
 * re-saved once by KiCad so they are in its saved form with uuids. Built once, then copied per test.
 */
async function buildTemplate(slug: string): Promise<void> {
	if (!corpus) throw new Error("KiCad corpus not available");
	rmSync(TEMPLATE, { recursive: true, force: true });
	const kicadDir = path.join(TEMPLATE, "kicad");
	const pretty = path.join(kicadDir, "lib", "eisler.pretty");
	mkdirSync(pretty, { recursive: true });
	const wanted = new Map<string, string>();
	for (const [source, target] of [["pic_programmer.kicad_sch", `${slug}.kicad_sch`], ["pic_sockets.kicad_sch", "pic_sockets.kicad_sch"]] as const) {
		const text = readFileSync(path.join(DEMO, source), "utf8");
		for (const match of text.matchAll(FOOTPRINT_FIELD)) wanted.set(match[2] as string, match[1] as string);
		writeFileSync(path.join(kicadDir, target), text.replace(FOOTPRINT_FIELD, '(property "Footprint" "eisler:$2"').replaceAll('(project "pic_programmer"', `(project "${slug}"`));
	}
	for (const [name, library] of wanted) {
		const stock = path.join(corpus.footprints, `${library}.pretty`, `${name}.kicad_mod`);
		const local = path.join(DEMO, "libs", "pic_programmer_fp.pretty", `${name}.kicad_mod`);
		cpSync(existsSync(stock) ? stock : local, path.join(pretty, `${name}.kicad_mod`));
	}
	cpSync(path.join(DEMO, "pic_programmer.kicad_sym"), path.join(kicadDir, "pic_programmer.kicad_sym"));
	cpSync(path.join(DEMO, "sym-lib-table"), path.join(kicadDir, "sym-lib-table"));
	cpSync(path.join(DEMO, "pic_programmer.kicad_pro"), path.join(kicadDir, `${slug}.kicad_pro`));
	writeFileSync(path.join(kicadDir, "fp-lib-table"), writeLibTable("fp", [{ name: "eisler", type: "KiCad", uri: "${KIPRJMOD}/lib/eisler.pretty", options: "", descr: "" }]));
	await kicad().upgrade(pretty, { force: true });
}

export const SLUG = "demo";
let template: Promise<void> | undefined;

/** A project directory holding the demo schematic and its library snapshot, without a board. */
export async function demoProject(name: string): Promise<ProjectPaths> {
	await (template ??= buildTemplate(SLUG));
	const workspace = workspacePaths(scratch(name));
	const project = projectPaths(workspace, SLUG);
	mkdirSync(path.dirname(project.root), { recursive: true });
	cpSync(TEMPLATE, project.root, { recursive: true });
	return project;
}

/** An empty project (no schematic) for the tests that only need a board. */
export function emptyProject(name: string): ProjectPaths {
	const project = projectPaths(workspacePaths(scratch(name)), SLUG);
	mkdirSync(project.kicad, { recursive: true });
	return project;
}

const BASE = path.join(TMP, "fixture-base");
let base: Promise<void> | undefined;

async function buildBase(): Promise<void> {
	const { createBoardEditor } = await import("../src/index.js");
	const project = await demoProject("fixture-base-build");
	const editor = createBoardEditor(project, deps());
	await editor.createBoard({ copperLayers: 2, thicknessMm: 1.6 });
	await editor.setOutline({ shape: { kind: "rect", x: 50, y: 40, w: 160, h: 100 } });
	await editor.setRules({ netClasses: [] });
	await editor.syncFromSchematic();
	rmSync(BASE, { recursive: true, force: true });
	cpSync(project.root, BASE, { recursive: true });
}

/** The demo design with a 160 × 100 mm two-layer board, fab rules, and all 63 footprints parked below it. */
export async function boardProject(name: string): Promise<ProjectPaths> {
	await (base ??= buildBase());
	const project = projectPaths(workspacePaths(scratch(name)), SLUG);
	mkdirSync(path.dirname(project.root), { recursive: true });
	cpSync(BASE, project.root, { recursive: true });
	return project;
}

const ESCAPE_FOOTPRINTS = { qfn: ["Package_DFN_QFN", "QFN-48-1EP_7x7mm_P0.5mm_EP5.6x5.6mm"], xt30: ["Connector_AMASS", "AMASS_XT30PW-M_1x02_P2.50mm_Horizontal"] } as const;

/** Stock footprints for the escape fixture, re-saved once by KiCad so they carry uuids (test data only). */
async function escapeLibrary(): Promise<Record<keyof typeof ESCAPE_FOOTPRINTS, string>> {
	if (!corpus) throw new Error("KiCad corpus not available");
	const pretty = path.join(TMP, "escape-lib", "stock.pretty");
	if (!existsSync(pretty)) {
		mkdirSync(pretty, { recursive: true });
		for (const [library, name] of Object.values(ESCAPE_FOOTPRINTS)) cpSync(path.join(corpus.footprints, `${library}.pretty`, `${name}.kicad_mod`), path.join(pretty, `${name}.kicad_mod`));
		await kicad().upgrade(pretty, { force: true });
	}
	const read = ([, name]: readonly [string, string]): string => readFileSync(path.join(pretty, `${name}.kicad_mod`), "utf8");
	return { qfn: read(ESCAPE_FOOTPRINTS.qfn), xt30: read(ESCAPE_FOOTPRINTS.xt30) };
}

/**
 * The first run's U3/J1 situation on a 40 × 40 mm four-layer board: QFN-48 U1 with the 3.5 mm round minus pad of
 * XT30 J1 (net GND) 0.45 mm above its top pin row, centred between pins 42 and 43; QFN-48 U2 placed with room all
 * round. Pin n of U1 and pin n of U2 share net `N<n>`; both exposed pads and J1 pad 2 are GND.
 */
export async function escapeProject(name: string): Promise<ProjectPaths> {
	const { createBoardEditor } = await import("../src/index.js");
	const { Board } = await import("../src/board.js");
	const { assignPadNets, instantiateFootprint, linkToSchematic, setPosition, setRotation } = await import("../src/footprint.js");
	const library = await escapeLibrary();
	const project = emptyProject(name);
	const editor = createBoardEditor(project, deps());
	await editor.createBoard({ copperLayers: 4, thicknessMm: 1.6 });
	await editor.setOutline({ shape: { kind: "rect", x: 100, y: 100, w: 40, h: 40 } });
	await editor.setRules({ netClasses: [] });
	const board = await Board.load(project.kicadBoard);
	const add = (ref: string, text: string, libId: string, at: { x: number; y: number }, rotation: number, net: (pad: string) => string): void => {
		const node = instantiateFootprint(parse(text), libId, { slug: SLUG, key: ref });
		linkToSchematic(node, { ref, value: ref, path: `/${ref}`, sheetName: "/", fields: {}, dnp: false, excludeFromBom: false });
		assignPadNets(node, (pad) => ({ net: net(pad) }));
		setRotation(node, rotation);
		setPosition(node, at);
		board.insert(node);
	};
	const qfnNet = (pad: string): string => (pad === "49" ? "GND" : `N${pad}`);
	add("U1", library.qfn, `eisler:${ESCAPE_FOOTPRINTS.qfn[1]}`, { x: 115, y: 125 }, 0, qfnNet);
	add("U2", library.qfn, `eisler:${ESCAPE_FOOTPRINTS.qfn[1]}`, { x: 128, y: 128 }, 0, qfnNet);
	// Turned 90°: pad 1 at the anchor, pad 2 5 mm below it. U1's top pin row ends 125 - 3.875 = 121.125; pad 2's lowest
	// point is 0.45 mm above that.
	add("J1", library.xt30, `eisler:${ESCAPE_FOOTPRINTS.xt30[1]}`, { x: 115, y: 121.125 - 0.45 - 1.75 - 5 }, 90, (pad) => (pad === "2" ? "GND" : pad === "1" ? "VBAT" : ""));
	await board.save();
	return project;
}
