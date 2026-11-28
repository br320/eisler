import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { projectPaths, workspacePaths } from "@eisler/contracts";
import type { ProjectPaths } from "@eisler/contracts";
import { writeLibTable } from "@eisler/kicad-core";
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
