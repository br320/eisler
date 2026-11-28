import type { Anchor, ArtifactEntry, ViewDescriptor } from "@eisler/contracts";
import { analysisRuns, analysisSummary } from "../fixtures/records.js";
import type { AnalysisBundle, Marker } from "../src/index.js";

export interface ViewerFixture {
	id: string;
	group: string;
	label: string;
	entry: ArtifactEntry;
	view: ViewDescriptor;
	markers?: Omit<Marker, "onOpen">[];
	note?: string;
}

const UPDATED = "2026-11-27T15:00:00Z";
const base = "/fixtures";

function entry(path: string, kind: ArtifactEntry["kind"], title: string): ArtifactEntry {
	return { path, kind, title, updatedAt: UPDATED };
}

const BOARD_LAYERS = ["F.Cu", "B.Cu", "F.SilkS", "B.SilkS", "F.Mask", "B.Mask", "F.Fab", "B.Fab", "F.CrtYd", "Edge.Cuts"];
const BOARD_DEFAULTS = new Set(["F.Cu", "B.Cu", "F.SilkS", "Edge.Cuts"]);
const FOOTPRINT_LAYERS = ["F.Cu", "F.SilkS", "F.Fab", "F.CrtYd"];
const GERBERS = ["top_layer.gtl", "bottom_layer.gbl", "F_Mask.gts", "B_Mask.gbs", "F_Silkscreen.gto", "B_Silkscreen.gbo", "F_Paste.gtp", "B_Paste.gbp", "Edge_Cuts.gm1", "F_Fab.gbr"];

const point = (x: number, y: number, extra: { sheet?: string; layer?: string; uuid?: string } = {}): Anchor => ({ kind: "point", x, y, ...extra });

export const fixtures: ViewerFixture[] = [
	{
		id: "schematic",
		group: "KiCad",
		label: "Schematic (2 sheets, 2.9 MB)",
		entry: entry("design/pic_programmer.kicad_sch", "schematic", "pic_programmer schematic"),
		view: {
			kind: "svg-pages",
			unitsPerMm: 1,
			pages: [
				{ id: "/", title: "Root", url: `${base}/schematic/pic_programmer.svg` },
				{ id: "pic_sockets", title: "pic_sockets", url: `${base}/schematic/pic_programmer-pic_sockets.svg` },
			],
		},
		markers: [
			{ id: "F-0001", kind: "feedback", label: "Why a 7805 here? It will run hot from 12 V.", anchor: point(62.5, 48.2, { sheet: "/" }) },
			{ id: "B1", kind: "finding", severity: "blocker", label: "VPP switch can back-feed VCC", anchor: { kind: "region", x: 118, y: 70, width: 34, height: 26, sheet: "/" } },
			{ id: "erc-1", kind: "check", severity: "error", label: "Pin 7 (RA5) of U3 is not connected", anchor: point(187.96, 92.71, { sheet: "pic_sockets", uuid: "3b1f0c52-8f7e-4a3d-9a51-1f0d6a7e2c11" }) },
			{ id: "erc-2", kind: "check", severity: "warning", label: "Symbol 'LT1373' differs from the library copy", anchor: { kind: "ref", ref: "U4" } },
			{ id: "erc-3", kind: "check", severity: "warning", label: "Label 'VPP_ON' is not connected", anchor: { kind: "net", net: "VPP_ON" } },
		],
	},
	{
		id: "board",
		group: "KiCad",
		label: "Board (10 layers)",
		entry: entry("design/pic_programmer.kicad_pcb", "board", "pic_programmer board"),
		view: {
			kind: "svg-layers",
			unitsPerMm: 1,
			layers: BOARD_LAYERS.map((id) => ({ id, title: id, url: `${base}/board/${id}.svg`, defaultVisible: BOARD_DEFAULTS.has(id) })),
		},
		markers: [
			{ id: "drc-1", kind: "check", severity: "error", label: "Clearance violation between pad 2 of U4 and a track", anchor: point(101.6, 78.7, { layer: "F.Cu" }) },
			{ id: "F-0002", kind: "feedback", label: "Can the ZIF socket move 2 mm left?", anchor: { kind: "region", x: 150, y: 46, width: 30, height: 78, layer: "F.SilkS" } },
			{ id: "drc-2", kind: "check", severity: "warning", label: "Net GND has an unconnected island", anchor: { kind: "net", net: "GND" } },
		],
	},
	{
		id: "symbol",
		group: "KiCad",
		label: "Symbol (no scale)",
		entry: entry("library:symbols/LT1373.kicad_sym", "symbol", "LT1373 symbol"),
		view: { kind: "svg-pages", pages: [{ id: "unit1", title: "Unit 1", url: `${base}/symbol/LT1373_unit1.svg` }] },
	},
	{
		id: "footprint",
		group: "KiCad",
		label: "Footprint (with frame)",
		entry: entry("library:footprints/TO-92.kicad_mod", "footprint", "TO-92 footprint"),
		view: {
			kind: "svg-layers",
			unitsPerMm: 1,
			// Measured on this export (docs/notes/viewers.md): the footprint's origin is at SVG (1.485, 4.40825).
			frame: { originX: 1.485, originY: 4.40825 },
			layers: FOOTPRINT_LAYERS.map((id) => ({ id, title: id, url: `${base}/footprint/TO-92-${id}.svg`, defaultVisible: true })),
		},
		markers: [{ id: "fp-1", kind: "check", severity: "warning", label: "Pad 2, placed from file coordinates (1.27, −1.27)", anchor: point(1.27, -1.27, { layer: "F.Cu" }) }],
	},
	{
		id: "gerber",
		group: "Release",
		label: "Gerber and drill set",
		entry: entry("release/gerbers", "gerber-set", "Gerber set"),
		view: {
			kind: "gerber",
			files: [
				...GERBERS.map((name) => ({ name: `pic_programmer-${name}`, url: `${base}/gerber/pic_programmer-${name}`, role: "gerber" as const })),
				{ name: "pic_programmer.drl", url: `${base}/gerber/pic_programmer.drl`, role: "drill" as const },
			],
		},
	},
	{
		id: "model",
		group: "Release",
		label: "3D model (GLB)",
		entry: entry("release/3d/pic_programmer.glb", "model3d", "Board 3D model"),
		view: { kind: "model", glbUrl: `${base}/model/board.glb`, previewUrl: `${base}/model/board-top.png` },
	},
	{
		id: "pdf",
		group: "Release",
		label: "Schematic PDF",
		entry: entry("release/drawings/schematic.pdf", "drawing", "Schematic PDF"),
		view: { kind: "pdf", url: `${base}/docs/schematic.pdf` },
		markers: [{ id: "F-0003", kind: "feedback", label: "Title block still says rev A", anchor: { kind: "page", page: 2 } }],
	},
	{
		id: "image",
		group: "Release",
		label: "Render (PNG)",
		entry: entry("release/3d/pic_programmer-top.png", "other", "Top render"),
		view: { kind: "image", url: `${base}/model/board-top.png` },
	},
	{
		id: "markdown",
		group: "Documents",
		label: "Markdown with a diagram",
		entry: entry("concept/proposal.md", "proposal", "Concept proposal"),
		view: { kind: "markdown", url: `${base}/docs/proposal.md` },
		markers: [{ id: "F-0004", kind: "feedback", label: "Is 45 °C realistic inside a frame?", anchor: { kind: "text", quote: "Ambient temperature does not exceed 45 °C" } }],
	},
	{
		id: "mermaid",
		group: "Documents",
		label: "Block diagram (.mmd)",
		entry: entry("concept/block-diagram.mmd", "block-diagram", "Block diagram"),
		view: { kind: "text", url: `${base}/docs/block-diagram.mmd` },
	},
	{
		id: "text",
		group: "Documents",
		label: "Plain text",
		entry: entry("design/routing-plan.txt", "other", "Routing plan"),
		view: { kind: "text", url: `${base}/docs/notes.txt` },
		markers: [{ id: "F-0005", kind: "feedback", label: "0.8 mm is not enough for 5 A", anchor: { kind: "text", line: 3 } }],
	},
	{
		id: "csv",
		group: "Documents",
		label: "BOM (CSV)",
		entry: entry("bom/bom.csv", "bom", "Bill of materials"),
		view: { kind: "csv", url: `${base}/data/bom.csv` },
	},
	{
		id: "json",
		group: "Documents",
		label: "JSON (gerber job file)",
		entry: entry("release/gerbers/pic_programmer-job.gbrjob", "other", "Gerber job file"),
		view: { kind: "json", url: `${base}/data/job.json` },
	},
	{
		id: "jsonl",
		group: "Documents",
		label: "Decision log (.jsonl)",
		entry: entry("decisions/log.jsonl", "decision-log", "Decision log (raw)"),
		view: { kind: "json", url: `${base}/data/decisions.jsonl` },
	},
	{
		id: "analysis",
		group: "Eisler records",
		label: "Analysis",
		entry: entry("analysis/buck-inductor-ripple", "analysis", "Buck inductor ripple"),
		view: { kind: "analysis", analysisId: "buck-inductor-ripple" },
	},
	{
		id: "download",
		group: "Release",
		label: "Download only",
		entry: { ...entry("release/3d/pic_programmer.step", "step", "STEP model"), bytes: 4_812_330 },
		view: { kind: "download", url: `${base}/model/board.glb` },
	},
	{
		id: "missing",
		group: "Failure states",
		label: "Missing file",
		entry: entry("design/missing.kicad_sch", "schematic", "Missing schematic"),
		view: { kind: "svg-pages", unitsPerMm: 1, pages: [{ id: "/", title: "Root", url: `${base}/schematic/does-not-exist.svg` }] },
	},
];

export async function loadAnalysis(analysisId: string): Promise<AnalysisBundle> {
	if (analysisId !== analysisSummary.definition.id) throw new Error(`No analysis fixture named ${analysisId}`);
	return { summary: analysisSummary, runs: analysisRuns, fileUrl: (_runId, relativePath) => `${base}/data/${relativePath}` };
}
