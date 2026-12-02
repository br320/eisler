import { timingSafeEqual } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { ModelsServiceError, PROJECT_SLUG_PATTERN, libraryPaths, projectPaths } from "@eisler/contracts";
import type {
	AcceptedResponse,
	AnalysesResponse,
	AnalysisRunsResponse,
	ArtifactManifest,
	DecisionEntry,
	DecisionsResponse,
	FeedbackListResponse,
	GateDecision,
	GateResponse,
	HealthResponse,
	ItemResponse,
	LibraryItemKind,
	ListProjectsResponse,
	MetricsResponse,
	ModelLogin,
	ModelsService,
	ModelsStatus,
	PartResponse,
	PartsListResponse,
	ProjectPaths,
	ProjectResponse,
	ProjectSummary,
	RunState,
	StageState,
	StagesResponse,
	TranscriptResponse,
	ViewResponse,
} from "@eisler/contracts";
import { LIBRARY_PATH_PREFIX, buildManifest, readJson, readJsonl, resolveInside } from "@eisler/store";
import { Hono } from "hono";
import type { Context } from "hono";
import { HttpError, badRequest, conflict, errorBody, notFound, publicMessage } from "./errors.js";
import { ProjectEvents } from "./events.js";
import { decodeWildcard, fileResponse, jsonResponse, safePath } from "./files.js";
import { readChecks, readFeedback, readReviews } from "./project-data.js";
import type { ServerOptions } from "./server.js";
import { isTailscaleAddress, unmapped } from "./tailnet.js";
import * as validate from "./validate.js";
import { describeView } from "./views.js";

const TOKEN_COOKIE = "eisler_token";
/** The Android app's download; guarded like the API. */
export const APK_PATH = "/eisler.apk";
const APK_TYPE = "application/vnd.android.package-archive";
const LIBRARY_URL = "/api/library";
const PROJECTS_URL = "/api/projects/";
const MAX_BODY_BYTES = 1024 * 1024;
/** A file name carrying a content hash (`index-B3xK9a2Q.js`): safe to cache forever. */
const HASHED_ASSET = /[-.](?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;

interface ProjectState {
	readonly paths: ProjectPaths;
	readonly events: ProjectEvents;
	manifest: Promise<ArtifactManifest> | undefined;
}

/** A file or view root: one project, or the library. */
interface Root {
	readonly root: string;
	readonly urlBase: string;
	readonly cacheDir: string;
	readonly isLibrary: boolean;
}

export interface EislerApp {
	/** `env` is what `@hono/node-server` passes (`{ incoming, outgoing }`); it carries the peer's address. */
	readonly fetch: (request: Request, env?: NodeEnv) => Response | Promise<Response>;
	/** Subscribes to every project the controller already knows, so events are buffered before a browser connects. */
	warmUp(): Promise<void>;
	close(): void;
}

export function createApp(options: ServerOptions, version: string): EislerApp {
	const { workspace, controller, library, analyses, kicad } = options;
	const log = options.log ?? (() => undefined);
	const libraryRoot: Root = {
		root: libraryPaths(workspace).root,
		urlBase: LIBRARY_URL,
		// The library ignores `.cache/` (store), which is where its derived views go.
		cacheDir: join(libraryPaths(workspace).root, ".cache", "views"),
		isLibrary: true,
	};
	const projects = new Map<string, ProjectState>();

	// ── helpers ────────────────────────────────────────────────────────────────────────────────────────────────

	/** Error bodies name files relative to the workspace (`projects/demo/checks/…`), not by their place on the server. */
	const withoutServerPaths = (message: string): string => message.replaceAll(`${workspace.root}/`, "");

	const json = (c: Context, value: unknown, status = 200): Response => jsonResponse(c.req.raw, value, status);

	function track(slug: string): ProjectState {
		let state = projects.get(slug);
		if (!state) {
			const created: ProjectState = {
				paths: projectPaths(workspace, slug),
				events: new ProjectEvents(slug, controller, (event) => { if (event.type === "artifacts") created.manifest = undefined; }, log),
				manifest: undefined,
			};
			projects.set(slug, created);
			state = created;
		}
		return state;
	}

	/** The project named in the URL. Unknown slugs are a 404 decided from the controller's list, before any file access. */
	async function project(c: Context): Promise<ProjectState> {
		const slug = c.req.param("project") ?? "";
		if (!PROJECT_SLUG_PATTERN.test(slug)) throw notFound(`No project "${slug}"`);
		const known = projects.get(slug);
		if (known) return known;
		const listed = await controller.listProjects();
		if (!listed.some((summary) => summary.slug === slug)) throw notFound(`No project "${slug}"`);
		return track(slug);
	}

	const projectRoot = (state: ProjectState): Root => ({
		root: state.paths.root,
		urlBase: `${PROJECTS_URL}${state.paths.slug}`,
		cacheDir: state.paths.viewCache,
		isLibrary: false,
	});

	/**
	 * The `*path` of a files or views URL, taken from the raw request so that encoded segments are seen as sent.
	 * The marker is looked for where the route puts it — after the slug for a project — never by searching, so a
	 * project named `files` or `views` works.
	 */
	function wildcard(c: Context, base: Root, marker: "/files/" | "/views/"): string {
		const url = c.req.url;
		const pathStart = url.indexOf("/", url.indexOf("//") + 2);
		const pathEnd = url.slice(pathStart).search(/[?#]/);
		const path = pathEnd === -1 ? url.slice(pathStart) : url.slice(pathStart, pathStart + pathEnd);
		const markerAt = base.isLibrary ? LIBRARY_URL.length : path.indexOf("/", PROJECTS_URL.length);
		if (markerAt === -1 || !path.startsWith(marker, markerAt)) throw notFound(`No route ${c.req.method} ${c.req.path}`);
		return decodeWildcard(path.slice(markerAt + marker.length));
	}

	/** A project path of the form `library:<path>` (an `ArtifactRef` into the library) is answered from the library. */
	function rootFor(base: Root, path: string): { root: Root; path: string } {
		if (base.isLibrary || !path.startsWith(LIBRARY_PATH_PREFIX)) return { root: base, path };
		// Already decoded once by `wildcard`; decoding again would break names that contain `%`.
		const inLibrary = path.slice(LIBRARY_PATH_PREFIX.length);
		if (inLibrary === "" || inLibrary.startsWith("/")) throw badRequest("The path must be a relative POSIX path");
		return { root: libraryRoot, path: inLibrary };
	}

	async function serveFile(c: Context, base: Root): Promise<Response> {
		const target = rootFor(base, wildcard(c, base, "/files/"));
		const { absolute } = await safePath(target.root.root, target.path);
		// Derived views are named by the hash of their source, so they never change.
		const cacheControl = absolute.startsWith(target.root.cacheDir + "/") ? "private, max-age=31536000, immutable" : "no-cache";
		return fileResponse(c.req.raw, absolute, { cacheControl });
	}

	async function serveView(c: Context, base: Root): Promise<Response> {
		const requested = wildcard(c, base, "/views/");
		const target = rootFor(base, requested);
		const view = await describeView({
			root: target.root.root,
			relativePath: target.path,
			urlBase: target.root.urlBase,
			cacheDir: target.root.cacheDir,
			kicad,
			variant: c.req.query("view") === "3d" ? "3d" : undefined,
			modelGlb: target.root.isLibrary ? options.modelGlb : undefined,
			itemFrame: options.itemFrame,
		});
		return json(c, { path: requested, view } satisfies ViewResponse);
	}

	async function body(c: Context): Promise<unknown> {
		const declared = Number(c.req.header("content-length") ?? 0);
		if (declared > MAX_BODY_BYTES) throw badRequest("The request body is too large");
		const text = await c.req.text();
		if (text.length > MAX_BODY_BYTES) throw badRequest("The request body is too large");
		if (text.trim() === "") return undefined;
		try {
			return JSON.parse(text) as unknown;
		} catch {
			throw badRequest("The request body is not valid JSON");
		}
	}

	const withRun = (summary: ProjectSummary, run: RunState): ProjectResponse => ({
		project: { ...summary, status: run.status, ...(run.currentStage === undefined ? {} : { currentStage: run.currentStage }), updatedAt: run.updatedAt },
		run,
	});

	async function projectResponse(slug: string, run: RunState): Promise<ProjectResponse> {
		const summary = (await controller.listProjects()).find((candidate) => candidate.slug === slug);
		if (!summary) throw notFound(`No project "${slug}"`);
		return withRun(summary, run);
	}

	/**
	 * Starts the run of a project that was just created. The project exists whatever happens here, so a start that
	 * fails is logged and answered with the run as it is (not running) rather than with an error a retry turns into 409.
	 */
	async function startCreated(slug: string): Promise<RunState> {
		try {
			return await controller.startRun(slug);
		} catch (error) {
			log(`POST /api/projects: project "${slug}" was created but its run did not start: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
			return controller.getRun(slug);
		}
	}

	/** No run is started (and no project created to be started) while the application says runs are blocked. */
	async function refuseBlockedRun(): Promise<void> {
		const reason = await options.runBlocked?.();
		if (reason !== undefined) throw conflict(reason);
	}

	/** `{ accepted: false }` from the controller is a 409 carrying its reason. */
	function accepted(c: Context, result: AcceptedResponse, what: string): Response {
		if (!result.accepted) throw conflict(result.reason ?? `The ${what} was not accepted`);
		return json(c, result);
	}

	// ── health ─────────────────────────────────────────────────────────────────────────────────────────────────

	let kicadVersion: { value: HealthResponse["kicad"]; at: number } | undefined;
	async function kicadHealth(): Promise<HealthResponse["kicad"]> {
		// A version that answered stays valid; a failure is asked again after 30 s.
		if (kicadVersion && (kicadVersion.value.available || Date.now() - kicadVersion.at < 30_000)) return kicadVersion.value;
		const value = await kicad.version().then((found) => ({ available: true, version: found }), () => ({ available: false }));
		kicadVersion = { value, at: Date.now() };
		return value;
	}

	async function health(): Promise<HealthResponse> {
		try {
			const parts = options.health ? await options.health() : { kicad: await kicadHealth(), ngspice: { available: false }, models: "faux" as const };
			return { ok: parts.kicad.available, version, ...parts };
		} catch (error) {
			log(`health: ${publicMessage(error)}`);
			return { ok: false, version, kicad: { available: false }, ngspice: { available: false }, models: "faux" };
		}
	}

	// ── token mode ─────────────────────────────────────────────────────────────────────────────────────────────

	const tokenMatches = (candidate: string | undefined): boolean => {
		const expected = Buffer.from(options.authToken ?? "");
		const given = Buffer.from(candidate ?? "");
		return expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
	};

	function cookieToken(c: Context): string | undefined {
		for (const pair of (c.req.header("cookie") ?? "").split(";")) {
			const [name, ...value] = pair.trim().split("=");
			if (name === TOKEN_COOKIE) {
				try {
					return decodeURIComponent(value.join("="));
				} catch {
					return undefined;
				}
			}
		}
		return undefined;
	}

	// ── routes ─────────────────────────────────────────────────────────────────────────────────────────────────

	const app = new Hono();

	app.onError((error, c) => {
		if (error instanceof HttpError) return jsonResponse(c.req.raw, errorBody(error.code, withoutServerPaths(error.message)), error.status, { ...error.headers });
		log(`${c.req.method} ${c.req.path}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
		return jsonResponse(c.req.raw, errorBody("internal", withoutServerPaths(publicMessage(error))), 500);
	});

	app.use("*", async (c, next) => {
		if (options.authToken === undefined) return next();
		const fromQuery = c.req.query("token");
		const queryValid = tokenMatches(fromQuery);
		if (needsAuth(c.req.path)) {
			const bearer = /^Bearer\s+(.+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
			if (!queryValid && !tokenMatches(bearer) && !tokenMatches(cookieToken(c))) await requireTailnetIdentity(c);
		}
		await next();
		// Images, iframes and EventSource cannot send a header; the cookie carries the token for them from now on.
		if (queryValid) c.res.headers.append("Set-Cookie", `${TOKEN_COOKIE}=${encodeURIComponent(options.authToken)}; HttpOnly; SameSite=Strict; Path=/`);
	});

	/** Lets a request without a token in when Tailscale vouches for its device; throws 401 otherwise. */
	async function requireTailnetIdentity(c: Context): Promise<void> {
		const tokenHint = "open /?token=<token> once, or send Authorization: Bearer <token>";
		const remote = remoteOf(c);
		if (options.tailnetIdentity === undefined || remote === undefined || !isTailscaleAddress(remote.address)) {
			throw new HttpError("unauthorized", `This server needs its access token: ${tokenHint}`);
		}
		const verdict = await options.tailnetIdentity.check(remote.address, remote.port);
		if (verdict.allowed) {
			if (!admitted.has(verdict.who)) log(`auth: let in ${verdict.who} from ${unmapped(remote.address)} by Tailscale identity`);
			admitted.add(verdict.who);
			return;
		}
		if (refusedReasons.size < 100 && !refusedReasons.has(verdict.reason)) log(`auth: refused ${unmapped(remote.address)}: ${verdict.reason}`);
		refusedReasons.add(verdict.reason);
		throw new HttpError("unauthorized", `This device was not recognised as one of the owner's: ${verdict.reason}. Otherwise ${tokenHint}`);
	}
	/** Logged once each, so a phone polling the API does not fill the journal. */
	const admitted = new Set<string>();
	const refusedReasons = new Set<string>();

	app.get(APK_PATH, (c) => {
		if (options.androidApk === undefined) throw notFound("This server offers no Android app");
		return fileResponse(c.req.raw, options.androidApk, { contentType: APK_TYPE, cacheControl: "no-cache" }).then(
			(response) => {
				response.headers.set("Content-Disposition", 'attachment; filename="eisler.apk"');
				return response;
			},
			(error: unknown) => {
				throw error instanceof HttpError && error.code === "not_found" ? notFound("The Android app has not been built on this server (deploy/build-apk.sh)") : error;
			},
		);
	});

	app.get("/api/health", async (c) => json(c, await health()));
	app.get("/api/stages", (c) => json(c, { stages: controller.stageRequirements() } satisfies StagesResponse));

	app.get("/api/projects", async (c) => json(c, { projects: await controller.listProjects() } satisfies ListProjectsResponse));

	app.post("/api/projects", async (c) => {
		const request = validate.createProjectRequest(await body(c));
		if (request.start) await refuseBlockedRun();
		if ((await controller.listProjects()).some((summary) => summary.slug === request.slug)) throw conflict(`A project "${request.slug}" already exists`);
		const summary = await controller.createProject({ name: request.name, brief: request.brief, slug: request.slug });
		track(summary.slug);
		return json(c, withRun(summary, request.start ? await startCreated(summary.slug) : await controller.getRun(summary.slug)), 201);
	});

	app.get("/api/projects/:project", async (c) => {
		const { paths } = await project(c);
		return json(c, await projectResponse(paths.slug, await controller.getRun(paths.slug)));
	});

	app.post("/api/projects/:project/run", async (c) => {
		const { paths } = await project(c);
		const request = validate.startRunRequest(await body(c));
		await refuseBlockedRun();
		return json(c, await projectResponse(paths.slug, await controller.startRun(paths.slug, request)));
	});

	app.post("/api/projects/:project/stop", async (c) => {
		const { paths } = await project(c);
		return json(c, await projectResponse(paths.slug, await controller.stopRun(paths.slug)));
	});

	app.get("/api/projects/:project/events", async (c) => {
		const state = await project(c);
		const header = c.req.header("last-event-id");
		const lastEventId = header !== undefined && /^\d+$/.test(header.trim()) ? Number(header) : undefined;
		const stream = state.events.open(lastEventId, () => controller.getRun(state.paths.slug));
		return new Response(stream, {
			headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
		});
	});

	app.get("/api/projects/:project/artifacts", async (c) => {
		const state = await project(c);
		if (!state.manifest) {
			const { stageOf } = options;
			const building = buildManifest(state.paths, {
				library: libraryPaths(workspace),
				...(stageOf ? { stageOf: (path: string) => stageOf(state.paths.slug, path) } : {}),
			});
			state.manifest = building;
			building.catch(() => {
				if (state.manifest === building) state.manifest = undefined;
			});
		}
		return json(c, await state.manifest);
	});

	app.get("/api/projects/:project/files/*", async (c) => serveFile(c, projectRoot(await project(c))));
	app.get("/api/projects/:project/views/*", async (c) => serveView(c, projectRoot(await project(c))));

	app.get("/api/projects/:project/gate", async (c) => {
		const { paths } = await project(c);
		const [gatePackage, decision] = await Promise.all([controller.getGate(paths.slug), readJson<GateDecision>(join(paths.gate, "decision.json"))]);
		return json(c, { package: gatePackage ?? null, decision: decision ?? null } satisfies GateResponse);
	});

	app.post("/api/projects/:project/gate", async (c) => {
		const { paths } = await project(c);
		return accepted(c, await controller.decideGate(paths.slug, validate.gateDecision(await body(c))), "gate decision");
	});

	app.post("/api/projects/:project/escalation", async (c) => {
		const { paths } = await project(c);
		return accepted(c, await controller.resolveEscalation(paths.slug, validate.escalationResolution(await body(c))), "escalation resolution");
	});

	// The owner lets the critics review a stage although its deterministic checks fail (or turns that off).
	app.post("/api/projects/:project/review-despite-checks", async (c) => {
		const { paths } = await project(c);
		const request = validate.reviewDespiteChecksRequest(await body(c));
		if (controller.setReviewDespiteChecks === undefined) throw conflict("This server's harness has no review-despite-checks override");
		try {
			return json(c, (await controller.setReviewDespiteChecks(paths.slug, request)) satisfies StageState);
		} catch (error) {
			throw conflict(publicMessage(error));
		}
	});

	app.get("/api/projects/:project/feedback", async (c) => {
		const { paths } = await project(c);
		return json(c, { feedback: await readFeedback(paths, log) } satisfies FeedbackListResponse);
	});

	app.post("/api/projects/:project/feedback", async (c) => {
		const { paths } = await project(c);
		return json(c, await controller.submitFeedback(paths.slug, validate.newFeedback(await body(c))), 201);
	});

	app.get("/api/projects/:project/decisions", async (c) => {
		const { paths } = await project(c);
		return json(c, { decisions: await readJsonl<DecisionEntry>(paths.decisionLog) } satisfies DecisionsResponse);
	});

	app.get("/api/projects/:project/checks", async (c) => {
		const { paths } = await project(c);
		return json(c, await readChecks(paths, c.req.query("iteration") === "all", log));
	});

	app.get("/api/projects/:project/reviews", async (c) => {
		const { paths } = await project(c);
		return json(c, await readReviews(paths, log));
	});

	app.get("/api/projects/:project/metrics", async (c) => {
		const { paths } = await project(c);
		const stages = await controller.listStageMetrics(paths.slug);
		const totals = stages.reduce(
			(sum, stage) => ({ costUsd: sum.costUsd + stage.costUsd, iterations: sum.iterations + stage.iterations, wallMs: sum.wallMs + stage.wallMs }),
			{ costUsd: 0, iterations: 0, wallMs: 0 },
		);
		return json(c, { stages, totals } satisfies MetricsResponse);
	});

	app.get("/api/projects/:project/analyses", async (c) => {
		const { paths } = await project(c);
		return json(c, { analyses: await analyses.list(paths) } satisfies AnalysesResponse);
	});

	app.get("/api/projects/:project/analyses/:analysis/runs", async (c) => {
		const { paths } = await project(c);
		const analysisId = c.req.param("analysis");
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(analysisId)) throw notFound(`No analysis "${analysisId}"`);
		return json(c, { runs: await analyses.runs(paths, analysisId) } satisfies AnalysisRunsResponse);
	});

	app.get("/api/projects/:project/status-report", async (c) => {
		const { paths } = await project(c);
		return json(c, await library.statusReport(paths));
	});

	// The owner accepts one below-minimum library item, at its current content, for this design.
	app.post("/api/projects/:project/waivers", async (c) => {
		const { paths } = await project(c);
		const request = validate.waiveRequest(await body(c));
		if (controller.waiveLibraryItem === undefined) throw conflict("This server's harness cannot record waivers");
		const item = await library.getItem({ kind: request.kind, name: request.name });
		if (!item) throw notFound(`No ${request.kind} "${request.name}" in the library`);
		const { contentHash } = item.status;
		if (request.contentHash !== undefined && request.contentHash !== contentHash) {
			throw conflict(`${request.kind} ${request.name} has changed since you looked at it (content ${request.contentHash.slice(0, 12)}…, now ${contentHash.slice(0, 12)}…); reload and decide on the current content`);
		}
		try {
			const entry = await controller.waiveLibraryItem(paths.slug, { target: { kind: request.kind, name: request.name, contentHash }, reason: request.reason, ...(request.decidedBy === undefined ? {} : { decidedBy: request.decidedBy }) });
			return json(c, entry satisfies DecisionEntry, 201);
		} catch (error) {
			throw conflict(publicMessage(error));
		}
	});

	app.get("/api/projects/:project/conversations/:conversation", async (c) => {
		const { paths } = await project(c);
		const integer = (name: string, value: string | undefined): number | undefined => {
			if (value === undefined) return undefined;
			if (!/^\d+$/.test(value)) throw badRequest(`${name} must be a non-negative integer`);
			return Number(value);
		};
		const conversation = integer("conversation", c.req.param("conversation")) ?? 0;
		const before = integer("before", c.req.query("before"));
		const limit = integer("limit", c.req.query("limit"));
		const items = await controller.transcript(paths.slug, conversation, { ...(before === undefined ? {} : { before }), ...(limit === undefined ? {} : { limit }) });
		return json(c, { items } satisfies TranscriptResponse);
	});

	app.get("/api/library/parts", async (c) => {
		const limit = c.req.query("limit");
		if (limit !== undefined && !/^\d+$/.test(limit)) throw badRequest("limit must be a non-negative integer");
		const text = c.req.query("text");
		const partClass = c.req.query("class");
		const parts = await library.listParts({ ...(text ? { text } : {}), ...(partClass ? { class: partClass } : {}), ...(limit === undefined ? {} : { limit: Number(limit) }) });
		return json(c, { parts } satisfies PartsListResponse);
	});

	app.get("/api/library/parts/:ipn", async (c) => {
		const ipn = c.req.param("ipn");
		const part = await library.getPart(ipn);
		if (!part) throw notFound(`No part "${ipn}"`);
		return json(c, part satisfies PartResponse);
	});

	const itemRef = (c: Context): { kind: LibraryItemKind; name: string } => {
		const kind = c.req.param("kind") as LibraryItemKind;
		const name = c.req.param("name") ?? "";
		if (!validate.LIBRARY_ITEM_KINDS.includes(kind)) throw notFound(`No library item kind "${kind}" (use ${validate.LIBRARY_ITEM_KINDS.join(", ")})`);
		if (name === "" || /[/\\\0]/.test(name) || name.startsWith(".")) throw notFound(`No ${kind} "${name}"`);
		return { kind, name };
	};

	app.get("/api/library/items/:kind/:name", async (c) => {
		const ref = itemRef(c);
		const item = await library.getItem(ref);
		if (!item) throw notFound(`No ${ref.kind} "${ref.name}" in the library`);
		return json(c, item satisfies ItemResponse);
	});

	app.post("/api/library/items/:kind/:name/attest", async (c) => {
		const ref = itemRef(c);
		const request = validate.attestRequest(await body(c));
		if (!(await library.getItem(ref))) throw notFound(`No ${ref.kind} "${ref.name}" in the library`);
		const { attestedBy, ...statement } = request;
		try {
			return json(c, await library.attest({ item: ref, ...statement, attestedBy: { role: "human", name: attestedBy } }), 201);
		} catch (error) {
			// The library refuses an attestation the item's state does not allow; that is the client's to resolve.
			throw conflict(publicMessage(error));
		}
	});

	app.get("/api/library/files/*", (c) => serveFile(c, libraryRoot));
	app.get("/api/library/views/*", (c) => serveView(c, libraryRoot));

	// ── models: subscription sign-in and the model per role ─────────────────────────────────────────────────────

	/** Runs a call on the models service; its refusals become 404 / 400 / 409 with the service's own message. */
	async function models<T>(call: (service: ModelsService) => Promise<T>): Promise<T> {
		if (options.models === undefined) throw notFound("This server has no model configuration service");
		try {
			return await call(options.models);
		} catch (error) {
			if (!(error instanceof ModelsServiceError)) throw error;
			throw error.refusal === "not-found" ? notFound(error.message) : error.refusal === "invalid" ? badRequest(error.message) : conflict(error.message);
		}
	}

	app.get("/api/models", async (c) => json(c, (await models((service) => service.status())) satisfies ModelsStatus));

	app.post("/api/models/login", async (c) => {
		const { provider } = validate.modelProviderRequest(await body(c));
		return json(c, (await models((service) => service.startLogin(provider))) satisfies ModelLogin, 201);
	});

	// The body holds the sign-in code: it goes to the service and nowhere else (no log line, no event, no echo).
	app.post("/api/models/login/:login/code", async (c) => {
		const { code } = validate.modelLoginCode(await body(c));
		const loginId = c.req.param("login");
		return json(c, (await models((service) => service.completeLogin(loginId, code))) satisfies ModelsStatus);
	});

	app.delete("/api/models/login/:login", async (c) => {
		const loginId = c.req.param("login");
		await models((service) => service.cancelLogin(loginId));
		return json(c, { accepted: true } satisfies AcceptedResponse);
	});

	app.post("/api/models/logout", async (c) => {
		const { provider } = validate.modelProviderRequest(await body(c));
		return json(c, (await models((service) => service.logout(provider))) satisfies ModelsStatus);
	});

	app.put("/api/models/roles", async (c) => {
		const { roles } = validate.modelRolesRequest(await body(c));
		return json(c, (await models((service) => service.setRoles(roles))) satisfies ModelsStatus);
	});

	app.put("/api/models/parallel", async (c) => {
		const { maxParallelAgents } = validate.maxParallelAgentsRequest(await body(c));
		const status = await models(async (service) => {
			if (service.setMaxParallelAgents === undefined) throw notFound("This server does not offer the number of design agents working at once as a setting");
			return service.setMaxParallelAgents(maxParallelAgents);
		});
		return json(c, status satisfies ModelsStatus);
	});

	app.all("/api", (c) => { throw notFound(`No route ${c.req.method} ${c.req.path}`); });
	app.all("/api/*", (c) => { throw notFound(`No route ${c.req.method} ${c.req.path}`); });

	app.get("*", (c) => serveStatic(c, options.staticDir));
	app.all("*", (c) => { throw notFound(`No route ${c.req.method} ${c.req.path}`); });

	return {
		fetch: (request, env) => app.fetch(request, env),
		async warmUp() {
			for (const summary of await controller.listProjects()) if (PROJECT_SLUG_PATTERN.test(summary.slug)) track(summary.slug);
		},
		close() {
			for (const state of projects.values()) state.events.close();
			projects.clear();
		},
	};
}

/** What `@hono/node-server` hands the app beside the request: the Node request, whose socket names the peer. */
export interface NodeEnv {
	readonly incoming?: { readonly socket?: { readonly remoteAddress?: string; readonly remotePort?: number } };
}

/** The API and the APK need a token or a vouched-for device; the application shell does not (it holds no data). */
const needsAuth = (path: string): boolean => path === "/api" || path.startsWith("/api/") || path === APK_PATH;

function remoteOf(c: Context): { address: string; port: number } | undefined {
	const socket = (c.env as NodeEnv | undefined)?.incoming?.socket;
	return socket?.remoteAddress === undefined ? undefined : { address: socket.remoteAddress, port: socket.remotePort ?? 0 };
}

/** The prebuilt frontend: a file when the path names one, otherwise `index.html` (client-side routing). */
async function serveStatic(c: Context, staticDir: string | undefined): Promise<Response> {
	if (staticDir === undefined) throw notFound(`No route ${c.req.method} ${c.req.path} (this server has no frontend; the API is under /api)`);
	const index = join(staticDir, "index.html");
	let file = index;
	try {
		const candidate = resolveInside(staticDir, decodeWildcard(c.req.path.replace(/^\/+/, "")));
		if ((await stat(candidate)).isFile()) file = candidate;
	} catch {
		// not a file of the frontend: a client-side route
	}
	if (file === index && !(await stat(index).catch(() => undefined))?.isFile()) throw notFound(`The frontend at ${staticDir} has no index.html`);
	const cacheControl = file !== index && HASHED_ASSET.test(file) ? "public, max-age=31536000, immutable" : "no-cache";
	return fileResponse(c.req.raw, file, { cacheControl });
}
