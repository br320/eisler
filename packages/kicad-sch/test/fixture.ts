import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { projectPaths, workspacePaths } from "@eisler/contracts";
import type { ProjectPaths } from "@eisler/contracts";
import { composeSymbolLibrary, symbolNodes, upsertLibTableEntry } from "@eisler/kicad-core";
import { createKicadRunner, kicadCorpus } from "@eisler/kicad-runner";
import type { PartInfo, SchematicDeps } from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const corpus = kicadCorpus();
export const DEMO = corpus ? path.join(corpus.app, "demos", "pic_programmer") : "";

/** Stock symbols used as test data only (never as parts): [library file, symbol names]. */
const FIXTURE_SYMBOLS: [string, string[]][] = [
	["Device", ["R", "LED"]],
	["Connector_Generic", ["Conn_01x03"]],
	["Amplifier_Operational", ["LM2904", "LM358"]],
	["power", ["GND", "+5V", "PWR_FLAG"]],
];

export const PARTS: Record<string, PartInfo> = {
	"RES-0603-1K00": { ipn: "RES-0603-1K00", symbol: "R", footprint: "R_0603_1608Metric", value: "1k", mpn: "RC0603FR-071KL", manufacturer: "Yageo", datasheet: "datasheets/yageo/rc0603.pdf", description: "Resistor 1k 1% 0603" },
	"LED-0603-RED": { ipn: "LED-0603-RED", symbol: "LED", footprint: "LED_0603_1608Metric", value: "RED", mpn: "150060RS75000", manufacturer: "Wurth" },
	"CON-HDR-1X03": { ipn: "CON-HDR-1X03", symbol: "Conn_01x03", footprint: "PinHeader_1x03_P2.54mm_Vertical", value: "HDR-1x03" },
	"IC-LM358": { ipn: "IC-LM358", symbol: "LM358", footprint: "SOIC-8_3.9x4.9mm_P1.27mm", value: "LM358" },
};

export function deps(): SchematicDeps {
	return { kicad: createKicadRunner(), resolvePart: async (ipn) => PARTS[ipn] };
}

/** A fresh project under `.tmp/<name>/` (the Flatpak sandbox cannot see /tmp) with a library snapshot and its table. */
export function freshProject(name: string): ProjectPaths {
	if (!corpus) throw new Error("the KiCad stock corpus is required");
	const workspace = path.join(here, "../.tmp", name);
	rmSync(workspace, { recursive: true, force: true });
	const project = projectPaths(workspacePaths(workspace), "demo");
	mkdirSync(project.kicadLib, { recursive: true });
	const nodes = FIXTURE_SYMBOLS.flatMap(([library, names]) => {
		const all = symbolNodes(readFileSync(path.join(corpus.symbols, `${library}.kicad_sym`), "utf8"));
		return names.map((symbol) => {
			const node = all.find((candidate) => candidate.children[0]?.kind === "string" && candidate.children[0].value === symbol);
			if (!node) throw new Error(`stock symbol ${library}:${symbol} not found`);
			return node;
		});
	});
	writeFileSync(path.join(project.kicadLib, "eisler.kicad_sym"), composeSymbolLibrary(nodes));
	const entry = { name: "eisler", type: "KiCad", uri: "${KIPRJMOD}/lib/eisler.kicad_sym", options: "", descr: "" };
	writeFileSync(path.join(project.kicad, "sym-lib-table"), upsertLibTableEntry(undefined, "sym", entry));
	return project;
}
