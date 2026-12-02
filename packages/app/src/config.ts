import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { AGENT_ROLES, MAX_PARALLEL_AGENTS, RELEASE_STATUSES } from "@eisler/contracts";
import type { AgentRole, ReleaseStatus } from "@eisler/contracts";
import { writeFileAtomic } from "@eisler/store";

export type ThinkingLevel = "off" | "low" | "medium" | "high";

export interface RoleModelConfig {
	provider: string;
	modelId: string;
	thinkingLevel?: ThinkingLevel;
	maxTurns?: number;
}

export interface EislerConfig {
	/** Default `$EISLER_WORKSPACE`, else `~/eisler-data`. Must be under `$HOME` for the Flatpak KiCad. */
	workspace?: string;
	server?: {
		/** Addresses to listen on. `"tailscale"` = this node's Tailscale IPv4. Default `["127.0.0.1"]`. */
		bind?: string[];
		/** Default 8080. */
		port?: number;
		/**
		 * Tailnet identity sign-in: devices of this host's own Tailscale user need no token (Tailscale's `whois`
		 * vouches for them). Default: on when `bind` includes `"tailscale"` or a Tailscale address.
		 */
		tailnetSignIn?: boolean;
	};
	models: "faux" | Record<AgentRole, RoleModelConfig>;
	/**
	 * Optional safety limits. There is no round limit: a stage runs until it passes or the owner stops it.
	 * `stageCostUsd` stops a stage at that cost (off unless set); `contextTargetTokens` is the size a generator
	 * conversation is compacted back from (default 250 000).
	 */
	limits?: { stageCostUsd?: number; criticAttempts?: number; generatorContinues?: number; contextTargetTokens?: number };
	/** Per-feature concept stages (design agents) working at once; integer >= 1, default 1. Editable on the Models page. */
	maxParallelAgents?: number;
	/** Lowest library status a design may use. Default `datasheet-verified`. */
	library?: { minimumStatus?: ReleaseStatus };
	/** Knowledge fab profile id. Default `jlcpcb-standard` (owner, 2026-11-30); `advancedpcb-standard` is the alternative. */
	fab?: string;
	kicad?: { cli?: string; python?: string; timeoutMs?: number; sandboxRoot?: string | null };
	/** Lets `source_fetch` reach loopback addresses (demo and tests only). */
	fetch?: { allowLocal?: boolean };
}

export const DEFAULT_PORT = 8080;
export const DEFAULT_BIND: readonly string[] = ["127.0.0.1"];
export const CONFIG_FILE = "eisler.config.json";

export function defaultWorkspace(): string {
	return resolve(process.env.EISLER_WORKSPACE ?? join(homedir(), "eisler-data"));
}

export function configPath(workspace: string = defaultWorkspace()): string {
	return join(workspace, CONFIG_FILE);
}

class ConfigError extends Error {}

function fail(file: string, message: string): never {
	throw new ConfigError(`${file}: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function knownKeys(file: string, where: string, value: Record<string, unknown>, keys: readonly string[]): void {
	for (const key of Object.keys(value)) {
		if (!keys.includes(key)) fail(file, `unknown key "${where}${key}" (known: ${keys.join(", ")})`);
	}
}

function optionalNumber(file: string, name: string, value: unknown, minimum: number): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value) || value < minimum) fail(file, `"${name}" must be a number >= ${minimum}`);
	return value;
}

function optionalString(file: string, name: string, value: unknown): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string" || value === "") fail(file, `"${name}" must be a non-empty string`);
	return value;
}

const THINKING_LEVELS: readonly string[] = ["off", "low", "medium", "high"];

function parseModels(file: string, value: unknown): EislerConfig["models"] {
	if (value === "faux") return "faux";
	if (!isRecord(value)) fail(file, `"models" must be "faux" or an object with one entry per role (${AGENT_ROLES.join(", ")})`);
	knownKeys(file, "models.", value, AGENT_ROLES);
	const models = {} as Record<AgentRole, RoleModelConfig>;
	for (const role of AGENT_ROLES) {
		const entry = value[role];
		if (!isRecord(entry)) fail(file, `"models.${role}" is missing; every role needs { provider, modelId }`);
		knownKeys(file, `models.${role}.`, entry, ["provider", "modelId", "thinkingLevel", "maxTurns"]);
		const provider = optionalString(file, `models.${role}.provider`, entry.provider);
		const modelId = optionalString(file, `models.${role}.modelId`, entry.modelId);
		if (provider === undefined || modelId === undefined) fail(file, `"models.${role}" needs both "provider" and "modelId"`);
		if (entry.thinkingLevel !== undefined && !THINKING_LEVELS.includes(entry.thinkingLevel as string)) {
			fail(file, `"models.${role}.thinkingLevel" must be one of ${THINKING_LEVELS.join(", ")}`);
		}
		const maxTurns = optionalNumber(file, `models.${role}.maxTurns`, entry.maxTurns, 1);
		models[role] = {
			provider,
			modelId,
			...(entry.thinkingLevel === undefined ? {} : { thinkingLevel: entry.thinkingLevel as ThinkingLevel }),
			...(maxTurns === undefined ? {} : { maxTurns }),
		};
	}
	return models;
}

/** Validates a parsed config file. `file` is only used in messages. */
export function parseConfig(value: unknown, file: string = CONFIG_FILE): EislerConfig {
	if (!isRecord(value)) fail(file, "the file must hold a JSON object");
	knownKeys(file, "", value, ["workspace", "server", "models", "limits", "maxParallelAgents", "library", "fab", "kicad", "fetch"]);
	if (value.models === undefined) fail(file, `"models" is required: "faux", or one { provider, modelId } per role`);
	const config: EislerConfig = { models: parseModels(file, value.models) };

	const workspace = optionalString(file, "workspace", value.workspace);
	if (workspace !== undefined) {
		if (!isAbsolute(workspace)) fail(file, `"workspace" must be an absolute path`);
		config.workspace = workspace;
	}
	if (value.server !== undefined) {
		if (!isRecord(value.server)) fail(file, `"server" must be an object`);
		knownKeys(file, "server.", value.server, ["bind", "port", "tailnetSignIn"]);
		const { bind } = value.server;
		if (bind !== undefined && (!Array.isArray(bind) || bind.length === 0 || bind.some((address) => typeof address !== "string" || address === ""))) {
			fail(file, `"server.bind" must be a non-empty list of addresses (an IP address or "tailscale")`);
		}
		const port = optionalNumber(file, "server.port", value.server.port, 0);
		if (port !== undefined && (!Number.isInteger(port) || port > 65535)) fail(file, `"server.port" must be an integer from 0 to 65535`);
		const { tailnetSignIn } = value.server;
		if (tailnetSignIn !== undefined && typeof tailnetSignIn !== "boolean") fail(file, `"server.tailnetSignIn" must be true or false`);
		config.server = {
			...(bind === undefined ? {} : { bind: bind as string[] }),
			...(port === undefined ? {} : { port }),
			...(tailnetSignIn === undefined ? {} : { tailnetSignIn }),
		};
	}
	if (value.limits !== undefined) {
		if (!isRecord(value.limits)) fail(file, `"limits" must be an object`);
		knownKeys(file, "limits.", value.limits, ["stageCostUsd", "criticAttempts", "generatorContinues", "contextTargetTokens"]);
		const stageCostUsd = optionalNumber(file, "limits.stageCostUsd", value.limits.stageCostUsd, 0);
		const criticAttempts = optionalNumber(file, "limits.criticAttempts", value.limits.criticAttempts, 1);
		const generatorContinues = optionalNumber(file, "limits.generatorContinues", value.limits.generatorContinues, 0);
		const contextTargetTokens = optionalNumber(file, "limits.contextTargetTokens", value.limits.contextTargetTokens, 50_000);
		config.limits = {
			...(contextTargetTokens === undefined ? {} : { contextTargetTokens: Math.floor(contextTargetTokens) }),
			...(stageCostUsd === undefined ? {} : { stageCostUsd }),
			...(criticAttempts === undefined ? {} : { criticAttempts }),
			...(generatorContinues === undefined ? {} : { generatorContinues }),
		};
	}
	const parallel = optionalNumber(file, "maxParallelAgents", value.maxParallelAgents, 1);
	if (parallel !== undefined) {
		if (!Number.isInteger(parallel) || parallel > MAX_PARALLEL_AGENTS) fail(file, `"maxParallelAgents" must be an integer from 1 to ${MAX_PARALLEL_AGENTS}`);
		config.maxParallelAgents = parallel;
	}
	if (value.library !== undefined) {
		if (!isRecord(value.library)) fail(file, `"library" must be an object`);
		knownKeys(file, "library.", value.library, ["minimumStatus"]);
		const status = value.library.minimumStatus;
		if (status !== undefined && !(RELEASE_STATUSES as readonly unknown[]).includes(status)) {
			fail(file, `"library.minimumStatus" must be one of ${RELEASE_STATUSES.join(", ")}`);
		}
		config.library = status === undefined ? {} : { minimumStatus: status as ReleaseStatus };
	}
	const fab = optionalString(file, "fab", value.fab);
	if (fab !== undefined) config.fab = fab;
	if (value.kicad !== undefined) {
		if (!isRecord(value.kicad)) fail(file, `"kicad" must be an object`);
		knownKeys(file, "kicad.", value.kicad, ["cli", "python", "timeoutMs", "sandboxRoot"]);
		const cli = optionalString(file, "kicad.cli", value.kicad.cli);
		const python = optionalString(file, "kicad.python", value.kicad.python);
		const timeoutMs = optionalNumber(file, "kicad.timeoutMs", value.kicad.timeoutMs, 1000);
		const sandboxRoot = value.kicad.sandboxRoot;
		if (sandboxRoot !== undefined && sandboxRoot !== null && (typeof sandboxRoot !== "string" || !isAbsolute(sandboxRoot))) {
			fail(file, `"kicad.sandboxRoot" must be an absolute path or null`);
		}
		config.kicad = {
			...(cli === undefined ? {} : { cli }),
			...(python === undefined ? {} : { python }),
			...(timeoutMs === undefined ? {} : { timeoutMs }),
			...(sandboxRoot === undefined ? {} : { sandboxRoot: sandboxRoot as string | null }),
		};
	}
	if (value.fetch !== undefined) {
		if (!isRecord(value.fetch)) fail(file, `"fetch" must be an object`);
		knownKeys(file, "fetch.", value.fetch, ["allowLocal"]);
		if (value.fetch.allowLocal !== undefined && typeof value.fetch.allowLocal !== "boolean") fail(file, `"fetch.allowLocal" must be true or false`);
		config.fetch = value.fetch.allowLocal === undefined ? {} : { allowLocal: value.fetch.allowLocal };
	}
	return config;
}

export interface LoadConfigOptions {
	/**
	 * What a missing file means. `"create"` (default): write `{ "models": "faux" }` there, so a fresh install
	 * serves the UI before any model is configured. `"defaults"`: return that config and write nothing.
	 * `"fail"`: throw — for a path the user typed, where a missing file is a mistake.
	 */
	whenMissing?: "create" | "defaults" | "fail";
}

/**
 * Reads `<workspace>/eisler.config.json` (or `path`). The returned config always has `workspace` set: the file's
 * value, else the directory the file is in.
 */
export async function loadConfig(path: string = configPath(), options: LoadConfigOptions = {}): Promise<EislerConfig> {
	const file = resolve(path);
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`${file}: cannot be read: ${(error as Error).message}`);
		const whenMissing = options.whenMissing ?? "create";
		if (whenMissing === "fail") throw new Error(`${file}: the config file does not exist`);
		const initial: EislerConfig = { models: "faux" };
		if (whenMissing === "create") await writeFileAtomic(file, `${JSON.stringify(initial, null, 2)}\n`);
		return { ...initial, workspace: resolve(file, "..") };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		throw new Error(`${file}: not valid JSON: ${(error as Error).message}`);
	}
	const config = parseConfig(parsed, file);
	return { ...config, workspace: config.workspace ?? resolve(file, "..") };
}

/**
 * Writes the model per role into the config file, leaving every other key as it is. Used when the owner picks
 * models in the web UI. Writing the same roles twice leaves the same file.
 */
export async function saveModelRoles(path: string, roles: Record<AgentRole, RoleModelConfig>): Promise<void> {
	await updateConfigFile(path, { models: Object.fromEntries(AGENT_ROLES.map((role) => [role, roles[role]])) });
}

/** Writes `maxParallelAgents` into the config file, leaving every other key as it is. */
export async function saveMaxParallelAgents(path: string, value: number): Promise<void> {
	await updateConfigFile(path, { maxParallelAgents: value });
}

let configWrites: Promise<unknown> = Promise.resolve();

/** Sets top-level keys of the config file, validating the result before it is written. One update at a time. */
function updateConfigFile(path: string, keys: Record<string, unknown>): Promise<void> {
	const next = configWrites.then(() => writeConfigKeys(path, keys));
	configWrites = next.catch(() => undefined);
	return next;
}

async function writeConfigKeys(path: string, keys: Record<string, unknown>): Promise<void> {
	const file = resolve(path);
	let current: Record<string, unknown> = {};
	try {
		const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
		if (!isRecord(parsed)) fail(file, "the file must hold a JSON object");
		current = parsed;
	} catch (error) {
		if (error instanceof ConfigError) throw error;
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`${file}: cannot be updated: ${(error as Error).message}`);
	}
	const next = { ...current, ...keys };
	parseConfig(next, file);
	await writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
}
