import { randomUUID } from "node:crypto";
import type { AuthPrompt, Models } from "@earendil-works/pi-ai";
import { ModelsServiceError } from "@eisler/contracts";
import type { ModelLogin } from "@eisler/contracts";

/** A sign-in the owner does not finish is cancelled after this long. */
export const LOGIN_TTL_MS = 10 * 60 * 1000;
/** How long a provider may take to produce its sign-in link. */
const AUTH_URL_TIMEOUT_MS = 30_000;
/** Ended sessions remembered so a late request is told why, not "no such sign-in". */
const REMEMBERED_ENDS = 32;

/**
 * Which option to take when a provider's sign-in asks how to proceed. The owner's browser is usually on another
 * device, where a redirect to this host's loopback cannot arrive, so the method that shows a code to paste is
 * taken. A provider not listed here is matched by the wording of its options.
 */
const PREFERRED_METHOD: Readonly<Record<string, string>> = { anthropic: "copy_code" };
const PASTE_METHOD_WORDING = /copy|paste|code|headless|manual/i;

type EndReason = "expired" | "cancelled" | "replaced" | "completed" | "failed";

const END_MESSAGE: Record<EndReason, string> = {
	expired: "This sign-in expired (10 minutes). Start it again and paste the new code.",
	cancelled: "This sign-in was cancelled. Start it again.",
	replaced: "A newer sign-in was started for this provider. Use the newest link and code.",
	completed: "This sign-in is already complete.",
	failed: "This sign-in already failed. Start it again and paste the new code.",
};

interface Session {
	readonly id: string;
	readonly provider: string;
	readonly abort: AbortController;
	readonly expiresAt: number;
	readonly timer: NodeJS.Timeout;
	/** Hands the pasted code to the provider's flow; set when the flow asks for it. */
	submitCode: ((code: string) => void) | undefined;
	/** Settles when the provider's flow ends; resolves to an Error instead of rejecting. */
	outcome: Promise<Error | undefined>;
	completing: boolean;
}

export interface LoginManagerOptions {
	ttlMs?: number;
	now?: () => number;
	log?: (line: string) => void;
}

export interface LoginManager {
	start(provider: string): Promise<ModelLogin>;
	/** Resolves once the credential is stored. */
	complete(loginId: string, code: string): Promise<void>;
	cancel(loginId: string): void;
	/** Cancels every session (shutdown). */
	close(): void;
}

/**
 * What to tell the owner when the provider's flow failed. The provider's own error text can quote request and
 * response bodies, so it is classified here and never passed on or logged.
 */
function failureMessage(error: Error): string {
	const text = error.message;
	if (/state mismatch/i.test(text)) return "The pasted code belongs to a different sign-in. Start the sign-in again, open the new link and paste the code it shows.";
	if (/missing authorization code/i.test(text)) return "No code was found in what was pasted. Start the sign-in again and paste the whole code the provider shows.";
	const status = /status=(\d{3})/.exec(text)?.[1];
	if (status !== undefined && status.startsWith("4")) return `The provider did not accept the code (HTTP ${status}): it is wrong, already used or expired. Start the sign-in again and paste the new code.`;
	if (status !== undefined) return `The provider's sign-in service answered HTTP ${status}. Try again in a moment.`;
	if (/fetch failed|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|timed? ?out|network/i.test(text)) return "The provider's sign-in service could not be reached from this host. Check the network and start the sign-in again.";
	return "The sign-in did not complete. Start it again and paste the new code.";
}

/**
 * Drives a provider's own OAuth flow (`models.login`) for a browser on another device: the provider's flow
 * reports the link to open and asks for the code; this holds that pending question as a session until the owner
 * posts the code. One active session per provider. The code is passed to the provider and nowhere else.
 */
export function createLoginManager(models: Models, options: LoginManagerOptions = {}): LoginManager {
	const ttlMs = options.ttlMs ?? LOGIN_TTL_MS;
	const now = options.now ?? (() => Date.now());
	const log = options.log ?? (() => undefined);
	const sessions = new Map<string, Session>();
	const ended = new Map<string, EndReason>();

	function end(session: Session, reason: EndReason): void {
		if (sessions.get(session.id) !== session) return;
		sessions.delete(session.id);
		clearTimeout(session.timer);
		ended.set(session.id, reason);
		for (const id of ended.keys()) {
			if (ended.size <= REMEMBERED_ENDS) break;
			ended.delete(id);
		}
		if (reason !== "completed") session.abort.abort(new Error(reason));
	}

	function find(loginId: string): Session {
		const session = sessions.get(loginId);
		if (session !== undefined) return session;
		const reason = ended.get(loginId);
		if (reason !== undefined) throw new ModelsServiceError("conflict", END_MESSAGE[reason]);
		throw new ModelsServiceError("not-found", "No such sign-in. Start it again.");
	}

	function chooseMethod(provider: string, prompt: Extract<AuthPrompt, { type: "select" }>): string {
		const preferred = PREFERRED_METHOD[provider];
		const option = prompt.options.find((candidate) => candidate.id === preferred) ?? prompt.options.find((candidate) => PASTE_METHOD_WORDING.test(`${candidate.id} ${candidate.label}`));
		if (option === undefined) throw new Error(`The sign-in of "${provider}" offers no method that works from another device`);
		return option.id;
	}

	async function start(provider: string): Promise<ModelLogin> {
		const definition = models.getProvider(provider);
		if (definition === undefined) throw new ModelsServiceError("invalid", `Unknown provider "${provider}".`);
		if (definition.auth.oauth === undefined) throw new ModelsServiceError("invalid", `"${provider}" has no subscription sign-in; it is configured with an API key in the environment.`);
		for (const other of [...sessions.values()]) if (other.provider === provider) end(other, "replaced");

		const abort = new AbortController();
		const id = randomUUID();
		const expiresAt = now() + ttlMs;
		let link: { url: string; instructions?: string } | undefined;
		let linkReady: () => void = () => undefined;
		const linkShown = new Promise<void>((resolve) => {
			linkReady = resolve;
		});
		const session: Session = {
			id,
			provider,
			abort,
			expiresAt,
			timer: setTimeout(() => end(session, "expired"), ttlMs),
			submitCode: undefined,
			outcome: Promise.resolve(undefined),
			completing: false,
		};
		session.timer.unref();
		let asked = false;
		session.outcome = models
			.login(provider, "oauth", {
				signal: abort.signal,
				prompt: (prompt) => {
					if (prompt.type === "select") return Promise.resolve(chooseMethod(provider, prompt));
					if (asked) return Promise.reject(new Error("The sign-in asked for more than one code"));
					asked = true;
					return new Promise<string>((resolve, reject) => {
						session.submitCode = resolve;
						abort.signal.addEventListener("abort", () => reject(new Error("Login cancelled")), { once: true });
					});
				},
				notify: (event) => {
					if (event.type !== "auth_url") return;
					link = { url: event.url, ...(event.instructions === undefined ? {} : { instructions: event.instructions }) };
					linkReady();
				},
			})
			.then(
				() => undefined,
				(error: unknown) => (error instanceof Error ? error : new Error(String(error))),
			);
		sessions.set(id, session);

		const timeout = setTimeout(() => linkReady(), AUTH_URL_TIMEOUT_MS);
		const early = await Promise.race([linkShown.then(() => undefined), session.outcome.then((error) => error ?? new Error("ended"))]);
		clearTimeout(timeout);
		if (link === undefined) {
			end(session, "failed");
			log(`models: the sign-in of "${provider}" produced no link`);
			throw new ModelsServiceError("conflict", early === undefined ? `The sign-in of "${provider}" did not produce a link in time. Try again.` : failureMessage(early));
		}
		log(`models: sign-in started for "${provider}"`);
		return { loginId: id, provider, authUrl: link.url, ...(link.instructions === undefined ? {} : { instructions: link.instructions }), expiresAt: new Date(expiresAt).toISOString() };
	}

	async function complete(loginId: string, code: string): Promise<void> {
		const session = find(loginId);
		if (session.completing || session.submitCode === undefined) throw new ModelsServiceError("conflict", "This sign-in is already being completed.");
		session.completing = true;
		session.submitCode(code.trim());
		const failure = await session.outcome;
		if (failure === undefined) {
			end(session, "completed");
			log(`models: signed in to "${session.provider}"`);
			return;
		}
		// The provider's flow is over either way (its one-time verifier is spent), so a new sign-in is needed.
		const reason = ended.get(loginId);
		end(session, "failed");
		log(`models: the sign-in of "${session.provider}" did not complete`);
		throw new ModelsServiceError("conflict", reason === "expired" || reason === "cancelled" || reason === "replaced" ? END_MESSAGE[reason] : failureMessage(failure));
	}

	return {
		start,
		complete,
		cancel: (loginId) => end(find(loginId), "cancelled"),
		close: () => {
			for (const session of [...sessions.values()]) end(session, "cancelled");
		},
	};
}
