import type { ArtifactManifest, ViewDescriptor } from "./artifacts.js";
import type { AnalysisRun, AnalysisSummary } from "./analysis.js";
import type { CheckResult } from "./checks.js";
import type { DecisionEntry } from "./decisions.js";
import type { Feedback, NewFeedback } from "./feedback.js";
import type { AttestationRecord, EvidenceRecord, LibraryItemKind, LibraryItemStatus, PartRecord, ReleaseStatus, StatusReport } from "./parts.js";
import type { FindingResponse, Review } from "./review.js";
import type {
	EscalationResolution,
	GateDecision,
	GatePackage,
	ProjectSummary,
	RunEvent,
	ReviewDespiteChecksChange,
	RunState,
	StageId,
	StageMetrics,
	StageRequirement,
	TranscriptItem,
} from "./run.js";

/** All routes live under this prefix; everything else is the static frontend. */
export const API_PREFIX = "/api";

/**
 * Route table. `:project` is a project slug; `*path` is a project-relative POSIX path.
 * Bodies and responses are JSON unless noted. Errors are {@link ApiError} with a 4xx/5xx status.
 */
export const API_ROUTES = {
	health: "GET /api/health",
	listProjects: "GET /api/projects",
	createProject: "POST /api/projects",
	getProject: "GET /api/projects/:project",
	startRun: "POST /api/projects/:project/run",
	stopRun: "POST /api/projects/:project/stop",
	/** `text/event-stream` of {@link ServerEvent}. */
	events: "GET /api/projects/:project/events",
	artifacts: "GET /api/projects/:project/artifacts",
	/** Raw file bytes with a content type. */
	file: "GET /api/projects/:project/files/*path",
	/** {@link ViewDescriptor} for an artifact. */
	view: "GET /api/projects/:project/views/*path",
	getGate: "GET /api/projects/:project/gate",
	decideGate: "POST /api/projects/:project/gate",
	resolveEscalation: "POST /api/projects/:project/escalation",
	listFeedback: "GET /api/projects/:project/feedback",
	createFeedback: "POST /api/projects/:project/feedback",
	decisions: "GET /api/projects/:project/decisions",
	checks: "GET /api/projects/:project/checks",
	reviews: "GET /api/projects/:project/reviews",
	metrics: "GET /api/projects/:project/metrics",
	analyses: "GET /api/projects/:project/analyses",
	analysisRuns: "GET /api/projects/:project/analyses/:analysis/runs",
	statusReport: "GET /api/projects/:project/status-report",
	/** {@link WaiveItemRequest} → 201 {@link DecisionEntry}: the owner accepts a below-minimum library item for this design. */
	waiveItem: "POST /api/projects/:project/waivers",
	/** {@link SetReviewDespiteChecksRequest} → {@link StageState}: the owner lets critics review a stage while checks fail. */
	setReviewDespiteChecks: "POST /api/projects/:project/review-despite-checks",
	transcript: "GET /api/projects/:project/conversations/:conversation",
	stages: "GET /api/stages",
	listParts: "GET /api/library/parts",
	getPart: "GET /api/library/parts/:ipn",
	getItem: "GET /api/library/items/:kind/:name",
	/** Raw library file bytes. */
	libraryFile: "GET /api/library/files/*path",
	libraryView: "GET /api/library/views/*path",
	attestItem: "POST /api/library/items/:kind/:name/attest",
	/** {@link ModelsStatus}. */
	getModels: "GET /api/models",
	/** {@link StartModelLoginRequest} → 201 {@link ModelLogin}. */
	startModelLogin: "POST /api/models/login",
	/** {@link CompleteModelLoginRequest} → {@link ModelsStatus}. */
	completeModelLogin: "POST /api/models/login/:login/code",
	cancelModelLogin: "DELETE /api/models/login/:login",
	/** {@link ModelLogoutRequest} → {@link ModelsStatus}. */
	modelLogout: "POST /api/models/logout",
	/** {@link SetModelRolesRequest} → {@link ModelsStatus}. */
	setModelRoles: "PUT /api/models/roles",
	/** {@link SetMaxParallelAgentsRequest} → {@link ModelsStatus}. */
	setMaxParallelAgents: "PUT /api/models/parallel",
} as const;
export type ApiRouteName = keyof typeof API_ROUTES;

export interface ApiError {
	readonly error: { readonly code: string; readonly message: string };
}

export interface HealthResponse {
	readonly ok: boolean;
	readonly version: string;
	readonly kicad: { readonly available: boolean; readonly version?: string };
	readonly ngspice: { readonly available: boolean; readonly version?: string };
	/** `faux` when no real model provider is configured. */
	readonly models: "configured" | "faux";
	/** Why no design run can start, one line each; absent or empty when one can. */
	readonly modelProblems?: readonly string[];
	/** How the models in use are authorised; absent when none is configured. */
	readonly modelsVia?: readonly ("subscription" | "api-key")[];
}

export interface CreateProjectRequest {
	readonly name: string;
	readonly brief: string;
	readonly slug?: string;
	/** Start the run immediately (default true). */
	readonly start?: boolean;
}
export interface ProjectResponse {
	readonly project: ProjectSummary;
	readonly run: RunState;
}
export interface ListProjectsResponse {
	readonly projects: readonly ProjectSummary[];
}
export interface StartRunRequest {
	readonly fromStage?: StageId;
}
export interface GateResponse {
	readonly package: GatePackage | null;
	readonly decision: GateDecision | null;
}
export type DecideGateRequest = GateDecision;
export type ResolveEscalationRequest = EscalationResolution;
export type SetReviewDespiteChecksRequest = ReviewDespiteChecksChange;
export interface AcceptedResponse {
	readonly accepted: boolean;
	readonly reason?: string;
}
export type CreateFeedbackRequest = NewFeedback;
export interface FeedbackListResponse {
	readonly feedback: readonly Feedback[];
}
export type ArtifactsResponse = ArtifactManifest;
export interface ViewResponse {
	readonly path: string;
	readonly view: ViewDescriptor;
}
export interface DecisionsResponse {
	readonly decisions: readonly DecisionEntry[];
}
export interface ChecksResponse {
	/** Latest iteration per stage key and check id; every iteration with `?iteration=all`. */
	readonly results: readonly { readonly stageKey: string; readonly iteration: number; readonly result: CheckResult }[];
}
export interface ReviewsResponse {
	readonly reviews: readonly Review[];
	/** The generator's answers to blocking findings, per stage key and the iteration they were written in. */
	readonly responses: readonly { readonly stageKey: string; readonly iteration: number; readonly responses: readonly FindingResponse[] }[];
}
export interface MetricsResponse {
	readonly stages: readonly StageMetrics[];
	readonly totals: { readonly costUsd: number; readonly iterations: number; readonly wallMs: number };
}
export interface AnalysesResponse {
	readonly analyses: readonly AnalysisSummary[];
}
export interface AnalysisRunsResponse {
	readonly runs: readonly AnalysisRun[];
}
export type StatusReportResponse = StatusReport;
export interface TranscriptResponse {
	readonly items: readonly TranscriptItem[];
}
export interface StagesResponse {
	readonly stages: readonly StageRequirement[];
}
export interface PartsListResponse {
	readonly parts: readonly (PartRecord & { readonly status: ReleaseStatus; readonly usageCount: number })[];
}
export interface PartResponse {
	readonly part: PartRecord;
	readonly items: readonly LibraryItemStatus[];
	readonly usage: readonly { readonly project: string; readonly quantity: number; readonly at: string }[];
}
export interface ItemResponse {
	readonly status: LibraryItemStatus;
	readonly evidence: readonly EvidenceRecord[];
	readonly usedBy: readonly string[];
}
export interface AttestItemRequest {
	readonly grants: AttestationRecord["grants"];
	readonly statement: string;
	readonly project?: string;
	readonly boardRevision?: string;
	readonly attestedBy: string;
}
export interface WaiveItemRequest {
	readonly kind: LibraryItemKind;
	readonly name: string;
	/** The content the owner looked at; refused (409) when the item has changed since. Default: its current content. */
	readonly contentHash?: string;
	/** Why the design may use it, e.g. "XT30 pin polarity to be settled from a sample". Required. */
	readonly reason: string;
	readonly decidedBy?: string;
}
export interface AttestItemParams {
	readonly kind: LibraryItemKind;
	readonly name: string;
}

/** One server-sent event: `id: <seq>`, `event: <type>`, `data: <JSON of this object>`. */
export type ServerEvent = { readonly seq: number; readonly project: string; readonly at: string } & RunEvent;
