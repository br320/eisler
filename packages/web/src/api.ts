import { API_ROUTES } from "@eisler/contracts";
import type {
	AcceptedResponse,
	AnalysesResponse,
	AnalysisRunsResponse,
	ApiRouteName,
	ArtifactsResponse,
	AttestItemRequest,
	ChecksResponse,
	CreateFeedbackRequest,
	CreateProjectRequest,
	DecideGateRequest,
	DecisionEntry,
	DecisionsResponse,
	Feedback,
	FeedbackListResponse,
	GateResponse,
	HealthResponse,
	ItemResponse,
	LibraryItemKind,
	LibraryItemStatus,
	ListProjectsResponse,
	MetricsResponse,
	ModelLogin,
	ModelsStatus,
	SetMaxParallelAgentsRequest,
	SetModelRolesRequest,
	SetReviewDespiteChecksRequest,
	PartResponse,
	PartsListResponse,
	ProjectResponse,
	ResolveEscalationRequest,
	ReviewsResponse,
	StageState,
	StagesResponse,
	StartRunRequest,
	StatusReportResponse,
	TranscriptResponse,
	ViewResponse,
	WaiveItemRequest,
} from "@eisler/contracts";

/** The server's stable error codes, plus `network` for a request that never got an answer. */
export type ApiErrorCode = "not_found" | "bad_request" | "conflict" | "unavailable" | "internal" | "unauthorized" | "range_not_satisfiable" | "network";

const KNOWN_CODES: readonly ApiErrorCode[] = ["not_found", "bad_request", "conflict", "unavailable", "internal", "unauthorized", "range_not_satisfiable"];
const CODE_BY_STATUS: Readonly<Record<number, ApiErrorCode>> = { 400: "bad_request", 401: "unauthorized", 404: "not_found", 409: "conflict", 416: "range_not_satisfiable", 503: "unavailable" };

export class ApiError extends Error {
	constructor(
		readonly code: ApiErrorCode,
		message: string,
		/** HTTP status; 0 when the server could not be reached. */
		readonly status: number,
		/** From `Retry-After` on a 503. */
		readonly retryAfterSeconds?: number,
	) {
		super(message);
		this.name = "ApiError";
	}
}

type Params = Readonly<Record<string, string | number>>;
type Query = Readonly<Record<string, string | number | undefined>>;

/** Encodes a project- or library-relative path for a `*path` route; the `library:` prefix stays literal. */
export function encodePath(path: string): string {
	return path
		.split("/")
		.map(encodeURIComponent)
		.join("/")
		.replace(/^library%3A/, "library:");
}

/** The URL of a route in `API_ROUTES`, with `:name` and `*path` placeholders filled in. */
export function apiUrl(name: ApiRouteName, params: Params = {}, query: Query = {}): string {
	const template = API_ROUTES[name].split(" ")[1] ?? "";
	const path = template.replace(/([:*])([A-Za-z]+)/g, (_, sigil: string, key: string) => {
		const value = params[key];
		if (value === undefined) throw new Error(`Route ${name} needs the parameter "${key}"`);
		return sigil === "*" ? encodePath(String(value)) : encodeURIComponent(String(value));
	});
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== "") search.set(key, String(value));
	const text = search.toString();
	return text === "" ? path : `${path}?${text}`;
}

const unauthorizedListeners = new Set<() => void>();

/** Called whenever the server answers 401 (token mode without the cookie). Returns an unsubscribe function. */
export function onUnauthorized(listener: () => void): () => void {
	unauthorizedListeners.add(listener);
	return () => unauthorizedListeners.delete(listener);
}

async function errorFrom(response: Response): Promise<ApiError> {
	let code: ApiErrorCode = CODE_BY_STATUS[response.status] ?? "internal";
	let message = `The server answered ${response.status} ${response.statusText}`.trim();
	try {
		const body = (await response.json()) as { error?: { code?: string; message?: string } };
		if (body.error?.message) message = body.error.message;
		if (KNOWN_CODES.includes(body.error?.code as ApiErrorCode)) code = body.error?.code as ApiErrorCode;
	} catch {
		// not a JSON error body: keep the status line
	}
	const retryAfter = Number.parseInt(response.headers.get("Retry-After") ?? "", 10);
	return new ApiError(code, message, response.status, Number.isFinite(retryAfter) ? retryAfter : undefined);
}

async function send<T>(url: string, method: string, body?: unknown): Promise<T> {
	let response: Response;
	try {
		response = await fetch(url, {
			method,
			credentials: "same-origin",
			headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	} catch (cause) {
		throw new ApiError("network", `The Eisler server did not answer (${cause instanceof Error ? cause.message : String(cause)})`, 0);
	}
	if (!response.ok) {
		const error = await errorFrom(response);
		if (error.code === "unauthorized") for (const listener of unauthorizedListeners) listener();
		throw error;
	}
	return (await response.json()) as T;
}

function call<T>(name: ApiRouteName, params?: Params, options: { query?: Query; body?: unknown } = {}): Promise<T> {
	const method = API_ROUTES[name].split(" ")[0] ?? "GET";
	return send<T>(apiUrl(name, params, options.query), method, method === "GET" || method === "DELETE" ? undefined : (options.body ?? {}));
}

/** URLs the browser loads by itself (event stream, images, iframes, downloads). */
export const urls = {
	events: (project: string): string => apiUrl("events", { project }),
	file: (project: string, path: string): string => apiUrl("file", { project, path }),
	libraryFile: (path: string): string => apiUrl("libraryFile", { path }),
};

/** Every call the app makes. No URL is written by hand anywhere else. */
export const api = {
	health: () => call<HealthResponse>("health"),
	stages: () => call<StagesResponse>("stages"),
	listProjects: () => call<ListProjectsResponse>("listProjects"),
	createProject: (body: CreateProjectRequest) => call<ProjectResponse>("createProject", {}, { body }),
	getProject: (project: string) => call<ProjectResponse>("getProject", { project }),
	startRun: (project: string, body: StartRunRequest = {}) => call<ProjectResponse>("startRun", { project }, { body }),
	stopRun: (project: string) => call<ProjectResponse>("stopRun", { project }),
	artifacts: (project: string) => call<ArtifactsResponse>("artifacts", { project }),
	/** `path` is project-relative, or `library:<path>`. */
	view: (project: string, path: string, variant?: "3d") => call<ViewResponse>("view", { project, path }, { query: { view: variant } }),
	/** A JSON file of the project (`concept/bom.json`). */
	projectFile: <T>(project: string, path: string) => send<T>(urls.file(project, path), "GET"),
	/** A text file at a URL from `urls` (an analysis series' CSV). */
	text: async (url: string): Promise<string> => {
		const response = await fetch(url, { credentials: "same-origin" }).catch((cause: unknown) => {
			throw new ApiError("network", `The Eisler server did not answer (${cause instanceof Error ? cause.message : String(cause)})`, 0);
		});
		if (!response.ok) throw await errorFrom(response);
		return response.text();
	},
	/** A JSON file of the library (`evidence/E-….json`). */
	libraryFile: <T>(path: string) => send<T>(urls.libraryFile(path), "GET"),
	gate: (project: string) => call<GateResponse>("getGate", { project }),
	decideGate: (project: string, body: DecideGateRequest) => call<AcceptedResponse>("decideGate", { project }, { body }),
	resolveEscalation: (project: string, body: ResolveEscalationRequest) => call<AcceptedResponse>("resolveEscalation", { project }, { body }),
	listFeedback: (project: string) => call<FeedbackListResponse>("listFeedback", { project }),
	createFeedback: (project: string, body: CreateFeedbackRequest) => call<Feedback>("createFeedback", { project }, { body }),
	decisions: (project: string) => call<DecisionsResponse>("decisions", { project }),
	checks: (project: string, everyIteration = false) => call<ChecksResponse>("checks", { project }, { query: { iteration: everyIteration ? "all" : undefined } }),
	reviews: (project: string) => call<ReviewsResponse>("reviews", { project }),
	metrics: (project: string) => call<MetricsResponse>("metrics", { project }),
	analyses: (project: string) => call<AnalysesResponse>("analyses", { project }),
	analysisRuns: (project: string, analysis: string) => call<AnalysisRunsResponse>("analysisRuns", { project, analysis }),
	statusReport: (project: string) => call<StatusReportResponse>("statusReport", { project }),
	transcript: (project: string, conversation: number, page: { before?: number; limit?: number } = {}) =>
		call<TranscriptResponse>("transcript", { project, conversation }, { query: page }),
	listParts: (text?: string) => call<PartsListResponse>("listParts", {}, { query: { text } }),
	getPart: (ipn: string) => call<PartResponse>("getPart", { ipn }),
	getItem: (kind: LibraryItemKind, name: string) => call<ItemResponse>("getItem", { kind, name }),
	/** `path` is library-relative (`symbols/R.kicad_sym`). */
	libraryView: (path: string) => call<ViewResponse>("libraryView", { path }),
	attestItem: (kind: LibraryItemKind, name: string, body: AttestItemRequest) => call<LibraryItemStatus>("attestItem", { kind, name }, { body }),
	/** The owner accepts a below-minimum library item for this design (a human `exclusion` decision). */
	waiveItem: (project: string, body: WaiveItemRequest) => call<DecisionEntry>("waiveItem", { project }, { body }),
	/** The owner lets the critics review a stage although its checks fail, or turns that off (a human decision). */
	setReviewDespiteChecks: (project: string, body: SetReviewDespiteChecksRequest) => call<StageState>("setReviewDespiteChecks", { project }, { body }),
	models: () => call<ModelsStatus>("getModels"),
	startModelLogin: (provider: string) => call<ModelLogin>("startModelLogin", {}, { body: { provider } }),
	/** `code` is a secret: it is sent once and kept nowhere. */
	completeModelLogin: (login: string, code: string) => call<ModelsStatus>("completeModelLogin", { login }, { body: { code } }),
	cancelModelLogin: (login: string) => call<AcceptedResponse>("cancelModelLogin", { login }),
	modelLogout: (provider: string) => call<ModelsStatus>("modelLogout", {}, { body: { provider } }),
	setModelRoles: (body: SetModelRolesRequest) => call<ModelsStatus>("setModelRoles", {}, { body }),
	setMaxParallelAgents: (body: SetMaxParallelAgentsRequest) => call<ModelsStatus>("setMaxParallelAgents", {}, { body }),
};
