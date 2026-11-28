import type { RunEvent } from "@eisler/contracts";
import { MockBackend } from "./backend.js";
import { script, SLUG } from "./data.js";

const API = "/api/";

/** The part of `EventSource` the app uses, fed by a `MockBackend`. */
function eventSourceFor(backend: MockBackend): typeof EventSource {
	class MockEventSource extends EventTarget {
		static readonly CONNECTING = 0;
		static readonly OPEN = 1;
		static readonly CLOSED = 2;
		readonly CONNECTING = 0;
		readonly OPEN = 1;
		readonly CLOSED = 2;
		readonly withCredentials = false;
		readyState = 0;
		onopen: ((event: Event) => void) | null = null;
		onerror: ((event: Event) => void) | null = null;
		onmessage: ((event: MessageEvent) => void) | null = null;
		private disconnect: (() => void) | undefined;

		constructor(readonly url: string) {
			super();
			const project = decodeURIComponent(/\/api\/projects\/([^/]+)\/events/.exec(url)?.[1] ?? "");
			// Asynchronously, as a real connection would: the caller attaches its listeners first.
			queueMicrotask(() => {
				if (this.readyState === 2) return;
				this.readyState = 1;
				this.onopen?.(new Event("open"));
				this.disconnect = backend.connect(project, (event) => {
					if ("snapshot" in event) this.dispatch("run", { seq: 0, project, at: new Date().toISOString(), type: "run", state: event.snapshot });
					else this.dispatch(event.type, event, String(event.seq));
				});
			});
		}

		close(): void {
			this.readyState = 2;
			this.disconnect?.();
		}

		private dispatch(type: string, payload: unknown, lastEventId = ""): void {
			this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(payload), lastEventId }));
		}
	}
	return MockEventSource as unknown as typeof EventSource;
}

/**
 * Replaces `fetch` (for `/api/` only) and `EventSource` with ones answered by `backend`.
 * Returns a function that puts the originals back.
 */
export function installMock(backend: MockBackend): () => void {
	const realFetch = globalThis.fetch;
	const realEventSource = globalThis.EventSource;
	globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, globalThis.location?.href ?? "http://localhost/");
		if (!url.pathname.startsWith(API)) return realFetch(input, init);
		const method = (init?.method ?? "GET").toUpperCase();
		const text = typeof init?.body === "string" ? init.body : undefined;
		const answer = backend.handle({ method, path: url.pathname, query: url.searchParams, body: text === undefined || text === "" ? undefined : (JSON.parse(text) as unknown) });
		return new Response(method === "HEAD" ? null : JSON.stringify(answer.body), { status: answer.status, headers: { "Content-Type": "application/json", ...answer.headers } });
	};
	globalThis.EventSource = eventSourceFor(backend);
	return () => {
		globalThis.fetch = realFetch;
		globalThis.EventSource = realEventSource;
	};
}

/** Plays `events` into a project's stream, one every `intervalMs`. Returns a function that stops it. */
export function playScript(backend: MockBackend, project: string, events: readonly RunEvent[], intervalMs: number): () => void {
	let index = 0;
	const timer = setInterval(() => {
		const event = events[index];
		if (event === undefined) return clearInterval(timer);
		backend.emit(project, event);
		index += 1;
	}, intervalMs);
	return () => clearInterval(timer);
}

/** `vite --mode mock`: the whole app against canned data, with the routing round playing on the first project. */
export function startBrowserMock(): MockBackend {
	const backend = new MockBackend();
	installMock(backend);
	setTimeout(() => playScript(backend, SLUG, script, 1400), 1500);
	return backend;
}
