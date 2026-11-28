import type { ReleaseRole } from "@eisler/contracts";
import { FILES, toRelative } from "./facts.js";
import type { Facts, StoredCheck } from "./facts.js";
import { clip, plural, showBytes, showDate } from "./format.js";
import { checkStatusText, checkTable, file, generated, numbered, unavailable } from "./slides.js";
import { REPORT_ASSETS } from "./types.js";
import type { Block, Provenance, Slide } from "./types.js";

/**
 * Image names the skeleton looks for under `report/assets/` (the agent renders them with kicad-runner's tools).
 * When a design file exists and no image does, the first name of the group is referenced anyway, so
 * `validateReport` names the missing picture.
 */
export const EXPECTED_IMAGES = {
	schematic: { pattern: /^sch/i, first: `${REPORT_ASSETS}/sch-1.png`, tool: "render_schematic" },
	placement: { pattern: /^placement/i, first: `${REPORT_ASSETS}/placement.png`, tool: "render_board" },
	board: { pattern: /^board(?!-3d)/i, first: `${REPORT_ASSETS}/board-top.png`, tool: "render_board" },
	render3d: { pattern: /^board-3d/i, first: `${REPORT_ASSETS}/board-3d.png`, tool: "render_board_3d" },
} as const;

function images(facts: Facts, group: keyof typeof EXPECTED_IMAGES, designExists: boolean): string[] {
	const { pattern, first } = EXPECTED_IMAGES[group];
	const found = facts.images.filter((path) => pattern.test(path.slice(REPORT_ASSETS.length + 1)));
	return found.length > 0 || !designExists ? found : [first];
}

function countValues(stored: StoredCheck, noun: string): Block[] {
	const provenance = [file(`check ${stored.result.checkId}`, stored.path), ...(stored.result.rawReport !== undefined ? [file("raw KiCad report", stored.result.rawReport)] : [])];
	const count = (name: "error" | "warning" | "excluded", label: string): Block => ({
		kind: "value",
		label,
		value: String(stored.result.counts[name]),
		verdict: name === "error" ? (stored.result.counts.error === 0 ? "pass" : "fail") : "info",
		source: { kind: "check-count", path: stored.path, count: name },
		provenance,
	});
	return [count("error", `${noun} errors`), count("warning", `${noun} warnings`), count("excluded", "Excluded with a recorded reason")];
}

function issueTable(stored: StoredCheck): Block[] {
	const open = stored.result.issues.filter((issue) => issue.excluded !== true && issue.severity !== "info");
	if (open.length === 0) return [];
	return [
		{
			kind: "table",
			caption: open.length > 6 ? `The first 6 of ${open.length} open issues.` : "Open issues.",
			columns: ["Severity", "Code", "Message"],
			rows: open.slice(0, 6).map((issue) => [issue.severity, issue.code, clip(issue.message, 20)]),
			provenance: [file(`check ${stored.result.checkId}`, stored.path)],
		},
	];
}

function checkTakeaway(stored: StoredCheck, name: string): string {
	const { status, counts, tool, startedAt } = stored.result;
	const by = `${tool ?? "the check"} on ${showDate(startedAt)}`;
	if (status === "pass") return `${name} is clean: no errors, as reported by ${by}.`;
	if (status === "fail") return `${name} is not clean: ${plural(counts.error, "error")} reported by ${by}.`;
	return `${name} could not be run, so it proves nothing: ${clip(stored.result.summary, 16)}`;
}

// ── 5 Schematic ────────────────────────────────────────────────────────────────────────────────────────────────

export function schematicSlides(facts: Facts): Slide[] {
	const section = "Schematic";
	const schematic = toRelative(facts.project, facts.project.kicadSchematic);
	const exists = facts.exists(schematic);
	const slides: Slide[] = [];
	const sheets = images(facts, "schematic", exists).slice(0, 8);
	sheets.forEach((src, index) => {
		slides.push(
			generated(section, `schematic-sheet-${index + 1}`, numbered("The schematic", index, sheets.length), sheets.length > 1 ? `Sheet ${index + 1} of ${sheets.length}, as drawn in KiCad.` : "Every component on the board and how it connects, as drawn in KiCad.", [
				{ kind: "figure", src, caption: sheets.length > 1 ? `Schematic sheet ${index + 1}` : "Schematic", provenance: exists ? [file("KiCad schematic", schematic)] : [file("rendered image", src)] },
			]),
		);
	});
	const erc = facts.checks.get("kicad.erc");
	if (erc !== undefined) slides.push(generated(section, "schematic-erc", "Electrical rules check", checkTakeaway(erc, "The schematic"), [...countValues(erc, "ERC"), ...issueTable(erc)]));
	if (slides.length === 0) slides.push(unavailable(section, "schematic-none", "Schematic", "No schematic file exists yet and no electrical rules check has been stored."));
	return slides;
}

// ── 6 Board ────────────────────────────────────────────────────────────────────────────────────────────────────

function firstParagraph(markdown: string): string | undefined {
	return markdown
		.split(/\n\s*\n/)
		.map((part) => part.trim())
		.find((part) => part !== "" && !/^(#|```|\||---)/.test(part));
}

/** What each board check proves when it passes; the takeaway claims only the ones with a stored result. */
const BOARD_CLAIMS = [
	{ ids: ["kicad.drc", "kicad.drc-placement"], passes: "passes its design rules", name: "design rules check" },
	{ ids: ["kicad.parity"], passes: "matches the schematic", name: "schematic parity check" },
	{ ids: ["pcb.fab-rules"], passes: "meets the fab house's rules", name: "fab-rule check" },
] as const;

function sentenceList(parts: readonly string[]): string {
	return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function boardChecksTakeaway(facts: Facts): string {
	const claims = BOARD_CLAIMS.map((claim) => ({ ...claim, stored: claim.ids.flatMap((id) => facts.checks.get(id) ?? []) }));
	const failing = claims.flatMap((claim) => claim.stored.filter((stored) => stored.result.status !== "pass"));
	const absent = claims.filter((claim) => claim.stored.length === 0).map((claim) => claim.name);
	const unproven = absent.length === 0 ? "" : ` No stored result exists for the ${sentenceList(absent)}.`;
	if (failing.length > 0) return `${plural(failing.length, "board check does", "board checks do")} not pass: ${failing.map((stored) => `${stored.result.title} (${checkStatusText(stored.result.status)})`).join(", ")}.${unproven}`;
	return `The board ${sentenceList(claims.filter((claim) => claim.stored.length > 0).map((claim) => claim.passes))}.${unproven}`;
}

export async function boardSlides(facts: Facts): Promise<Slide[]> {
	const section = "Board";
	const board = toRelative(facts.project, facts.project.kicadBoard);
	const exists = facts.exists(board);
	const boardFile = exists ? [file("KiCad board", board)] : [];
	const slides: Slide[] = [];

	const plan = await facts.text(FILES.plan);
	const setup = checkTable(facts.checks, ["pcb.outline", "pcb.stackup"]);
	if (plan !== undefined || setup.rows.length > 0) {
		const blocks: Block[] = [];
		if (plan !== undefined) blocks.push({ kind: "text", markdown: clip(firstParagraph(plan) ?? "The plan is recorded in pcb/plan.md.", 55) });
		if (setup.rows.length > 0) blocks.push({ kind: "table", columns: ["Check", "Result", "What it found"], rows: setup.rows, provenance: setup.provenance });
		if (plan !== undefined) blocks.push({ kind: "link", label: "The board plan: layers, current loops, order of work", ref: { path: FILES.plan } });
		slides.push(generated(section, "board-setup", "Outline and stackup first", "The board's shape, mounting and layers were fixed, and a plan recorded, before any part was placed.", blocks));
	}

	const placementNotes = facts.exists(FILES.placement);
	const placed = images(facts, "placement", exists && placementNotes).slice(0, 2);
	placed.forEach((src, index) => {
		slides.push(
			generated(section, `board-placement-${index + 1}`, numbered("Placement", index, placed.length), "Parts were placed from the most constrained (connectors, mounting) to the least.", [
				{ kind: "figure", src, caption: "Component placement", provenance: boardFile.length > 0 ? boardFile : [file("rendered image", src)] },
				...(placementNotes ? [{ kind: "link", label: "Placement notes", ref: { path: FILES.placement } } as const] : []),
			]),
		);
	});

	const layers = images(facts, "board", exists).slice(0, 8);
	layers.forEach((src, index) => {
		const name = (src.split("/").pop() ?? src).replace(/\.[a-z]+$/i, "").replace(/^board[-_]?/i, "").replace(/[-_]/g, " ") || "board";
		slides.push(
			generated(section, `board-layer-${index + 1}`, numbered("Routing", index, layers.length), `The routed board: ${name}.`, [{ kind: "figure", src, caption: `Board view: ${name}`, provenance: boardFile.length > 0 ? boardFile : [file("rendered image", src)] }]),
		);
	});

	const releaseRenders = (facts.release?.manifest.files ?? []).filter((entry) => entry.role === "render" && /\.png$/i.test(entry.path)).map((entry) => entry.path);
	const renders = [...releaseRenders, ...images(facts, "render3d", false)].slice(0, 4);
	renders.forEach((src, index) => {
		const fromRelease = facts.release !== undefined && src.startsWith(`${facts.release.dir}/`);
		const provenance: Provenance[] = [...(fromRelease && facts.release !== undefined ? [file(`release ${facts.release.revision} manifest`, facts.release.manifestPath)] : []), ...boardFile];
		slides.push(
			generated(section, `board-3d-${index + 1}`, numbered("The board in 3D", index, renders.length), "A render of the finished board from the same files that go to the manufacturer.", [
				{ kind: "figure", src, caption: /bottom/i.test(src) ? "3D render, bottom side" : /top/i.test(src) ? "3D render, top side" : "3D render", provenance: provenance.length > 0 ? provenance : [file("rendered image", src)] },
			]),
		);
	});

	const drc = facts.checks.get("kicad.drc") ?? facts.checks.get("kicad.drc-placement");
	const others = checkTable(facts.checks, ["kicad.drc", "kicad.drc-placement", "kicad.parity", "pcb.fab-rules"]);
	if (drc !== undefined || others.rows.length > 0) {
		const blocks: Block[] = drc === undefined ? [] : countValues(drc, "DRC");
		if (others.rows.length > 0) blocks.push({ kind: "table", caption: "Design rules, schematic parity and the fab house's rules.", columns: ["Check", "Result", "What it found"], rows: others.rows, provenance: others.provenance });
		slides.push(generated(section, "board-checks", "Design rules, parity and fab rules", boardChecksTakeaway(facts), blocks));
	}
	if (slides.length === 0) slides.push(unavailable(section, "board-none", "Board", "No board file, board plan or board check result exists yet."));
	return slides;
}

// ── 9 Release ──────────────────────────────────────────────────────────────────────────────────────────────────

const ROLE_NAMES: Record<ReleaseRole, string> = {
	gerber: "Gerber layers",
	job: "Gerber job file",
	drill: "Drill files and maps",
	position: "Pick-and-place positions",
	bom: "Bill of materials",
	"fab-drawing": "Fabrication drawing",
	"assembly-drawing": "Assembly drawings",
	"schematic-pdf": "Schematic PDF",
	step: "STEP model",
	netlist: "Netlist for bare-board test",
	render: "3D renders",
	archive: "Everything in one archive",
};

export function releaseSlides(facts: Facts): Slide[] {
	const section = "Release";
	const release = facts.release;
	if (release === undefined) return [unavailable(section, "release-none", "Manufacturing package", "No release has been built yet, so there is nothing to send to a manufacturer.")];
	const { manifest, manifestPath } = release;
	const source = [file(`release ${release.revision} manifest`, manifestPath)];
	const pointer = (path: string) => ({ kind: "json" as const, path: manifestPath, pointer: path });
	const byRole = new Map<ReleaseRole, { count: number; bytes: number; example: string }>();
	for (const entry of manifest.files) {
		const group = byRole.get(entry.role) ?? { count: 0, bytes: 0, example: entry.path };
		byRole.set(entry.role, { count: group.count + 1, bytes: group.bytes + entry.bytes, example: group.example });
	}
	const roles = (Object.keys(ROLE_NAMES) as ReleaseRole[]).filter((role) => byRole.has(role));
	const blocks: Block[] = [
		{ kind: "value", label: "Revision", value: manifest.revision, source: pointer("/revision"), provenance: source },
		{ kind: "value", label: "Files in the package", value: String(manifest.files.length), provenance: source },
		{ kind: "value", label: manifest.commit === null ? "Design commit (not stamped yet)" : "Built from design commit", value: manifest.commit === null ? "none" : manifest.commit.slice(0, 10), verdict: manifest.commit === null ? "fail" : "info", provenance: source },
		{
			kind: "table",
			caption: `Generated by KiCad ${manifest.kicadVersion} on ${showDate(manifest.createdAt)}; every file is listed with its SHA-256 in the manifest.`,
			columns: ["What", "Files", "Size", "Where"],
			rows: roles.map((role) => {
				const group = byRole.get(role);
				return [ROLE_NAMES[role], String(group?.count ?? 0), showBytes(group?.bytes ?? 0), group === undefined ? "" : group.count === 1 ? group.example : `${group.example.split("/").slice(0, -1).join("/")}/`];
			}),
			provenance: source,
		},
	];
	if ((manifest.warnings ?? []).length > 0) blocks.push({ kind: "text", markdown: `KiCad warned while exporting: ${clip((manifest.warnings ?? []).join("; "), 40)}` });
	const slides = [generated(section, "release-package", "What goes to the manufacturer", `Revision ${manifest.revision} is a complete package of ${plural(manifest.files.length, "file")} generated from ${plural(manifest.inputs.length, "design file")}.`, blocks)];

	const pathOf = (role: ReleaseRole): string | undefined => manifest.files.find((entry) => entry.role === role)?.path;
	const steps: { title: string; detail?: string }[] = [];
	const archive = pathOf("archive");
	steps.push(archive === undefined ? { title: "Send the gerber and drill files to the board fabricator", detail: `${release.dir}/gerbers and ${release.dir}/drill` } : { title: "Upload the archive to the board fabricator", detail: archive });
	const fab = pathOf("fab-drawing");
	if (fab !== undefined) steps.push({ title: "Attach the fabrication drawing for stackup and notes", detail: fab });
	const bom = pathOf("bom");
	if (bom !== undefined) steps.push({ title: "Order the parts from the bill of materials", detail: bom });
	const position = pathOf("position");
	if (position !== undefined) steps.push({ title: "For assembly, send positions and assembly drawings", detail: position });
	steps.push({ title: "Before paying, read the last section of this report", detail: "It lists what has not been proven on real hardware." });
	slides.push(generated(section, "release-order", "How to order", "Ordering takes the files below and nothing else.", [{ kind: "steps", items: steps }, { kind: "link", label: "The release manifest", ref: { path: manifestPath } }]));
	return slides;
}
