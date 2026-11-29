import { createAssistantMessageEventStream, fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream, Context, Model, Models, ProviderResponse } from "@earendil-works/pi-ai";
import type { ModelLimitWait } from "@eisler/contracts";

/**
 * Wording of a rate or usage limit: the request is fine and will be accepted later. Used only when the HTTP
 * status is not known; "limit exceeded" alone is not enough (size and tool-count limits read like that too).
 */
const LIMIT_PATTERN = /rate.?limit|usage.?limit|too many requests|(?<![a-z0-9])429(?![a-z0-9])/i;
const LIMIT_STATUS = 429;
/** Account states that waiting does not cure (pi-ai's retry classification treats them the same way). */
const NOT_A_WAIT_PATTERN = /billing|insufficient_quota|credit balance|out of budget/i;

/** Waits when the provider names no reset time: 30 s, 1, 2, 5 minutes, then every 10 minutes. */
const DEFAULT_DELAYS_MS: readonly number[] = [30_000, 60_000, 120_000, 300_000, 600_000];
/** A stated reset is trusted up to this far ahead; beyond it the request is tried again anyway. */
const MAX_WAIT_MS = 6 * 60 * 60 * 1000;
const RESET_MARGIN_MS = 5_000;
/**
 * A hold ends, and the limit error is delivered, when it has lasted this long and the provider still refuses
 * without naming a reset that lies ahead. A subscription window is shorter than this.
 */
const GIVE_UP_AFTER_MS = 6 * 60 * 60 * 1000;
/** After a hold was given up, limit errors of the same model pass straight through for this long. */
const GIVE_UP_PASS_MS = 5 * 60 * 1000;

/**
 * True when the request was refused for a rate or usage limit. `refused` is the provider's error response when
 * the adapter reported one: its status decides; without it the wording of the message does.
 */
export function isLimitError(message: AssistantMessage, refused?: Pick<ProviderResponse, "status">): boolean {
	if (message.stopReason !== "error" || message.errorMessage === undefined) return false;
	if (NOT_A_WAIT_PATTERN.test(message.errorMessage)) return false;
	return refused === undefined ? LIMIT_PATTERN.test(message.errorMessage) : refused.status === LIMIT_STATUS;
}

/** Epoch milliseconds of a header that holds Unix seconds, Unix milliseconds or a date. */
function headerTime(value: string): number | undefined {
	const text = value.trim();
	if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text) < 1e11 ? Number(text) * 1000 : Number(text);
	const parsed = Date.parse(text);
	return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * When the limit resets, from the headers of the refused response. This is where Anthropic says it: the text of
 * its 429 carries no time. `retry-after-ms` and `retry-after` (seconds or an HTTP date) say when the provider
 * will take the request; failing those, `anthropic-ratelimit-unified-reset` is the end of the subscription
 * window (Unix seconds). The per-resource `anthropic-ratelimit-*-reset` headers are on every response and do not
 * say which limit refused the request, so they are not read.
 */
export function limitResetFromHeaders(headers: Readonly<Record<string, string>>, now: number): number | undefined {
	const header = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
	const afterMs = Number.parseFloat(header.get("retry-after-ms") ?? "");
	if (Number.isFinite(afterMs) && afterMs > 0) return now + afterMs;
	const after = header.get("retry-after");
	if (after !== undefined) {
		const seconds = Number(after.trim());
		const at = after.trim() !== "" && Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(after);
		if (Number.isFinite(at) && at > now) return at;
	}
	const reset = header.get("anthropic-ratelimit-unified-reset");
	const at = reset === undefined ? undefined : headerTime(reset);
	return at !== undefined && at > now ? at : undefined;
}

/**
 * When the limit resets, if the provider's message says: a `retry-after` in seconds, pi-ai's "Server requested
 * <n>s retry delay", an ISO time after "reset", or a Unix time after "reset" or after a `|` (the form of Claude's
 * "usage limit reached|<seconds>"). The fallback for providers whose adapter reports no headers; Anthropic's
 * reset time is read by {@link limitResetFromHeaders}.
 * Best effort: these forms were not observed from a live subscription on this host.
 */
export function limitResetAt(errorMessage: string, now: number): number | undefined {
	const requested = /Server requested (\d+)s retry delay/i.exec(errorMessage);
	if (requested?.[1] !== undefined) return now + Number(requested[1]) * 1000;
	const retryAfter = /retry[-_ ]?after["'\s:=]*(\d+(?:\.\d+)?)\s*(ms\b)?/i.exec(errorMessage);
	if (retryAfter?.[1] !== undefined) return now + Number(retryAfter[1]) * (retryAfter[2] === undefined ? 1000 : 1);
	const iso = /reset[^0-9]{0,40}(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))/i.exec(errorMessage);
	if (iso?.[1] !== undefined && !Number.isNaN(Date.parse(iso[1]))) return Date.parse(iso[1]);
	const epoch = /(?:reset[^0-9]{0,40}|\|)(\d{10}|\d{13})(?!\d)/i.exec(errorMessage);
	if (epoch?.[1] !== undefined) return epoch[1].length === 10 ? Number(epoch[1]) * 1000 : Number(epoch[1]);
	return undefined;
}

export interface LimitWaitOptions {
	/** Waits used when no reset time is known; the last one repeats. */
	delaysMs?: readonly number[];
	/**
	 * How long a request is held before the limit error is delivered after all (default 6 hours). A provider
	 * that names a reset still ahead is waited for beyond this.
	 */
	giveUpAfterMs?: number;
	now?: () => number;
	log?: (line: string) => void;
	/**
	 * The model to send a request to instead of the one it names, or `undefined` to send it as named. Used for
	 * requests whose model pi durable fixed before a role switch and does not look up again (a compaction keeps
	 * its model in its checkpoint across retries).
	 */
	retarget?: (model: Model<Api>) => Model<Api> | undefined;
}

export interface LimitWaits {
	/** The model collection to hand to the harness: the same collection, with limit errors waited out. */
	readonly models: Models;
	/** Requests waiting right now. */
	list(): ModelLimitWait[];
	/**
	 * Ends the holds of requests to these models (`provider/modelId`) now, because their role moved to another
	 * model. Each gets a retryable rate-limit error, so pi durable prepares the request again, with the model its
	 * conversation is configured with by then. Returns how many holds ended.
	 */
	release(models: readonly string[]): number;
}

/** Resolves `true` when the time passed, `false` when `signal` aborted first. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
	return new Promise((done) => {
		if (signal?.aborted === true) return done(false);
		const onAbort = (): void => {
			clearTimeout(timer);
			done(false);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			done(true);
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/**
 * Wraps a model collection so that a request refused for a rate or usage limit is not an error to its caller:
 * it is held, tried again when the limit should have reset, and answered when the provider accepts it.
 *
 * Why here and not in pi durable's retry policy: that policy is one budget for every transient error (3 tries
 * over about 15 s by default) and cannot tell "the subscription window is used up for three hours" from a
 * dropped connection. Here only limit errors that arrive before any content are waited out; everything else
 * passes through untouched and stays under pi durable's policy.
 *
 * The wait lives in this process. Stopping the run aborts it (the caller's signal) and the limit error is then
 * delivered. A restart during the wait sends the request again, which is what pi durable does for any request a
 * close interrupted.
 *
 * A hold is not endless: see `giveUpAfterMs`. The error then reaches pi durable, whose few retries of it pass
 * straight through, and the stage escalates to the owner like any other model failure.
 */
export function createLimitWaits(inner: Models, options: LimitWaitOptions = {}): LimitWaits {
	const delays = options.delaysMs ?? DEFAULT_DELAYS_MS;
	const now = options.now ?? (() => Date.now());
	const log = options.log ?? (() => undefined);
	const giveUpAfterMs = options.giveUpAfterMs ?? GIVE_UP_AFTER_MS;
	const retarget = options.retarget ?? (() => undefined);
	/** `from -> to` pairs already logged, so a retargeted model is named once, not on every request. */
	const retargetLogged = new Set<string>();
	const waiting = new Map<number, ModelLimitWait>();
	/** Held requests by id: their model and how to end the hold early. */
	const holds = new Map<number, { readonly key: string; readonly release: AbortController }>();
	/** `provider/model` → when a hold of it was last given up. */
	const gaveUp = new Map<string, number>();
	let nextId = 1;

	interface Attempt {
		readonly stream: AssistantMessageEventStream;
		/** The provider's error response of this attempt, when the adapter reported one. */
		readonly refused: () => ProviderResponse | undefined;
	}

	function waitFor(attempt: number, errorMessage: string, refused: ProviderResponse | undefined): { delayMs: number; resetAt: number | undefined } {
		const resetAt = (refused === undefined ? undefined : limitResetFromHeaders(refused.headers, now())) ?? limitResetAt(errorMessage, now());
		const fallback = delays[Math.min(attempt, delays.length) - 1] ?? 600_000;
		if (resetAt === undefined || resetAt <= now()) return { delayMs: fallback, resetAt: undefined };
		return { delayMs: Math.min(resetAt - now() + RESET_MARGIN_MS, MAX_WAIT_MS), resetAt };
	}

	/** Reads `stream` up to its first event that is not `start`. A limit error there has produced no content yet. */
	async function head({ stream, refused }: Attempt): Promise<{ events: AssistantMessageEvent[]; rest: AsyncIterator<AssistantMessageEvent>; limit: AssistantMessage | undefined }> {
		const rest = stream[Symbol.asyncIterator]();
		const events: AssistantMessageEvent[] = [];
		for (;;) {
			const next = await rest.next();
			if (next.done === true) return { events, rest, limit: undefined };
			events.push(next.value);
			if (next.value.type === "start") continue;
			return { events, rest, limit: next.value.type === "error" && isLimitError(next.value.error, refused()) ? next.value.error : undefined };
		}
	}

	/** The limit error as it is delivered when a hold is given up: it says that, and for how long, it was held. */
	function givenUp(event: AssistantMessageEvent, heldMs: number): AssistantMessageEvent {
		if (event.type !== "error") return event;
		const held = heldMs >= 3_600_000 ? `${Math.round(heldMs / 360_000) / 10} h` : `${Math.max(1, Math.round(heldMs / 60_000))} min`;
		return { ...event, error: { ...event.error, errorMessage: `The provider still refuses this request after Eisler held it for ${held} (provider limit; retry later or pick another model on the Models page): ${event.error.errorMessage ?? ""}` } };
	}

	/**
	 * The error a released hold delivers. It must stay retryable for pi-ai (`rate limit`, `429`) and must not read
	 * as billing or quota exhaustion, which pi-ai never retries.
	 */
	function switched(event: AssistantMessageEvent, key: string): AssistantMessageEvent {
		if (event.type !== "error") return event;
		return { ...event, error: { ...event.error, errorMessage: `Eisler stopped holding this request for the provider rate limit (429) of ${key}: the role was switched to another model, and the request is sent again with it.` } };
	}

	async function pump(model: Model<Api>, start: () => Attempt, signal: AbortSignal | undefined, out: AssistantMessageEventStream): Promise<void> {
		const id = nextId++;
		const key = `${model.provider}/${model.id}`;
		const sinceMs = now();
		const since = new Date(sinceMs).toISOString();
		/** The reset the provider named on the attempt before this one. */
		let awaitedReset: number | undefined;
		/** Before the answer is forwarded, so whoever awaits it never sees the request still listed as waiting. */
		const clear = (): void => {
			holds.delete(id);
			if (waiting.delete(id)) log(`models: ${model.provider}/${model.id} is no longer waiting for the provider limit`);
		};
		try {
			for (let attempt = 1; ; attempt += 1) {
				const tried = start();
				const { events, rest, limit } = await head(tried);
				const recentlyGivenUp = attempt === 1 && now() - (gaveUp.get(key) ?? Number.NEGATIVE_INFINITY) < GIVE_UP_PASS_MS;
				if (limit === undefined || signal?.aborted === true || recentlyGivenUp) {
					clear();
					for (const event of events) out.push(event);
					for (let next = await rest.next(); next.done !== true; next = await rest.next()) out.push(next.value);
					out.end();
					return;
				}
				const heldMs = now() - sinceMs;
				if (attempt > 1 && heldMs >= giveUpAfterMs && (awaitedReset === undefined || now() >= awaitedReset)) {
					gaveUp.set(key, now());
					clear();
					log(`models: ${key} is still refused for a provider limit after ${Math.round(heldMs / 60_000)} min; the request fails now`);
					for (const event of events) out.push(givenUp(event, heldMs));
					out.end();
					return;
				}
				const message = limit.errorMessage ?? "limit reached";
				const { delayMs, resetAt } = waitFor(attempt, message, tried.refused());
				awaitedReset = resetAt;
				waiting.set(id, {
					provider: model.provider,
					modelId: model.id,
					since,
					nextAttemptAt: new Date(now() + delayMs).toISOString(),
					...(resetAt === undefined ? {} : { resetAt: new Date(resetAt).toISOString() }),
					message: message.split("\n", 1)[0]?.slice(0, 300) ?? "",
				});
				if (attempt === 1) log(`models: ${model.provider}/${model.id} reached a provider limit; holding the request and trying again in ${Math.round(delayMs / 1000)} s`);
				const release = new AbortController();
				holds.set(id, { key, release });
				const slept = await sleep(delayMs, signal === undefined ? release.signal : AbortSignal.any([signal, release.signal]));
				holds.delete(id);
				// `signal` may have aborted during the sleep (TypeScript keeps the narrowing from before it).
				if (!slept && release.signal.aborted && !(signal as AbortSignal | undefined)?.aborted) {
					clear();
					log(`models: a request held for the limit of ${key} is sent again because its role moved to another model`);
					for (const event of events) out.push(switched(event, key));
					out.end();
					return;
				}
				if (!slept) {
					// Stopped while waiting: the caller gets the limit error it would have got without the wait.
					clear();
					for (const event of events) out.push(event);
					out.end();
					return;
				}
			}
		} finally {
			clear();
		}
	}

	/** The model a request goes to: the one it names, unless that one was retired by a role switch. */
	function target(named: Model<Api>): Model<Api> {
		const other = retarget(named);
		if (other === undefined) return named;
		const pair = `${named.provider}/${named.id} -> ${other.provider}/${other.id}`;
		if (!retargetLogged.has(pair)) {
			retargetLogged.add(pair);
			log(`models: a request for ${named.provider}/${named.id}, which no role uses any more, is sent to ${other.provider}/${other.id}`);
		}
		return other;
	}

	const streamSimple: Models["streamSimple"] = (named, context: Context, streamOptions) => {
		const out = createAssistantMessageEventStream();
		const model = target(named);
		const start = (): Attempt => {
			let refused: ProviderResponse | undefined;
			// pi-ai reports every HTTP response here, refusals included; the headers are the only place Anthropic
			// states when a limit resets.
			const onResponse = async (response: ProviderResponse, responding: Model<Api>): Promise<void> => {
				if (response.status >= 400) refused = response;
				await streamOptions?.onResponse?.(response, responding);
			};
			return { stream: inner.streamSimple(model, context, { ...streamOptions, onResponse }), refused: () => refused };
		};
		pump(model, start, streamOptions?.signal, out).catch((error: unknown) => {
			// pi-ai streams do not throw; should one, the caller still gets a final message.
			const failure = fauxAssistantMessage([], { stopReason: "error", errorMessage: error instanceof Error ? error.message : String(error) });
			out.push({ type: "error", reason: "error", error: { ...failure, provider: model.provider, model: model.id } });
			out.end();
		});
		return out;
	};

	const overrides: Partial<Models> = {
		streamSimple,
		completeSimple: (model, context, streamOptions) => streamSimple(model, context, streamOptions).result(),
	};
	const models = new Proxy(inner, {
		get(target, property) {
			if (typeof property === "string" && property in overrides) return overrides[property as keyof Models];
			const value = Reflect.get(target, property, target) as unknown;
			return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
		},
	});
	const release = (keys: readonly string[]): number => {
		let count = 0;
		for (const hold of [...holds.values()]) {
			if (!keys.includes(hold.key)) continue;
			hold.release.abort();
			count += 1;
		}
		return count;
	};
	return { models, list: () => [...waiting.values()], release };
}
