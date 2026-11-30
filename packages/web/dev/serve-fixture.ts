// The real `@eisler/server` in front of the built site, with a scripted controller and a fixture workspace:
// KiCad's pic_programmer demo as the design, the mock data of `src/mock/data.ts` as run state and records.
// For looking at the app end to end (acceptance 3) without the harness.
//   npm run build:web                       (root; builds viewers, then dist-static/)
//   node packages/web/dev/serve-fixture.ts  [--port 8090] [--token secret] [--script-after 15] [--reopen]
// Node runs this file directly (type stripping), so it uses erasable TypeScript only.
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { STAGE_IDS, libraryPaths, projectPaths, workspacePaths } from "@eisler/contracts";
import type { AnalysisService, EscalationResolution, Feedback, GateDecision, LibraryService, NewFeedback, RunController, RunEvent, RunState } from "@eisler/contracts";
import { createKicadRunner, kicadCorpus } from "@eisler/kicad-runner";
import { startServer } from "@eisler/server";
import * as data from "../src/mock/data.ts";

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, "..");
const option = (name: string, fallback?: string): string | undefined => {
	const index = process.argv.indexOf(`--${name}`);
	return index >= 0 ? process.argv[index + 1] : fallback;
};
const port = Number(option("port", "8090"));
const token = option("token");
const scriptAfterSeconds = Number(option("script-after", "15"));
// `--reopen`: after the routing round, routing reopens placement (`data.reopenScript`). `dev/flows.mjs live` expects
// the routing round alone, so it is run without this flag.
const events = process.argv.includes("--reopen") ? [...data.script, ...data.reopenScript] : data.script;

// Under the repository: the KiCad Flatpak cannot read /tmp.
const workspace = workspacePaths(join(packageRoot, ".tmp", "fixture", "workspace"));
const library = libraryPaths(workspace);
const viewerFixtures = join(packageRoot, "..", "viewers", "fixtures");

const json = (path: string, value: unknown): void => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, "\t")}\n`);
};
const text = (path: string, value: string): void => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, value);
};

const REPORT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Report (fixture)</title>
<style>
	html, body { height: 100%; margin: 0; font: 15px/1.5 system-ui, sans-serif; background: #f3f4f6; color: #1b1f24; }
	section { display: none; box-sizing: border-box; height: 100%; padding: 8vh 10vw; }
	section:target, body:not(:has(section:target)) section:first-of-type { display: block; }
	nav { position: fixed; bottom: 16px; right: 24px; display: flex; gap: 12px; }
	a { color: #2358c7; }
</style></head><body>
<section id="/cover"><h1>USB-PD source, 100 W</h1><p>Fixture slideshow standing in for the report package's output. The slide id is the URL hash.</p></section>
<section id="/schematic-overview"><h1>Schematic</h1><p>Source: <a target="_parent" href="/projects/${data.SLUG}/artifacts/kicad/${data.SLUG}.kicad_sch?anchor=${encodeURIComponent(JSON.stringify({ kind: "point", x: 120.65, y: 85.09, sheet: "/" }))}">kicad/${data.SLUG}.kicad_sch at U1</a></p></section>
<section id="/board-overview"><h1>Board</h1><p>Source: <a target="_parent" href="/projects/${data.SLUG}/artifacts/kicad/${data.SLUG}.kicad_pcb">kicad/${data.SLUG}.kicad_pcb</a></p></section>
<nav><a href="#/cover">Cover</a><a href="#/schematic-overview">Schematic</a><a href="#/board-overview">Board</a></nav>
</body></html>
`;

/** Writes the project tree the server reads: the KiCad demo under the project's own name, and the stored records. */
function buildProject(slug: string, withDesign: boolean): void {
	const project = projectPaths(workspace, slug);
	mkdirSync(project.root, { recursive: true });
	text(project.brief, "# Brief\n\nA USB-PD source for a 6S drone pack: 5/9/15 V at 3 A and 20 V at 5 A, on a 30.5 mm stack board.\n");
	text(join(project.spec, "spec.md"), "# Derived specification\n\n- Input 8 V to 25.2 V\n- Outputs 5/9/15 V at 3 A, 20 V at 5 A\n- Board 36 × 36 mm, M3 holes on 30.5 mm\n");
	text(join(project.concept, "power-stage", "proposal.md"), "# Power stage\n\nA four-switch buck-boost stage around the TPS55288 produces every output voltage.\n");
	json(join(project.concept, "bom.json"), { ...data.bom, project: slug });
	json(join(project.concept, "budgets.json"), data.budgets);
	json(join(project.gate, "package.json"), { ...data.gatePackage, project: slug, feedback: undefined });
	if (!withDesign) return;

	const corpus = kicadCorpus();
	if (corpus) {
		cpSync(join(corpus.app, "demos", "pic_programmer"), project.kicad, { recursive: true });
		for (const extension of ["kicad_pro", "kicad_sch", "kicad_pcb"]) renameSync(join(project.kicad, `pic_programmer.${extension}`), join(project.kicad, `${slug}.${extension}`));
	} else {
		console.warn("fixture: the KiCad demo files were not found; the project has no schematic or board");
	}
	for (const { stageKey, iteration, result } of data.checks) json(join(project.checks, stageKey, String(iteration), `${result.checkId}.json`), result);
	for (const review of data.reviews) json(join(project.reviews, review.stageKey, String(review.iteration), `${review.critic}.json`), review);
	for (const file of data.responses) json(join(project.reviews, file.stageKey, String(file.iteration), "responses.json"), file.responses);
	text(project.decisionLog, data.decisions.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
	for (const item of data.feedback) json(join(project.feedback, `${item.id}.json`), item);
	for (const summary of data.analyses.filter((entry) => !entry.loadError)) {
		const directory = join(project.analysis, summary.definition.id);
		json(join(directory, "definition.json"), summary.definition);
		if (summary.latest) json(join(directory, "runs", summary.latest.runId, "result.json"), summary.latest);
	}
	text(join(project.report, "index.html"), REPORT);
}

function buildLibrary(): void {
	mkdirSync(library.root, { recursive: true });
	const pdf = join(viewerFixtures, "docs", "schematic.pdf");
	if (existsSync(pdf)) cpSync(pdf, join(library.datasheets, "ti", "tps55288.pdf"), { recursive: true });
	for (const line of data.bom.lines) {
		if (line.offerEvidence) json(join(library.evidence, `${line.offerEvidence}.json`), { id: line.offerEvidence, url: "https://distributor.example/fixture", retrievedAt: line.priceSeenAt, provider: "web-fetch", httpStatus: 200 });
	}
	const corpus = kicadCorpus();
	if (!corpus) return;
	// Stand-ins for library items, so the item screens have something KiCad can draw.
	const symbol = join(corpus.app, "demos", "pic_programmer", "pic_programmer.kicad_sym");
	const footprint = join(corpus.footprints, "Package_TO_SOT_SMD.pretty", "SOT-23.kicad_mod");
	for (const item of Object.values(data.partItems).flat()) {
		if (item.kind === "symbol" && existsSync(symbol)) cpSync(symbol, join(library.symbols, `${item.name}.kicad_sym`));
		if (item.kind === "footprint" && existsSync(footprint)) cpSync(footprint, join(library.footprints, `${item.name}.kicad_mod`));
	}
}

/** A controller that answers from the mock data and plays the mock script once, like a run in mid-routing. */
class FixtureController implements RunController {
	runs = new Map<string, RunState>(data.projects.map((project) => [project.slug, data.runState(project.slug, project.scenario)]));
	names = new Map<string, { name: string; createdAt: string }>(data.projects.map((project) => [project.slug, { name: project.name, createdAt: project.createdAt }]));
	listeners = new Map<string, Set<(event: RunEvent) => void>>();
	feedback: Feedback[] = [...data.feedback];
	decisions = new Map<string, GateDecision>();
	onStart: (project: string) => void = () => undefined;

	emit(project: string, event: RunEvent): void {
		if (event.type === "run") this.runs.set(project, event.state);
		if (event.type === "stage") {
			const run = this.run(project);
			this.runs.set(project, { ...run, stages: run.stages.map((stage) => (stage.key === event.stage.key ? event.stage : stage)) });
		}
		for (const listener of this.listeners.get(project) ?? []) listener(event);
	}
	run(project: string): RunState {
		const run = this.runs.get(project);
		if (!run) throw new Error(`Unknown project "${project}"`);
		return run;
	}
	summary(slug: string) {
		const run = this.run(slug);
		const known = this.names.get(slug) ?? { name: slug, createdAt: run.updatedAt };
		return { schema: 1 as const, slug, name: known.name, createdAt: known.createdAt, status: run.status, currentStage: run.currentStage, updatedAt: run.updatedAt };
	}
	async listProjects() {
		return [...this.runs.keys()].map((slug) => this.summary(slug));
	}
	async createProject(input: { name: string; brief: string; slug?: string }) {
		const slug = input.slug ?? "unnamed";
		const now = new Date().toISOString();
		buildProject(slug, false);
		text(projectPaths(workspace, slug).brief, input.brief);
		this.names.set(slug, { name: input.name, createdAt: now });
		this.runs.set(slug, { project: slug, status: "idle", stages: [], costUsd: 0, updatedAt: now });
		return this.summary(slug);
	}
	async getRun(project: string) {
		return this.run(project);
	}
	async startRun(project: string) {
		// No harness here: say so, which also exercises "created but not started" in the UI.
		if (this.run(project).stages.length === 0) throw new Error("The fixture server has no harness: new projects cannot run");
		const scenario = data.projects.find((entry) => entry.slug === project)?.scenario ?? "running";
		const run = { ...data.runState(project, scenario === "running" ? "running" : scenario), status: "running" as const, updatedAt: new Date().toISOString() };
		this.emit(project, { type: "run", state: run });
		this.onStart(project);
		return run;
	}
	async stopRun(project: string) {
		const run = { ...this.run(project), status: "stopped" as const, detail: "Stopped by the owner", updatedAt: new Date().toISOString() };
		this.emit(project, { type: "run", state: run });
		return run;
	}
	async getGate(project: string) {
		const run = this.run(project);
		if (!run.gate) return undefined;
		return { ...data.gatePackage, project, round: run.gate.round, feedback: this.feedback.filter((item) => item.status === "open") };
	}
	async decideGate(project: string, decision: GateDecision) {
		const run = this.run(project);
		if (run.status !== "awaiting-gate") return { accepted: false, reason: "The gate is not open: it was already decided" };
		if (decision.round !== run.gate?.round) return { accepted: false, reason: `the gate is at round ${run.gate?.round}, not ${decision.round}` };
		json(join(projectPaths(workspace, project).gate, "decision.json"), { ...decision, decidedAt: new Date().toISOString() });
		this.emit(project, { type: "gate", open: false, round: decision.round });
		const afterGate = STAGE_IDS[STAGE_IDS.indexOf("gate") + 1] ?? "gate";
		this.emit(project, { type: "run", state: { ...run, status: "running", gate: { open: false, round: decision.round }, currentStage: decision.action === "approve" ? afterGate : "concept:power-stage" } });
		return { accepted: true };
	}
	async resolveEscalation(project: string, resolution: EscalationResolution) {
		const { escalation, ...run } = this.run(project);
		if (!escalation || escalation.id !== resolution.escalationId) return { accepted: false, reason: "no open escalation with that id" };
		this.emit(project, { type: "run", state: { ...run, status: resolution.action === "stop" ? "stopped" : "running" } });
		return { accepted: true };
	}
	async submitFeedback(project: string, input: NewFeedback): Promise<Feedback> {
		const item: Feedback = { ...input, id: `F-${String(this.feedback.length + 1).padStart(4, "0")}`, status: "open", createdAt: new Date().toISOString(), routedTo: "routing" };
		this.feedback.push(item);
		json(join(projectPaths(workspace, project).feedback, `${item.id}.json`), item);
		this.emit(project, { type: "feedback", feedback: item });
		return item;
	}
	async listStageMetrics(project: string) {
		return project === data.SLUG ? data.metrics : [];
	}
	stageRequirements() {
		return data.stages;
	}
	async transcript(_project: string, _conversation: number, options: { before?: number; limit?: number } = {}) {
		return data.transcript.filter((item) => item.entryId < (options.before ?? Number.POSITIVE_INFINITY)).slice(-(options.limit ?? 100));
	}
	subscribe(project: string, listener: (event: RunEvent) => void) {
		const set = this.listeners.get(project) ?? new Set();
		this.listeners.set(project, set);
		set.add(listener);
		return () => set.delete(listener);
	}
}

const libraryService: LibraryService = {
	listParts: async (query) => data.parts.filter((part) => !query?.text || `${part.ipn} ${part.value} ${part.description}`.toLowerCase().includes(query.text.toLowerCase())),
	getPart: async (ipn) => {
		const found = data.parts.find((part) => part.ipn === ipn);
		if (!found) return undefined;
		const { status: _status, usageCount: _usageCount, ...part } = found;
		return { part, items: data.partItems[ipn] ?? [], usage: [{ project: data.SLUG, quantity: 1, at: data.gatePackage.createdAt }] };
	},
	getItem: async (item) => {
		const status = Object.values(data.partItems).flat().find((candidate) => candidate.kind === item.kind && candidate.name === item.name);
		if (!status) return undefined;
		return { status, evidence: data.itemEvidence.filter((record) => record.item.kind === item.kind && record.item.name === item.name), usedBy: data.parts.filter((part) => [part.symbol, part.footprint, part.model3d].includes(item.name)).map((part) => part.ipn) };
	},
	attest: async (input) => {
		const status = Object.values(data.partItems).flat().find((candidate) => candidate.kind === input.item.kind && candidate.name === input.item.name);
		if (!status) throw new Error(`No ${input.item.kind} named ${input.item.name}`);
		// An unsettled draft is what an in-person check is for: it may be attested prototype-proven.
		const settledInPerson = status.unsettled !== undefined && input.grants === "prototype-proven";
		if (status.status === "draft" && !settledInPerson) throw new Error(`${input.item.name} is a draft: it must be datasheet-verified before it can be attested`);
		const { unsettled: _unsettled, ...settled } = status;
		return { ...settled, status: input.grants, updatedAt: new Date().toISOString() };
	},
	statusReport: async (project) => ({ ...data.statusReport, project: project.slug }),
};

const analysisService: AnalysisService = {
	list: async (project) => (project.slug === data.SLUG ? data.analyses : []),
	runs: async (_project, id) => data.analysisRuns.filter((run) => run.analysisId === id),
};

rmSync(workspace.root, { recursive: true, force: true });
for (const project of data.projects) buildProject(project.slug, project.slug === data.SLUG);
buildLibrary();

const controller = new FixtureController();
const staticDir = join(packageRoot, "dist-static");
if (!existsSync(join(staticDir, "index.html"))) console.warn(`fixture: ${staticDir} has no index.html — run "npm run build:web" first`);

const server = await startServer({
	workspace,
	controller,
	library: libraryService,
	analyses: analysisService,
	kicad: createKicadRunner(),
	staticDir,
	port,
	authToken: token,
	stageOf: (_project, path) => data.artifacts.find((entry) => entry.path === path)?.stage ?? (path.startsWith("kicad/") ? "routing" : undefined),
	health: async () => ({ kicad: data.health.kicad, ngspice: data.health.ngspice, models: "faux" }),
	log: (line) => console.log(line),
});
console.log(`fixture: ${server.url}${token ? `/?token=${token}` : ""}`);

// The tail of a routing round, so an open Run screen shows live updates. It plays once after start and again
// whenever the run of the first project is started from the UI (Stop, then Start again). A browser that connects
// later sees the result (run state) but not the activity lines: the server replays only after a Last-Event-ID.
let timer: ReturnType<typeof setInterval> | undefined;
function playScript(): void {
	clearInterval(timer);
	let step = 0;
	timer = setInterval(() => {
		const event = events[step];
		if (!event) return clearInterval(timer);
		controller.emit(data.SLUG, event);
		step += 1;
	}, 1200);
}
controller.onStart = (project) => project === data.SLUG && playScript();
setTimeout(playScript, scriptAfterSeconds * 1000);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => {
		clearInterval(timer);
		void server.close().then(() => process.exit(0));
	});
}
