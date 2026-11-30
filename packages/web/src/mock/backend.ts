import { AGENT_ROLES, STAGE_IDS } from "@eisler/contracts";
import type { AgentRole, AttestItemRequest, CreateProjectRequest, Feedback, GateDecision, ModelsStatus, NewFeedback, ProjectSummary, RunEvent, RunState, RoleModel, ServerEvent, ViewDescriptor } from "@eisler/contracts";
import * as data from "./data.js";

/** Where an approved gate leads. */
const STAGE_AFTER_GATE = STAGE_IDS[STAGE_IDS.indexOf("gate") + 1] ?? "gate";

export interface MockRequest {
	readonly method: string;
	readonly path: string;
	readonly query: URLSearchParams;
	readonly body: unknown;
}

export interface MockResponse {
	readonly status: number;
	readonly body: unknown;
	readonly headers?: Readonly<Record<string, string>>;
}

const ok = (body: unknown, status = 200): MockResponse => ({ status, body });
const fail = (status: number, code: string, message: string, headers?: Record<string, string>): MockResponse => ({ status, body: { error: { code, message } }, headers });

const FIXTURES = "/fixtures";
const BOARD_LAYERS = ["F.Cu", "B.Cu", "F.SilkS", "B.SilkS", "F.Mask", "B.Mask", "F.Fab", "B.Fab", "F.CrtYd", "Edge.Cuts"];

/** View descriptors that point at the viewers' fixture files (served under `/fixtures` in mock mode). */
function viewFor(path: string, variant: string | null): ViewDescriptor | undefined {
	if (path.endsWith(".kicad_sch")) {
		return { kind: "svg-pages", unitsPerMm: 1, pages: [{ id: "/", title: "Root", url: `${FIXTURES}/schematic/pic_programmer.svg` }, { id: "/pic_sockets/", title: "pic_sockets", url: `${FIXTURES}/schematic/pic_programmer-pic_sockets.svg` }] };
	}
	if (path.endsWith(".kicad_pcb")) {
		if (variant === "3d") return { kind: "model", glbUrl: `${FIXTURES}/model/board.glb`, previewUrl: `${FIXTURES}/model/board-top.png` };
		return { kind: "svg-layers", unitsPerMm: 1, layers: BOARD_LAYERS.map((id) => ({ id, title: id, url: `${FIXTURES}/board/${id}.svg`, defaultVisible: !id.startsWith("B.") && id !== "F.CrtYd" })) };
	}
	if (path.endsWith(".kicad_sym")) return { kind: "svg-pages", pages: [{ id: "1", title: "Unit 1", url: `${FIXTURES}/symbol/R_unit1.svg` }] };
	if (path.endsWith(".kicad_mod")) {
		return { kind: "svg-layers", unitsPerMm: 1, frame: { originX: 1.485, originY: 4.40825 }, layers: ["F.Cu", "F.SilkS", "F.Fab", "F.CrtYd"].map((id) => ({ id, title: id, url: `${FIXTURES}/footprint/TO-92-${id}.svg`, defaultVisible: id !== "F.CrtYd" })) };
	}
	if (path.endsWith(".step")) return { kind: "model", glbUrl: `${FIXTURES}/model/board.glb`, previewUrl: `${FIXTURES}/model/board-top.png` };
	if (path.endsWith(".pdf")) return { kind: "pdf", url: `${FIXTURES}/docs/schematic.pdf` };
	if (path.endsWith(".mmd")) return { kind: "text", url: `${FIXTURES}/docs/block-diagram.mmd` };
	if (path.endsWith(".md")) return { kind: "markdown", url: `${FIXTURES}/docs/proposal.md` };
	if (path.endsWith(".jsonl")) return { kind: "json", url: `${FIXTURES}/data/decisions.jsonl` };
	if (path.endsWith(".json")) return { kind: "json", url: `${FIXTURES}/data/job.json` };
	if (path.startsWith("analysis/")) return { kind: "analysis", analysisId: path.split("/")[1] ?? "", filesUrl: `/api/projects/${data.SLUG}/files/${path}` };
	if (path.endsWith("/gerbers")) {
		const names = ["top_layer.gtl", "bottom_layer.gbl", "F_Mask.gts", "B_Mask.gbs", "F_Silkscreen.gto", "B_Silkscreen.gbo", "Edge_Cuts.gm1"];
		return { kind: "gerber", files: [...names.map((name) => ({ name: `pic_programmer-${name}`, url: `${FIXTURES}/gerber/pic_programmer-${name}`, role: "gerber" as const })), { name: "pic_programmer.drl", url: `${FIXTURES}/gerber/pic_programmer.drl`, role: "drill" as const }] };
	}
	return undefined;
}

/**
 * An in-memory stand-in for `@eisler/server`: the same routes and bodies, canned data, and an event stream it
 * can play. Mock mode runs it in the browser; the tests drive it directly and read `requests`.
 */
export class MockBackend {
	readonly requests: MockRequest[] = [];
	readonly projects: (ProjectSummary & { scenario: data.MockScenario })[] = data.projects.map((project) => ({ ...project }));
	readonly runs = new Map<string, RunState>();
	readonly feedback: Feedback[] = data.feedback.map((item) => ({ ...item }));
	readonly decisions = new Map<string, GateDecision>();
	/** Answers that replace the built-in one: return undefined to fall through. */
	readonly overrides: ((request: MockRequest) => MockResponse | undefined)[] = [];
	/** Model settings as the server would report them; `signedIn` and `modelRoles` are what the routes change. */
	signedIn = false;
	/** When true the server is a real install with nothing configured: runs are refused until the owner signs in. */
	requireSignIn = false;
	modelRoles: Partial<Record<AgentRole, RoleModel>> | undefined;
	/** The code the mock sign-in accepts. */
	readonly signInCode = "mock-code";
	private pendingLogin: string | undefined;
	/** When true, a project created now gets a run that did not start. */
	failNextStart = false;
	private readonly streams = new Map<string, Set<(event: ServerEvent | { snapshot: RunState }) => void>>();
	private seq = Date.now() * 1000;

	run(project: string): RunState {
		const known = this.runs.get(project);
		if (known) return known;
		const scenario = this.projects.find((entry) => entry.slug === project)?.scenario ?? "idle";
		const run = data.runState(project, scenario);
		this.runs.set(project, run);
		return run;
	}

	setRun(project: string, run: RunState): void {
		this.runs.set(project, run);
		const summary = this.projects.find((entry) => entry.slug === project);
		if (summary) Object.assign(summary, { status: run.status, currentStage: run.currentStage, updatedAt: run.updatedAt });
	}

	/** Sends an event to every open stream of the project, as the server would. */
	emit(project: string, event: RunEvent): void {
		this.seq += 1;
		const full = { seq: this.seq, project, at: new Date().toISOString(), ...event } as ServerEvent;
		if (event.type === "run") this.setRun(project, event.state);
		if (event.type === "stage") {
			const run = this.run(project);
			this.setRun(project, { ...run, stages: run.stages.some((stage) => stage.key === event.stage.key) ? run.stages.map((stage) => (stage.key === event.stage.key ? event.stage : stage)) : [...run.stages, event.stage] });
		}
		if (event.type === "progress") {
			// As the harness does: the stage's state carries the latest round's progress.
			const run = this.run(project);
			const { stageKey: _stageKey, iteration: _iteration, closed: _closed, opened: _opened, changed: _changed, recurring: _recurring, at: _at, ...progress } = event.record;
			this.setRun(project, { ...run, stages: run.stages.map((stage) => (stage.key === event.record.stageKey ? { ...stage, progress } : stage)) });
		}
		if (event.type === "feedback") {
			const index = this.feedback.findIndex((item) => item.id === event.feedback.id);
			if (index === -1) this.feedback.push(event.feedback);
			else this.feedback[index] = event.feedback;
		}
		for (const listener of this.streams.get(project) ?? []) listener(full);
	}

	/** A stream as the server opens it: the `run` snapshot first, then events. Returns the unsubscribe function. */
	connect(project: string, listener: (event: ServerEvent | { snapshot: RunState }) => void): () => void {
		const set = this.streams.get(project) ?? new Set();
		this.streams.set(project, set);
		set.add(listener);
		listener({ snapshot: this.run(project) });
		return () => set.delete(listener);
	}

	handle(request: MockRequest): MockResponse {
		this.requests.push(request);
		for (const override of this.overrides) {
			const answer = override(request);
			if (answer) return answer;
		}
		return this.route(request);
	}

	/** The last request to `path` with `method`. */
	last(method: string, path: string): MockRequest | undefined {
		return this.requests.findLast((request) => request.method === method && request.path === path);
	}

	modelsStatus(): ModelsStatus {
		const defaults = Object.fromEntries(AGENT_ROLES.map((role) => [role, { provider: "anthropic", modelId: data.models[0]?.modelId ?? "", thinkingLevel: "high" }])) as Record<AgentRole, RoleModel>;
		const roles = this.modelRoles ?? (this.signedIn ? defaults : {});
		const configured = Object.keys(roles).length > 0 && this.signedIn;
		return {
			providers: [{ id: "anthropic", name: "Anthropic", configuredVia: this.signedIn ? "subscription" : null, canSignIn: true, problems: [] }],
			roles,
			rolesFrom: this.modelRoles ? "config" : this.signedIn ? "subscription-default" : "none",
			available: this.signedIn ? data.models : [],
			runsCanStart: configured,
			problems: configured ? [] : [data.NO_MODEL],
			waiting: [],
		};
	}

	private health(): unknown {
		// Without `requireSignIn` the mock is the scripted demo: runs start with no model configured.
		if (!this.requireSignIn) return data.health;
		const status = this.modelsStatus();
		return status.runsCanStart ? { ...data.health, models: "configured", modelsVia: ["subscription"] } : { ...data.health, modelProblems: status.problems };
	}

	private models(method: string, parts: string[], body: unknown): MockResponse {
		const [section, loginId, action] = parts;
		const fields = (body ?? {}) as { provider?: string; code?: string; roles?: Partial<Record<AgentRole, RoleModel>> };
		if (method === "GET" && section === undefined) return ok(this.modelsStatus());
		if (method === "POST" && section === "login" && loginId === undefined) {
			this.pendingLogin = `login-${this.requests.length}`;
			return ok({ loginId: this.pendingLogin, provider: fields.provider, authUrl: "https://claude.ai/oauth/authorize?mock=1", expiresAt: new Date(Date.now() + 600_000).toISOString() }, 201);
		}
		if (section === "login" && loginId !== undefined) {
			if (loginId !== this.pendingLogin) return fail(404, "not_found", "No such sign-in. Start it again.");
			this.pendingLogin = undefined;
			if (method === "DELETE") return ok({ accepted: true });
			if (method === "POST" && action === "code") {
				if (fields.code !== this.signInCode) return fail(409, "conflict", "The provider did not accept the code (HTTP 400): it is wrong, already used or expired. Start the sign-in again and paste the new code.");
				this.signedIn = true;
				return ok(this.modelsStatus());
			}
		}
		if (method === "POST" && section === "logout") {
			this.signedIn = false;
			return ok(this.modelsStatus());
		}
		if (method === "PUT" && section === "roles") {
			this.modelRoles = { ...this.modelsStatus().roles, ...fields.roles };
			return ok(this.modelsStatus());
		}
		return fail(404, "not_found", `No route ${method} /api/models/${parts.join("/")}`);
	}

	private summary(slug: string): ProjectSummary | undefined {
		const found = this.projects.find((entry) => entry.slug === slug);
		if (!found) return undefined;
		const { scenario: _scenario, ...summary } = found;
		const run = this.run(slug);
		return { ...summary, status: run.status, currentStage: run.currentStage };
	}

	private route({ method, path, query, body }: MockRequest): MockResponse {
		const parts = path.replace(/^\/api\//, "").split("/").map(decodeURIComponent);
		const [root, slug, section, ...rest] = parts;
		if (root === "health") return ok(this.health());
		if (root === "models") return this.models(method, parts.slice(1), body);
		if (root === "stages") return ok({ stages: data.stages });
		if (root === "library") return this.library(method, parts.slice(1), query, body);
		if (root !== "projects") return fail(404, "not_found", `No route ${method} ${path}`);
		if (slug === undefined) {
			if (method === "GET") return ok({ projects: this.projects.map((entry) => this.summary(entry.slug)) });
			return this.create(body as CreateProjectRequest);
		}
		const project = this.summary(slug);
		if (!project) return fail(404, "not_found", `Unknown project "${slug}"`);
		const tail = rest.join("/");
		switch (`${method} ${section ?? ""}`) {
			case "GET ":
				return ok({ project, run: this.run(slug) });
			case "POST run": {
				if (this.failNextStart) return fail(500, "internal", "No model provider is configured for the role generator");
				this.setRun(slug, { ...data.runState(slug, "running"), updatedAt: new Date().toISOString() });
				return ok({ project: this.summary(slug), run: this.run(slug) });
			}
			case "POST stop":
				this.setRun(slug, { ...this.run(slug), status: "stopped", detail: "Stopped by the owner" });
				return ok({ project: this.summary(slug), run: this.run(slug) });
			case "GET artifacts":
				return ok({ schema: 1, project: slug, generatedAt: new Date().toISOString(), entries: this.run(slug).stages.length === 0 ? [] : data.artifacts });
			case "GET views": {
				const view = viewFor(tail, query.get("view"));
				return view ? ok({ path: tail, view }) : fail(404, "not_found", `No artifact at ${tail}`);
			}
			case "GET files":
				if (tail === "concept/bom.json") return ok(data.bom);
				if (tail === "concept/budgets.json") return ok(data.budgets);
				return fail(404, "not_found", `No file at ${tail}`);
			case "GET gate": {
				const run = this.run(slug);
				const round = run.gate?.round ?? 1;
				const open = this.feedback.filter((item) => item.status === "open");
				return ok({ package: run.gate ? { ...data.gatePackage, project: slug, round, feedback: open } : null, decision: this.decisions.get(slug) ?? (run.gate?.open === false ? { round, action: "approve", decidedBy: "Owner", decidedAt: data.gatePackage.createdAt } : null) });
			}
			case "POST gate":
				return this.decide(slug, body as GateDecision);
			case "POST escalation": {
				const run = this.run(slug);
				if (!run.escalation) return fail(409, "conflict", "no open escalation");
				const { escalation: _escalation, ...without } = run;
				this.emit(slug, { type: "run", state: { ...without, status: (body as { action: string }).action === "stop" ? "stopped" : "running" } });
				return ok({ accepted: true });
			}
			case "GET feedback":
				return ok({ feedback: this.feedback });
			case "POST feedback": {
				const created: Feedback = { ...(body as NewFeedback), id: `F-${String(this.feedback.length + 1).padStart(4, "0")}`, status: "open", createdAt: new Date().toISOString(), routedTo: "routing" };
				this.feedback.push(created);
				return ok(created, 201);
			}
			case "GET decisions":
				return ok({ decisions: data.decisions });
			case "GET checks": {
				if (query.get("iteration") === "all") return ok({ results: data.checks });
				const latest = new Map(data.checks.map((entry) => [`${entry.stageKey}/${entry.result.checkId}`, entry]));
				return ok({ results: [...latest.values()] });
			}
			case "GET reviews":
				return ok({ reviews: data.reviews, responses: data.responses });
			case "GET metrics":
				return ok({ stages: data.metrics, totals: { costUsd: data.metrics.reduce((sum, stage) => sum + stage.costUsd, 0), iterations: data.metrics.reduce((sum, stage) => sum + stage.iterations, 0), wallMs: data.metrics.reduce((sum, stage) => sum + stage.wallMs, 0) } });
			case "GET analyses":
				if (rest.length === 0) return ok({ analyses: data.analyses });
				return ok({ runs: data.analysisRuns.filter((run) => run.analysisId === rest[0]) });
			case "GET status-report":
				return ok({ ...data.statusReport, project: slug });
			case "GET conversations": {
				const before = Number(query.get("before") ?? Number.POSITIVE_INFINITY);
				const limit = Number(query.get("limit") ?? 100);
				return ok({ items: data.transcript.filter((item) => item.entryId < before).slice(-limit) });
			}
			default:
				return fail(404, "not_found", `No route ${method} ${path}`);
		}
	}

	private create(body: CreateProjectRequest): MockResponse {
		if (!body.name?.trim() || !body.brief?.trim()) return fail(400, "bad_request", "body.name and body.brief must be non-empty strings");
		const slug = body.slug ?? body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
		if (this.projects.some((entry) => entry.slug === slug)) return fail(409, "conflict", `A project "${slug}" already exists`);
		const now = new Date().toISOString();
		const started = body.start !== false && !this.failNextStart;
		this.projects.push({ schema: 1, slug, name: body.name, createdAt: now, status: started ? "running" : "idle", updatedAt: now, scenario: "idle" });
		this.runs.set(slug, { project: slug, status: started ? "running" : "idle", stages: [], costUsd: 0, updatedAt: now });
		return ok({ project: this.summary(slug), run: this.run(slug) }, 201);
	}

	private decide(slug: string, decision: GateDecision): MockResponse {
		const run = this.run(slug);
		if (run.status !== "awaiting-gate") return fail(409, "conflict", "The gate is not open: it was already decided");
		if (decision.round !== run.gate?.round) return fail(409, "conflict", `the gate is at round ${run.gate?.round}, not ${decision.round}`);
		this.decisions.set(slug, { ...decision, decidedAt: new Date().toISOString() });
		this.emit(slug, { type: "gate", open: false, round: decision.round });
		this.emit(slug, { type: "run", state: { ...run, status: "running", gate: { open: false, round: decision.round }, currentStage: decision.action === "approve" ? STAGE_AFTER_GATE : "concept:power-stage" } });
		return ok({ accepted: true });
	}

	private library(method: string, [section, ...rest]: string[], query: URLSearchParams, body: unknown): MockResponse {
		if (section === "parts" && rest.length === 0) {
			const text = (query.get("text") ?? "").toLowerCase();
			return ok({ parts: data.parts.filter((part) => text === "" || `${part.ipn} ${part.value} ${part.description} ${part.sources.map((source) => source.mpn).join(" ")}`.toLowerCase().includes(text)) });
		}
		if (section === "parts") {
			const part = data.parts.find((candidate) => candidate.ipn === rest[0]);
			if (!part) return fail(404, "not_found", `No part ${rest[0]}`);
			const { status: _status, usageCount: _usageCount, ...record } = part;
			return ok({ part: record, items: data.partItems[part.ipn] ?? [], usage: [{ project: data.SLUG, quantity: 1, at: data.gatePackage.createdAt }] });
		}
		if (section === "items") {
			const [kind, name, action] = rest;
			const status = Object.values(data.partItems).flat().find((item) => item.kind === kind && item.name === name);
			if (!status) return fail(404, "not_found", `No ${kind} named ${name}`);
			if (method === "POST" && action === "attest") {
				const request = body as AttestItemRequest;
				// An unsettled draft is what an in-person check is for: it may be attested prototype-proven.
				const settledInPerson = status.unsettled !== undefined && request.grants === "prototype-proven";
				if (status.status === "draft" && !settledInPerson) return fail(409, "conflict", `${name} is a draft: it must be datasheet-verified before it can be attested`);
				const { unsettled: _unsettled, ...settled } = status;
				return ok({ ...settled, status: request.grants, updatedAt: new Date().toISOString() }, 201);
			}
			return ok({ status, evidence: data.itemEvidence.filter((record) => record.item.kind === kind && record.item.name === name), usedBy: data.parts.filter((part) => part[kind === "model3d" ? "model3d" : (kind as "symbol" | "footprint")] === name).map((part) => part.ipn) });
		}
		if (section === "views") {
			const view = viewFor(rest.join("/"), null);
			return view ? ok({ path: rest.join("/"), view }) : fail(404, "not_found", `No library file at ${rest.join("/")}`);
		}
		return fail(404, "not_found", "No such library route");
	}
}
