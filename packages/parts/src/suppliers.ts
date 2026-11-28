import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Offer } from "@eisler/contracts";

export interface FetchedResponse {
	status: number;
	contentType: string;
	body: Uint8Array;
}

/** Where prices, stock and documents come from. Every result is stored by parts as evidence. */
export interface SupplierProvider {
	/** `web-fetch` today; later `nexar`, `digikey`. */
	readonly id: string;
	/** Retrieves a URL and returns the response. Providers that cannot fetch arbitrary URLs omit it. */
	fetch?(url: string, signal?: AbortSignal): Promise<FetchedResponse>;
	/** Looks a part up by manufacturer part number. API providers implement it; `web-fetch` does not. */
	lookup?(
		query: { manufacturer?: string; mpn: string; quantity: number },
		signal?: AbortSignal,
	): Promise<{ raw: FetchedResponse & { url: string }; offers: Omit<Offer, "evidence" | "seenAt">[] }>;
}

export const DEFAULT_MAX_FETCH_BYTES = 25 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
const DEFAULT_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) eisler-parts/0.1";

function isPrivateV4(address: string): boolean {
	const [a = 0, b = 0] = address.split(".").map(Number);
	return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
}

function isPrivateAddress(address: string): boolean {
	if (isIP(address) === 4) return isPrivateV4(address);
	const lower = address.toLowerCase();
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)?.[1];
	if (mapped) return isPrivateV4(mapped);
	return lower === "::" || lower === "::1" || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || lower.startsWith("::ffff:");
}

/**
 * Refuses anything but `http:`/`https:` and any host that is, or resolves to, a loopback, private or link-local
 * address — a model-supplied URL must not reach services on the host or its network.
 * `EISLER_ALLOW_LOCAL_FETCH=1` lifts the address rule (tests and the demo serve pages from localhost).
 */
export async function assertFetchableUrl(url: string): Promise<URL> {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error(`"${url}" is not a URL`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(`only http: and https: URLs can be fetched, got ${parsed.protocol} (${url})`);
	if (process.env.EISLER_ALLOW_LOCAL_FETCH === "1") return parsed;
	const host = parsed.hostname.replace(/^\[|\]$/g, "");
	let addresses: string[];
	if (isIP(host)) addresses = [host];
	else {
		try {
			addresses = (await dnsLookup(host, { all: true })).map((entry) => entry.address);
		} catch (error) {
			throw new Error(`cannot resolve host "${host}" of ${url}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	const refused = addresses.find(isPrivateAddress);
	if (host.toLowerCase() === "localhost" || refused !== undefined) {
		throw new Error(`refusing to fetch ${url}: host "${host}" is a loopback or private address (${refused ?? host}). Set EISLER_ALLOW_LOCAL_FETCH=1 to allow it.`);
	}
	return parsed;
}

async function readCapped(response: Response, maxBytes: number, url: string): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	let total = 0;
	if (response.body) {
		for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
			total += chunk.byteLength;
			if (total > maxBytes) throw new Error(`response from ${url} is larger than the ${maxBytes}-byte limit; nothing was stored`);
			chunks.push(chunk);
		}
	}
	return Buffer.concat(chunks);
}

/**
 * The provider that needs no API key: it retrieves a URL the agent supplies. Redirects are followed by hand so
 * every hop is checked against the address rule.
 */
export function webFetchProvider(options: { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number; userAgent?: string } = {}): SupplierProvider {
	const doFetch = options.fetch ?? globalThis.fetch;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_FETCH_BYTES;
	return {
		id: "web-fetch",
		async fetch(url, signal) {
			const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
			const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
			let current = url;
			for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
				await assertFetchableUrl(current);
				let response: Response;
				try {
					response = await doFetch(current, {
						redirect: "manual",
						signal: combined,
						headers: { "user-agent": options.userAgent ?? DEFAULT_USER_AGENT, accept: "text/html,application/pdf,application/json;q=0.9,*/*;q=0.8" },
					});
				} catch (error) {
					const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : "";
					throw new Error(`request to ${current} failed: ${error instanceof Error ? error.message : String(error)}${cause}`);
				}
				const location = response.headers.get("location");
				if (response.status >= 300 && response.status < 400 && location) {
					await response.body?.cancel();
					current = new URL(location, current).toString();
					continue;
				}
				return { status: response.status, contentType: response.headers.get("content-type") ?? "application/octet-stream", body: await readCapped(response, maxBytes, current) };
			}
			throw new Error(`${url} redirected more than ${MAX_REDIRECTS} times`);
		},
	};
}
