import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { CredentialStore } from "@earendil-works/pi-ai";
import * as kicadRunner from "@eisler/kicad-runner";
import * as knowledge from "@eisler/knowledge";
import { BindError, planBind } from "./bind.js";
import { STATIC_DIR, workspaceProblem } from "./compose.js";
import { defaultWorkspace } from "./config.js";
import type { EislerConfig } from "./config.js";
import { createModelSetup } from "./models.js";

export interface DoctorCheck {
	readonly name: string;
	readonly ok: boolean;
	/** A version or a short fact when ok; what is wrong and what to do when not. */
	readonly detail: string;
	/** A failed optional check does not make the environment unready. */
	readonly optional?: boolean;
}

export interface DoctorReport {
	/** True when every non-optional check passed: the server can start. */
	readonly ready: boolean;
	/** True when, in addition, every role has a usable model. `serve` starts without it and refuses design runs. */
	readonly runsCanStart: boolean;
	readonly checks: DoctorCheck[];
}

export interface DoctorOptions {
	/** The store subscription sign-ins are read from (the CLI passes the credential file). Absent: none is seen. */
	credentials?: CredentialStore;
}

type Probe = { state: "missing" } | { state: "broken"; why: string } | { state: "ok"; line: string };

/**
 * Runs a program's version command. `line` is the first output line holding a digit (ngspice starts with a row
 * of asterisks). A program that exists but cannot run (not executable, killed, timed out, or failing without a
 * word) is "broken"; a non-zero exit with output is accepted, because some version flags exit that way.
 */
function probe(command: string, args: readonly string[]): Promise<Probe> {
	return new Promise((done) => {
		execFile(command, [...args], { timeout: 15_000 }, (error, stdout, stderr) => {
			const failure = error as (NodeJS.ErrnoException & { killed?: boolean; signal?: string | null }) | null;
			if (failure?.code === "ENOENT") return done({ state: "missing" });
			const lines = `${stdout}\n${stderr}`.split("\n").map((candidate) => candidate.trim()).filter((candidate) => candidate !== "");
			const line = lines.find((candidate) => /\d/.test(candidate)) ?? lines[0];
			if (failure !== null && (typeof failure.code === "string" || failure.killed === true || (failure.signal ?? null) !== null || line === undefined)) {
				return done({ state: "broken", why: failure.message.split("\n")[0] ?? "it failed" });
			}
			done({ state: "ok", line: (line ?? "").replace(/^[*\s]+/, "") });
		});
	});
}

async function program(name: string, command: string, args: readonly string[], missing: string): Promise<DoctorCheck> {
	const result = await probe(command, args);
	if (result.state === "missing") return { name, ok: false, detail: missing };
	if (result.state === "broken") return { name, ok: false, detail: `${command} is installed but does not run: ${result.why}` };
	return { name, ok: true, detail: result.line };
}

/** Checks everything `serve` needs, one line each. Starts nothing and writes nothing (nor does the CLI's `doctor`: it never creates the config file). */
export async function doctor(config: EislerConfig, options: DoctorOptions = {}): Promise<DoctorReport> {
	const checks: DoctorCheck[] = [];
	const major = Number(process.versions.node.split(".")[0]);
	checks.push({ name: "node", ok: major >= 24, detail: major >= 24 ? `v${process.versions.node}` : `Node ${process.versions.node} is too old; Eisler needs Node 24 or newer` });

	const kicad = kicadRunner.createKicadRunner({
		...(config.kicad?.cli === undefined ? {} : { cli: config.kicad.cli }),
		...(config.kicad?.sandboxRoot === undefined ? {} : { sandboxRoot: config.kicad.sandboxRoot }),
	});
	checks.push(
		await kicad.version().then(
			(version): DoctorCheck => ({ name: "kicad", ok: true, detail: `KiCad ${version}` }),
			(error: Error): DoctorCheck => ({ name: "kicad", ok: false, detail: `${error.message.split("\n")[0]} — Eisler needs KiCad 10 through bin/kicad-cli (or "kicad.cli" in the config)` }),
		),
	);
	checks.push(await program("ngspice", "ngspice", ["--version"], "ngspice is not installed (simulations cannot run): install the ngspice package"));
	checks.push(await program("poppler", "pdftotext", ["-v"], "pdftotext / pdftoppm are not installed (datasheets cannot be read): install poppler-utils"));
	// datasheet_page renders greyscale pages with pdftocairo (pdftoppm -gray still writes RGB PNGs).
	checks.push(await program("poppler cairo", "pdftocairo", ["-v"], "pdftocairo is not installed (datasheet page images cannot be made): install poppler-utils"));
	const rsvg = await probe("rsvg-convert", ["--version"]);
	const convert = rsvg.state === "ok" ? undefined : await probe("convert", ["-version"]);
	checks.push(
		rsvg.state === "ok"
			? { name: "svg rasteriser", ok: true, detail: rsvg.line }
			: convert?.state === "ok"
				? { name: "svg rasteriser", ok: true, detail: `${convert.line} (rsvg-convert would give sharper text: install librsvg2-bin)` }
				: { name: "svg rasteriser", ok: false, detail: "neither rsvg-convert nor ImageMagick convert runs (renders for agents cannot be made): install librsvg2-bin" },
	);
	checks.push(await program("git", "git", ["--version"], "git is not installed (libraries and projects are git repositories)"));

	const workspace = resolve(config.workspace ?? defaultWorkspace());
	const blocked = workspaceProblem(config, workspace);
	checks.push({ name: "workspace", ok: blocked === undefined, detail: blocked ?? workspace });

	try {
		checks.push({ name: "fab profile", ok: true, detail: knowledge.fabProfile(config.fab).id });
	} catch (error) {
		checks.push({ name: "fab profile", ok: false, detail: (error as Error).message });
	}

	const setup = await createModelSetup(config.models, options.credentials === undefined ? {} : { credentials: options.credentials });
	const modelProblems = await setup.problems();
	// Not fatal: the server starts, says so in the UI and refuses design runs until this is fixed.
	if (modelProblems.length === 0) {
		const status = await setup.service.status();
		const used = new Set(Object.values(setup.roles).map((role) => role.model.provider));
		const via = status.providers
			.filter((provider) => used.has(provider.id) && provider.configuredVia !== null)
			.map((provider) => `${provider.name}: ${provider.configuredVia === "subscription" ? "subscription sign-in" : "API key from the environment"}`);
		const roles = Object.entries(setup.roles).map(([role, value]) => `${role}=${value.model.provider}/${value.model.modelId}`).join(", ");
		const defaulted = status.rolesFrom === "subscription-default" ? " (defaults for the subscription; change them on the Models page)" : "";
		checks.push({ name: "models", ok: true, detail: `${via.length === 0 ? "" : `${via.join("; ")} — `}${roles}${defaulted}` });
	}
	else for (const problem of modelProblems) checks.push({ name: "models", ok: false, detail: `${problem} — the server starts, but design runs are refused`, optional: true });

	try {
		const plan = await planBind(config.server?.bind, process.env.EISLER_TOKEN);
		const waiting = plan.waitingForTailscale ? " (Tailscale has no address yet; serve will wait for it)" : "";
		checks.push({ name: "bind", ok: true, detail: `${plan.addresses.join(", ") || "none yet"}${waiting}${plan.warnings.length > 0 ? ` — WARNING: ${plan.warnings.join("; ")}` : ""}` });
	} catch (error) {
		if (!(error instanceof BindError)) throw error;
		checks.push({ name: "bind", ok: false, detail: error.message });
	}

	const built = existsSync(resolve(STATIC_DIR, "index.html"));
	checks.push({ name: "frontend", ok: built, detail: built ? STATIC_DIR : `not built (${STATIC_DIR} is missing): run "npm run build:web"; without it only the API is served`, optional: true });

	return { ready: checks.every((check) => check.ok || check.optional === true), runsCanStart: modelProblems.length === 0, checks };
}

export function formatDoctor(report: DoctorReport): string {
	const lines = report.checks.map((check) => `${check.ok ? "ok  " : check.optional === true ? "warn" : "FAIL"}  ${check.name.padEnd(15)} ${check.detail}`);
	lines.push(!report.ready ? "Not ready: fix the lines marked FAIL." : report.runsCanStart ? "Ready." : "Ready to serve. Design runs cannot start until the models are configured.");
	return lines.join("\n");
}
