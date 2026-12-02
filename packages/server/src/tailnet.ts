import { execFile } from "node:child_process";
import { request as httpRequest } from "node:http";

/**
 * Tailnet identity sign-in: a request from a Tailscale peer is let in without the token when Tailscale says the
 * peer is a device of the same Tailscale user as this host.
 *
 * Why this is safe: the server is reachable only on loopback and the Tailscale address. Tailscale (WireGuard)
 * authenticates every packet's source address per peer key, and tailscaled drops 100.64.0.0/10 traffic that does
 * not arrive on its interface, so the source address of a connection names a device Tailscale itself signed in.
 * `whois` maps that address to the device and its owner. Anything uncertain is refused: Tailscale not answering,
 * an unknown address, another user, a tagged device (no human owner), a device shared in from another tailnet,
 * and this host's own Tailscale address (any local process can connect from it; those keep the token rule).
 */

/** What Tailscale says about the device behind an address. */
export interface TailnetPeer {
	/** Owning user's numeric id, as a string. */
	readonly userId: string;
	readonly loginName: string;
	/** Device name (MagicDNS), for logs. */
	readonly nodeName: string;
	/** ACL tags; a tagged device belongs to no user. */
	readonly tags: readonly string[];
	/** True when the device was shared into this tailnet from another one. */
	readonly sharedIn: boolean;
}

/** This host's own Tailscale identity. */
export interface TailnetSelf {
	readonly userId: string;
	readonly loginName: string;
	/** This host's Tailscale addresses. */
	readonly addresses: readonly string[];
}

/** Where identities come from. `whois` resolves `undefined` for an address Tailscale does not know. */
export interface TailnetSource {
	self(): Promise<TailnetSelf>;
	whois(address: string, port: number): Promise<TailnetPeer | undefined>;
}

export type TailnetVerdict = { readonly allowed: true; readonly who: string } | { readonly allowed: false; readonly reason: string };

export interface TailnetIdentity {
	/** Whether the device connecting from `address:port` may in without a token. Never rejects. */
	check(address: string, port: number): Promise<TailnetVerdict>;
}

export interface TailnetIdentityOptions {
	/** How long a verdict about one address is kept. Default 60 s. */
	readonly ttlMs?: number;
	/** How long a failure to ask Tailscale is kept (so a stopped tailscaled is not asked per request). Default 5 s. */
	readonly failureTtlMs?: number;
	readonly now?: () => number;
}

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_FAILURE_TTL_MS = 5_000;

/** True for Tailscale's address ranges: 100.64.0.0/10 and fd7a:115c:a1e0::/48. */
export function isTailscaleAddress(address: string): boolean {
	const plain = unmapped(address);
	const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(plain);
	if (v4) return Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) <= 127;
	return /^fd7a:115c:a1e0:/i.test(plain);
}

/** `::ffff:100.1.2.3` → `100.1.2.3` (a dual-stack socket reports IPv4 peers that way). */
export const unmapped = (address: string): string => address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");

function judge(self: TailnetSelf, peer: TailnetPeer | undefined, address: string): TailnetVerdict {
	if (self.addresses.includes(address)) return { allowed: false, reason: "a connection from this host's own Tailscale address (use 127.0.0.1 and the token)" };
	if (peer === undefined) return { allowed: false, reason: `Tailscale does not know ${address}` };
	const who = `${peer.nodeName} (${peer.loginName})`;
	if (peer.tags.length > 0) return { allowed: false, reason: `${who} is a tagged device (${peer.tags.join(", ")}), not a device of this host's user` };
	if (peer.sharedIn) return { allowed: false, reason: `${who} is shared in from another tailnet` };
	if (peer.userId !== self.userId || peer.loginName !== self.loginName) return { allowed: false, reason: `${who} belongs to another Tailscale user` };
	return { allowed: true, who };
}

/** Checks peers against `source`, caching each verdict per address. Fails closed. */
export function createTailnetIdentity(source: TailnetSource = localTailscale(), options: TailnetIdentityOptions = {}): TailnetIdentity {
	const ttl = options.ttlMs ?? DEFAULT_TTL_MS;
	const failureTtl = options.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS;
	const now = options.now ?? Date.now;
	const cache = new Map<string, { verdict: Promise<TailnetVerdict>; expires: number }>();

	async function ask(address: string, port: number): Promise<{ verdict: TailnetVerdict; failed: boolean }> {
		try {
			const [self, peer] = await Promise.all([source.self(), source.whois(address, port)]);
			return { verdict: judge(self, peer, address), failed: false };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { verdict: { allowed: false, reason: `Tailscale could not be asked who ${address} is: ${message}` }, failed: true };
		}
	}

	return {
		check(rawAddress, port) {
			const address = unmapped(rawAddress);
			if (!isTailscaleAddress(address)) return Promise.resolve({ allowed: false, reason: `${address} is not a Tailscale address` });
			const at = now();
			const cached = cache.get(address);
			if (cached !== undefined && cached.expires > at) return cached.verdict;
			// Pruned on write so the map stays at the number of peers seen within one TTL.
			for (const [key, entry] of cache) if (entry.expires <= at) cache.delete(key);
			const pending = ask(address, port);
			const verdict = pending.then((result) => result.verdict);
			const entry = { verdict, expires: at + ttl };
			cache.set(address, entry);
			void pending.then((result) => {
				if (result.failed) entry.expires = Math.min(entry.expires, now() + failureTtl);
			});
			return verdict;
		},
	};
}

// ── Tailscale itself: local API first, the CLI when the socket cannot be used ──────────────────────────────────

const LOCAL_API_SOCKET = "/run/tailscale/tailscaled.sock";
const TIMEOUT_MS = 3000;

interface WhoisJson {
	Node?: { Name?: string; User?: number | string; Sharer?: number | string | null; Tags?: string[] | null };
	UserProfile?: { ID?: number | string; LoginName?: string };
}
interface StatusJson {
	BackendState?: string;
	Self?: { UserID?: number | string; TailscaleIPs?: string[] };
	User?: Record<string, { LoginName?: string }>;
}

class NotFound extends Error {}

function localApi(path: string, socketPath: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const req = httpRequest({ socketPath, path, host: "local-tailscaled.sock", timeout: TIMEOUT_MS }, (res) => {
			let body = "";
			res.setEncoding("utf8");
			res.on("data", (chunk: string) => (body += chunk));
			res.on("end", () => {
				if (res.statusCode === 200) resolve(body);
				else if (res.statusCode === 404) reject(new NotFound(body.trim()));
				else reject(new Error(`local API ${path.split("?")[0]} answered ${res.statusCode}: ${body.trim().slice(0, 200)}`));
			});
		});
		req.on("timeout", () => req.destroy(new Error(`local API did not answer within ${TIMEOUT_MS} ms`)));
		req.on("error", reject);
		req.end();
	});
}

function cli(args: string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile("tailscale", args, { timeout: TIMEOUT_MS }, (error, stdout, stderr) => {
			if (error === null) resolve(stdout);
			else if (/no match|not found/i.test(stderr)) reject(new NotFound(stderr.trim()));
			else reject(new Error(`tailscale ${args[0]}: ${(stderr.trim() || error.message).split("\n", 1)[0]}`));
		});
	});
}

function parseSelf(text: string): TailnetSelf {
	const status = JSON.parse(text) as StatusJson;
	if (status.BackendState !== "Running") throw new Error(`Tailscale is ${status.BackendState ?? "in an unknown state"}, not Running`);
	const userId = status.Self?.UserID;
	const loginName = userId === undefined ? undefined : status.User?.[String(userId)]?.LoginName;
	if (userId === undefined || loginName === undefined) throw new Error("Tailscale's status names no user for this host");
	return { userId: String(userId), loginName, addresses: status.Self?.TailscaleIPs ?? [] };
}

function parsePeer(text: string): TailnetPeer {
	const whois = JSON.parse(text) as WhoisJson;
	const node = whois.Node;
	const profile = whois.UserProfile;
	if (node === undefined || profile?.ID === undefined || profile.LoginName === undefined) throw new Error("Tailscale's whois answer has no node or user");
	const sharer = node.Sharer;
	return {
		userId: String(node.User ?? profile.ID),
		loginName: profile.LoginName,
		nodeName: (node.Name ?? "unnamed device").replace(/\.$/, ""),
		tags: node.Tags ?? [],
		sharedIn: sharer !== undefined && sharer !== null && String(sharer) !== "0",
	};
}

/**
 * The Tailscale daemon on this host. Uses the local API socket when it can be opened, else `tailscale … --json`.
 * The host's own identity is cached for `selfTtlMs` (it changes only on a re-login).
 */
export function localTailscale(socketPath: string = LOCAL_API_SOCKET, selfTtlMs = DEFAULT_TTL_MS): TailnetSource {
	let self: { value: Promise<TailnetSelf>; expires: number } | undefined;
	const viaSocketOrCli = async (apiPath: string, cliArgs: string[]): Promise<string> => {
		try {
			return await localApi(apiPath, socketPath);
		} catch (error) {
			if (error instanceof NotFound) throw error;
			return cli(cliArgs);
		}
	};
	return {
		self() {
			if (self === undefined || self.expires <= Date.now()) {
				const value = viaSocketOrCli("/localapi/v0/status?peers=false", ["status", "--json", "--peers=false"]).then(parseSelf);
				self = { value, expires: Date.now() + selfTtlMs };
				value.catch(() => (self = undefined));
			}
			return self.value;
		},
		async whois(address, port) {
			const target = `${address.includes(":") ? `[${address}]` : address}:${port}`;
			try {
				return parsePeer(await viaSocketOrCli(`/localapi/v0/whois?addr=${encodeURIComponent(target)}`, ["whois", "--json", address]));
			} catch (error) {
				if (error instanceof NotFound) return undefined;
				throw error;
			}
		},
	};
}
