import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { projectPaths } from "@eisler/contracts";
import type {
	ArtifactKind,
	ArtifactsResponse,
	ChecksResponse,
	Feedback,
	FeedbackListResponse,
	GateResponse,
	MetricsResponse,
	PartsListResponse,
	ProjectBom,
	ProjectResponse,
	ReleaseManifest,
	ReviewsResponse,
	RunState,
	ServerEvent,
	StatusReport,
	ViewResponse,
} from "@eisler/contracts";
import { readJson, writeJson } from "@eisler/store";
import { compose } from "../compose.js";
import type { Composition } from "../compose.js";
import type { EislerConfig } from "../config.js";
import type { FauxBrain } from "../models.js";
import { DEMO_BRIEF, DEMO_PROJECT, HEADER, HOLE, LED, POWER_SYMBOLS } from "./design.js";
import { startFixtureServer } from "./fixtures.js";
import type { FixtureServer } from "./fixtures.js";
import { blindCritic, designReviewCritic, libraryVerifier, reportCritic } from "./reviewers.js";
import { generatorBrain } from "./script.js";
import { generatorScripts } from "./scripts.js";
import { seedLibrary } from "./seed.js";

export interface DemoOptions {
	/** Workspace of the demo; must be under `$HOME` (KiCad Flatpak). A workspace with a run in progress is continued. */
	workspace: string;
	/** Approve the gate through the API instead of waiting for the owner to decide in the browser. */
	autoGate?: boolean;
	/** Leave the server running after the run (the returned `close` stops it). */
	keepServing?: boolean;
	/** When the continued run waits at an escalation, answer it with "retry" (after a script was corrected). */
	retryEscalation?: boolean;
	/** Default 0: a free port. */
	port?: number;
	log?: (line: string) => void;
	/** Give up when the run has not completed after this long. Default 25 minutes. */
	timeoutMs?: number;
}

export interface DemoResult {
	readonly project: string;
	/** URL of the server, with the token query. */
	readonly url: string;
	readonly runState: RunState;
	readonly durationMs: number;
	/** Empty when everything the demo must prove held. */
	readonly problems: string[];
	/** Stops the server and the harness (already done unless `keepServing`). */
	close(): Promise<void>;
}

const SLUG = DEMO_PROJECT.slug;
const FEEDBACK_TEXT = "Please add a short note on the sheet saying what this LED indicates.";
const DEFAULT_TIMEOUT_MS = 25 * 60_000;
/** One artifact of each of these kinds must open through the view routes. */
const SHOWN_KINDS: readonly ArtifactKind[] = ["schematic", "board", "symbol", "footprint", "model3d", "gerber-set", "drawing", "step", "analysis", "check-result", "review", "decision-log", "report"];

/** The scripted agents of the demo, one per role. */
export function demoBrains(fixtures: FixtureServer): Record<"generator" | "blind-critic" | "design-review-critic" | "library-verifier" | "report-critic", FauxBrain> {
	return {
		generator: generatorBrain(generatorScripts(fixtures)),
		"blind-critic": blindCritic,
		"design-review-critic": designReviewCritic,
		"library-verifier": libraryVerifier,
		"report-critic": reportCritic,
	};
}

// ── a browser's view of the server ───────────────────────────────────

class Client {
	readonly #base: string;
	readonly #token: string;
	constructor(base: string, token: string) {
		this.#base = base;
		this.#token = token;
	}
	url(path: string): string {
		return path.startsWith("http") ? path : `${this.#base}${path}`;
	}
	fetch(path: string, init: RequestInit = {}): Promise<Response> {
		return fetch(this.url(path), { ...init, headers: { authorization: `Bearer ${this.#token}`, ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers } });
	}
	async json<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
		const response = await this.fetch(path, init);
		const text = await response.text();
		try {
			return { status: response.status, body: JSON.parse(text) as T };
		} catch {
			throw new Error(`${init.method ?? "GET"} ${path} answered ${response.status} with a body that is not JSON: ${text.slice(0, 200)}`);
		}
	}
	post<T>(path: string, body: unknown): Promise<{ status: number; body: T }> {
		return this.json<T>(path, { method: "POST", body: JSON.stringify(body) });
	}
}

/** Follows a project's event stream and keeps every event, as the web app's store does. */
class EventWatch {
	readonly events: ServerEvent[] = [];
	state: RunState | undefined;
	#waiters: (() => void)[] = [];
	#abort = new AbortController();
	#listeners: ((event: ServerEvent) => void)[] = [];
	error: Error | undefined;

	constructor(client: Client, path: string) {
		void this.#read(client, path).catch((error: Error) => {
			if (!this.#abort.signal.aborted) this.error = error;
			this.#wake();
		});
	}

	onEvent(listener: (event: ServerEvent) => void): void {
		this.#listeners.push(listener);
	}

	async #read(client: Client, path: string): Promise<void> {
		const response = await client.fetch(path, { headers: { accept: "text/event-stream" }, signal: this.#abort.signal });
		if (response.status !== 200 || response.body === null) throw new Error(`GET ${path} answered ${response.status}, not an event stream`);
		const decoder = new TextDecoder();
		let buffer = "";
		for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
			buffer += decoder.decode(chunk, { stream: true });
			for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
				const block = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				const data = block
					.split("\n")
					.filter((line) => line.startsWith("data:"))
					.map((line) => line.slice(5).trimStart())
					.join("\n");
				if (data === "") continue;
				const event = JSON.parse(data) as ServerEvent;
				this.events.push(event);
				if (event.type === "run") this.state = event.state;
				for (const listener of this.#listeners) listener(event);
				this.#wake();
			}
		}
		if (!this.#abort.signal.aborted) throw new Error("The event stream ended");
	}

	#wake(): void {
		for (const wake of this.#waiters.splice(0)) wake();
	}

	/** Resolves with the first run state that satisfies `predicate`; rejects when the run fails or needs a person. */
	async until(predicate: (state: RunState) => boolean, what: string, deadline: number): Promise<RunState> {
		for (;;) {
			if (this.error !== undefined) throw new Error(`Lost the event stream while waiting for ${what}: ${this.error.message}`);
			const state = this.state;
			if (state !== undefined) {
				if (predicate(state)) return state;
				if (state.status === "failed") throw new Error(`The run failed while waiting for ${what}: ${state.detail ?? "no detail"}`);
				if (state.status === "awaiting-human") throw new Error(`The run escalated while waiting for ${what}: ${state.escalation?.stageKey} ${state.escalation?.reason}: ${state.escalation?.summary}`);
				if (state.status === "stopped") throw new Error(`The run was stopped while waiting for ${what}`);
			}
			const left = deadline - Date.now();
			if (left <= 0) throw new Error(`Timed out waiting for ${what}; the run is ${state?.status ?? "unknown"} in ${state?.currentStage ?? "no stage"}`);
			await new Promise<void>((wake) => {
				const timer = setTimeout(wake, Math.min(left, 5000));
				this.#waiters.push(() => {
					clearTimeout(timer);
					wake();
				});
			});
		}
	}

	close(): void {
		this.#abort.abort();
	}
}

// ── checks made after the run ────────────────────────────────────────

const CONTENT_TYPES: readonly [RegExp, RegExp][] = [
	[/\.svg(\?|$)/, /image\/svg\+xml/],
	[/\.glb(\?|$)/, /model\/gltf-binary|application\/octet-stream/],
	[/\.pdf(\?|$)/, /application\/pdf/],
	[/\.png(\?|$)/, /image\/png/],
	[/\.html?(\?|$)/, /text\/html/],
	[/\.jsonl?(\?|$)/, /json|text\/plain/],
	[/\.step(\?|$)/, /step|octet-stream|text\/plain/],
];

/** Every URL a descriptor names, as the viewers would request them. */
function descriptorUrls(view: ViewResponse["view"]): string[] {
	switch (view.kind) {
		case "svg-pages":
			return view.pages.map((page) => page.url);
		case "svg-layers":
			return view.layers.map((layer) => layer.url);
		case "gerber":
			return view.files.map((file) => file.url);
		case "model":
			return [view.glbUrl, ...(view.downloadUrl === undefined ? [] : [view.downloadUrl]), ...(view.previewUrl === undefined ? [] : [view.previewUrl])];
		case "analysis":
			return view.filesUrl === undefined ? [] : [`${view.filesUrl}/definition.json`];
		default:
			return [view.url];
	}
}

async function checkView(client: Client, problems: string[], viewPath: string, what: string, expectKind?: string): Promise<void> {
	const answer = await client.json<ViewResponse>(viewPath);
	if (answer.status !== 200) return void problems.push(`${what}: GET ${viewPath} answered ${answer.status}: ${JSON.stringify(answer.body).slice(0, 200)}`);
	const view = answer.body.view;
	if (expectKind !== undefined && view.kind !== expectKind) problems.push(`${what}: the view is "${view.kind}", expected "${expectKind}"`);
	const urls = descriptorUrls(view);
	if (urls.length === 0) problems.push(`${what}: the ${view.kind} descriptor names no file`);
	for (const url of urls) {
		const response = await client.fetch(url);
		const bytes = (await response.arrayBuffer()).byteLength;
		const type = response.headers.get("content-type") ?? "";
		if (response.status !== 200 || bytes === 0) problems.push(`${what}: GET ${url} answered ${response.status} with ${bytes} bytes`);
		const expected = CONTENT_TYPES.find(([pattern]) => pattern.test(url))?.[1];
		if (expected !== undefined && !expected.test(type)) problems.push(`${what}: GET ${url} has content type "${type}"`);
	}
}

async function checkHttp(client: Client, problems: string[]): Promise<void> {
	const api = `/api/projects/${SLUG}`;
	const manifest = await client.json<ArtifactsResponse>(`${api}/artifacts`);
	if (manifest.status !== 200) return void problems.push(`GET ${api}/artifacts answered ${manifest.status}`);
	const encode = (path: string): string => path.split("/").map(encodeURIComponent).join("/");
	for (const kind of SHOWN_KINDS) {
		const entry = manifest.body.entries.find((candidate) => candidate.kind === kind && (kind !== "review" || /(blind|design-review)\.json$/.test(candidate.path)));
		if (entry === undefined) {
			problems.push(`The artifact manifest lists no ${kind}`);
			continue;
		}
		await checkView(client, problems, `${api}/views/${encode(entry.path)}`, `${kind} ${entry.path}`);
		if (kind === "board") await checkView(client, problems, `${api}/views/${encode(entry.path)}?view=3d`, `board in 3D ${entry.path}`, "model");
	}
	const footprint = LED.footprint?.spec.name ?? "";
	await checkView(client, problems, `/api/library/views/symbols/${LED.symbol.name}.kicad_sym`, "library symbol", "svg-pages");
	await checkView(client, problems, `/api/library/views/footprints/eisler.pretty/${footprint}.kicad_mod`, "library footprint", "svg-layers");
	await checkView(client, problems, `/api/library/views/models/${footprint}.step`, "library model", "model");
	await checkView(client, problems, `${api}/views/library:symbols/${LED.symbol.name}.kicad_sym`, "library symbol through the project route", "svg-pages");

	for (const route of ["metrics", "checks?iteration=all", "reviews", "status-report", "feedback", "decisions", "analyses", "gate"]) {
		const answer = await client.fetch(`${api}/${route}`);
		if (answer.status !== 200 || (await answer.text()).length < 3) problems.push(`GET ${api}/${route} answered ${answer.status}`);
	}
	const parts = await client.json<PartsListResponse>("/api/library/parts");
	if (parts.status !== 200 || parts.body.parts.length < 3) problems.push(`GET /api/library/parts answered ${parts.status} with ${parts.body.parts?.length ?? 0} part(s); expected the three BOM parts`);
}

/**
 * What the web app's Feedback screen offers once a run has completed: a comment on a report slide (posted on
 * `report/report.json`, as the app posts it) is routed to the report stage, and "re-run from report" starts a
 * revision run in which the generator acts on it.
 */
async function rerunFromReport(client: Client, watch: EventWatch, problems: string[], deadline: number, log: (line: string) => void): Promise<RunState> {
	const api = `/api/projects/${SLUG}`;
	const comment = await client.post<Feedback>(`${api}/feedback`, { target: { path: "report/report.json", anchor: { kind: "slide", slide: "why-330-ohm" } }, text: "Demo: a comment on a report slide after the run.", author: "owner (demo)" });
	if (comment.status !== 201) problems.push(`POST ${api}/feedback on a report slide answered ${comment.status}`);
	else if (comment.body.routedTo !== "report") problems.push(`Feedback on report/report.json was routed to "${comment.body.routedTo}", not to the report stage`);
	const rerun = await client.post<ProjectResponse>(`${api}/run`, { fromStage: "report" });
	if (rerun.status !== 200 || rerun.body.run.status !== "running") problems.push(`POST ${api}/run { fromStage: "report" } answered ${rerun.status} with a run that is ${rerun.body.run?.status}`);
	// The snapshot the stream last sent still says "completed"; wait for the revision run to show up first.
	await watch.until((state) => state.status === "running", "the revision run to start", Math.min(deadline, Date.now() + 30_000)).catch((error: Error) => problems.push(error.message));
	const state = await watch.until((candidate) => candidate.status === "completed", "the revision run from the report stage", deadline);
	log("Revision run from the report stage completed");
	const after = (await client.json<FeedbackListResponse>(`${api}/feedback`)).body.feedback.find((item) => item.id === comment.body.id);
	if (after?.status !== "addressed") problems.push(`The comment on the report slide ended "${after?.status}" after the revision run, not "addressed"`);
	return state;
}

async function checkOutcome(client: Client, composition: Composition, problems: string[]): Promise<void> {
	const api = `/api/projects/${SLUG}`;
	const project = projectPaths(composition.workspace, SLUG);

	// KiCad itself, on the final files.
	const erc = await composition.kicad.erc(project.kicadSchematic, { relativeTo: project.root });
	if (erc.status !== "pass") problems.push(`KiCad ERC on the final schematic: ${erc.status} — ${erc.summary}`);
	const drc = await composition.kicad.drc(project.kicadBoard, { parity: true, relativeTo: project.root });
	if (drc.status !== "pass") problems.push(`KiCad DRC with parity on the final board: ${drc.status} — ${drc.summary}`);

	const checks = (await client.json<ChecksResponse>(`${api}/checks`)).body.results;
	for (const id of ["release.complete", "report.valid"]) {
		const latest = checks.filter((entry) => entry.result.checkId === id).sort((a, b) => a.iteration - b.iteration).at(-1);
		if (latest?.result.status !== "pass") problems.push(`Check ${id}: ${latest?.result.status ?? "never run"} — ${latest?.result.summary ?? ""}`);
	}

	// The KiCad results must be in the project's check history as results (not only as raw KiCad reports).
	const history = (await client.json<ChecksResponse>(`${api}/checks?iteration=all`)).body.results;
	const ercRounds = history.filter((entry) => entry.stageKey === "schematic" && entry.result.checkId === "kicad.erc").sort((a, b) => a.iteration - b.iteration);
	if (ercRounds[0]?.result.status !== "fail" || ercRounds.at(-1)?.result.status !== "pass") {
		problems.push(`The schematic's kicad.erc history is [${ercRounds.map((entry) => entry.result.status).join(", ")}]; expected a failing first round and a passing last one`);
	}
	if (!history.some((entry) => entry.stageKey === "routing" && entry.result.checkId === "kicad.drc" && entry.result.status === "pass")) problems.push("The check history has no passing kicad.drc result for routing");

	const metrics = (await client.json<MetricsResponse>(`${api}/metrics`)).body.stages;
	for (const stage of ["schematic", "routing"]) {
		const iterations = metrics.find((entry) => entry.stageKey === stage)?.iterations ?? 0;
		if (iterations < 2) problems.push(`Stage ${stage} took ${iterations} iteration(s); the demo expects a send-back there (ERC failure / critic finding)`);
	}
	const reviews = (await client.json<ReviewsResponse>(`${api}/reviews`)).body;
	if (!reviews.reviews.some((review) => review.stageKey === "routing" && review.critic === "blind" && review.verdict === "revise")) problems.push("The blind critic never sent the routing back");
	if (!reviews.responses.some((entry) => entry.stageKey === "routing" && entry.responses.length > 0)) problems.push("The generator's response to the routing finding is not recorded");

	const status = (await client.json<StatusReport>(`${api}/status-report`)).body;
	const below = [...status.parts.flatMap((part) => [part.symbol, part.footprint, ...(part.model3d === undefined ? [] : [part.model3d])]), ...status.otherItems].filter((item) => item.status === "draft");
	if (below.length > 0) problems.push(`Library items used but not datasheet-verified: ${below.map((item) => `${item.kind} ${item.name}`).join(", ")}`);
	if (status.parts.length !== 3) problems.push(`The status report lists ${status.parts.length} part(s), expected 3`);
	const others = new Set(status.otherItems.map((item) => `${item.kind}:${item.name}`));
	for (const expected of [...POWER_SYMBOLS.map((symbol) => `symbol:${symbol.name}`), `symbol:${HOLE.symbol.name}`, `footprint:${HOLE.footprint?.spec.name}`]) {
		if (!others.has(expected)) problems.push(`The status report does not list ${expected} among the items without a part`);
	}

	const releaseDir = join(project.release, DEMO_PROJECT.revision);
	const manifest = await readJson<ReleaseManifest>(join(releaseDir, "manifest.json"));
	if (manifest === undefined) problems.push(`release/${DEMO_PROJECT.revision}/manifest.json does not exist`);
	else {
		if (typeof manifest.commit !== "string" || manifest.commit === "") problems.push("The release manifest has no commit");
		const { stdout } = await promisify(execFile)("git", ["tag", "--list", `release-${DEMO_PROJECT.revision}`], { cwd: project.root });
		if (stdout.trim() === "") problems.push(`The project repository has no tag release-${DEMO_PROJECT.revision}`);
		if (!manifest.files.some((file) => file.role === "archive")) problems.push("The release has no zip archive");
	}
	const bom = await readJson<ProjectBom>(join(releaseDir, "bom", "bom.json"));
	if (bom === undefined) problems.push("The released BOM (bom/bom.json) does not exist");
	for (const line of bom?.lines ?? []) {
		const record = await composition.parts.get(line.ipn);
		const source = record?.sources.find((candidate) => candidate.mpn === line.mpn);
		const offer = source?.offers?.find((candidate) => candidate.evidence === line.offerEvidence);
		if (offer === undefined || source === undefined) {
			problems.push(`Released BOM line ${line.ipn} has no recorded offer behind its price`);
			continue;
		}
		const verified = await composition.parts.verifyOffer(offer, { mpn: source.mpn });
		if (!verified.ok) problems.push(`The offer behind released BOM line ${line.ipn} does not verify: ${verified.problems.join("; ")}`);
	}

	const created = [LED, HEADER, HOLE].flatMap((set) => [
		`symbol:${set.symbol.name}`,
		...(set.footprint === undefined ? [] : [`footprint:${set.footprint.spec.name}`]),
		...(set.footprint !== undefined && set.model ? [`model3d:${set.footprint.spec.name}`] : []),
	]);
	for (const subject of [...created, ...POWER_SYMBOLS.map((symbol) => `symbol:${symbol.name}`)]) {
		const changes = await composition.parts.changelog({ subject, limit: 50 });
		if (!changes.some((change) => change.action === "create" && typeof change.commit === "string")) problems.push(`The library changelog has no committed "create" line for ${subject}`);
	}

	const feedback = (await client.json<FeedbackListResponse>(`${api}/feedback`)).body.feedback;
	const posted = feedback.find((item) => item.text === FEEDBACK_TEXT);
	if (posted === undefined) problems.push("The feedback posted during the schematic stage is not in the project");
	else if (posted.status !== "addressed") problems.push(`The feedback posted during the schematic stage ended "${posted.status}", not "addressed"`);
}

// ── the demo ─────────────────────────────────────────────────────────

interface DemoMemo {
	fixturePort: number;
	token: string;
}

/**
 * Runs the whole application on a tiny design with scripted agents, operated through the HTTP API the way the
 * owner's browser operates it, and then checks what a real run must have produced. Starting it again on a
 * workspace whose run was interrupted (even by SIGKILL) continues that run.
 */
export async function runDemo(options: DemoOptions): Promise<DemoResult> {
	const started = Date.now();
	const log = options.log ?? ((line: string) => console.log(line));
	const workspace = resolve(options.workspace);
	await mkdir(workspace, { recursive: true });
	const memoFile = join(workspace, "demo.json");
	const memo = await readJson<DemoMemo>(memoFile);
	const token = process.env.EISLER_TOKEN ?? memo?.token ?? randomBytes(18).toString("hex");
	process.env.EISLER_TOKEN = token;

	// A continued run keeps the fixture URLs it stored as evidence.
	const fixtures = await startFixtureServer(memo?.fixturePort ?? 0);
	await writeJson(memoFile, { fixturePort: fixtures.port, token } satisfies DemoMemo);
	const config: EislerConfig = { workspace, models: "faux", server: { bind: ["127.0.0.1"], port: options.port ?? 0 }, fetch: { allowLocal: true } };
	let composition: Composition;
	try {
		composition = await compose(config, { fauxBrains: demoBrains(fixtures), log: (line) => log(`  ${line}`) });
	} catch (error) {
		await fixtures.close();
		throw error;
	}
	const base = composition.urls[0] as string;
	const url = `${base}/?token=${token}`;
	const client = new Client(base, token);
	const api = `/api/projects/${SLUG}`;
	const problems: string[] = [];
	// Moved back by the time the owner takes at the gate: their thinking is not the run's time.
	let deadline = started + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	let watch: EventWatch | undefined;
	let closed = false;
	const close = async (): Promise<void> => {
		if (closed) return;
		closed = true;
		watch?.close();
		await composition.close();
		await fixtures.close();
	};

	let runState: RunState | undefined;
	try {
		await seedLibrary(composition, fixtures);
		log(`Demo server: ${url}`);

		const existing = await client.json<ProjectResponse>(api);
		if (existing.status === 404) {
			const createdProject = await client.post<ProjectResponse>("/api/projects", { name: DEMO_PROJECT.name, slug: SLUG, brief: DEMO_BRIEF });
			if (createdProject.status !== 201) throw new Error(`POST /api/projects answered ${createdProject.status}: ${JSON.stringify(createdProject.body)}`);
			log(`Created project ${SLUG}; the run is ${createdProject.body.run.status}`);
		} else if (existing.status === 200) {
			log(`Project ${SLUG} exists (run ${existing.body.run.status}, stage ${existing.body.run.currentStage ?? "none"}): continuing it`);
		} else throw new Error(`GET ${api} answered ${existing.status}`);

		const escalation = existing.status === 200 ? existing.body.run.escalation : undefined;
		if (escalation !== undefined && options.retryEscalation === true) {
			const retried = await client.post<{ accepted: boolean; reason?: string }>(`${api}/escalation`, { escalationId: escalation.id, action: "retry", note: "Retry (demo --retry-escalation)." });
			log(`Escalation ${escalation.id} (${escalation.stageKey}: ${escalation.reason}) answered with retry: ${JSON.stringify(retried.body)}`);
			for (let attempt = 0; attempt < 50 && (await client.json<ProjectResponse>(api)).body.run.status === "awaiting-human"; attempt++) await new Promise((wake) => setTimeout(wake, 200));
		}

		watch = new EventWatch(client, `${api}/events`);
		const stageSeen = new Map<string, string>();
		let feedbackPosted = false;
		watch.onEvent((event) => {
			if (event.type !== "stage") return;
			const { key, status, iteration } = event.stage;
			const line = `${status} (iteration ${iteration})`;
			if (stageSeen.get(key) !== line) log(`stage ${key}: ${line}`);
			stageSeen.set(key, line);
			// As the owner would: a comment pinned to the LED on the schematic, while the schematic is being drawn.
			if (key === "schematic" && status === "generating" && !feedbackPosted) {
				feedbackPosted = true;
				void (async () => {
					const already = await client.json<FeedbackListResponse>(`${api}/feedback`);
					if (already.body.feedback.some((item) => item.text === FEEDBACK_TEXT)) return;
					const posted = await client.post<{ id: string }>(`${api}/feedback`, { target: { path: `kicad/${SLUG}.kicad_sch`, anchor: { kind: "point", x: 101.6, y: 73.66, sheet: "/" } }, text: FEEDBACK_TEXT, author: "owner (demo)" });
					if (posted.status !== 201) problems.push(`POST ${api}/feedback answered ${posted.status}`);
					else log(`Posted feedback ${posted.body.id} on the schematic`);
				})().catch((error: Error) => problems.push(`Posting feedback failed: ${error.message}`));
			}
		});

		let atGateOrBeyond = await watch.until((state) => state.status === "awaiting-gate" || state.status === "completed" || state.stages.some((stage) => stage.stage === "schematic" && stage.status !== "pending"), "the gate", deadline);
		// More than once when the owner asks for changes: the run comes back to the gate with the next round.
		while (atGateOrBeyond.status === "awaiting-gate") {
			const gate = await client.json<GateResponse>(`${api}/gate`);
			if (gate.status !== 200 || gate.body.package === null) throw new Error(`GET ${api}/gate answered ${gate.status} without a package`);
			const round = gate.body.package.round;
			log(`The run waits at the gate (round ${round}, ${gate.body.package.items.length} items)`);
			if (!gate.body.package.items.some((item) => item.kind === "risk")) problems.push("The gate package has no risk item for the BOM line without a stated stock");
			if (options.autoGate === true) {
				const decision = await client.post<{ accepted: boolean; reason?: string }>(`${api}/gate`, { round, action: "approve", decidedBy: "owner (demo, --auto-gate)" });
				if (decision.status !== 200 || !decision.body.accepted) throw new Error(`POST ${api}/gate answered ${decision.status}: ${JSON.stringify(decision.body)}`);
				log("Gate approved through the API");
				await watch.until((state) => state.status !== "awaiting-gate", "the run to leave the gate", deadline);
			} else {
				log(`Open ${base}/projects/${SLUG}/gate?token=${token} and decide the gate in the browser (no time limit).`);
				const asked = Date.now();
				await watch.until((state) => state.status !== "awaiting-gate", "the owner's gate decision", Number.POSITIVE_INFINITY);
				deadline += Date.now() - asked;
			}
			atGateOrBeyond = await watch.until((state) => state.status === "awaiting-gate" || state.status === "completed", "the run to complete", deadline);
		}
		runState = await watch.until((state) => state.status === "completed", "the run to complete", deadline);
		log(`Run completed after ${Math.round((Date.now() - started) / 1000)} s; checking the result`);

		await checkHttp(client, problems);
		runState = await rerunFromReport(client, watch, problems, deadline, log);
		await checkOutcome(client, composition, problems);
	} catch (error) {
		problems.push((error as Error).message);
		runState ??= watch?.state;
	} finally {
		if (options.keepServing !== true) await close();
	}
	const finalState = runState ?? ({ project: SLUG, status: "idle", stages: [], costUsd: 0, updatedAt: new Date().toISOString() } satisfies RunState);
	return { project: SLUG, url, runState: finalState, durationMs: Date.now() - started, problems, close };
}
