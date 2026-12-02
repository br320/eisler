import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_ROLES, STAGE_IDS } from "@eisler/contracts";
import type { ListProjectsResponse, ProjectResponse } from "@eisler/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NO_MODEL_MESSAGE, STAGE_WRITE_TOOLS, compose, createModelSetup, loadConfig, main, parseConfig, planBind, stageOffersWriteTool, tailnetSignInEnabled, toolPolicy } from "../src/index.js";
import type { Composition } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const TMP = resolve(here, "..", ".tmp", "test-app");
const EXAMPLE_BRIEF = resolve(here, "..", "examples", "usb-pd-source", "brief.md");

describe("configuration and bind rules", () => {
	it("says what is wrong with a config file and writes a faux default when there is none", async () => {
		expect(() => parseConfig({})).toThrow(/"models" is required/);
		expect(() => parseConfig({ models: { generator: { provider: "anthropic", modelId: "x" } } })).toThrow(/models\.blind-critic" is missing/);
		expect(() => parseConfig({ models: "faux", server: { bind: [] } })).toThrow(/server\.bind/);
		expect(() => parseConfig({ models: "faux", token: "secret" })).toThrow(/unknown key "token"/);
		const roles = Object.fromEntries(AGENT_ROLES.map((role) => [role, { provider: "anthropic", modelId: "some-model", thinkingLevel: "high" }]));
		expect(parseConfig({ models: roles, limits: { stageCostUsd: 25 } }).limits?.stageCostUsd).toBe(25);

		const file = join(TMP, "fresh", "eisler.config.json");
		await rm(dirname(file), { recursive: true, force: true });
		const config = await loadConfig(file);
		expect(config).toEqual({ models: "faux", workspace: dirname(file) });
		expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ models: "faux" });

		// Only `serve` on the default path creates the file: a mistyped --config is an error, and doctor writes nothing.
		const typo = join(TMP, "typo", "nope.json");
		await expect(main(["doctor", "--config", typo])).rejects.toThrow(/nope\.json: the config file does not exist/);
		expect(existsSync(dirname(typo))).toBe(false);
		expect(await loadConfig(typo, { whenMissing: "defaults" })).toEqual({ models: "faux", workspace: dirname(typo) });
		expect(existsSync(dirname(typo))).toBe(false);
	});

	it("refuses an address beyond loopback without a token and waits for Tailscale", async () => {
		await expect(planBind(["127.0.0.1", "tailscale"], undefined)).rejects.toThrow(/EISLER_TOKEN is not set/);
		await expect(planBind(["0.0.0.0"], "")).rejects.toThrow(/EISLER_TOKEN/);
		expect(await planBind(undefined, undefined)).toEqual({ addresses: ["127.0.0.1"], waitingForTailscale: false, warnings: [] });
		expect(await planBind(["127.0.0.1", "tailscale"], "t", async () => undefined)).toEqual({ addresses: ["127.0.0.1"], waitingForTailscale: true, warnings: [] });
		expect(await planBind(["127.0.0.1", "tailscale"], "t", async () => "100.64.0.7")).toMatchObject({ addresses: ["127.0.0.1", "100.64.0.7"], waitingForTailscale: false });
		expect((await planBind(["0.0.0.0"], "t")).warnings[0]).toMatch(/every interface/);
	});

	it("turns tailnet sign-in on by default only when the server listens on Tailscale", () => {
		expect(tailnetSignInEnabled(undefined)).toBe(false);
		expect(tailnetSignInEnabled({ bind: ["127.0.0.1", "tailscale"] })).toBe(true);
		expect(tailnetSignInEnabled({ bind: ["100.64.0.1"] })).toBe(true);
		expect(tailnetSignInEnabled({ bind: ["127.0.0.1", "tailscale"], tailnetSignIn: false })).toBe(false);
		expect(() => parseConfig({ models: "faux", server: { tailnetSignIn: "yes" } })).toThrow(/tailnetSignIn/);
	});
});

describe("the composed application (faux models, no scripts)", () => {
	let composition: Composition;
	let base: string;
	const workspace = join(TMP, "workspace");

	beforeAll(async () => {
		await rm(workspace, { recursive: true, force: true });
		await mkdir(workspace, { recursive: true });
		delete process.env.EISLER_TOKEN;
		composition = await compose({ workspace, models: "faux", server: { bind: ["127.0.0.1"], port: 0 } }, { log: () => undefined });
		base = composition.urls[0] as string;
	});
	afterAll(async () => {
		await composition?.close();
		await rm(TMP, { recursive: true, force: true });
	});

	it("offers every tool the policy names and withholds write tools from everyone but the stage's generator", () => {
		const tools = composition.toolPackages.flatMap((pkg) => [...pkg.tools]);
		const writeNames = tools.filter((tool) => tool.effect === "write").map((tool) => tool.name);
		for (const stage of STAGE_IDS) {
			for (const entry of STAGE_WRITE_TOOLS[stage]) {
				const matched = writeNames.filter((name) => (entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : name === entry));
				expect(matched.length, `policy entry "${entry}" of stage ${stage} matches no write tool any package provides`).toBeGreaterThan(0);
			}
		}
		// Every write tool has a stage, except the verifier's own (it is given by the delegate, not by a stage).
		for (const tool of tools.filter((candidate) => candidate.effect === "write" && (candidate.roles === undefined || candidate.roles.includes("generator")))) {
			expect(STAGE_IDS.some((stage) => stageOffersWriteTool(stage, tool.name)), `write tool ${tool.name} is offered in no stage`).toBe(true);
		}
		const byName = (name: string) => tools.find((tool) => tool.name === name) ?? expect.fail(`no tool ${name}`);
		expect(toolPolicy("generator", "pcb-setup", byName("pcb_route"))).toBe(false);
		expect(toolPolicy("generator", "routing", byName("pcb_route"))).toBe(true);
		expect(toolPolicy("generator", "concept", byName("sch_add_symbol"))).toBe(false);
		expect(toolPolicy("generator", "release", byName("release_build"))).toBe(true);
		expect(toolPolicy("generator", "schematic", byName("release_build"))).toBe(false);
		expect(toolPolicy("library-verifier", "concept", byName("verification_submit"))).toBe(true);
		expect(toolPolicy("generator", "concept", byName("verification_submit"))).toBe(false);
		for (const role of ["blind-critic", "design-review-critic", "report-critic"] as const) {
			for (const tool of tools) expect(toolPolicy(role, "routing", tool), `${role} / ${tool.name}`).toBe(tool.effect === "read" && (tool.roles === undefined || tool.roles.includes(role)));
		}
	});

	it("refuses a second composition on a workspace that is in use, and leaves nothing open when a start fails", async () => {
		const config = { workspace, models: "faux" as const, server: { bind: ["127.0.0.1"], port: Number(new URL(base).port) } };
		await expect(compose(config, { serve: false, log: () => undefined })).rejects.toThrow(new RegExp(`already in use by this process`));

		// A start that fails after the harness exists (the port is taken) must release its workspace again.
		const other = join(TMP, "workspace-2");
		await mkdir(other, { recursive: true });
		await expect(compose({ ...config, workspace: other }, { log: () => undefined })).rejects.toThrow(/EADDRINUSE/);
		const retry = await compose({ ...config, workspace: other }, { serve: false, log: () => undefined });
		await retry.close();
	});

	it("serves health and, with no model configured, says so and refuses to start a run", async () => {
		const health = (await (await fetch(`${base}/api/health`)).json()) as { ok: boolean; models: string; modelProblems?: string[] };
		expect(health).toMatchObject({ ok: true, models: "faux" });
		expect(health.modelProblems?.[0]).toContain(NO_MODEL_MESSAGE.slice(0, 24));
		expect(composition.modelProblems).toHaveLength(1);

		const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
		const refused = await post("/api/projects", { name: "No model", brief: "anything" });
		expect(refused.status).toBe(409);
		expect(((await refused.json()) as { error: { message: string } }).error.message).toMatch(/cannot start until the models are configured/);
		expect(((await (await fetch(`${base}/api/projects`)).json()) as ListProjectsResponse).projects).toEqual([]);

		// The brief can be stored; its run cannot be started.
		expect((await post("/api/projects", { name: "No model", brief: "anything", start: false })).status).toBe(201);
		expect((await post("/api/projects/no-model/run", {})).status).toBe(409);
		expect(((await (await fetch(`${base}/api/projects/no-model`)).json()) as ProjectResponse).run.status).toBe("idle");

		// Real providers without an API key: the same state, not a refusal to start the server.
		const entry = { provider: "anthropic", modelId: "no-such-model" };
		const unconfigured = await createModelSetup({ generator: entry, "blind-critic": entry, "design-review-critic": entry, "report-critic": entry, "library-verifier": entry });
		expect((await unconfigured.problems()).length).toBe(5);
	});

	it("`eisler project create` posts the first project's brief to the running server", async () => {
		expect(existsSync(EXAMPLE_BRIEF), `${EXAMPLE_BRIEF} must exist`).toBe(true);
		const configFile = join(workspace, "cli.config.json");
		await writeFile(configFile, JSON.stringify({ models: "faux", workspace, server: { bind: ["127.0.0.1"], port: Number(new URL(base).port) } }));
		const code = await main(["project", "create", "--name", "USB-PD source", "--brief-file", EXAMPLE_BRIEF, "--no-start", "--config", configFile]);
		expect(code).toBe(0);
		const listed = (await (await fetch(`${base}/api/projects`)).json()) as ListProjectsResponse;
		expect(listed.projects.find((project) => project.slug === "usb-pd-source")).toMatchObject({ name: "USB-PD source", status: "idle" });
		expect(await readFile(join(workspace, "projects", "usb-pd-source", "brief.md"), "utf8")).toBe(await readFile(EXAMPLE_BRIEF, "utf8"));
	});
});
