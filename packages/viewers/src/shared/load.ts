import { useEffect, useState } from "react";

/** A failed fetch, carrying the URL so every viewer can say exactly what could not be loaded. */
export class LoadError extends Error {
	readonly url: string;

	constructor(url: string, reason: string) {
		super(`Could not load ${url}: ${reason}`);
		this.name = "LoadError";
		this.url = url;
	}
}

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function request(url: string, signal?: AbortSignal): Promise<Response> {
	let response: Response;
	try {
		response = await fetch(url, { signal });
	} catch (error) {
		if (signal?.aborted) throw error;
		throw new LoadError(url, reasonOf(error));
	}
	if (!response.ok) throw new LoadError(url, `HTTP ${response.status} ${response.statusText}`.trim());
	return response;
}

export async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
	return (await request(url, signal)).text();
}

export async function fetchBytes(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
	return (await request(url, signal)).arrayBuffer();
}

/** Statuses that mean "this server does not answer HEAD", not "the file is missing". */
const HEAD_UNSUPPORTED = new Set([405, 501]);

/**
 * Checks that a URL shown in an `<iframe>` exists. An iframe gives no error event and would display the server's
 * error page as if it were the artifact.
 */
export async function probeUrl(url: string, signal?: AbortSignal): Promise<true> {
	let response: Response;
	try {
		response = await fetch(url, { method: "HEAD", signal });
	} catch (error) {
		if (signal?.aborted) throw error;
		throw new LoadError(url, reasonOf(error));
	}
	if (!response.ok && !HEAD_UNSUPPORTED.has(response.status)) throw new LoadError(url, `HTTP ${response.status} ${response.statusText}`.trim());
	return true;
}

const HEAD_LIMIT_BYTES = 64 * 1024;

/**
 * Reads only the beginning of a file (enough for an SVG's root element), then stops the download.
 * A multi-megabyte schematic SVG is displayed by an `<img>`; this avoids holding its text in memory as well.
 */
export async function fetchHead(url: string, until: RegExp, signal?: AbortSignal): Promise<string> {
	const response = await request(url, signal);
	if (!response.body) return response.text();
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let head = "";
	while (head.length < HEAD_LIMIT_BYTES && !until.test(head)) {
		const { done, value } = await reader.read();
		if (done) break;
		head += decoder.decode(value, { stream: true });
	}
	void reader.cancel().catch(() => undefined);
	return head;
}

export type Loaded<T> = { status: "loading" } | { status: "ready"; value: T } | { status: "error"; error: Error };

/**
 * Runs an async loader when `key` changes and reports loading / ready / error.
 * The loader receives an AbortSignal that fires when the key changes or the component unmounts.
 */
export function useLoaded<T>(key: string, load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
	const [state, setState] = useState<{ key: string; loaded: Loaded<T> }>({ key, loaded: { status: "loading" } });

	useEffect(() => {
		const controller = new AbortController();
		setState({ key, loaded: { status: "loading" } });
		load(controller.signal).then(
			(value) => {
				if (!controller.signal.aborted) setState({ key, loaded: { status: "ready", value } });
			},
			(error: unknown) => {
				if (controller.signal.aborted) return;
				setState({ key, loaded: { status: "error", error: error instanceof Error ? error : new Error(String(error)) } });
			},
		);
		return () => controller.abort();
		// The loader is identified by `key`; callers pass a fresh closure each render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [key]);

	return state.key === key ? state.loaded : { status: "loading" };
}

export function useText(url: string): Loaded<string> {
	return useLoaded(url, (signal) => fetchText(url, signal));
}
