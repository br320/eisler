import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { workspacePaths } from "@eisler/contracts";
import type { AnalysisService, LibraryService, RunController } from "@eisler/contracts";
import type { KicadRunner } from "@eisler/kicad-runner";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { NodeEnv } from "../src/app.js";
import type { ServerOptions } from "../src/server.js";
import { createTailnetIdentity } from "../src/tailnet.js";
import type { TailnetPeer, TailnetSelf, TailnetSource } from "../src/tailnet.js";

const scratch = join(dirname(fileURLToPath(import.meta.url)), "..", ".tmp", "tailnet");
const apk = join(scratch, "eisler.apk");

const SELF: TailnetSelf = { userId: "1", loginName: "owner@github", addresses: ["100.64.0.1", "fd7a:115c:a1e0::1"] };
const PHONE = "100.64.0.2";
const STRANGER = "100.90.0.5";
const TAGGED = "100.90.0.6";
const peers: Record<string, TailnetPeer> = {
	[PHONE]: { userId: "1", loginName: "owner@github", nodeName: "phone", tags: [], sharedIn: false },
	[STRANGER]: { userId: "2", loginName: "someone@github", nodeName: "laptop", tags: [], sharedIn: false },
	[TAGGED]: { userId: "1", loginName: "owner@github", nodeName: "ci", tags: ["tag:server"], sharedIn: false },
};

/** An injected Tailscale: `down` makes every question fail, `asked` counts whois calls. */
function fakeTailscale() {
	const state = { down: false, asked: 0 };
	const source: TailnetSource = {
		async self() {
			if (state.down) throw new Error("tailscaled is not running");
			return SELF;
		},
		async whois(address) {
			state.asked += 1;
			if (state.down) throw new Error("tailscaled is not running");
			return peers[address];
		},
	};
	return { source, state };
}

function appWith(source: TailnetSource) {
	mkdirSync(scratch, { recursive: true });
	writeFileSync(apk, "PK\u0003\u0004 not really an apk");
	const unused = {} as unknown;
	const options: ServerOptions = {
		workspace: workspacePaths(join(scratch, "workspace")),
		controller: unused as RunController,
		library: unused as LibraryService,
		analyses: unused as AnalysisService,
		kicad: unused as KicadRunner,
		authToken: "s3cret",
		tailnetIdentity: createTailnetIdentity(source),
		androidApk: apk,
		health: async () => ({ kicad: { available: true }, ngspice: { available: false }, models: "faux" }),
	};
	const app = createApp(options, "test");
	return (path: string, from: string, headers: Record<string, string> = {}) =>
		Promise.resolve(app.fetch(new Request(`http://server${path}`, { headers }), { incoming: { socket: { remoteAddress: from, remotePort: 40000 } } } satisfies NodeEnv));
}

describe("tailnet identity sign-in", () => {
	it("lets the owner's device in without a token, and serves it the APK", async () => {
		const { source, state } = fakeTailscale();
		const get = appWith(source);
		expect((await get("/api/health", PHONE)).status).toBe(200);
		expect((await get("/api/health", `::ffff:${PHONE}`)).status).toBe(200);
		expect(state.asked).toBe(1); // cached per address
		const download = await get("/eisler.apk", PHONE);
		expect(download.status).toBe(200);
		expect(download.headers.get("content-type")).toBe("application/vnd.android.package-archive");
		expect(download.headers.get("content-disposition")).toContain("eisler.apk");
	});

	it("refuses another user's, a tagged and this host's own address, and everything while Tailscale is down", async () => {
		const { source, state } = fakeTailscale();
		const get = appWith(source);
		const refused = await get("/api/health", STRANGER);
		expect(refused.status).toBe(401);
		expect(((await refused.json()) as { error: { message: string } }).error.message).toContain("another Tailscale user");
		expect((await get("/eisler.apk", STRANGER)).status).toBe(401);
		expect((await get("/api/health", TAGGED)).status).toBe(401);
		expect((await get("/api/health", SELF.addresses[0] ?? "")).status).toBe(401);
		expect((await get("/api/health", STRANGER, { Authorization: "Bearer s3cret" })).status).toBe(200); // the token still works

		state.down = true;
		const fresh = appWith(source); // nothing cached
		const down = await fresh("/api/health", PHONE);
		expect(down.status).toBe(401);
		expect(((await down.json()) as { error: { message: string } }).error.message).toContain("tailscaled is not running");
	});

	it("keeps the token rule on loopback: no whois, token needed", async () => {
		const { source, state } = fakeTailscale();
		const get = appWith(source);
		expect((await get("/api/health", "127.0.0.1")).status).toBe(401);
		expect((await get("/eisler.apk", "127.0.0.1")).status).toBe(401);
		expect((await get("/api/health", "127.0.0.1", { Authorization: "Bearer s3cret" })).status).toBe(200);
		expect((await get("/api/health", "192.168.1.20")).status).toBe(401);
		expect(state.asked).toBe(0);
	});
});
