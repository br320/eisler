import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { AnalysisService, HealthResponse, LibraryService, ModelsService, RunController, SvgFrame, WorkspacePaths } from "@eisler/contracts";
import type { KicadRunner } from "@eisler/kicad-runner";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import type { EislerApp } from "./app.js";
import type { TailnetIdentity } from "./tailnet.js";

export interface ServerOptions {
	workspace: WorkspacePaths;
	controller: RunController;
	library: LibraryService;
	analyses: AnalysisService;
	kicad: KicadRunner;
	/** Prebuilt frontend (`packages/web/dist-static`); absent → API only. */
	staticDir?: string;
	/** GLB for a library STEP model (app wires this to kicad-lib's model render). Absent → library models are `download`. */
	modelGlb?: (stepPath: string) => Promise<string>;
	/**
	 * Frame of a symbol or footprint file's fitted SVG export (app wires this to kicad-lib geometry), given the
	 * file's absolute path. Absent, or `undefined` for a file → those views offer whole-artifact anchors only.
	 */
	itemFrame?: (path: string) => Promise<SvgFrame | undefined>;
	/** Stage that owns a project artifact (path relative to the project root); sets `stage` on manifest entries. */
	stageOf?: (project: string, path: string) => string | undefined;
	/**
	 * Default `127.0.0.1` (REQUIREMENTS §4: never all interfaces by default). Pass the Tailscale address, or
	 * `0.0.0.0` on a trusted network, to be reachable from other machines; set `authToken` then. There is no TLS.
	 * A list binds one listener per address (e.g. loopback and Tailscale), all on the same port and one app.
	 */
	host?: string | string[];
	/** Default 8080; 0 picks a free port (the first address picks it, the others bind the same one). */
	port?: number;
	/** The parts of the health response only the application knows. */
	health?: () => Promise<Pick<HealthResponse, "kicad" | "ngspice" | "models" | "modelProblems" | "modelsVia">>;
	/**
	 * A reason while no design run can be started (no usable model): creating-and-starting and starting answer 409
	 * with it. Asked on every such request, so it may change while the server runs.
	 */
	runBlocked?: () => string | undefined | Promise<string | undefined>;
	/** Model sign-in and per-role models (`/api/models…`). Absent → those routes answer 404. */
	models?: ModelsService;
	/** When set, `/api/*` needs this token (bearer header, `?token=`, or the `eisler_token` cookie). */
	authToken?: string;
	/**
	 * Tailnet identity sign-in (only with `authToken`): a request from a Tailscale address that carries no token is
	 * let in when this says the device belongs to this host's Tailscale user. Loopback keeps the token rule.
	 * Build it with `createTailnetIdentity()` (see `tailnet.ts` for the reasoning).
	 */
	tailnetIdentity?: TailnetIdentity;
	/** The signed Android app, served at `/eisler.apk` behind the same auth as the API. Absent → 404. */
	androidApk?: string;
	log?: (line: string) => void;
}

export interface EislerServer {
	/** URL of the first address. */
	readonly url: string;
	/** One URL per bound address, in the order of `host`. */
	readonly urls: string[];
	close(): Promise<void>;
}

const DEFAULT_HOST = "127.0.0.1";
const isLoopback = (host: string): boolean => host === "localhost" || host === "::1" || host.startsWith("127.");

function packageVersion(): string {
	const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string };
	return manifest.version ?? "0.0.0";
}

/** Binds one address and resolves once it is listening. Rejects naming the address when it cannot be bound. */
function listen(fetch: EislerApp["fetch"], host: string, port: number): Promise<Server> {
	return new Promise<Server>((resolve, reject) => {
		const created = serve({ fetch, hostname: host, port }) as Server;
		const failed = (error: Error): void => reject(new Error(`Could not bind ${host}:${port}: ${error.message}`, { cause: error }));
		created.once("error", failed);
		created.once("listening", () => {
			created.off("error", failed);
			resolve(created);
		});
	});
}

const closeListener = (server: Server): Promise<void> =>
	new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
		server.closeAllConnections();
	});

/** The wildcard address is not something a browser can open; name the loopback instead. */
function urlOf(host: string, port: number): string {
	const urlHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host.includes(":") ? `[${host}]` : host;
	return `http://${urlHost}:${port}`;
}

/**
 * Starts the HTTP server and resolves once every address in `host` is listening; they share one app, so also the
 * event buffers. Rejects when an address cannot be bound (the error names it); listeners already open are closed.
 */
export async function startServer(options: ServerOptions): Promise<EislerServer> {
	const hosts = [...new Set(options.host === undefined ? [DEFAULT_HOST] : [options.host].flat())];
	if (hosts.length === 0) throw new Error("startServer: `host` is an empty list; name at least one address to bind");
	const log = options.log ?? (() => undefined);
	const app = createApp(options, packageVersion());
	await app.warmUp().catch((error: unknown) => log(`server: could not list projects at start: ${error instanceof Error ? error.message : String(error)}`));

	const servers: Server[] = [];
	let port = options.port ?? 8080;
	try {
		for (const host of hosts) {
			const server = await listen(app.fetch, host, port);
			servers.push(server);
			port = (server.address() as AddressInfo).port; // with port 0 the first address picks it for all
		}
	} catch (error) {
		app.close();
		await Promise.allSettled(servers.map(closeListener));
		throw error;
	}
	for (const host of hosts) {
		log(`server: listening on ${host}:${port}${options.authToken === undefined ? "" : options.tailnetIdentity === undefined ? " (token mode)" : " (token mode; the owner's Tailscale devices need none)"}`);
		if (options.authToken === undefined && !isLoopback(host)) {
			log(`server: WARNING: ${host} is reachable from other machines and no authToken is set; anyone who can connect can start runs and decide gates`);
		}
	}
	const urls = hosts.map((host) => urlOf(host, port));

	let closing: Promise<void> | undefined;
	return {
		url: urls[0] ?? urlOf(DEFAULT_HOST, port),
		urls,
		close() {
			closing ??= (async () => {
				app.close(); // ends every event stream, so their connections can finish
				await Promise.all(servers.map(closeListener));
			})();
			return closing;
		},
	};
}
