import { AGENT_ROLES, MAX_PARALLEL_AGENTS, PROJECT_SLUG_PATTERN, STAGE_IDS } from "@eisler/contracts";
import type {
	Anchor,
	AttestItemRequest,
	CreateFeedbackRequest,
	CreateProjectRequest,
	DecideGateRequest,
	LibraryItemKind,
	ModelThinkingLevel,
	RoleModel,
	SetMaxParallelAgentsRequest,
	SetModelRolesRequest,
	ResolveEscalationRequest,
	SetReviewDespiteChecksRequest,
	StageId,
	StartRunRequest,
	WaiveItemRequest,
} from "@eisler/contracts";
import { badRequest } from "./errors.js";

type Fields = Record<string, unknown>;

function object(value: unknown, what: string): Fields {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw badRequest(`${what} must be a JSON object`);
	return value as Fields;
}

function text(fields: Fields, key: string, what: string): string {
	const value = fields[key];
	if (typeof value !== "string" || value.trim() === "") throw badRequest(`${what}.${key} must be a non-empty string`);
	return value;
}

function optionalText(fields: Fields, key: string, what: string): string | undefined {
	const value = fields[key];
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") throw badRequest(`${what}.${key} must be a string`);
	return value;
}

function oneOf<T extends string>(fields: Fields, key: string, allowed: readonly T[], what: string): T {
	const value = fields[key];
	if (typeof value !== "string" || !allowed.includes(value as T)) throw badRequest(`${what}.${key} must be one of: ${allowed.join(", ")}`);
	return value as T;
}

/** Drops keys whose value is undefined, so bodies passed on hold only what the client sent. */
function compact<T extends object>(value: T): T {
	return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

/** `Demo board v2` → `demo-board-v2`; undefined when nothing usable is left. */
export function slugFromName(name: string): string | undefined {
	const slug = name
		.normalize("NFKD")
		.replace(/\p{M}+/gu, "") // the accents NFKD split off: "Ü" → "u", not "u-"
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 63)
		.replace(/-+$/, "");
	return PROJECT_SLUG_PATTERN.test(slug) ? slug : undefined;
}

export function createProjectRequest(body: unknown): Required<Pick<CreateProjectRequest, "name" | "brief" | "slug" | "start">> {
	const fields = object(body, "body");
	const name = text(fields, "name", "body").trim();
	const brief = text(fields, "brief", "body");
	const given = optionalText(fields, "slug", "body");
	if (given !== undefined && !PROJECT_SLUG_PATTERN.test(given)) throw badRequest("body.slug must be lower-case letters, digits and dashes (at most 63 characters)");
	const slug = given ?? slugFromName(name);
	if (!slug) throw badRequest("body.name gives no usable slug; send body.slug");
	if (fields.start !== undefined && typeof fields.start !== "boolean") throw badRequest("body.start must be a boolean");
	return { name, brief, slug, start: fields.start !== false };
}

export function startRunRequest(body: unknown): StartRunRequest {
	if (body === undefined || body === null) return {};
	const fields = object(body, "body");
	if (fields.fromStage === undefined) return {};
	return { fromStage: oneOf<StageId>(fields, "fromStage", STAGE_IDS, "body") };
}

export function gateDecision(body: unknown): DecideGateRequest {
	const fields = object(body, "body");
	if (!Number.isInteger(fields.round)) throw badRequest("body.round must be an integer");
	let items: DecideGateRequest["items"];
	if (fields.items !== undefined) {
		if (!Array.isArray(fields.items)) throw badRequest("body.items must be an array");
		items = fields.items.map((entry, index) => {
			const item = object(entry, `body.items[${index}]`);
			const what = `body.items[${index}]`;
			return compact({ id: text(item, "id", what), action: oneOf(item, "action", ["approve", "change"] as const, what), note: optionalText(item, "note", what) });
		});
	}
	return compact({
		round: fields.round as number,
		action: oneOf(fields, "action", ["approve", "redirect"] as const, "body"),
		items,
		note: optionalText(fields, "note", "body"),
		decidedBy: optionalText(fields, "decidedBy", "body"),
	});
}

export function escalationResolution(body: unknown): ResolveEscalationRequest {
	const fields = object(body, "body");
	return compact({
		escalationId: text(fields, "escalationId", "body"),
		action: oneOf(fields, "action", ["retry", "accept-as-is", "stop"] as const, "body"),
		note: optionalText(fields, "note", "body"),
		reviewDespiteChecks: optionalBoolean(fields, "reviewDespiteChecks", "body"),
		decidedBy: optionalText(fields, "decidedBy", "body"),
	});
}

function optionalBoolean(fields: Fields, key: string, what: string): boolean | undefined {
	const value = fields[key];
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "boolean") throw badRequest(`${what}.${key} must be true or false`);
	return value;
}

export function reviewDespiteChecksRequest(body: unknown): SetReviewDespiteChecksRequest {
	const fields = object(body, "body");
	const enabled = optionalBoolean(fields, "enabled", "body");
	if (enabled === undefined) throw badRequest("body.enabled must be true or false");
	const reason = optionalText(fields, "reason", "body")?.trim();
	if (enabled && (reason === undefined || reason === "")) throw badRequest("body.reason is required to turn the override on");
	if (reason !== undefined && reason.length > 2000) throw badRequest("body.reason must be at most 2000 characters");
	return compact({ stageKey: text(fields, "stageKey", "body"), enabled, reason: reason === "" ? undefined : reason, decidedBy: optionalText(fields, "decidedBy", "body") });
}

const ANCHOR_KINDS = ["artifact", "point", "region", "ref", "net", "uuid", "page", "text", "slide"] as const;
/** Fields each anchor kind must carry, with their type. Optional fields are passed through unchecked. */
const ANCHOR_REQUIRED: Record<(typeof ANCHOR_KINDS)[number], Readonly<Record<string, "number" | "string">>> = {
	artifact: {},
	point: { x: "number", y: "number" },
	region: { x: "number", y: "number", width: "number", height: "number" },
	ref: { ref: "string" },
	net: { net: "string" },
	uuid: { uuid: "string" },
	page: { page: "number" },
	text: {},
	slide: { slide: "string" },
};

function anchor(value: unknown): Anchor {
	const fields = object(value, "body.target.anchor");
	const kind = oneOf(fields, "kind", ANCHOR_KINDS, "body.target.anchor");
	for (const [key, type] of Object.entries(ANCHOR_REQUIRED[kind])) {
		const ok = type === "number" ? typeof fields[key] === "number" && Number.isFinite(fields[key]) : typeof fields[key] === "string";
		if (!ok) throw badRequest(`body.target.anchor.${key} must be a ${type} for a "${kind}" anchor`);
	}
	return fields as unknown as Anchor;
}

export function newFeedback(body: unknown): CreateFeedbackRequest {
	const fields = object(body, "body");
	const target = object(fields.target, "body.target");
	return compact({
		target: compact({ path: text(target, "path", "body.target"), anchor: target.anchor === undefined ? undefined : anchor(target.anchor) }),
		text: text(fields, "text", "body"),
		author: optionalText(fields, "author", "body"),
	});
}

export function attestRequest(body: unknown): AttestItemRequest {
	const fields = object(body, "body");
	return compact({
		grants: oneOf(fields, "grants", ["prototype-proven", "production"] as const, "body"),
		statement: text(fields, "statement", "body"),
		project: optionalText(fields, "project", "body"),
		boardRevision: optionalText(fields, "boardRevision", "body"),
		attestedBy: text(fields, "attestedBy", "body"),
	});
}

export const LIBRARY_ITEM_KINDS: readonly LibraryItemKind[] = ["symbol", "footprint", "model3d"];

export function waiveRequest(body: unknown): WaiveItemRequest {
	const fields = object(body, "body");
	const contentHash = optionalText(fields, "contentHash", "body");
	if (contentHash !== undefined && !/^[0-9a-f]{64}$/.test(contentHash)) throw badRequest("body.contentHash must be the item's SHA-256 content hash (64 hex digits)");
	const name = text(fields, "name", "body");
	if (/[/\\\0]/.test(name) || name.startsWith(".")) throw badRequest("body.name must be a library item name");
	const reason = text(fields, "reason", "body").trim();
	if (reason.length > 2000) throw badRequest("body.reason must be at most 2000 characters");
	return compact({ kind: oneOf(fields, "kind", LIBRARY_ITEM_KINDS, "body"), name, contentHash, reason, decidedBy: optionalText(fields, "decidedBy", "body") });
}

export function modelProviderRequest(body: unknown): { provider: string } {
	return { provider: text(object(body, "body"), "provider", "body") };
}

/** The sign-in code. The message of a refusal never repeats what was sent. */
export function modelLoginCode(body: unknown): { code: string } {
	const fields = object(body, "body");
	const code = fields.code;
	if (typeof code !== "string" || code.trim() === "" || code.length > 4096) throw badRequest("body.code must be the code the provider showed after sign-in");
	return { code };
}

const THINKING_LEVELS: readonly ModelThinkingLevel[] = ["off", "low", "medium", "high"];

export function modelRolesRequest(body: unknown): SetModelRolesRequest {
	const given = object(object(body, "body").roles, "body.roles");
	const roles: Partial<Record<(typeof AGENT_ROLES)[number], RoleModel>> = {};
	for (const [role, value] of Object.entries(given)) {
		if (!(AGENT_ROLES as readonly string[]).includes(role)) throw badRequest(`body.roles.${role} is not a role (roles: ${AGENT_ROLES.join(", ")})`);
		const what = `body.roles.${role}`;
		const fields = object(value, what);
		roles[role as (typeof AGENT_ROLES)[number]] = compact({
			provider: text(fields, "provider", what),
			modelId: text(fields, "modelId", what),
			thinkingLevel: fields.thinkingLevel === undefined || fields.thinkingLevel === null ? undefined : oneOf(fields, "thinkingLevel", THINKING_LEVELS, what),
		});
	}
	if (Object.keys(roles).length === 0) throw badRequest("body.roles names no role");
	return { roles };
}

export function maxParallelAgentsRequest(body: unknown): SetMaxParallelAgentsRequest {
	const value = object(body, "body").maxParallelAgents;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_PARALLEL_AGENTS) throw badRequest(`body.maxParallelAgents must be an integer from 1 to ${MAX_PARALLEL_AGENTS}`);
	return { maxParallelAgents: value };
}
