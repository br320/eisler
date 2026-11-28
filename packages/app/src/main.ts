#!/usr/bin/env node
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BindError, isLoopback, planBind } from "./bind.js";
import { compose } from "./compose.js";
import { DEFAULT_PORT, configPath, loadConfig } from "./config.js";
import { FileCredentialStore } from "./credentials.js";
import type { EislerConfig } from "./config.js";
import { runDemo } from "./demo/run.js";
import { doctor, formatDoctor } from "./doctor.js";

const USAGE = `Usage:
  eisler serve   [--config <file>]                         run the server; unfinished runs resume by themselves
  eisler demo    [--workspace <dir>] [--auto-gate] [--keep-serving] [--port <n>]
                                                           the end-to-end demo with scripted agents
  eisler doctor  [--config <file>] [--json]                check the environment; exit 0 = ready
  eisler url     [--config <file>]                         print the URLs the server listens on
  eisler project create --name <n> --brief-file <f> [--no-start] [--config <file>]
                                                           create a project on the running server

The config file is <workspace>/eisler.config.json (workspace: $EISLER_WORKSPACE, else ~/eisler-data).
"serve" without --config writes a default there ("models": "faux") when it is missing; no other command writes
it, and a --config file must exist. One process serves a workspace at a time.
"serve" starts without usable models, says so, and refuses design runs until they are configured: sign in with a
Claude subscription on the Models page of the web UI (kept in ~/.config/eisler/credentials.json, or the file
$EISLER_CREDENTIALS names), or set a provider and model per role in the config with the provider's API key in the
environment. Scripted (faux) agents run only in "eisler demo".
EISLER_TOKEN and API keys come from the environment only.`;

const packageRoot = resolve(fileURLToPath(import.meta.url), "..", "..");
const DEMO_WORKSPACE = resolve(packageRoot, ".tmp", "demo");

function tokenQuery(): string {
	const token = process.env.EISLER_TOKEN;
	return token === undefined || token === "" ? "" : `/?token=${encodeURIComponent(token)}`;
}

/** The URLs a configured server answers on. `tailscale` that has no address yet is left out. */
async function serverUrls(config: EislerConfig): Promise<string[]> {
	const plan = await planBind(config.server?.bind, process.env.EISLER_TOKEN);
	const port = config.server?.port ?? DEFAULT_PORT;
	return plan.addresses.map((address) => `http://${address === "0.0.0.0" ? "127.0.0.1" : address.includes(":") ? `[${address}]` : address}:${port}`);
}

async function serve(config: EislerConfig, configFile: string): Promise<number> {
	const credentials = new FileCredentialStore();
	const report = await doctor(config, { credentials });
	const failed = report.checks.filter((check) => !check.ok && check.optional !== true);
	if (failed.length > 0) {
		for (const check of failed) console.error(`${check.name}: ${check.detail}`);
		return 1;
	}
	// Models that are not configured do not stop the server (a service must not restart-loop on a missing API
	// key): the composition says so in the log and in the UI, and refuses design runs. Printed here: warnings
	// other than that one, and the models when they are usable.
	for (const check of report.checks.filter((candidate) => candidate.ok === (candidate.name === "models"))) console.log(`${check.name}: ${check.detail}`);
	const composition = await compose(config, { credentials, configFile });
	// The token stays out of the log (the journal, under systemd); `eisler url` prints the link that carries it.
	for (const url of composition.urls) console.log(`Eisler is listening on ${url}`);
	if (tokenQuery() !== "") console.log('A token is required: "eisler url" prints the link that carries it.');
	await new Promise<void>((done) => {
		let stopping = false;
		const stop = (signal: string): void => {
			if (stopping) return;
			stopping = true;
			console.log(`${signal}: stopping (waiting for running task code)`);
			void composition.close().then(done, (error: Error) => {
				console.error(`Shutdown failed: ${error.message}`);
				done();
			});
		};
		process.on("SIGINT", () => stop("SIGINT"));
		process.on("SIGTERM", () => stop("SIGTERM"));
	});
	return 0;
}

async function createProject(config: EislerConfig, name: string, briefFile: string, start: boolean): Promise<number> {
	const brief = await readFile(briefFile, "utf8");
	const urls = await serverUrls(config);
	const base = urls.find((url) => isLoopback(new URL(url).hostname)) ?? urls[0];
	if (base === undefined) throw new Error("The config resolves to no server address");
	const token = process.env.EISLER_TOKEN;
	let response: Response;
	try {
		response = await fetch(`${base}/api/projects`, {
			method: "POST",
			headers: { "content-type": "application/json", ...(token === undefined || token === "" ? {} : { authorization: `Bearer ${token}` }) },
			body: JSON.stringify({ name, brief, start }),
		});
	} catch (error) {
		throw new Error(`No Eisler server answers at ${base} (${(error as Error).cause instanceof Error ? ((error as Error).cause as Error).message : (error as Error).message}). Start it with "eisler serve".`);
	}
	const body = (await response.json()) as { project?: { slug: string }; run?: { status: string }; error?: { message: string } };
	if (response.status !== 201 || body.project === undefined) {
		console.error(`The server refused (${response.status}): ${body.error?.message ?? JSON.stringify(body)}`);
		return 1;
	}
	console.log(`Created project ${body.project.slug}; the run is ${body.run?.status ?? "unknown"}.`);
	console.log(`${base}/projects/${body.project.slug}${token === undefined || token === "" ? "" : `?token=${encodeURIComponent(token)}`}`);
	return 0;
}

export async function main(argv: readonly string[]): Promise<number> {
	const { values, positionals } = parseArgs({
		args: [...argv],
		allowPositionals: true,
		options: {
			config: { type: "string" },
			workspace: { type: "string" },
			"auto-gate": { type: "boolean" },
			"keep-serving": { type: "boolean" },
			"retry-escalation": { type: "boolean" },
			port: { type: "string" },
			json: { type: "boolean" },
			name: { type: "string" },
			"brief-file": { type: "string" },
			"no-start": { type: "boolean" },
			help: { type: "boolean", short: "h" },
		},
	});
	const [command, sub] = positionals;
	if (values.help === true || command === undefined) {
		console.log(USAGE);
		return command === undefined && values.help !== true ? 2 : 0;
	}
	// Only `serve` on the default path creates the file; a path given with --config must exist.
	const config = async (): Promise<EislerConfig> => {
		const file = values.config ?? configPath();
		const whenMissing = values.config !== undefined ? "fail" : command === "serve" ? "create" : "defaults";
		const creates = whenMissing === "create" && !existsSync(file);
		const loaded = await loadConfig(file, { whenMissing });
		if (creates) console.log(`Wrote a default config ("models": "faux") to ${resolve(file)}`);
		return loaded;
	};

	switch (command) {
		case "serve":
			return serve(await config(), resolve(values.config ?? configPath()));
		case "doctor": {
			const report = await doctor(await config(), { credentials: new FileCredentialStore() });
			console.log(values.json === true ? JSON.stringify(report, null, 2) : formatDoctor(report));
			return report.ready ? 0 : 1;
		}
		case "url": {
			for (const url of await serverUrls(await config())) console.log(`${url}${tokenQuery()}`);
			return 0;
		}
		case "project": {
			if (sub !== "create" || values.name === undefined || values["brief-file"] === undefined) {
				console.error(`eisler project create needs --name and --brief-file\n\n${USAGE}`);
				return 2;
			}
			return createProject(await config(), values.name, values["brief-file"], values["no-start"] !== true);
		}
		case "demo": {
			const result = await runDemo({
				workspace: values.workspace ?? DEMO_WORKSPACE,
				autoGate: values["auto-gate"] === true,
				keepServing: values["keep-serving"] === true,
				retryEscalation: values["retry-escalation"] === true,
				...(values.port === undefined ? {} : { port: Number(values.port) }),
			});
			console.log(`Demo ${result.project}: run ${result.runState.status} in ${Math.round(result.durationMs / 1000)} s.`);
			for (const problem of result.problems) console.log(`PROBLEM: ${problem}`);
			if (result.problems.length === 0) console.log("No problems: every stage ran, KiCad accepts the files, the release and the report are on disk.");
			if (values["keep-serving"] === true) {
				console.log(`Still serving: ${result.url}  (Ctrl-C stops it)`);
				await new Promise<void>((done) => {
					process.on("SIGINT", () => void result.close().then(done, done));
					process.on("SIGTERM", () => void result.close().then(done, done));
				});
			}
			return result.problems.length === 0 ? 0 : 1;
		}
		default:
			console.error(`Unknown command "${command}"\n\n${USAGE}`);
			return 2;
	}
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).then(
		(code) => {
			process.exitCode = code;
		},
		(error: Error) => {
			console.error(error instanceof BindError ? error.message : `eisler: ${error.message}`);
			process.exitCode = 1;
		},
	);
}
