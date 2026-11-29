import type { AgentRole } from "./review.js";

/** How a provider's requests are authorised: a subscription sign-in stored by Eisler, or an API key from the environment. */
export type ModelConfiguredVia = "subscription" | "api-key";
export type ModelThinkingLevel = "off" | "low" | "medium" | "high";

export interface ModelProviderStatus {
	readonly id: string;
	/** The provider's display name from the model catalog. */
	readonly name: string;
	readonly configuredVia: ModelConfiguredVia | null;
	/** True when this provider offers a subscription sign-in Eisler can drive (`POST /api/models/login`). */
	readonly canSignIn: boolean;
	/** What is wrong with this provider's credentials, each line saying what to do. Empty when usable or unused. */
	readonly problems: readonly string[];
}

export interface RoleModel {
	readonly provider: string;
	readonly modelId: string;
	readonly thinkingLevel?: ModelThinkingLevel;
}

export interface AvailableModel {
	readonly provider: string;
	readonly modelId: string;
	/** The catalog's display name. */
	readonly name: string;
}

/** A model request that is being held back because the provider's rate or usage limit was reached. */
export interface ModelLimitWait {
	readonly provider: string;
	readonly modelId: string;
	/** ISO 8601: when the limit was first hit by this request. */
	readonly since: string;
	/** ISO 8601: when the request is tried again. */
	readonly nextAttemptAt: string;
	/** ISO 8601: when the provider said the limit resets; absent when it did not say. */
	readonly resetAt?: string;
	/** The provider's own message. */
	readonly message: string;
}

export interface ModelsStatus {
	readonly providers: readonly ModelProviderStatus[];
	/** The model each role uses for new work. Empty while nothing is configured. */
	readonly roles: Partial<Record<AgentRole, RoleModel>>;
	/**
	 * Where `roles` comes from: the config file, the default for a signed-in subscription, scripted agents
	 * (the demo), or nothing.
	 */
	readonly rolesFrom: "config" | "subscription-default" | "scripted" | "none";
	/** Models of the providers that are configured, for the per-role pickers. */
	readonly available: readonly AvailableModel[];
	readonly runsCanStart: boolean;
	/** Why no design run can start, one line each; empty when `runsCanStart`. */
	readonly problems: readonly string[];
	/** Requests currently waiting for a provider limit to reset. */
	readonly waiting: readonly ModelLimitWait[];
	/**
	 * How many design agents (per-feature concept stages) may work at once; absent where the server does not
	 * offer the setting. Changed with {@link ModelsService.setMaxParallelAgents}.
	 */
	readonly maxParallelAgents?: number;
}

/** The largest `maxParallelAgents` the config file, the API and the UI accept. */
export const MAX_PARALLEL_AGENTS = 64;

export interface StartModelLoginRequest {
	readonly provider: string;
}
export interface ModelLogin {
	readonly loginId: string;
	readonly provider: string;
	/** The provider's sign-in page. The owner opens it, signs in, and pastes the code it shows. */
	readonly authUrl: string;
	readonly instructions?: string;
	/** ISO 8601: the session is cancelled then. */
	readonly expiresAt: string;
}
export interface CompleteModelLoginRequest {
	/** The code (or redirect URL) the provider showed. A secret: never logged, never stored, never echoed. */
	readonly code: string;
}
export interface ModelLogoutRequest {
	readonly provider: string;
}
export interface SetModelRolesRequest {
	/** Every role, or only the ones to change when roles are already set. */
	readonly roles: Partial<Record<AgentRole, RoleModel>>;
}
export interface SetMaxParallelAgentsRequest {
	/** Integer >= 1. Applies the next time a concept slot frees up; running stages are not stopped. */
	readonly maxParallelAgents: number;
}

/** Why a {@link ModelsService} call was refused; the server maps it to 404 / 400 / 409. */
export type ModelsRefusal = "not-found" | "invalid" | "conflict";

/** A refused {@link ModelsService} call. The message says what to do and holds no secret. */
export class ModelsServiceError extends Error {
	readonly refusal: ModelsRefusal;
	constructor(refusal: ModelsRefusal, message: string) {
		super(message);
		this.name = "ModelsServiceError";
		this.refusal = refusal;
	}
}

/**
 * Model configuration the owner changes from the web UI: subscription sign-in and the model per role. Changes
 * apply to new work without a restart. Refusals are {@link ModelsServiceError}.
 */
export interface ModelsService {
	status(): Promise<ModelsStatus>;
	/** One active session per provider: starting again replaces the earlier one. */
	startLogin(provider: string): Promise<ModelLogin>;
	completeLogin(loginId: string, code: string): Promise<ModelsStatus>;
	cancelLogin(loginId: string): Promise<void>;
	logout(provider: string): Promise<ModelsStatus>;
	setRoles(roles: Partial<Record<AgentRole, RoleModel>>): Promise<ModelsStatus>;
	/** Absent where the setting is not offered (the server answers 404). */
	setMaxParallelAgents?(value: number): Promise<ModelsStatus>;
}
