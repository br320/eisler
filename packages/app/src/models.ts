import { InMemoryCredentialStore, ModelsError, createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, CredentialStore, FauxProviderHandle, Message, Model, Models, Provider } from "@earendil-works/pi-ai";
import { AGENT_ROLES, ModelsServiceError } from "@eisler/contracts";
import type { AgentRole, AvailableModel, ModelConfiguredVia, ModelProviderStatus, ModelsService, ModelsStatus, RoleModel } from "@eisler/contracts";
import type { RoleChange, RoleConfig } from "@eisler/harness";
import type { EislerConfig, RoleModelConfig } from "./config.js";
import { createLimitWaits } from "./limits.js";
import type { LimitWaitOptions } from "./limits.js";
import { createLoginManager } from "./login.js";

/** What a scripted faux agent is shown for one model request. */
export interface FauxTurn {
	readonly role: AgentRole;
	/** The whole transcript of the request, oldest first (system messages included). */
	readonly messages: readonly Message[];
	readonly signal: AbortSignal | undefined;
}

/** A scripted agent: one assistant message per model request. It must derive everything from the transcript. */
export type FauxBrain = (turn: FauxTurn) => AssistantMessage | Promise<AssistantMessage>;

export type ConfiguredRoles = Record<AgentRole, RoleModelConfig>;

export interface ModelSetup {
	/** The collection the harness uses. Stable for the life of the setup; sign-in and sign-out act through it. */
	readonly models: Models;
	/**
	 * The model per role. One object for the life of the setup, updated in place when the owner signs in, signs
	 * out or picks models — the harness reads it each time it configures a conversation, so new work follows.
	 */
	readonly roles: Record<AgentRole, RoleConfig>;
	/** `configured` while the roles name real providers; `faux` for scripted agents and for "nothing configured". */
	readonly mode: "faux" | "configured";
	/** Installs the scripted agent of a role (the demo does). From then on every role is scripted. */
	setBrain(role: AgentRole, brain: FauxBrain): void;
	/**
	 * Why a design run cannot start, one line each: nothing configured, or a role whose provider, model or
	 * credentials cannot be resolved. Empty when runs can start. Remembered for a few seconds.
	 */
	problems(): Promise<string[]>;
	/** Sign-in, sign-out, status and the model per role, for the web UI. */
	readonly service: ModelsService;
	/**
	 * Called after the roles changed to other real models (the owner picked models, signed in or out). The answer
	 * that changed them waits for the listener; requests held for a limit of a model a role left are released
	 * after it, so the listener moves the conversations first. Returns the unsubscribe function.
	 */
	onRolesChanged(listener: (changes: readonly RoleChange[]) => Promise<void>): () => void;
	/** Cancels pending sign-ins. */
	close(): void;
}

export interface ModelSetupOptions {
	/**
	 * Where subscription sign-ins are kept. Default: in memory, gone with the process — `serve` and `doctor`
	 * pass the file store, tests and the demo never touch the owner's credentials.
	 */
	credentials?: CredentialStore;
	/** Persists roles chosen from the UI (the config file). Absent: they last until the process ends. */
	persistRoles?: (roles: ConfiguredRoles) => Promise<void>;
	/** Extra real providers to register (tests register a stand-in with the same sign-in protocol). */
	providers?: readonly Provider[];
	limits?: LimitWaitOptions;
	loginTtlMs?: number;
	log?: (line: string) => void;
}

export const NO_MODEL_MESSAGE =
	"No model is configured: sign in with your Claude subscription on the Models page of the web UI, or set a provider and model per role in eisler.config.json with the provider's API key in the environment (packages/app/examples/usb-pd-source/README.md).";

const QUEUE_DEPTH = 32;
/**
 * A scripted agent finds its place by reading the whole transcript, so its conversation must never be compacted:
 * the faux model's context window is far larger than any demo transcript (tool results carry renders).
 */
const FAUX_CONTEXT_WINDOW = 50_000_000;
const PROBLEMS_TTL_MS = 10_000;
const THINKING_LEVELS: readonly string[] = ["off", "low", "medium", "high"];
/** Thinking level of the roles when a subscription supplies the default model. */
const DEFAULT_THINKING_LEVEL = "high";

const natural = new Intl.Collator("en", { numeric: true });

/** How a token endpoint that could not be reached reads (Node's fetch errors, timeouts, a 5xx answer). */
const UNREACHABLE_PATTERN = /fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR|TimeoutError|timed out|status=5\d\d/i;
/** The token endpoint answered and said no: the sign-in itself is refused. */
const REFUSED_PATTERN = /status=4\d\d|invalid_grant/i;

/**
 * True when a failed token refresh says nothing about the sign-in: the provider was not reached. pi-ai's
 * providers fold the underlying failure into the message of the cause, so the whole chain is read as text.
 */
function refreshUnreachable(error: unknown): boolean {
	let text = "";
	for (let at: unknown = error, depth = 0; at instanceof Error && depth < 6; at = at.cause, depth += 1) text += `${at.name}: ${at.message}\n`;
	return UNREACHABLE_PATTERN.test(text) && !REFUSED_PATTERN.test(text);
}

/** `Claude Opus 4.5 (latest)` → `Claude Opus`: the model line without its version. */
function family(name: string): string {
	return name.replace(/\s*\(.*\)\s*$/, "").replace(/[\s-]*\d[\d.]*\s*$/, "").trim();
}

/**
 * The most capable model of a provider's list, judged from the catalog alone (it carries no ranking): the line
 * with the highest list price is the top tier, and within that line the highest version is the newest.
 */
export function mostCapable(models: readonly Model<Api>[]): Model<Api> | undefined {
	const price = (model: Model<Api>): number => model.cost.input + model.cost.output;
	const top = models.reduce<Model<Api> | undefined>((best, model) => (best === undefined || price(model) > price(best) ? model : best), undefined);
	if (top === undefined) return undefined;
	return models.filter((model) => family(model.name) === family(top.name)).sort((a, b) => natural.compare(b.id, a.id))[0];
}

interface FauxRoles {
	readonly roles: Record<AgentRole, RoleConfig>;
	readonly brains: Map<AgentRole, FauxBrain>;
}

/** One faux provider per role, so concurrent conversations never share a response queue (PLAN §3.7). */
function registerFauxProviders(models: ReturnType<typeof createModels>): FauxRoles {
	const roles = {} as Record<AgentRole, RoleConfig>;
	const brains = new Map<AgentRole, FauxBrain>();
	for (const role of AGENT_ROLES) {
		const handle: FauxProviderHandle = fauxProvider({ provider: `faux-${role}`, models: [{ id: "faux-scripted", contextWindow: FAUX_CONTEXT_WINDOW }] });
		models.setProvider(handle.provider);
		roles[role] = { model: { provider: `faux-${role}`, modelId: handle.getModel().id } };
		const step = (context: { messages: Message[] }, options: { signal?: AbortSignal } | undefined): AssistantMessage | Promise<AssistantMessage> => {
			// The queue is finite; every answered request puts one step back so it never runs dry.
			handle.appendResponses([step]);
			const brain = brains.get(role);
			if (brain === undefined) return fauxAssistantMessage([], { stopReason: "error", errorMessage: NO_MODEL_MESSAGE });
			return brain({ role, messages: context.messages, signal: options?.signal });
		};
		handle.setResponses(Array.from({ length: QUEUE_DEPTH }, () => step));
	}
	return { roles, brains };
}

function modelKey(config: RoleConfig): string {
	return `${config.model.provider}/${config.model.modelId}`;
}

function toRoleConfig(entry: RoleModelConfig): RoleConfig {
	return {
		model: { provider: entry.provider, modelId: entry.modelId },
		...(entry.thinkingLevel === undefined ? {} : { thinkingLevel: entry.thinkingLevel }),
		...(entry.maxTurns === undefined ? {} : { maxTurns: entry.maxTurns }),
	};
}

/**
 * Builds the model collection and the per-role model settings the harness needs.
 *
 * One collection holds the scripted (faux) providers, Anthropic, and any other provider the config names. Which
 * of them the roles point at is decided here and can change while the server runs:
 * scripted agents installed → scripted; else roles from the config (or set from the UI) → those; else a stored
 * subscription sign-in → the provider's most capable model for every role; else nothing (runs are refused).
 */
export async function createModelSetup(config: EislerConfig["models"], options: ModelSetupOptions = {}): Promise<ModelSetup> {
	const log = options.log ?? (() => undefined);
	const credentials = options.credentials ?? new InMemoryCredentialStore();
	const collection = createModels({ credentials });
	const faux = registerFauxProviders(collection);

	const { anthropicProvider } = await import("@earendil-works/pi-ai/providers/anthropic");
	/** Providers a role may name, in the order the UI lists them. */
	const real = new Map<string, Provider>();
	for (const provider of [anthropicProvider(), ...(options.providers ?? [])]) real.set(provider.id, provider);
	const unknownProviders = new Set<string>();
	let knownProviderIds: string[] = [...real.keys()];
	const named = config === "faux" ? [] : [...new Set(AGENT_ROLES.map((role) => config[role].provider))];
	if (named.some((id) => !real.has(id))) {
		// The catalog of every provider is large; it is loaded only when the config names one beyond Anthropic.
		const { builtinProviders } = await import("@earendil-works/pi-ai/providers/all");
		const builtin = new Map(builtinProviders().map((provider) => [provider.id, provider]));
		knownProviderIds = [...new Set([...knownProviderIds, ...builtin.keys()])].sort();
		for (const id of named) {
			const provider = builtin.get(id);
			if (provider !== undefined) real.set(id, provider);
			else if (!real.has(id)) unknownProviders.add(id);
		}
	}
	for (const provider of real.values()) collection.setProvider(provider);

	/** `provider/model` a role left → the role's model after that switch (the first role's, generator first). */
	const movedTo = new Map<string, RoleConfig>();
	/**
	 * A request for a real model that no role uses any more goes to a role's current model. pi durable fixes the
	 * model of a compaction when it starts and keeps it across retries, so without this a compaction begun before
	 * a switch (or before a restart with other roles) would stay on the old model, for hours if that model is
	 * held for its limit. The model a role moved to from it wins; failing that, the generator's.
	 */
	const retarget = (model: Model<Api>): Model<Api> | undefined => {
		if (rolesFrom !== "config" && rolesFrom !== "subscription-default") return undefined;
		const key = `${model.provider}/${model.id}`;
		if (!real.has(model.provider) || AGENT_ROLES.some((role) => modelKey(roles[role]) === key)) return undefined;
		const to = movedTo.get(key) ?? roles.generator;
		return collection.getModel(to.model.provider, to.model.modelId);
	};
	const limitWaits = createLimitWaits(collection, { log, retarget, ...options.limits });
	const logins = createLoginManager(collection, { log, ...(options.loginTtlMs === undefined ? {} : { ttlMs: options.loginTtlMs }) });

	let configured: ConfiguredRoles | undefined = config === "faux" ? undefined : config;
	let rolesFrom: ModelsStatus["rolesFrom"] = "none";
	const roles = { ...faux.roles };
	let remembered: { at: number; problems: string[] } | undefined;
	const roleListeners = new Set<(changes: readonly RoleChange[]) => Promise<void>>();

	/**
	 * Tells the listeners which roles now use another model than in `before`, then ends the limit holds of the
	 * models a role left. Only between real models: scripted agents and "nothing configured" are not a switch.
	 */
	async function announce(before: Record<AgentRole, RoleConfig>, beforeFrom: ModelsStatus["rolesFrom"]): Promise<void> {
		const real = (from: ModelsStatus["rolesFrom"]): boolean => from === "config" || from === "subscription-default";
		if (!real(rolesFrom) || !real(beforeFrom)) return;
		const changes: RoleChange[] = AGENT_ROLES.filter((role) => modelKey(before[role]) !== modelKey(roles[role]) || before[role].thinkingLevel !== roles[role].thinkingLevel).map((role) => ({ role, from: before[role], to: roles[role] }));
		if (changes.length === 0) return;
		const moved = changes.filter((change) => modelKey(change.from) !== modelKey(change.to));
		// Reversed so that the first role (generator first) that left a model names where its requests go.
		for (const change of [...moved].reverse()) movedTo.set(modelKey(change.from), change.to);
		for (const listener of roleListeners) {
			await listener(changes).catch((error: Error) => log(`models: moving the runs to the new roles failed: ${error.message}`));
		}
		// Every model a role left, even one another role still uses: a held request of that other role is prepared
		// again on the same model and held again, which costs one of its retries; the request cannot say its role.
		const left = [...new Set(moved.map((change) => modelKey(change.from)))];
		const released = limitWaits.release(left);
		if (released > 0) log(`models: ${released} request(s) waiting for a provider limit are sent again with the new models`);
	}

	function point(next: Record<AgentRole, RoleConfig>, from: ModelsStatus["rolesFrom"]): void {
		for (const role of AGENT_ROLES) roles[role] = next[role];
		rolesFrom = from;
		remembered = undefined;
	}

	/** The default when the owner has signed in and chosen nothing: the provider's most capable model, every role. */
	async function subscriptionDefault(): Promise<Record<AgentRole, RoleConfig> | undefined> {
		for (const provider of real.values()) {
			if (provider.auth.oauth === undefined) continue;
			if ((await credentials.read(provider.id))?.type !== "oauth") continue;
			const best = mostCapable(await collection.getAvailable(provider.id));
			if (best === undefined) continue;
			const entry: RoleConfig = { model: { provider: provider.id, modelId: best.id }, ...(best.reasoning ? { thinkingLevel: DEFAULT_THINKING_LEVEL } : {}) };
			return Object.fromEntries(AGENT_ROLES.map((role) => [role, entry])) as Record<AgentRole, RoleConfig>;
		}
		return undefined;
	}

	let readFailure: string | undefined;

	async function refresh(): Promise<void> {
		const before = { ...roles };
		const beforeFrom = rolesFrom;
		await pointRoles();
		await announce(before, beforeFrom);
	}

	async function pointRoles(): Promise<void> {
		if (faux.brains.size > 0) return point(faux.roles, "scripted");
		if (configured !== undefined) {
			const chosen = configured;
			return point(Object.fromEntries(AGENT_ROLES.map((role) => [role, toRoleConfig(chosen[role])])) as Record<AgentRole, RoleConfig>, "config");
		}
		let failure: string | undefined;
		const fromSubscription = await subscriptionDefault().catch((error: Error) => {
			failure = error.message;
			return undefined;
		});
		// Asked on every status request (see followStore): one line per distinct failure, not one per request.
		if (failure !== undefined && failure !== readFailure) log(`models: the stored sign-in could not be read: ${failure}`);
		readFailure = failure;
		if (fromSubscription !== undefined) return point(fromSubscription, "subscription-default");
		point(faux.roles, "none");
	}

	/**
	 * While the roles are not pinned (nothing scripted, nothing chosen), they follow the credential store as it
	 * is now: a sign-in written or removed by another process (a second server, a future CLI login) applies
	 * without a restart.
	 */
	async function followStore(): Promise<void> {
		if (faux.brains.size > 0 || configured !== undefined) return;
		const kept = remembered;
		const before = JSON.stringify([rolesFrom, roles]);
		await refresh();
		if (JSON.stringify([rolesFrom, roles]) === before) remembered = kept;
		else log(`models: the stored sign-ins changed outside this server; roles now come from "${rolesFrom}"`);
	}

	/** Why the provider's credentials do not resolve; undefined when they do. Refreshes an expired sign-in. */
	async function authProblem(providerId: string): Promise<string | undefined> {
		try {
			if ((await collection.getAuth(providerId)) !== undefined) return undefined;
		} catch (error) {
			if (error instanceof ModelsError && error.code === "oauth") {
				if (refreshUnreachable(error)) {
					return `the subscription sign-in for "${providerId}" could not be renewed because the provider could not be reached (network or provider outage); the stored sign-in is kept and is tried again when it is next needed, so check the connection before signing in again`;
				}
				return `the subscription sign-in for "${providerId}" no longer works (the token could not be refreshed): sign in again on the Models page`;
			}
			// The cause can quote a provider response; the code says enough to act on.
			return `the credentials for "${providerId}" could not be resolved (${error instanceof ModelsError ? error.code : "unexpected error"}): sign in again on the Models page, or check the API key`;
		}
		const signIn = real.get(providerId)?.auth.oauth === undefined ? "" : "sign in on the Models page, or ";
		return `no credentials for provider "${providerId}": ${signIn}set its API key in the environment (pi-ai README, "Environment Variables")`;
	}

	async function findProblems(): Promise<string[]> {
		if (rolesFrom === "scripted") return [];
		if (rolesFrom === "none") return [NO_MODEL_MESSAGE];
		const problems: string[] = [];
		const auth = new Map<string, string | undefined>();
		for (const role of AGENT_ROLES) {
			const { provider, modelId } = roles[role].model;
			if (unknownProviders.has(provider) || !real.has(provider)) {
				problems.push(`models.${role}: unknown provider "${provider}" (known: ${knownProviderIds.join(", ")})`);
				continue;
			}
			if (collection.getModel(provider, modelId) === undefined) {
				problems.push(`models.${role}: provider "${provider}" has no model "${modelId}"`);
				continue;
			}
			if (!auth.has(provider)) auth.set(provider, await authProblem(provider));
			const problem = auth.get(provider);
			if (problem !== undefined) problems.push(`models.${role}: ${problem}`);
		}
		return problems;
	}

	async function problems(): Promise<string[]> {
		if (remembered !== undefined && Date.now() - remembered.at < PROBLEMS_TTL_MS) return remembered.problems;
		await followStore();
		const found = await findProblems();
		remembered = { at: Date.now(), problems: found };
		return found;
	}

	async function providerStatus(provider: Provider): Promise<ModelProviderStatus> {
		const used = rolesFrom !== "scripted" && rolesFrom !== "none" && AGENT_ROLES.some((role) => roles[role].model.provider === provider.id);
		let configuredVia: ModelConfiguredVia | null = null;
		const providerProblems: string[] = [];
		try {
			const check = await collection.checkAuth(provider.id);
			configuredVia = check === undefined ? null : check.type === "oauth" ? "subscription" : "api-key";
		} catch {
			providerProblems.push(`The stored credentials for "${provider.id}" cannot be read.`);
		}
		// Resolving refreshes an expired sign-in, which is how a revoked one is noticed.
		if (configuredVia !== null || used) {
			const problem = await authProblem(provider.id);
			if (problem !== undefined) providerProblems.push(problem.charAt(0).toUpperCase() + problem.slice(1));
		}
		return { id: provider.id, name: provider.name, configuredVia, canSignIn: provider.auth.oauth !== undefined, problems: providerProblems };
	}

	async function status(): Promise<ModelsStatus> {
		await followStore();
		const providers = await Promise.all([...real.values()].map(providerStatus));
		const available: AvailableModel[] = [];
		for (const provider of providers) {
			if (provider.configuredVia === null) continue;
			const models = await collection.getAvailable(provider.id).catch(() => []);
			for (const model of [...models].sort((a, b) => natural.compare(b.id, a.id))) available.push({ provider: provider.id, modelId: model.id, name: model.name });
		}
		const shown: Partial<Record<AgentRole, RoleModel>> = {};
		if (rolesFrom === "config" || rolesFrom === "subscription-default") {
			for (const role of AGENT_ROLES) {
				const { model, thinkingLevel } = roles[role];
				shown[role] = { provider: model.provider, modelId: model.modelId, ...(thinkingLevel === undefined ? {} : { thinkingLevel }) };
			}
		}
		const found = await problems();
		return { providers, roles: shown, rolesFrom, available, runsCanStart: found.length === 0, problems: found, waiting: limitWaits.list() };
	}

	function validRole(role: string, value: unknown): RoleModel {
		const entry = value as Partial<RoleModel> | null;
		if (typeof entry !== "object" || entry === null || typeof entry.provider !== "string" || typeof entry.modelId !== "string") {
			throw new ModelsServiceError("invalid", `roles.${role} needs "provider" and "modelId".`);
		}
		if (!real.has(entry.provider)) throw new ModelsServiceError("invalid", `roles.${role}: provider "${entry.provider}" is not set up on this server (set up: ${[...real.keys()].join(", ")}).`);
		if (collection.getModel(entry.provider, entry.modelId) === undefined) throw new ModelsServiceError("invalid", `roles.${role}: provider "${entry.provider}" has no model "${entry.modelId}".`);
		if (entry.thinkingLevel !== undefined && !THINKING_LEVELS.includes(entry.thinkingLevel)) throw new ModelsServiceError("invalid", `roles.${role}.thinkingLevel must be one of ${THINKING_LEVELS.join(", ")}.`);
		return { provider: entry.provider, modelId: entry.modelId, ...(entry.thinkingLevel === undefined ? {} : { thinkingLevel: entry.thinkingLevel }) };
	}

	async function setRoles(changes: Partial<Record<AgentRole, RoleModel>>): Promise<ModelsStatus> {
		if (rolesFrom === "scripted") throw new ModelsServiceError("conflict", "This server runs scripted agents (the demo); its roles cannot be changed.");
		for (const role of Object.keys(changes)) {
			if (!(AGENT_ROLES as readonly string[]).includes(role)) throw new ModelsServiceError("invalid", `Unknown role "${role}" (roles: ${AGENT_ROLES.join(", ")}).`);
		}
		const next = {} as ConfiguredRoles;
		for (const role of AGENT_ROLES) {
			const change = changes[role];
			if (change !== undefined) {
				const chosen = validRole(role, change);
				// What the UI does not edit (maxTurns) is kept from the config.
				const maxTurns = configured?.[role].maxTurns;
				next[role] = { ...chosen, ...(maxTurns === undefined ? {} : { maxTurns }) };
			} else if (configured !== undefined) next[role] = configured[role];
			else if (rolesFrom === "subscription-default") {
				const { model, thinkingLevel } = roles[role];
				next[role] = { provider: model.provider, modelId: model.modelId, ...(thinkingLevel === undefined ? {} : { thinkingLevel }) };
			} else throw new ModelsServiceError("invalid", `No model is set for role "${role}" yet: send every role (${AGENT_ROLES.join(", ")}).`);
		}
		await options.persistRoles?.(next);
		configured = next;
		await refresh();
		log(`models: roles set: ${AGENT_ROLES.map((role) => `${role}=${next[role].provider}/${next[role].modelId}`).join(", ")}`);
		return status();
	}

	await refresh();

	return {
		models: limitWaits.models,
		roles,
		get mode() {
			return rolesFrom === "config" || rolesFrom === "subscription-default" ? ("configured" as const) : ("faux" as const);
		},
		setBrain: (role, brain) => {
			faux.brains.set(role, brain);
			point(faux.roles, "scripted");
		},
		problems,
		onRolesChanged: (listener) => {
			roleListeners.add(listener);
			return () => roleListeners.delete(listener);
		},
		service: {
			status,
			startLogin: (provider) => logins.start(provider),
			completeLogin: async (loginId, code) => {
				await logins.complete(loginId, code);
				await refresh();
				return status();
			},
			cancelLogin: async (loginId) => logins.cancel(loginId),
			logout: async (provider) => {
				if (!real.has(provider)) throw new ModelsServiceError("invalid", `Unknown provider "${provider}".`);
				await collection.logout(provider);
				await refresh();
				log(`models: signed out of "${provider}"`);
				return status();
			},
			setRoles,
		},
		close: () => logins.close(),
	};
}
