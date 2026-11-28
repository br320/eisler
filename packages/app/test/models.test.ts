import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { OAuthAuth, Provider } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { AGENT_ROLES } from "@eisler/contracts";
import type { HealthResponse, ModelLogin, ModelsStatus, RunState } from "@eisler/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FileCredentialStore, compose, createLimitWaits, createModelSetup, isLimitError, limitResetAt, limitResetFromHeaders, mostCapable } from "../src/index.js";
import type { Composition } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const TMP = resolve(here, "..", ".tmp", "test-models");

const GOOD_CODE = "good-code-7f3a";
const ACCESS_TOKEN = "access-token-91c2";
const PROVIDER_ERROR_DETAIL = "response-body-detail-55e0";

/**
 * A provider with the same sign-in protocol as the real subscription providers: it asks which method to use,
 * reports a link, asks for the code, and exchanges it for a credential (or fails the way a token endpoint does).
 */
function fakeSubscriptionProvider(refresh: OAuthAuth["refresh"] = async (credential) => credential): Provider {
	const handle = fauxProvider({
		provider: "fake-sub",
		models: [
			{ id: "fake-small-9", name: "Fake Small 9", cost: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 } },
			{ id: "fake-big-2", name: "Fake Big 2", cost: { input: 10, output: 50, cacheRead: 0, cacheWrite: 0 } },
			{ id: "fake-big-3", name: "Fake Big 3", cost: { input: 8, output: 40, cacheRead: 0, cacheWrite: 0 } },
		],
	});
	const oauth: OAuthAuth = {
		name: "Fake subscription",
		isSubscription: true,
		login: async (interaction) => {
			const method = await interaction.prompt({ type: "select", message: "Method:", options: [{ id: "browser", label: "Browser login" }, { id: "paste", label: "Copy code login (headless)" }] });
			if (method !== "paste") throw new Error(`the stand-in expected the paste method, got ${method}`);
			interaction.notify({ type: "auth_url", url: "https://signin.example.test/authorize?state=abc", instructions: "Sign in, then paste the code." });
			const code = await interaction.prompt({ type: "manual_code", message: "Code:", signal: interaction.signal });
			if (code !== GOOD_CODE) throw new Error(`Token exchange request failed. status=400; body=${PROVIDER_ERROR_DETAIL} ${code}`);
			return { type: "oauth", access: ACCESS_TOKEN, refresh: "refresh-token-0d4b", expires: Date.now() + 3_600_000 };
		},
		refresh,
		toAuth: async (credential) => ({ apiKey: credential.access }),
	};
	return { ...handle.provider, auth: { oauth } };
}

describe("the credential file", () => {
	const directory = join(TMP, "store", "config");
	const file = join(directory, "credentials.json");

	beforeAll(async () => {
		await rm(join(TMP, "store"), { recursive: true, force: true });
	});

	it("is mode 600 in a mode-700 directory and lists providers without their secrets", async () => {
		const store = new FileCredentialStore(file);
		expect(await store.read("anthropic")).toBeUndefined();
		expect(await store.list()).toEqual([]);
		await store.modify("anthropic", async () => ({ type: "oauth", access: "a", refresh: "r", expires: 1 }));
		expect((await stat(file)).mode & 0o777).toBe(0o600);
		expect((await stat(directory)).mode & 0o777).toBe(0o700);
		expect(await store.list()).toEqual([{ providerId: "anthropic", type: "oauth" }]);
		// `fn` returning undefined leaves the entry as it is.
		expect(await store.modify("anthropic", async () => undefined)).toMatchObject({ access: "a" });
		await store.delete("anthropic");
		expect(await store.read("anthropic")).toBeUndefined();
	});

	it("loses no update when two holders of the file write at once, and never shows a reader half a file", async () => {
		// Two instances share only the lock file, as two processes do.
		const stores = [new FileCredentialStore(file), new FileCredentialStore(file)];
		let reading = true;
		const reader = (async () => {
			let reads = 0;
			while (reading) {
				await stores[0]?.list();
				reads += 1;
				await new Promise((wake) => setImmediate(wake));
			}
			return reads;
		})();
		const increment = (store: FileCredentialStore) =>
			store.modify("counter", async (current) => ({ type: "api_key", key: String(Number(current?.type === "api_key" ? current.key : 0) + 1) }));
		await Promise.all(Array.from({ length: 40 }, (_, index) => increment(stores[index % 2] as FileCredentialStore)));
		reading = false;
		expect(await reader).toBeGreaterThan(0);
		expect(await stores[1]?.read("counter")).toEqual({ type: "api_key", key: "40" });
		// No temporary file and no lock is left behind.
		expect(await readdir(directory)).toEqual(["credentials.json"]);
	});

	it("takes over a lock whose owner is gone, and says which file when the content is not JSON", async () => {
		await writeFile(`${file}.lock`, "999999999 dead");
		const store = new FileCredentialStore(file);
		await store.modify("anthropic", async () => ({ type: "api_key", key: "k" }));
		expect(await store.read("anthropic")).toEqual({ type: "api_key", key: "k" });
		await writeFile(file, "{ not json: secret-looking-text");
		await expect(store.read("anthropic")).rejects.toThrow(/credentials\.json is not valid JSON/);
		await expect(store.read("anthropic")).rejects.not.toThrow(/secret-looking-text/);
	});
});

describe("signing in from the web API (a stand-in provider with the real sign-in protocol)", () => {
	let composition: Composition;
	let base: string;
	const workspace = join(TMP, "workspace");
	const configFile = join(workspace, "eisler.config.json");
	const credentialFile = join(TMP, "signin", "credentials.json");
	const log: string[] = [];

	const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> => {
		const response = await fetch(`${base}${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
		return { status: response.status, text: await response.text() };
	};
	const status = async (): Promise<ModelsStatus> => JSON.parse((await call("GET", "/api/models")).text) as ModelsStatus;
	const startLogin = async (): Promise<ModelLogin> => {
		const started = await call("POST", "/api/models/login", { provider: "fake-sub" });
		expect(started.status).toBe(201);
		return JSON.parse(started.text) as ModelLogin;
	};

	beforeAll(async () => {
		await rm(workspace, { recursive: true, force: true });
		await rm(dirname(credentialFile), { recursive: true, force: true });
		await mkdir(workspace, { recursive: true });
		await writeFile(configFile, JSON.stringify({ models: "faux", fab: "advancedpcb-standard" }));
		delete process.env.EISLER_TOKEN;
		composition = await compose(
			{ workspace, models: "faux", server: { bind: ["127.0.0.1"], port: 0 } },
			{ log: (line) => void log.push(line), credentials: new FileCredentialStore(credentialFile), configFile, modelProviders: [fakeSubscriptionProvider()] },
		);
		base = composition.urls[0] as string;
	});
	afterAll(async () => {
		await composition?.close();
		await rm(TMP, { recursive: true, force: true });
	});

	it("starts unconfigured, rejects a wrong code without repeating it, and a cancelled sign-in stays cancelled", async () => {
		const before = await status();
		expect(before).toMatchObject({ runsCanStart: false, rolesFrom: "none", roles: {}, available: [] });
		expect(before.providers.find((provider) => provider.id === "fake-sub")).toMatchObject({ configuredVia: null, canSignIn: true });
		expect(before.providers.find((provider) => provider.id === "anthropic")).toMatchObject({ configuredVia: null, canSignIn: true });

		const login = await startLogin();
		expect(login.authUrl).toBe("https://signin.example.test/authorize?state=abc");
		const wrong = await call("POST", `/api/models/login/${login.loginId}/code`, { code: "wrong-code-zz" });
		expect(wrong.status).toBe(409);
		expect(wrong.text).toMatch(/did not accept the code \(HTTP 400\).*Start the sign-in again/);
		expect(wrong.text).not.toContain("wrong-code-zz");
		expect(wrong.text).not.toContain(PROVIDER_ERROR_DETAIL);
		// The provider's flow is spent: the same session cannot be tried again.
		expect((await call("POST", `/api/models/login/${login.loginId}/code`, { code: GOOD_CODE })).text).toMatch(/already failed/);

		const cancelled = await startLogin();
		expect((await call("DELETE", `/api/models/login/${cancelled.loginId}`)).status).toBe(200);
		const late = await call("POST", `/api/models/login/${cancelled.loginId}/code`, { code: GOOD_CODE });
		expect(late.status).toBe(409);
		expect(late.text).toMatch(/was cancelled/);
		expect((await call("POST", "/api/models/login/no-such-id/code", { code: GOOD_CODE })).status).toBe(404);
		expect((await call("POST", "/api/models/login", { provider: "nobody" })).status).toBe(400);
		expect((await status()).runsCanStart).toBe(false);
	});

	it("signs in, defaults every role to the provider's most capable model, and applies role changes and sign-out without a restart", async () => {
		// One session per provider: a second start replaces the first.
		const replaced = await startLogin();
		const login = await startLogin();
		expect((await call("POST", `/api/models/login/${replaced.loginId}/code`, { code: GOOD_CODE })).text).toMatch(/newer sign-in/);

		const done = await call("POST", `/api/models/login/${login.loginId}/code`, { code: GOOD_CODE });
		expect(done.status).toBe(200);
		expect(done.text).not.toContain(ACCESS_TOKEN);
		const signedIn = JSON.parse(done.text) as ModelsStatus;
		expect(signedIn).toMatchObject({ runsCanStart: true, rolesFrom: "subscription-default", problems: [] });
		expect(signedIn.providers.find((provider) => provider.id === "fake-sub")?.configuredVia).toBe("subscription");
		// Top price picks the line ("Fake Big"), the highest version within it is the model.
		for (const role of AGENT_ROLES) expect(signedIn.roles[role]).toMatchObject({ provider: "fake-sub", modelId: "fake-big-3" });
		expect(signedIn.available.map((model) => model.name)).toEqual(["Fake Small 9", "Fake Big 3", "Fake Big 2"]);
		expect((await stat(credentialFile)).mode & 0o777).toBe(0o600);
		expect(JSON.parse(await readFile(credentialFile, "utf8"))).toMatchObject({ "fake-sub": { type: "oauth", access: ACCESS_TOKEN } });

		// The harness holds this very object: what it configures the next conversation with has changed.
		expect(composition.modelSetup.roles.generator.model).toEqual({ provider: "fake-sub", modelId: "fake-big-3" });
		const health = JSON.parse((await call("GET", "/api/health")).text) as HealthResponse;
		expect(health).toMatchObject({ models: "configured", modelsVia: ["subscription"] });
		expect(health.modelProblems).toBeUndefined();
		// A run may be created and started now (it is stopped at once; the stand-in has no scripted answers).
		const created = await call("POST", "/api/projects", { name: "Signed in", brief: "anything", start: false });
		expect(created.status).toBe(201);

		const changed = await call("PUT", "/api/models/roles", { roles: { "blind-critic": { provider: "fake-sub", modelId: "fake-small-9", thinkingLevel: "low" } } });
		expect(changed.status).toBe(200);
		expect((JSON.parse(changed.text) as ModelsStatus).rolesFrom).toBe("config");
		expect(composition.modelSetup.roles["blind-critic"]).toEqual({ model: { provider: "fake-sub", modelId: "fake-small-9" }, thinkingLevel: "low" });
		const saved = JSON.parse(await readFile(configFile, "utf8")) as { fab: string; models: Record<string, { modelId: string }> };
		expect(saved.fab).toBe("advancedpcb-standard");
		expect(saved.models["blind-critic"]?.modelId).toBe("fake-small-9");
		expect(saved.models.generator?.modelId).toBe("fake-big-3");
		expect((await call("PUT", "/api/models/roles", { roles: { generator: { provider: "fake-sub", modelId: "no-such" } } })).status).toBe(400);

		const out = await call("POST", "/api/models/logout", { provider: "fake-sub" });
		const signedOut = JSON.parse(out.text) as ModelsStatus;
		expect(signedOut.runsCanStart).toBe(false);
		expect(signedOut.problems[0]).toMatch(/no credentials for provider "fake-sub": sign in on the Models page/);
		expect(JSON.parse(await readFile(credentialFile, "utf8"))).toEqual({});
		expect((await call("POST", "/api/projects/signed-in/run", {})).status).toBe(409);

		// Nothing secret reached the log.
		const logged = log.join("\n");
		for (const secret of [GOOD_CODE, ACCESS_TOKEN, "wrong-code-zz", PROVIDER_ERROR_DETAIL]) expect(logged).not.toContain(secret);
		expect(logged).toContain('signed in to "fake-sub"');
	});

	it("follows a sign-in another process stored, and does not call an unreachable provider a dead sign-in", async () => {
		const file = join(TMP, "followed", "credentials.json");
		let failure: Error = new TypeError("fetch failed");
		const provider = fakeSubscriptionProvider(async () => {
			throw new Error(`Token refresh request failed. details=${failure.name}: ${failure.message}`);
		});
		const setup = await createModelSetup("faux", { credentials: new FileCredentialStore(file), providers: [provider] });
		expect(await setup.service.status()).toMatchObject({ rolesFrom: "none", runsCanStart: false });

		// Another process signs in (an expired token, so using it needs a refresh).
		await new FileCredentialStore(file).modify("fake-sub", async () => ({ type: "oauth", access: ACCESS_TOKEN, refresh: "refresh-token-0d4b", expires: Date.now() - 1000 }));
		const followed = await setup.service.status();
		expect(followed.rolesFrom).toBe("subscription-default");
		expect(setup.roles.generator.model).toEqual({ provider: "fake-sub", modelId: "fake-big-3" });
		expect(followed.problems[0]).toMatch(/could not be reached/);
		expect(followed.problems[0]).not.toMatch(/no longer works/);
		expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ "fake-sub": { access: ACCESS_TOKEN } });

		// The token endpoint answering "no" is a dead sign-in.
		failure = new Error("HTTP request failed. status=400; body=invalid_grant");
		await new Promise((wake) => setTimeout(wake, 5));
		await setup.service.logout("fake-sub");
		await new FileCredentialStore(file).modify("fake-sub", async () => ({ type: "oauth", access: ACCESS_TOKEN, refresh: "refresh-token-0d4b", expires: Date.now() - 1000 }));
		expect((await setup.service.status()).problems[0]).toMatch(/no longer works .*sign in again/);
		setup.close();
	});

	it("expires a sign-in that is not finished in time", async () => {
		const setup = await createModelSetup("faux", { providers: [fakeSubscriptionProvider()], loginTtlMs: 40 });
		const login = await setup.service.startLogin("fake-sub");
		await new Promise((wake) => setTimeout(wake, 120));
		await expect(setup.service.completeLogin(login.loginId, GOOD_CODE)).rejects.toThrow(/expired \(10 minutes\)/);
		expect((await setup.service.status()).runsCanStart).toBe(false);
		setup.close();
	});
});

describe("provider limits and the default model", () => {
	it("holds a request the provider refused for a rate limit and answers it when the limit clears", async () => {
		const handle = fauxProvider({ provider: "limited" });
		const inner = createModels();
		inner.setProvider(handle.provider);
		const limit = fauxAssistantMessage([], { stopReason: "error", errorMessage: '429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit."}}' });
		handle.setResponses([limit, limit, fauxAssistantMessage("routed")]);
		const waits = createLimitWaits(inner, { delaysMs: [60] });
		const model = handle.getModel();
		const answer = waits.models.completeSimple(model, { messages: [{ role: "user", content: "go", timestamp: Date.now() }] });
		await new Promise((wake) => setTimeout(wake, 30));
		expect(waits.list()).toMatchObject([{ provider: "limited", modelId: model.id }]);
		expect(waits.list()[0]?.message).toMatch(/rate limit/);
		const message = await answer;
		expect(message.stopReason).toBe("stop");
		expect(message.content).toMatchObject([{ type: "text", text: "routed" }]);
		expect(waits.list()).toEqual([]);

		// Stopping the run ends the wait and delivers the limit error; other errors are never held.
		handle.setResponses([limit, fauxAssistantMessage([], { stopReason: "error", errorMessage: "invalid_request_error: bad tool schema" })]);
		const stop = new AbortController();
		const stopped = waits.models.completeSimple(model, { messages: [] }, { signal: stop.signal });
		setTimeout(() => stop.abort(), 20);
		expect((await stopped).errorMessage).toMatch(/rate_limit_error/);
		expect((await waits.models.completeSimple(model, { messages: [] })).errorMessage).toMatch(/bad tool schema/);
		expect(waits.list()).toEqual([]);
	});

	it("reads the reset time of a real Anthropic 429 from its headers, through pi-ai's Anthropic adapter", async () => {
		const body = JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "This request would exceed your account's rate limit. Please try again later." } });
		const reset = Math.floor(Date.now() / 1000) + 3 * 3600;
		let requests = 0;
		const server = createServer((request, response) => {
			request.resume();
			requests += 1;
			if (requests === 1) response.writeHead(429, { "content-type": "application/json", "anthropic-ratelimit-unified-reset": String(reset), "anthropic-ratelimit-unified-status": "rejected" });
			else response.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
			response.end(body);
		});
		await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
		try {
			const inner = createModels();
			inner.setProvider(anthropicProvider());
			const catalog = mostCapable(anthropicProvider().getModels()) ?? expect.fail("no Anthropic model");
			const model = { ...catalog, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
			const waits = createLimitWaits(inner);
			const stop = new AbortController();
			const seen: number[] = [];
			const answer = waits.models.completeSimple(model, { messages: [{ role: "user", content: "go", timestamp: Date.now() }] }, { apiKey: "test-key", signal: stop.signal, onResponse: (response) => void seen.push(response.status) });
			await expect.poll(() => waits.list().length, { timeout: 10_000 }).toBe(1);
			// The window's end, although the message names no time; the next try is capped at six hours ahead.
			expect(limitResetAt(waits.list()[0]?.message ?? "", Date.now())).toBeUndefined();
			expect(waits.list()[0]?.resetAt).toBe(new Date(reset * 1000).toISOString());
			stop.abort();
			expect((await answer).errorMessage).toMatch(/rate_limit_error/);
			expect(seen).toEqual([429]);

			// `retry-after` is when the provider takes the request again: the held request is re-sent then.
			const again = new AbortController();
			const second = waits.models.completeSimple(model, { messages: [{ role: "user", content: "go", timestamp: Date.now() }] }, { apiKey: "test-key", signal: again.signal });
			await expect.poll(() => waits.list().length, { timeout: 10_000 }).toBe(1);
			const wait = waits.list()[0];
			expect(Date.parse(wait?.resetAt ?? "") - Date.now()).toBeLessThanOrEqual(1000);
			again.abort();
			await second;
		} finally {
			server.closeAllConnections();
			await new Promise((closed) => server.close(closed));
		}
	}, 30_000);

	it("holds only for rate and usage limits, and gives a hold up when the provider never accepts", async () => {
		const refused = (errorMessage: string) => fauxAssistantMessage([], { stopReason: "error", errorMessage });
		expect(isLimitError(refused("413 request_too_large: request size limit exceeded"))).toBe(false);
		expect(isLimitError(refused("400 invalid_request_error: tools: tool limit exceeded"))).toBe(false);
		expect(isLimitError(refused("Claude AI usage limit reached|1795953600"))).toBe(true);
		expect(isLimitError(refused("request refused"), { status: 429 })).toBe(true);
		expect(isLimitError(refused("rate limit settings are invalid"), { status: 400 })).toBe(false);
		expect(isLimitError(refused("429 Your credit balance is too low"), { status: 429 })).toBe(false);

		const handle = fauxProvider({ provider: "never" });
		const inner = createModels();
		inner.setProvider(handle.provider);
		let requests = 0;
		const always = (): ReturnType<typeof fauxAssistantMessage> => {
			requests += 1;
			handle.appendResponses([always]);
			return refused("429 rate_limit_error");
		};
		handle.setResponses([always]);
		const log: string[] = [];
		const waits = createLimitWaits(inner, { delaysMs: [10], giveUpAfterMs: 60, log: (line) => void log.push(line) });
		const message = await waits.models.completeSimple(handle.getModel(), { messages: [] });
		expect(message.errorMessage).toMatch(/still refuses this request after Eisler held it .*429 rate_limit_error/);
		expect(requests).toBeGreaterThan(2);
		expect(waits.list()).toEqual([]);
		expect(log.join("\n")).toMatch(/the request fails now/);
		// pi durable's own retries of the delivered error are not held again.
		const before = requests;
		expect((await waits.models.completeSimple(handle.getModel(), { messages: [] })).errorMessage).toBe("429 rate_limit_error");
		expect(requests).toBe(before + 1);
	});

	it("keeps a run running while its model request is held, and ends the hold on stop and on shutdown", async () => {
		const workspace = join(TMP, "held-run");
		await mkdir(workspace, { recursive: true });
		let requests = 0;
		const limited = (): ReturnType<typeof fauxAssistantMessage> => {
			requests += 1;
			return fauxAssistantMessage([], { stopReason: "error", errorMessage: '429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit. Please try again later."}}' });
		};
		delete process.env.EISLER_TOKEN;
		const held = await compose({ workspace, models: "faux", server: { bind: ["127.0.0.1"], port: 0 } }, { log: () => undefined, fauxBrains: { generator: limited } });
		const url = held.urls[0] as string;
		const post = async (path: string, body: unknown): Promise<Response> => fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
		const waiting = async (): Promise<number> => ((await (await fetch(`${url}/api/models`)).json()) as ModelsStatus).waiting.length;
		const run = async (): Promise<RunState> => ((await (await fetch(`${url}/api/projects/held`)).json()) as { run: RunState }).run;
		try {
			expect((await post("/api/projects", { name: "Held", slug: "held", brief: "A board.", start: true })).status).toBe(201);
			await expect.poll(waiting, { timeout: 30_000 }).toBe(1);
			// Held, not retried by pi durable and not escalated: one request, and the run keeps running.
			await new Promise((wake) => setTimeout(wake, 1500));
			expect(requests).toBe(1);
			expect((await run()).status).toBe("running");

			expect((await post("/api/projects/held/stop", {})).status).toBe(200);
			await expect.poll(waiting, { timeout: 10_000 }).toBe(0);
			expect((await run()).status).toBe("stopped");

			expect((await post("/api/projects/held/run", {})).status).toBe(200);
			await expect.poll(waiting, { timeout: 30_000 }).toBe(1);
		} finally {
			const closing = Date.now();
			await held.close();
			expect(Date.now() - closing).toBeLessThan(5000);
		}
	}, 90_000);

	it("reads a reset time when the provider's message or its headers have one", () => {
		const now = Date.parse("2026-11-28T12:00:00Z");
		expect(limitResetFromHeaders({ "Retry-After": "90", "anthropic-ratelimit-unified-reset": "1795953600" }, now)).toBe(now + 90_000);
		expect(limitResetFromHeaders({ "retry-after": "Sat, 28 Nov 2026 13:00:00 GMT" }, now)).toBe(Date.parse("2026-11-28T13:00:00Z"));
		expect(limitResetFromHeaders({ "anthropic-ratelimit-unified-reset": "2026-11-28T17:00:00Z" }, now)).toBe(Date.parse("2026-11-28T17:00:00Z"));
		expect(limitResetFromHeaders({ "anthropic-ratelimit-requests-reset": "2026-11-28T12:00:30Z", "retry-after": "0" }, now)).toBeUndefined();
		expect(limitResetAt("Server requested 3600s retry delay (max: 60s). 429 rate_limit_error", now)).toBe(now + 3_600_000);
		expect(limitResetAt("rate_limit_error; retry-after: 90", now)).toBe(now + 90_000);
		expect(limitResetAt("Claude AI usage limit reached|1795953600", now)).toBe(1_795_953_600_000);
		expect(limitResetAt("limit resets at 2026-11-28T17:00:00Z", now)).toBe(Date.parse("2026-11-28T17:00:00Z"));
		expect(limitResetAt("rate limit exceeded", now)).toBeUndefined();
	});

	it("picks a model of the catalog's top-priced Claude line as the subscription default", () => {
		const catalog = anthropicProvider().getModels();
		const best = mostCapable(catalog);
		const highest = Math.max(...catalog.map((model) => model.cost.input + model.cost.output));
		const top = catalog.find((model) => model.cost.input + model.cost.output === highest);
		expect(best).toBeDefined();
		expect(best?.name.split(" ").slice(0, 2)).toEqual(top?.name.split(" ").slice(0, 2));
		expect(catalog.map((model) => model.id)).toContain(best?.id);
	});
});
