import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createKicadRunner } from "@eisler/kicad-runner";
import { describe, expect, it } from "vitest";

/**
 * The end-to-end proof, run the hard way: the demo is a separate process (the built `eisler demo --auto-gate`),
 * it is killed with SIGKILL in the middle of the routing stage, and a second process on the same workspace must
 * carry the run to a rendered report with no problems. Build first (`npx tsc -b packages/app`).
 */
const here = dirname(fileURLToPath(import.meta.url));
const MAIN = resolve(here, "..", "dist", "main.js");
const WORKSPACE = resolve(here, "..", ".tmp", "test-demo");
const KILL_AT = "stage routing: generating (iteration 1)";

const kicad = await createKicadRunner()
	.version()
	.catch(() => undefined);

function startDemo(): { child: ChildProcess; output: () => string; exit: Promise<number | null> } {
	const child = spawn(process.execPath, [MAIN, "demo", "--workspace", WORKSPACE, "--auto-gate"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, EISLER_DEMO_TRACE: "" } });
	let text = "";
	child.stdout?.on("data", (chunk: Buffer) => (text += chunk.toString()));
	child.stderr?.on("data", (chunk: Buffer) => (text += chunk.toString()));
	return { child, output: () => text, exit: new Promise((done) => child.on("exit", (code) => done(code))) };
}

describe.skipIf(kicad === undefined)("eisler demo --auto-gate", () => {
	it("runs every stage through the HTTP server and survives SIGKILL in the middle of routing", { timeout: 20 * 60_000 }, async () => {
		expect(existsSync(MAIN), `${MAIN} is missing: run "npx tsc -b packages/app" first`).toBe(true);
		await rm(WORKSPACE, { recursive: true, force: true });

		const first = startDemo();
		const killed = await new Promise<boolean>((done) => {
			const poll = setInterval(() => {
				if (!first.output().includes(KILL_AT)) return;
				clearInterval(poll);
				// A moment into the stage, so the kill lands among the generator's tool calls.
				setTimeout(() => done(first.child.kill("SIGKILL")), 400);
			}, 50);
			void first.exit.then(() => {
				clearInterval(poll);
				done(false);
			});
		});
		expect(killed, `the demo ended before routing:\n${first.output()}`).toBe(true);
		await first.exit;
		expect(first.output()).toContain("Gate approved through the API");
		expect(first.output()).not.toContain("Run completed");

		const second = startDemo();
		const code = await second.exit;
		const output = second.output();
		expect(output, output).toContain("continuing it");
		expect(output, output).toContain("stage report: passed");
		expect(output, output).toContain("No problems");
		expect(output).not.toContain("PROBLEM:");
		expect(code).toBe(0);
	});
});
