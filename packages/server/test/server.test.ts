import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { projectPaths, workspacePaths } from "@eisler/contracts";
import type {
	AnalysisService,
	Feedback,
	GateDecision,
	LibraryService,
	NewFeedback,
	ProjectResponse,
	ProjectSummary,
	RunController,
	RunEvent,
	RunState,
	ServerEvent,
	ViewResponse,
} from "@eisler/contracts";
import { createKicadRunner, kicadCorpus } from "@eisler/kicad-runner";
import type { KicadRunner } from "@eisler/kicad-runner";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer } from "../src/index.js";
import type { EislerServer } from "../src/index.js";

const corpus = kicadCorpus();
const scratch = join(dirname(fileURLToPath(import.meta.url)), "..", ".tmp", "test");
const workspace = workspacePaths(join(scratch, "workspace"));
const DEMO = "demo";

/** An in-memory controller: enough behaviour to see what the server passes through. */
class FakeController implements RunController {
	readonly projects = new Map<string, ProjectSummary>();
	readonly listeners = new Map<string, Set<(event: RunEvent) => void>>();
	readonly gateDecisions: GateDecision[] = [];
	readonly feedback: NewFeedback[] = [];
	readonly started: string[] = [];
	/** Slugs whose run refuses to start. */
	readonly failingStart = new Set<string>();

	add(slug: string, name: string): ProjectSummary {
		const now = new Date().toISOString();
		const summary: ProjectSummary = { schema: 1, slug, name, createdAt: now, status: "idle", updatedAt: now };
		this.projects.set(slug, summary);
		return summary;
	}
	emit(project: string, event: RunEvent): void {
		for (const listener of this.listeners.get(project) ?? []) listener(event);
	}
	run(project: string, status: RunState["status"] = "idle"): RunState {
		return { project, status, stages: [], costUsd: 0, updatedAt: new Date().toISOString() };
	}
	async listProjects() {
		return [...this.projects.values()];
	}
	async createProject(input: { name: string; brief: string; slug?: string }) {
		return this.add(input.slug ?? "unnamed", input.name);
	}
	async getRun(project: string) {
		return this.run(project);
	}
	async startRun(project: string) {
		if (this.failingStart.has(project)) throw new Error(`cannot start ${project}`);
		this.started.push(project);
		return this.run(project, "running");
	}
	async stopRun(project: string) {
		return this.run(project, "stopped");
	}
	async getGate() {
		return undefined;
	}
	async decideGate(_project: string, decision: GateDecision) {
		this.gateDecisions.push(decision);
		return decision.round === 1 ? { accepted: true } : { accepted: false, reason: `the gate is at round 1, not ${decision.round}` };
	}
	async resolveEscalation() {
		return { accepted: false, reason: "no open escalation" };
	}
	async submitFeedback(_project: string, feedback: NewFeedback): Promise<Feedback> {
		this.feedback.push(feedback);
		return { ...feedback, id: "F-0001", status: "open", createdAt: new Date().toISOString() };
	}
	async listStageMetrics() {
		return [];
	}
	stageRequirements() {
		return [];
	}
	async transcript() {
		return [];
	}
	subscribe(project: string, listener: (event: RunEvent) => void) {
		const set = this.listeners.get(project) ?? new Set();
		this.listeners.set(project, set);
		set.add(listener);
		return () => set.delete(listener);
	}
}

const unused = (): never => {
	throw new Error("not used in these tests");
};
const library: LibraryService = { listParts: async () => [], getPart: async () => undefined, getItem: async () => undefined, attest: unused, statusReport: unused };
const analyses: AnalysisService = { list: async () => [], runs: async () => [] };

/** Counts the KiCad renders the server starts. */
function countingRunner(runner: KicadRunner): { runner: KicadRunner; renders: () => number } {
	let renders = 0;
	const counted = new Set(["schematicSvg", "boardSvg", "boardGlb", "symbolSvg", "footprintSvg"]);
	const proxy = new Proxy(runner, {
		get(target, property, receiver) {
			const value: unknown = Reflect.get(target, property, receiver);
			if (typeof value !== "function" || typeof property !== "string" || !counted.has(property)) return value;
			return (...args: unknown[]) => {
				renders += 1;
				return (value as (...inner: unknown[]) => unknown).apply(target, args);
			};
		},
	});
	return { runner: proxy, renders: () => renders };
}

/** A request whose path reaches the server exactly as written (`fetch` would resolve `..` first). */
function rawGet(base: string, path: string): Promise<{ status: number; body: string }> {
	const url = new URL(base);
	return new Promise((resolve, reject) => {
		const request = httpRequest({ host: url.hostname, port: url.port, path, method: "GET" }, (response) => {
			let body = "";
			response.setEncoding("utf8");
			response.on("data", (chunk: string) => (body += chunk));
			response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
		});
		request.on("error", reject);
		request.end();
	});
}

interface SseFrame {
	id?: string;
	event?: string;
	data?: ServerEvent;
}

/** A minimal EventSource: `next()` resolves with the next event frame (heartbeat comments are skipped). */
async function openEvents(url: string, headers: Record<string, string> = {}): Promise<{ next(): Promise<SseFrame>; close(): void }> {
	const abort = new AbortController();
	const response = await fetch(url, { headers, signal: abort.signal });
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toContain("text/event-stream");
	if (!response.body) throw new Error("no event stream body");
	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	return {
		async next() {
			for (;;) {
				const end = buffer.indexOf("\n\n");
				if (end !== -1) {
					const block = buffer.slice(0, end);
					buffer = buffer.slice(end + 2);
					const frame: SseFrame = {};
					for (const line of block.split("\n")) {
						if (line.startsWith("id: ")) frame.id = line.slice(4);
						if (line.startsWith("event: ")) frame.event = line.slice(7);
						if (line.startsWith("data: ")) frame.data = JSON.parse(line.slice(6)) as ServerEvent;
					}
					if (frame.event) return frame;
					continue;
				}
				const { value, done } = await reader.read();
				if (done) throw new Error("event stream ended");
				buffer += value;
			}
		},
		close: () => abort.abort(),
	};
}

function buildFixture(): void {
	rmSync(scratch, { recursive: true, force: true });
	const project = projectPaths(workspace, DEMO);
	mkdirSync(project.kicad, { recursive: true });
	if (corpus) cpSync(join(corpus.app, "demos", "pic_programmer"), project.kicad, { recursive: true });
	else writeFileSync(join(project.kicad, "pic_programmer.kicad_sch"), "(kicad_sch (version 20260306))\n");
	mkdirSync(join(project.report, "assets"), { recursive: true });
	writeFileSync(join(project.report, "index.html"), '<!doctype html><link rel="stylesheet" href="assets/report.css"><h1>Report</h1>\n');
	writeFileSync(join(project.report, "assets", "report.css"), "h1 { color: teal }\n");
	mkdirSync(project.state, { recursive: true });
	writeFileSync(project.runDatabase, "not for browsers");
	writeFileSync(`${project.runDatabase}-wal`, "not for browsers");
	mkdirSync(workspace.library, { recursive: true });
	const frontend = join(scratch, "frontend");
	mkdirSync(frontend, { recursive: true });
	writeFileSync(join(frontend, "index.html"), "<!doctype html><title>Eisler</title>\n");
}

describe("server", () => {
	const controller = new FakeController();
	const kicad = countingRunner(createKicadRunner());
	let server: EislerServer;
	let api: string;
	const logged: string[] = [];

	beforeAll(async () => {
		buildFixture();
		controller.add(DEMO, "Demo board");
		server = await startServer({
			workspace,
			controller,
			library,
			analyses,
			kicad: kicad.runner,
			staticDir: join(scratch, "frontend"),
			port: 0,
			log: (line) => logged.push(line),
			stageOf: (project, path) => (project === DEMO && path.startsWith("kicad/") ? "schematic" : undefined),
			itemFrame: async (path) => (path.endsWith(".kicad_mod") ? { originX: 12.5, originY: 7.25 } : undefined),
		});
		api = `${server.url}/api`;
	});
	afterAll(async () => {
		await server.close();
	});

	it("creates, lists and gets a project, starts its run, and streams events with replay after Last-Event-ID", async () => {
		const created = await fetch(`${api}/projects`, { method: "POST", body: JSON.stringify({ name: "USB Power Meter!", brief: "something like a USB power meter" }) });
		expect(created.status).toBe(201);
		const createdBody = (await created.json()) as ProjectResponse;
		expect(createdBody.project.slug).toBe("usb-power-meter");
		expect(createdBody.run.status).toBe("running");
		expect(controller.started).toEqual(["usb-power-meter"]);

		const again = await fetch(`${api}/projects`, { method: "POST", body: JSON.stringify({ name: "x", brief: "y", slug: "usb-power-meter" }) });
		expect(again.status).toBe(409);
		expect(((await again.json()) as { error: { code: string } }).error.code).toBe("conflict");
		expect((await fetch(`${api}/projects`, { method: "POST", body: JSON.stringify({ name: "x" }) })).status).toBe(400);

		const listed = (await (await fetch(`${api}/projects`)).json()) as { projects: ProjectSummary[] };
		expect(listed.projects.map((project) => project.slug).sort()).toEqual([DEMO, "usb-power-meter"]);
		const got = (await (await fetch(`${api}/projects/usb-power-meter`)).json()) as ProjectResponse;
		expect(got.project.name).toBe("USB Power Meter!");
		expect((await fetch(`${api}/projects/nobody`)).status).toBe(404);

		const first = await openEvents(`${api}/projects/usb-power-meter/events`);
		const snapshot = await first.next();
		expect(snapshot.event).toBe("run");
		expect(snapshot.id).toBeUndefined();
		controller.emit("usb-power-meter", { type: "gate", open: true, round: 1 });
		controller.emit("usb-power-meter", { type: "gate", open: false, round: 1 });
		const one = await first.next();
		const two = await first.next();
		expect([one.data?.type, two.data?.type]).toEqual(["gate", "gate"]);
		expect(one.data).toMatchObject({ project: "usb-power-meter", open: true });
		expect(Number(two.id)).toBe(Number(one.id) + 1);
		first.close();

		controller.emit("usb-power-meter", { type: "gate", open: true, round: 2 });
		const second = await openEvents(`${api}/projects/usb-power-meter/events`, { "Last-Event-ID": one.id ?? "" });
		expect((await second.next()).event).toBe("run");
		const replayed = [await second.next(), await second.next()];
		expect(replayed.map((frame) => frame.id)).toEqual([two.id, String(Number(two.id) + 1)]);
		expect(replayed[1]?.data).toMatchObject({ type: "gate", round: 2 });
		second.close();
	});

	it("serves project files safely: content types, the report with its assets, ranges, no escape, no run database", async () => {
		const schematic = await fetch(`${api}/projects/${DEMO}/files/kicad/pic_programmer.kicad_sch`);
		expect(schematic.status).toBe(200);
		expect(schematic.headers.get("content-type")).toBe("text/plain; charset=utf-8");
		expect(await schematic.text()).toContain("(kicad_sch");
		const etag = schematic.headers.get("etag") ?? "";
		expect((await fetch(`${api}/projects/${DEMO}/files/kicad/pic_programmer.kicad_sch`, { headers: { "If-None-Match": etag } })).status).toBe(304);

		const report = await fetch(`${api}/projects/${DEMO}/files/report/index.html`);
		expect(report.headers.get("content-type")).toContain("text/html");
		const asset = await fetch(new URL("assets/report.css", report.url));
		expect(asset.status).toBe(200);
		expect(await asset.text()).toContain("teal");

		const range = await fetch(`${api}/projects/${DEMO}/files/report/index.html`, { headers: { Range: "bytes=2-8" } });
		expect(range.status).toBe(206);
		expect(await range.text()).toBe("doctype");

		for (const path of ["../../etc/passwd", "..%2f..%2fetc%2fpasswd", "%2e%2e/%2e%2e/etc/passwd", "kicad/../../../etc/passwd"]) {
			const escaped = await rawGet(server.url, `/api/projects/${DEMO}/files/${path}`);
			expect([400, 404], path).toContain(escaped.status);
			expect(escaped.body, path).not.toContain("root:");
		}
		for (const path of [".eisler/run.sqlite", ".eisler/run.sqlite-wal", "kicad/../.eisler/run.sqlite"]) {
			expect((await rawGet(server.url, `/api/projects/${DEMO}/files/${path}`)).status, path).toBe(404);
		}
	});

	it("needs the token in token mode and accepts the cookie set by ?token=", async () => {
		const guarded = await startServer({ workspace, controller, library, analyses, kicad: kicad.runner, staticDir: join(scratch, "frontend"), host: "127.0.0.1", port: 0, authToken: "s3cret" });
		try {
			const file = `${guarded.url}/api/projects/${DEMO}/files/report/index.html`;
			const refused = await fetch(file);
			expect(refused.status).toBe(401);
			expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("unauthorized");
			expect((await fetch(file, { headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
			expect((await fetch(file, { headers: { Authorization: "Bearer s3cret" } })).status).toBe(200);

			const opened = await fetch(`${guarded.url}/?token=s3cret`);
			expect(opened.status).toBe(200);
			const cookie = opened.headers.get("set-cookie") ?? "";
			expect(cookie).toMatch(/^eisler_token=s3cret; HttpOnly; SameSite=Strict; Path=\/$/);
			expect((await fetch(file, { headers: { Cookie: cookie.split(";")[0] ?? "" } })).status).toBe(200);
			expect((await fetch(`${guarded.url}/`)).status).toBe(200); // the frontend itself needs no token
		} finally {
			await guarded.close();
		}
	});

	it.skipIf(!corpus)("derives schematic pages and board layers in file coordinates, once per content", async () => {
		const sch = (await (await fetch(`${api}/projects/${DEMO}/views/kicad/pic_programmer.kicad_sch`)).json()) as ViewResponse;
		if (sch.view.kind !== "svg-pages") throw new Error(`expected svg-pages, got ${JSON.stringify(sch)}`);
		expect(sch.view.pages.map((page) => page.id)).toEqual(["/", "/pic_sockets/"]);
		for (const page of sch.view.pages) {
			const svg = await fetch(`${server.url}${page.url}`);
			expect(svg.headers.get("content-type")).toBe("image/svg+xml");
			expect(await svg.text()).toContain("<svg");
		}

		const pcb = (await (await fetch(`${api}/projects/${DEMO}/views/kicad/pic_programmer.kicad_pcb`)).json()) as ViewResponse;
		if (pcb.view.kind !== "svg-layers") throw new Error(`expected svg-layers, got ${JSON.stringify(pcb)}`);
		expect(pcb.view.unitsPerMm).toBe(1);
		const ids = pcb.view.layers.map((layer) => layer.id);
		expect(ids).toEqual(expect.arrayContaining(["F.Cu", "B.Cu", "Edge.Cuts"]));
		expect(pcb.view.layers.filter((layer) => layer.defaultVisible).map((layer) => layer.id).sort()).toEqual(["Edge.Cuts", "F.Cu", "F.SilkS"]);
		const edge = pcb.view.layers.find((layer) => layer.id === "Edge.Cuts");
		const edgeSvg = await (await fetch(`${server.url}${edge?.url ?? ""}`)).text();
		expect(edgeSvg).toMatch(/viewBox="0(?:\.0+)? 0(?:\.0+)? 297\.00\d* 210\.00\d*"/);
		expect(edgeSvg).toMatch(/M\s*73\.66\d*[ ,]40\.64/);

		// Holes are plotted on copper only: the demo's empty paste layer carries none (it was 13 kB of circles).
		const layerSvg = async (id: string) => (await fetch(`${server.url}${pcb.view.kind === "svg-layers" ? (pcb.view.layers.find((layer) => layer.id === id)?.url ?? "") : ""}`)).text();
		const paste = await layerSvg("F.Paste");
		expect(paste).toContain("<svg");
		expect(paste).not.toContain("<circle");
		expect(paste.length).toBeLessThan(2000);
		expect(await layerSvg("F.Cu")).toContain("<circle");

		// A footprint gets the injected frame; a symbol library, for which the function has none, stays without.
		const footprint = (await (await fetch(`${api}/projects/${DEMO}/views/kicad/libs/pic_programmer_fp.pretty/TO-92.kicad_mod`)).json()) as ViewResponse;
		expect(footprint.view).toMatchObject({ kind: "svg-layers", unitsPerMm: 1, frame: { originX: 12.5, originY: 7.25 } });
		const symbols = (await (await fetch(`${api}/projects/${DEMO}/views/kicad/pic_programmer.kicad_sym`)).json()) as ViewResponse;
		expect(symbols.view.kind).toBe("svg-pages");
		expect(symbols.view).not.toHaveProperty("unitsPerMm");
		expect(symbols.view).not.toHaveProperty("frame");

		const before = kicad.renders();
		const [repeat, concurrent] = await Promise.all([
			fetch(`${api}/projects/${DEMO}/views/kicad/pic_programmer.kicad_pcb`),
			fetch(`${api}/projects/${DEMO}/views/kicad/pic_sockets.kicad_sch`),
		]);
		expect(((await repeat.json()) as ViewResponse).view).toEqual(pcb.view);
		expect(((await concurrent.json()) as ViewResponse).view).toEqual(sch.view); // a sheet maps to the same pages as its root
		expect(kicad.renders()).toBe(before);
		expect(existsSync(join(projectPaths(workspace, DEMO).viewCache))).toBe(true);
	});

	it("passes typed gate decisions and feedback to the controller; a refused decision is 409", async () => {
		const post = (path: string, body: unknown) => fetch(`${api}/projects/${DEMO}/${path}`, { method: "POST", body: JSON.stringify(body) });
		const decision: GateDecision = { round: 1, action: "approve", items: [{ id: "G-1", action: "change", note: "use 0603" }], decidedBy: "owner" };
		const approved = await post("gate", decision);
		expect(approved.status).toBe(200);
		expect(await approved.json()).toEqual({ accepted: true });
		expect(controller.gateDecisions.at(-1)).toEqual(decision);

		const refused = await post("gate", { round: 7, action: "redirect" });
		expect(refused.status).toBe(409);
		expect(await refused.json()).toEqual({ error: { code: "conflict", message: "the gate is at round 1, not 7" } });
		expect((await post("gate", { round: "1", action: "approve" })).status).toBe(400);

		const feedback: NewFeedback = { target: { path: "kicad/pic_programmer.kicad_pcb", anchor: { kind: "point", x: 80, y: 50, layer: "F.Cu" } }, text: "move this connector" };
		const stored = await post("feedback", feedback);
		expect(stored.status).toBe(201);
		expect(((await stored.json()) as Feedback).id).toBe("F-0001");
		expect(controller.feedback.at(-1)).toEqual(feedback);
		expect((await post("feedback", { target: { path: "x", anchor: { kind: "point", x: "80" } }, text: "t" })).status).toBe(400);
	});

	it("keeps serving checks, reviews and feedback when one stored file is not valid JSON", async () => {
		const project = projectPaths(workspace, DEMO);
		const write = (path: string, content: string) => {
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, content);
		};
		const check = { checkId: "erc", stageKey: "schematic", iteration: 1, status: "pass", issues: [] };
		write(join(project.checks, "schematic", "1", "erc.json"), JSON.stringify(check));
		write(join(project.checks, "schematic", "2", "erc-report.json"), '{"sheets": [{"violations": [');
		const review = { critic: "electrical", stageKey: "schematic", iteration: 1, verdict: "pass", findings: [] };
		write(join(project.reviews, "schematic", "1", "electrical.json"), JSON.stringify(review));
		write(join(project.reviews, "schematic", "1", "layout.json"), "{");
		write(join(project.feedback, "F-0001.json"), JSON.stringify({ id: "F-0001", text: "t" }));
		write(join(project.feedback, "F-0002.json"), "");

		for (const query of ["", "?iteration=all"]) {
			const checks = await fetch(`${api}/projects/${DEMO}/checks${query}`);
			expect(checks.status, query).toBe(200);
			expect(((await checks.json()) as { results: { result: { checkId: string } }[] }).results.map((entry) => entry.result.checkId)).toEqual(["erc"]);
		}
		const reviews = (await (await fetch(`${api}/projects/${DEMO}/reviews`)).json()) as { reviews: { critic: string }[] };
		expect(reviews.reviews.map((entry) => entry.critic)).toEqual(["electrical"]);
		const feedback = (await (await fetch(`${api}/projects/${DEMO}/feedback`)).json()) as { feedback: Feedback[] };
		expect(feedback.feedback.map((entry) => entry.id)).toEqual(["F-0001"]);
		for (const name of ["erc-report.json", "layout.json", "F-0002.json"]) expect(logged.some((line) => line.includes(name)), name).toBe(true);
	});

	it("handles the awkward names: projects called files and views, % in a library file name, accents, a run that will not start", async () => {
		for (const slug of ["files", "views"]) {
			controller.add(slug, slug);
			const kicadDir = projectPaths(workspace, slug).kicad;
			mkdirSync(kicadDir, { recursive: true });
			writeFileSync(join(kicadDir, "a.md"), `# ${slug}\n`);
			const file = await fetch(`${api}/projects/${slug}/files/kicad/a.md`);
			expect(file.status, slug).toBe(200);
			expect(await file.text()).toContain(slug);
			const view = (await (await fetch(`${api}/projects/${slug}/views/kicad/a.md`)).json()) as ViewResponse;
			expect(view.view.kind, slug).toBe("markdown");
		}

		writeFileSync(join(workspace.library, "100%done.txt"), "all of it\n");
		for (const url of [`${api}/library/files/100%25done.txt`, `${api}/projects/${DEMO}/files/library:100%25done.txt`]) {
			const file = await fetch(url);
			expect(file.status, url).toBe(200);
			expect(await file.text()).toBe("all of it\n");
		}
		expect((await rawGet(server.url, `/api/projects/${DEMO}/files/library:..%2f..%2fetc%2fpasswd`)).status).toBe(400);

		controller.failingStart.add("unicode-board");
		const created = await fetch(`${api}/projects`, { method: "POST", body: JSON.stringify({ name: "Ünïcode Board", brief: "b" }) });
		expect(created.status).toBe(201); // created, though its run did not start: the response says so through the run
		const body = (await created.json()) as ProjectResponse;
		expect(body.project.slug).toBe("unicode-board");
		expect(body.run.status).toBe("idle");
		expect(logged.some((line) => line.includes("cannot start unicode-board"))).toBe(true);

		// An internal error names the file relative to the workspace, not by its place on the server.
		const decision = join(projectPaths(workspace, DEMO).gate, "decision.json");
		mkdirSync(dirname(decision), { recursive: true });
		writeFileSync(decision, "{");
		const broken = await fetch(`${api}/projects/${DEMO}/gate`);
		rmSync(decision);
		expect(broken.status).toBe(500);
		const message = ((await broken.json()) as { error: { message: string } }).error.message;
		expect(message).toContain(`Invalid JSON in projects/${DEMO}/`);
		expect(message).not.toContain(scratch);

		expect(logged.some((line) => line.startsWith("server: listening on 127.0.0.1:"))).toBe(true); // the default host
	});

	it("binds every address of a host list on one port, and names the address that cannot be bound", async () => {
		const both = await startServer({ workspace, controller, library, analyses, kicad: kicad.runner, host: ["127.0.0.1", "127.0.0.2"], port: 0 });
		try {
			expect(both.urls).toHaveLength(2);
			expect(both.url).toBe(both.urls[0]);
			expect(new URL(both.urls[0] ?? "").hostname).toBe("127.0.0.1");
			expect(new URL(both.urls[1] ?? "").hostname).toBe("127.0.0.2");
			expect(new URL(both.urls[1] ?? "").port).toBe(new URL(both.url).port);
			for (const url of both.urls) expect((await fetch(`${url}/api/health`)).status, url).toBe(200);

			const taken = Number(new URL(both.url).port);
			// 127.0.0.3 is free on that port, 127.0.0.2 is not: the start fails as a whole and names the address.
			await expect(startServer({ workspace, controller, library, analyses, kicad: kicad.runner, host: ["127.0.0.3", "127.0.0.2"], port: taken })).rejects.toThrow(`127.0.0.2:${taken}`);
			await expect(fetch(`http://127.0.0.3:${taken}/api/health`)).rejects.toThrow(); // the listener that did bind was closed again
		} finally {
			await both.close();
		}
		await expect(fetch(`${both.urls[1]}/api/health`)).rejects.toThrow();
	});

	it("fills the descriptor and manifest fields the web needs: stage, previewUrl, filesUrl", async () => {
		const project = projectPaths(workspace, DEMO);
		const model = join(project.root, "release", "A", "3d");
		mkdirSync(model, { recursive: true });
		for (const name of ["demo.step", "demo.glb", "demo-top.png", "bare.glb"]) writeFileSync(join(model, name), "x");
		mkdirSync(join(project.root, "analysis", "ldo-stability"), { recursive: true });
		const view = async (path: string) => ((await (await fetch(`${api}/projects/${DEMO}/views/${path}`)).json()) as ViewResponse).view;
		const files = `/api/projects/${DEMO}/files`;

		expect(await view("release/A/3d/demo.step")).toEqual({
			kind: "model",
			glbUrl: `${files}/release/A/3d/demo.glb`,
			downloadUrl: `${files}/release/A/3d/demo.step`,
			previewUrl: `${files}/release/A/3d/demo-top.png`,
		});
		expect(await view("release/A/3d/demo.glb")).toMatchObject({ kind: "model", previewUrl: `${files}/release/A/3d/demo-top.png` });
		expect(await view("release/A/3d/bare.glb")).toEqual({ kind: "model", glbUrl: `${files}/release/A/3d/bare.glb` });
		expect(await view("analysis/ldo-stability")).toEqual({ kind: "analysis", analysisId: "ldo-stability", filesUrl: `${files}/analysis/ldo-stability` });

		const manifest = (await (await fetch(`${api}/projects/${DEMO}/artifacts`)).json()) as { entries: { path: string; stage?: string }[] };
		const staged = manifest.entries.filter((entry) => entry.stage !== undefined);
		expect(staged.length).toBeGreaterThan(0);
		for (const entry of staged) expect(entry.path.startsWith("kicad/"), entry.path).toBe(true);
		expect(staged.every((entry) => entry.stage === "schematic")).toBe(true);
	});

	it("serves the frontend for client routes and a JSON 404 for unknown API paths", async () => {
		for (const path of ["/", "/projects/x", "/projects/x/artifacts/kicad/x.kicad_sch"]) {
			const page = await fetch(`${server.url}${path}`);
			expect(page.status, path).toBe(200);
			expect(page.headers.get("cache-control")).toBe("no-cache");
			expect(await page.text()).toContain("<title>Eisler</title>");
		}
		const missing = await fetch(`${api}/nope`);
		expect(missing.status).toBe(404);
		expect(missing.headers.get("content-type")).toContain("application/json");
		expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("not_found");
		const health = (await (await fetch(`${api}/health`)).json()) as { version: string; kicad: { available: boolean } };
		expect(health.version).toMatch(/^\d+\.\d+\.\d+$/);
	});
});
