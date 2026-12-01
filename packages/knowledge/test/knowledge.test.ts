import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_ROLES, STAGE_IDS } from "@eisler/contracts";
import type { ToolContext, ToolResult } from "@eisler/contracts";
import { describe, expect, it } from "vitest";
import {
	allCitations,
	checklist,
	criticStageNotes,
	customRuleKeys,
	checkQuote,
	fabProfile,
	fabProfileIds,
	findSource,
	importSources,
	inchToMm,
	KICAD_CONSTRAINT_KEYS,
	projectRulePatch,
	readSourceRegistry,
	renderDesignRules,
	rolePrompt,
	search,
	section,
	sections,
	stageBrief,
	stageBriefVariables,
	ruleAppliesTo,
	ruleScope,
	styleRules,
	toolPackage,
} from "../src/index.js";
import type { FabProfile, StyleRule } from "../src/index.js";

const PACKAGE = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const REPO = path.resolve(PACKAGE, "../..");
const TMP = path.join(PACKAGE, ".tmp", "test");

async function callTool(name: string, args: unknown): Promise<ToolResult> {
	const tool = toolPackage.tools.find((candidate) => candidate.name === name);
	if (tool === undefined) throw new Error(`no tool ${name}`);
	return tool.execute(args as never, undefined as unknown as ToolContext);
}

describe("content and provenance", () => {
	it("loads every content file and every rule cites a registered source", () => {
		const registry = readSourceRegistry();
		const citations = allCitations();
		expect(citations.length).toBeGreaterThan(80);
		for (const citation of citations) {
			expect(citation.provenance, citation.id).toBeTruthy();
			expect(findSource(citation.source.document, registry), `${citation.id} cites ${citation.source.document}`).toBeDefined();
		}
		for (const kind of ["symbol", "footprint", "model3d"] as const) expect(checklist(kind).length).toBeGreaterThanOrEqual(5);
		expect(sections().length).toBeGreaterThan(15);
	});

	it("accepts 'verified' only with a locator and a quote found in the saved source", () => {
		const registry = readSourceRegistry();
		const verified = allCitations().filter((citation) => citation.provenance === "verified");
		expect(verified.length).toBeGreaterThan(30);
		for (const citation of verified) {
			expect(citation.source.locator, `${citation.id} locator`).toBeTruthy();
			expect(checkQuote(citation.source, registry), citation.id).toEqual({ ok: true });
		}
	});

	it("ships an authoritative house style with no placeholder rules", () => {
		const rules = styleRules();
		expect(rules.length).toBeGreaterThan(50);
		for (const rule of rules) {
			expect(rule.provenance, rule.id).toBe("internal");
			expect(rule.id, rule.id).not.toMatch(/^octo\./);
			expect(`${rule.statement} ${rule.basis ?? ""}`, rule.id).not.toMatch(/provisional|undecided|octopart|not enforced/i);
		}
		// Every check names a property kicad-lib can look up in the documented vocabulary.
		const vocabulary = Object.keys(JSON.parse(readFileSync(path.join(PACKAGE, "content", "style", "properties.json"), "utf8")) as Record<string, unknown>);
		for (const rule of rules.filter((candidate) => candidate.check !== undefined)) expect(vocabulary, rule.id).toContain(rule.check?.property.replace(/\.property\..+$/, ".property.<Name>"));
		// The topics REQUIREMENTS §3 names each have a lint-enforced rule.
		const enforced = styleRules({ scope: "library-item", enforceable: true }).map((rule) => rule.id);
		expect(enforced).toEqual(expect.arrayContaining(["fp.silk-line-width", "fp.fab-line-width", "fp.courtyard-line-width", "fp.pin1-silk", "fp.pin1-fab", "fp.zero-orientation", "fp.fab-reference", "fp.courtyard-clearance", "fp.silk-text-height", "fp.fab-text-min", "sym.origin", "name.footprint"]));
	});

	it("gives library lint only rules a library item can satisfy", () => {
		const lint = styleRules({ scope: "library-item", enforceable: true });
		for (const rule of lint) expect(rule.check?.property, rule.id).not.toMatch(/^(placed-symbol|ipn)\./);
		expect(styleRules({ scope: "placed-symbol" }).map((rule) => rule.id)).toEqual(["name.property.ipn", "name.property.mpn", "name.property.manufacturer", "name.property.datasheet"]);
		expect(ruleScope(styleRules().find((rule) => rule.id === "iec.value-code") as StyleRule)).toBe("part-number");

		// The stock KiCad 10 `power:+5V` symbol (name +5V, reference #PWR, one zero-length pin, Description set) is
		// what kicad-sch needs in the library; these are its values for every enforced rule that used to reject it.
		const power: Record<string, string | number> = { "name.symbol": "+5V", "symbol.reference.prefix": "#PWR", "symbol.pin.length": 0, "symbol.property.Description": "Power symbol creates a global label with name \"+5V\"" };
		for (const rule of lint.filter((candidate) => ruleAppliesTo(candidate, ["power-symbol"]))) {
			const check = rule.check;
			const value = check === undefined ? undefined : power[check.property];
			if (check === undefined || value === undefined) continue;
			if (check.kind === "pattern") expect(String(value), rule.id).toMatch(new RegExp(String(check.value)));
			else if (check.kind === "one-of") expect(check.value, rule.id).toContain(value);
			else throw new Error(`${rule.id}: power symbol value for ${check.property} is checked by "${check.kind}", which this test does not model`);
		}
		const mountingHole = styleRules({ appliesTo: "footprint", scope: "library-item", enforceable: true }).filter((rule) => !ruleAppliesTo(rule, ["mechanical-footprint"]));
		expect(mountingHole.map((rule) => rule.id)).toEqual(expect.arrayContaining(["fp.attribute", "fp.pin1-silk", "fp.smd-origin"]));
	});

	it("hands out content that callers cannot change for each other", () => {
		expect(() => {
			fabProfile().kicad.minTrackWidth = 0.01;
		}).toThrow(TypeError);
		expect(() => {
			(styleRules()[0] as StyleRule).provenance = "unverified";
		}).toThrow(TypeError);
		expect(fabProfile().kicad.minTrackWidth).toBe(0.1);
	});

	it("gives a power symbol a checklist without datasheet items and leaves the ordinary one alone", async () => {
		const ordinary = checklist("symbol").map((item) => item.id);
		expect(ordinary).toEqual(["symbol.datasheet-identity", "symbol.pin-count", "symbol.pin-map", "symbol.pin-types", "symbol.power-pins", "symbol.unit-split", "symbol.alternate-variants", "symbol.style"]);
		expect(checklist("symbol", [])).toEqual(checklist("symbol"));
		const power = checklist("symbol", ["power-symbol"]);
		expect(power.map((item) => item.id)).toEqual(["symbol.style", "symbol.power-symbol-pin", "symbol.power-symbol-reference"]);
		expect(power.filter((item) => item.needsDatasheet)).toEqual([]);
		// Classes that no item names change nothing.
		expect(checklist("symbol", ["non-bom-symbol"]).map((item) => item.id)).toEqual(ordinary);
		expect(checklist("footprint", ["mechanical-footprint"])).toEqual(checklist("footprint"));
		expect(() => checklist("symbol", ["resistor" as never])).toThrow(/unknown item class "resistor"/);
		const viaTool = await callTool("kb_checklist", { kind: "symbol", itemClass: "power-symbol" });
		expect(viaTool.text).toContain("symbol.power-symbol-pin");
		expect(viaTool.text).not.toContain("needs datasheet");
		expect((await callTool("kb_checklist", { kind: "symbol" })).text).not.toContain("symbol.power-symbol-pin");
		expect((await callTool("kb_checklist", { kind: "symbol", itemClass: "resistor" })).isError).toBe(true);
	});

	it("lists every source in SOURCES.md with how it was obtained", () => {
		const summary = readFileSync(path.join(PACKAGE, "sources", "SOURCES.md"), "utf8");
		for (const entry of readSourceRegistry()) {
			expect(summary, entry.id).toContain(`\`${entry.id}\``);
			expect(entry.how.length, entry.id).toBeGreaterThan(20);
		}
	});
});

describe("fab profile", () => {
	it("maps each profile's values to KiCad constraints in mm", () => {
		const profile = fabProfile();
		expect(profile.id).toBe("jlcpcb-standard");
		for (const id of fabProfileIds()) {
			const each = fabProfile(id);
			const mapped = each.rules.filter((rule) => rule.kicad !== undefined);
			expect(mapped.length, id).toBe(Object.keys(each.kicad).length);
			for (const rule of mapped) {
				const key = rule.kicad;
				if (key === undefined) continue;
				expect(each.kicad[key], rule.id).toBe(rule.valueIn === undefined ? rule.valueMm : inchToMm(rule.valueIn));
			}
		}
		expect(fabProfile("advancedpcb-standard").kicad.minTrackWidth).toBe(0.1397);
		expect(profile.kicad.minTrackWidth).toBe(0.1);
		const rules = (projectRulePatch(profile) as { board: { design_settings: { rules: Record<string, number> } } }).board.design_settings.rules;
		expect(rules.min_track_width).toBe(0.1);
		expect(rules.min_through_hole_diameter).toBe(profile.kicad.minViaDrill);
		expect(() => fabProfile("nope")).toThrow(/unknown fab profile "nope"/);
	});

	it("lists JLCPCB's standard stackups with plies that add up to the board", () => {
		const { stackups } = fabProfile();
		for (const layers of [2, 4, 6]) expect(stackups.some((stackup) => stackup.layers === layers && stackup.thicknessMm === 1.6), `${layers} layers at 1.6 mm`).toBe(true);
		const detailed = stackups.filter((stackup) => stackup.layerStack !== undefined);
		expect(detailed.map((stackup) => stackup.id)).toEqual(["JLC04161H-7628", "JLC06161H-3313"]);
		for (const stackup of detailed) {
			const total = (stackup.layerStack ?? []).reduce((sum, ply) => sum + ply.thicknessMm, 0);
			// Plies are before mask and plating; the finished board is within the fab's ±10 %.
			expect(Math.abs(total - stackup.thicknessMm), stackup.id).toBeLessThan(stackup.thicknessMm * 0.1);
		}
	});
});

/** Every tool name PLAN §7 lists (check and tool ownership table); `sch_*` and `pcb_*` are owned by prefix. */
const PLAN_TOOLS = new Set(
	[
		"read_file list_files view_image write_file log_decision resolve_feedback stage_status run_checks submit_review",
		"request_review request_upstream_change submit_arbitration",
		"kicad_erc kicad_drc render_schematic render_board render_board_3d release_build",
		"kb_search kb_read kb_fab_rules kb_checklist kb_style_rules kb_schematic_references kb_schematic_reference",
		"sym_create sym_inspect fp_create fp_inspect model_create model_inspect lib_list",
		"parts_search parts_get parts_create parts_add_source parts_add_offer parts_record_release source_fetch source_text datasheet_add datasheet_read datasheet_page bom_build library_sync library_changelog",
		"analysis_define analysis_run analysis_list analysis_get analysis_compare analysis_rerun thermal_estimate",
		"report_skeleton report_get report_upsert_slide report_remove_slide report_render",
		"library_verify library_status library_outstanding verification_dossier verification_submit status_report status_report_write",
	].flatMap((line) => line.split(" ")),
);
/** Backticked snake_case words that are not tools: KiCad file extensions and pin types. */
const NOT_TOOLS = /^(kicad_(pro|sch|pcb|dru|sym|mod)|power_(in|out)|open_(collector|emitter)|no_connect)$/;

function namedTools(text: string): string[] {
	return [...text.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g)].map((match) => match[1] ?? "").filter((name) => !NOT_TOOLS.test(name));
}

function expectKnownTools(text: string, where: string): void {
	for (const name of namedTools(text)) expect(PLAN_TOOLS.has(name) || /^(sch|pcb)_/.test(name), `${where} names tool \`${name}\`, which PLAN §7 does not list`).toBe(true);
}

describe("house style follow-ups (wave 2)", () => {
	it("has the 0.001 mm pad grid, unnumbered paste windows, the 2:1 resistor and the (power) list wording", () => {
		const rule = (id: string): StyleRule => {
			const found = styleRules().find((candidate) => candidate.id === id);
			if (found === undefined) throw new Error(`no style rule ${id}`);
			return found;
		};
		expect(rule("fp.pad-grid").check).toEqual({ kind: "multiple-of", property: "footprint.pad.geometry", value: 0.001, unit: "mm" });
		expect(rule("fp.pad-grid").statement).toContain("0.001 mm");
		expect(rule("fp.pad-numbers").statement).toMatch(/paste-only windows[\s\S]*unnumbered/);
		expect(rule("fp.pad-numbers").check).toBeUndefined();
		expect(rule("iec.resistor").statement).toMatch(/2\.54 mm × 5\.08 mm \(2:1\)/);
		expect(rule("iec.resistor").check).toMatchObject({ kind: "equals", value: "rectangle" });
		const vocabulary = JSON.parse(readFileSync(path.join(PACKAGE, "content/style/properties.json"), "utf8")) as { $classes: Record<string, string> };
		expect(vocabulary.$classes["power-symbol"]).toContain("with or without an argument");
	});
});

describe("prompts", () => {
	it("has a prompt for every role and a brief for every stage", () => {
		for (const role of AGENT_ROLES) {
			const prompt = rolePrompt(role);
			expect(prompt, role).toContain("Do not ask the owner questions");
			expect(prompt, role).not.toMatch(/\{\{/);
			expectKnownTools(prompt, `role prompt ${role}`);
		}
		for (const role of ["blind-critic", "design-review-critic", "report-critic"] as const) {
			expect(rolePrompt(role), role).toContain("submit_review");
			expect(rolePrompt(role), role).toMatch(/From the second iteration you are shown your own earlier blocking\s+findings/);
			expect(rolePrompt(role), role).toContain("restates: { iteration, findingId }");
		}
		expect(rolePrompt("design-review-critic")).toMatch(/starts with "Arbitration"[\s\S]*`submit_arbitration\(/);
		expect(rolePrompt("generator")).toMatch(/reviews\/<stage dir>\/package\.md[\s\S]*reviews\/<stage dir>\/responses\.json/);
		expect(rolePrompt("generator")).toMatch(/`request_review\(\{ focus \}\)`[\s\S]*`request_upstream_change\(/);
		expect(rolePrompt("generator")).toMatch(/take `document`[\s\S]*`parts_get`[\s\S]*not\s+an IPN or MPN/);
		expect(rolePrompt("library-verifier")).toContain("verification_submit");
		for (const stage of STAGE_IDS) {
			const vars = Object.fromEntries(stageBriefVariables(stage).map((name) => [name, `<${name}>`]));
			const brief = stageBrief(stage, { ...vars, unused: "x" });
			expect(brief, stage).toContain("<slug>");
			expect(brief, stage).not.toMatch(/\{\{/);
			expect(brief, stage).not.toMatch(/usb|power delivery|\bPD\b/i);
			expect(brief.split("\n").length, stage).toBeLessThanOrEqual(80);
			expectKnownTools(brief, `stage brief ${stage}`);
			// One stable set of stage files per stage; iteration directories belong to the gate.
			expect(brief, stage).not.toMatch(/<iteration>|kicad\.parity/);
			// Design problems never go to a person and rounds never run out.
			expect(brief, stage).not.toMatch(/only the owner|owner (must|can) (decide|accept)|escalat|iteration limit/i);
			for (const id of brief.match(/`(design|iec|style|fab|checklist|review)\.[a-z0-9.-]+`/g) ?? []) expect(sections().map((entry) => `\`${entry.id}\``), `${stage} names ${id}`).toContain(id);
		}
		// Stage files live in the stage key's directory with `:` written `_`, as the harness writes it.
		for (const stage of STAGE_IDS.filter((id) => id !== "gate")) {
			const brief = stageBrief(stage, { slug: "s", stageKey: stage === "concept" ? "concept:power" : stage, item: "power" });
			const dir = stage === "concept" ? "concept_power" : stage;
			for (const file of ["progress.md", "responses.json", ...(stage === "report" ? [] : ["package.md"])]) expect(brief, stage).toContain(`reviews/${dir}/${file}`);
			expect(brief, stage).toContain("harness.progress-note");
			expect(brief, stage).toContain(`\`review.${stage}\``);
		}
		expect(() => stageBrief("concept", { slug: "demo", stageKey: "concept:power" })).toThrow(/\{\{item\}\}/);
		expect(() => stageBrief("library", { slug: "demo" })).toThrow(/\{\{stageKey\}\}/);
		const named = new Set(STAGE_IDS.flatMap((stage) => namedTools(stageBrief(stage, { slug: "s", stageKey: "k", item: "i" }))));
		for (const tool of ["source_fetch", "parts_add_offer", "datasheet_add", "sym_create", "library_verify", "library_sync", "pcb_set_rules", "release_build", "parts_record_release", "status_report_write", "render_board"]) expect([...named], tool).toContain(tool);
		// Wave-2 follow-ups: tools the briefs must now name, and the rules they must state.
		for (const tool of ["source_text", "parts_get", "datasheet_read", "datasheet_page", "fp_create", "model_create", "write_file", "log_decision", "report_skeleton", "report_upsert_slide", "report_render"]) expect([...named], tool).toContain(tool);
		// Harness v2: the generator tools and checks the briefs must use.
		for (const tool of ["request_review", "request_upstream_change", "pcb_escape_check", "view_image", "sch_layout_check"]) expect([...named], tool).toContain(tool);
		const brief = (stage: (typeof STAGE_IDS)[number]): string => stageBrief(stage, { slug: "s", stageKey: "k", item: "i" });
		expect(brief("concept")).toMatch(/unit price exactly[\s\S]*name the MPN[\s\S]*reel price[\s\S]*gate item\*\* \(kind `risk`\)/);
		expect(brief("concept-integration")).toMatch(/stock is unknown[\s\S]*kind `risk`/);
		expect(brief("library")).toMatch(/pins named `K` and `A`[\s\S]*`\+` and `-`[\s\S]*nominal pin count/);
		expect(brief("library")).toMatch(/`unsettled`[\s\S]*`extraSymbols`/);
		expect(brief("intake")).toMatch(/assumption id as `key`[\s\S]*`circuit: false`/);
		expect(brief("intake")).toContain("| id | requirement | limit | verification method | closing stage |");
		expect(brief("report")).toMatch(/sch\.png[\s\S]*placement\.png[\s\S]*board-top\.png[\s\S]*board-3d\.png[\s\S]*discardUnreadable: true/);
		expect(rolePrompt("report-critic")).toMatch(/`value` blocks that carry a `source`/);
		expect(rolePrompt("generator")).toContain("`write_file`");
		expect(stageBriefVariables("report")).toEqual(["slug"]);
		expect(stageBriefVariables("concept")).toEqual(["item", "slug", "stageKey"]);
	});

	it("gives every reviewed stage a checklist the critics answer and the generator can read", () => {
		for (const stage of STAGE_IDS.filter((id) => id !== "gate")) {
			const notes = criticStageNotes(stage);
			if (notes === undefined) throw new Error(`stage ${stage} has no critic checklist`);
			const ids = [...notes.matchAll(/^- \*\*([A-Z]{2}-\d+) /gm)].map((match) => match[1]);
			expect(ids.length, stage).toBeGreaterThanOrEqual(8);
			expect(new Set(ids).size, `${stage} checklist ids are unique`).toBe(ids.length);
			expect(section(`review.${stage}`)?.text.trim(), stage).toBe(notes);
			expectKnownTools(notes, `critic notes ${stage}`);
			for (const id of notes.match(/`(design|iec|style|fab|checklist|review)\.[a-z0-9.-]+`/g) ?? []) expect(sections().map((entry) => `\`${entry.id}\``), `${stage} notes name ${id}`).toContain(id);
		}
		expect(criticStageNotes("gate")).toBeUndefined();
		const fabIds = fabProfile().rules.map((rule) => rule.id);
		for (const id of ["via.fill-min-drill", "via.fill-max-drill", "via.max-tented"]) expect(fabIds, id).toContain(id);
	});
});

describe("search and tools", () => {
	it("finds the fab rule for 'annular ring'", async () => {
		const [top] = search("annular ring");
		expect(top?.section.id).toBe("fab.jlcpcb-standard");
		expect(top?.excerpt).toMatch(/annular\.(via|component-hole)/);
		const result = await callTool("kb_search", { query: "annular ring" });
		expect(result.text).toContain("fab.jlcpcb-standard");
		expect((await callTool("kb_read", { id: "design.decoupling" })).text).toContain("Decoupling");
		expect((await callTool("kb_read", { id: "missing" })).isError).toBe(true);
		expect((await callTool("kb_fab_rules", {})).text).toContain("minTrackWidth: 0.1 mm");
		expect((await callTool("kb_checklist", { kind: "footprint" })).text).toContain("footprint.pad-pitch");
		const symbolRules = (await callTool("kb_style_rules", { kind: "symbol" })).text;
		expect(symbolRules).toMatch(/house style[\s\S]*authoritative[\s\S]*sym\.pin-grid/);
		expect(symbolRules).toMatch(/sym\.pin-length\*\* \[internal; enforced by lint\].*Does not apply to: power-symbol/);
		expect((await callTool("kb_search", {})).isError).toBe(true);
		expect((await callTool("kb_search", { query: "annular", limit: 0 })).isError).toBe(true);
		expect((await callTool("kb_read", { id: "design.decoupling", offset: -5 })).isError).toBe(true);
		expect(toolPackage.tools.every((tool) => tool.effect === "read" && tool.name.startsWith("kb_"))).toBe(true);
	});
});

describe("source import", () => {
	it("adopts a saved page, extracts it, and makes its quotes checkable", () => {
		const root = path.join(TMP, "sources");
		rmSync(root, { recursive: true, force: true });
		mkdirSync(path.join(root, "octopart"), { recursive: true });
		const blocked = { id: "octopart-symbols", title: "Symbols", url: "https://octopart.com/documentation/style-guide/symbols", status: "blocked", how: "HTTP 403 to automated fetches", usedFor: "library style", collection: "octopart", slug: "symbols", digest: true };
		writeFileSync(path.join(root, "sources.json"), JSON.stringify({ schema: 1, sources: [blocked] }));
		expect(importSources({ root }).missing).toEqual(["octopart-symbols"]);
		// A stand-in page written for this test — not the real guide.
		writeFileSync(path.join(root, "octopart", "symbols.html"), "<html><head><title>T</title><script>x()</script></head><body><h2>Pins</h2><p>Test pins must sit on a&nbsp;42 mil grid.</p><p>Hello.</p></body></html>");
		const report = importSources({ root, quoted: ["Test pins must sit on a 42 mil grid."] });
		expect(report.adopted).toEqual(["octopart-symbols"]);
		const registry = readSourceRegistry(root);
		expect(registry[0]).toMatchObject({ status: "obtained", file: "octopart/symbols.html", text: "octopart/text/symbols.txt" });
		expect(readFileSync(path.join(root, "octopart", "text", "symbols.txt"), "utf8")).toBe("## Pins\nTest pins must sit on a 42 mil grid.\nHello.\n");
		expect(readFileSync(path.join(root, "octopart", "digest-worklist.md"), "utf8")).toContain("- [x] L2: Test pins must sit on a 42 mil grid.");
		const cite = (quote: string) => checkQuote({ document: "https://octopart.com/documentation/style-guide/symbols", locator: "Pins", quote }, registry, root);
		expect(cite("pins must sit on a 42 mil grid")).toEqual({ ok: true });
		expect(cite("pins must sit on a 50 mil grid").ok).toBe(false);
		const before = readFileSync(path.join(root, "sources.json"), "utf8");
		expect(importSources({ root }).adopted).toEqual([]);
		expect(readFileSync(path.join(root, "sources.json"), "utf8")).toBe(before);
	});
});

const KICAD_APP = process.env.KICAD_APP ?? "/var/lib/flatpak/app/org.kicad.KiCad/x86_64/stable/active/files/share/kicad";
const DEMO = path.join(KICAD_APP, "demos", "pic_programmer");
const KICAD_CLI = path.join(REPO, "bin", "kicad-cli");
const haveKicad = existsSync(DEMO) && existsSync(KICAD_CLI);
if (!haveKicad) console.warn(`knowledge: skipping the KiCad DRC acceptance test (no ${KICAD_CLI} or no demo at ${DEMO})`);

interface DrcViolation {
	type: string;
	description: string;
}
type ProjectFile = { board: { design_settings: { rules: Record<string, number> } }; net_settings: { classes: { clearance: number }[] } };

/** DRC of a copy of the demo set up the way `pcb.setRules` sets a project up: project minimums, net classes, rule file. */
function drcWithFabRules(name: string, profile: FabProfile, netClassClearanceMm: number): DrcViolation[] {
	const dir = path.join(TMP, name);
	rmSync(dir, { recursive: true, force: true });
	cpSync(DEMO, dir, { recursive: true });
	execFileSync("chmod", ["-R", "u+w", dir]);
	const projectPath = path.join(dir, "pic_programmer.kicad_pro");
	const project = JSON.parse(readFileSync(projectPath, "utf8")) as ProjectFile;
	Object.assign(project.board.design_settings.rules, (projectRulePatch(profile) as ProjectFile).board.design_settings.rules);
	for (const netClass of project.net_settings.classes) netClass.clearance = netClassClearanceMm;
	writeFileSync(projectPath, JSON.stringify(project, null, 2));
	writeFileSync(path.join(dir, "pic_programmer.kicad_dru"), renderDesignRules(profile));
	const report = path.join(dir, "drc.json");
	execFileSync(KICAD_CLI, ["pcb", "drc", "--format", "json", "--severity-all", "-o", report, path.join(dir, "pic_programmer.kicad_pcb")], { stdio: "pipe" });
	return (JSON.parse(readFileSync(report, "utf8")) as { violations: DrcViolation[] }).violations;
}

function ruleNames(violations: readonly DrcViolation[]): string[] {
	return [...new Set(violations.flatMap((violation) => /rule '([^']+)'/.exec(violation.description)?.[1] ?? []))];
}

describe.skipIf(!haveKicad)("design rules in KiCad 10", () => {
	it("load in kicad-cli and leave stricter net-class clearances in force", () => {
		const profile = fabProfile();
		const rules = renderDesignRules(profile);
		expect(rules.startsWith("(version 1)\n")).toBe(true);
		expect(renderDesignRules(profile)).toBe(rules);
		// A matching custom rule replaces net-class and board-setup values, so no fab floor may be an unconditional rule.
		expect(rules).not.toMatch(/\(constraint (clearance|track_width|hole_clearance|edge_clearance|hole_to_hole|via_diameter) /);

		const violations = drcWithFabRules("dru-real", profile, 0.5);
		// KiCad drops a rule file with a syntax error silently, so loading is shown by a rule firing: the demo's
		// 0.12 mm silkscreen lines are below the fab's 0.15 mm.
		expect(ruleNames(violations)).toContain("fab:jlcpcb-standard:silk.min-line");
		// The guard: a 0.5 mm net-class clearance, above the fab's 0.1 mm, still fails the demo's 0.3 mm gaps.
		const netClassClearance = violations.filter((violation) => violation.type === "clearance" && /netclass '[^']+' clearance 0\.5000 mm/.test(violation.description));
		expect(netClassClearance.length).toBeGreaterThan(10);
	});

	it("enforce every fab constraint when it is set absurdly tight", () => {
		const profile = fabProfile();
		const tight: FabProfile = { ...profile, kicad: { ...profile.kicad } };
		for (const key of KICAD_CONSTRAINT_KEYS) if (tight.kicad[key] !== undefined) tight.kicad[key] = 9;
		// The pad limits must exceed the shared project floor to be written as their own rules, as in the real profile.
		tight.kicad.minThroughHole = 9.5;
		tight.kicad.minPadAnnularRing = 9.5;
		expect(customRuleKeys(tight)).toEqual(customRuleKeys(profile));
		const violations = drcWithFabRules("dru-tight", tight, 0.2);
		const expectedRules = [...renderDesignRules(tight).matchAll(/\(rule "([^"]+)"/g)].map((match) => match[1]);
		expect(expectedRules.length).toBe(3);
		expect(ruleNames(violations).sort()).toEqual(expect.arrayContaining(expectedRules));
		// The floors come from the project file (projectRulePatch) and KiCad reports them as board-setup constraints.
		const floorTypes = new Set(violations.filter((violation) => /board (setup constraints|minimum clearance)/.test(violation.description)).map((violation) => violation.type));
		const expectedFloors = ["track_width", "clearance", "via_diameter", "drill_out_of_range", "annular_width", "hole_to_hole", "hole_clearance", "copper_edge_clearance", "text_thickness", "text_height"];
		expect([...floorTypes].sort()).toEqual(expectedFloors.sort());
	});
});
