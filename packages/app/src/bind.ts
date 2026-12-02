import { execFile } from "node:child_process";
import { DEFAULT_BIND } from "./config.js";

export const TAILSCALE = "tailscale";
const TAILSCALE_TIMEOUT_MS = 5000;

export function isLoopback(address: string): boolean {
	return address === "localhost" || address === "::1" || address.startsWith("127.");
}

export function isWildcard(address: string): boolean {
	return address === "0.0.0.0" || address === "::";
}

/** This node's Tailscale IPv4 address, or undefined while Tailscale is not installed, not running or logged out. */
export function tailscaleAddress(): Promise<string | undefined> {
	return new Promise((resolve) => {
		execFile("tailscale", ["ip", "-4"], { timeout: TAILSCALE_TIMEOUT_MS }, (error, stdout) => {
			const address = error === null ? stdout.split("\n")[0]?.trim() : undefined;
			resolve(address !== undefined && /^\d+\.\d+\.\d+\.\d+$/.test(address) ? address : undefined);
		});
	});
}

/** True for 100.64.0.0/10 and fd7a:115c:a1e0::/48, Tailscale's address ranges. */
function isTailscaleRange(address: string): boolean {
	const v4 = /^100\.(\d+)\.\d+\.\d+$/.exec(address);
	return v4 ? Number(v4[1]) >= 64 && Number(v4[1]) <= 127 : /^fd7a:115c:a1e0:/i.test(address);
}

/** Whether tailnet identity sign-in is on: as configured, else when the server listens on Tailscale. */
export function tailnetSignInEnabled(server: { bind?: readonly string[]; tailnetSignIn?: boolean } | undefined): boolean {
	if (server?.tailnetSignIn !== undefined) return server.tailnetSignIn;
	return (server?.bind ?? DEFAULT_BIND).some((entry) => entry === TAILSCALE || isTailscaleRange(entry));
}

export interface BindPlan {
	/** Addresses that can be bound now, in the configured order, without duplicates. */
	readonly addresses: string[];
	/** True when `"tailscale"` was asked for and Tailscale has no address yet. */
	readonly waitingForTailscale: boolean;
	readonly warnings: string[];
}

export class BindError extends Error {}

/**
 * Turns `server.bind` into addresses (REQUIREMENTS §4). Refuses any address beyond loopback without a token: the
 * token is the only access control the server has.
 */
export async function planBind(bind: readonly string[] | undefined, token: string | undefined, resolveTailscale: () => Promise<string | undefined> = tailscaleAddress): Promise<BindPlan> {
	const wanted = bind ?? DEFAULT_BIND;
	const exposed = wanted.filter((address) => !isLoopback(address));
	if (exposed.length > 0 && (token === undefined || token === "")) {
		throw new BindError(
			`server.bind lists ${exposed.join(", ")}, which other machines can reach, but EISLER_TOKEN is not set. ` +
				`Set a token in the environment (for example EISLER_TOKEN=$(openssl rand -hex 24)) or bind only 127.0.0.1.`,
		);
	}
	const addresses: string[] = [];
	const warnings: string[] = [];
	let waitingForTailscale = false;
	for (const entry of wanted) {
		let address: string | undefined = entry;
		if (entry === TAILSCALE) {
			address = await resolveTailscale();
			if (address === undefined) {
				waitingForTailscale = true;
				continue;
			}
		}
		if (isWildcard(address)) warnings.push(`server.bind contains ${address}: the server listens on every interface of this machine`);
		if (!addresses.includes(address)) addresses.push(address);
	}
	return { addresses, waitingForTailscale, warnings };
}
