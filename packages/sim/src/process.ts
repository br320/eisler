import { spawn } from "node:child_process";

export interface ProcessOptions {
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	readonly timeoutMs: number;
	/** Captured stdout + stderr beyond this many bytes is dropped (the process keeps running). */
	readonly maxOutputBytes: number;
	readonly signal?: AbortSignal;
}

export interface ProcessResult {
	readonly exitCode: number | null;
	/** stdout and stderr interleaved in arrival order. */
	readonly output: string;
	readonly timedOut: boolean;
	readonly aborted: boolean;
	readonly outputTruncated: boolean;
	/** True when the program could not be started because it does not exist (ENOENT). */
	readonly missing: boolean;
	/** Set when the program could not be started for any reason. */
	readonly spawnError?: string;
	/** True when the program exited but something it started still held its output; that process group was killed. */
	readonly leftProcesses: boolean;
}

/** How long after the program exits its output pipes may stay open before whatever holds them is killed. */
const EXIT_GRACE_MS = 1000;

/**
 * Runs a program to completion without a shell. Never rejects: every way of failing is a field of the result.
 *
 * The program runs in its own process group, and a timeout or abort kills the whole group, so processes the program
 * started cannot keep the call waiting. For the same reason the call returns at most `EXIT_GRACE_MS` after the
 * program itself exits, even when a process it left behind still holds its stdout/stderr.
 */
export function runProcess(program: string, args: readonly string[], options: ProcessOptions): Promise<ProcessResult> {
	return new Promise((resolve) => {
		const chunks: Buffer[] = [];
		let bytes = 0;
		let outputTruncated = false;
		let timedOut = false;
		let aborted = false;
		let settled = false;
		let leftProcesses = false;
		let grace: NodeJS.Timeout | undefined;
		const child = spawn(program, [...args], { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
		/** Kills the program and everything it started that stayed in its process group. */
		const killGroup = (): void => {
			try {
				if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
			} catch {
				child.kill("SIGKILL"); // the group is already gone, or the platform has no process groups
			}
		};
		const collect = (chunk: Buffer): void => {
			const room = options.maxOutputBytes - bytes;
			if (room <= 0) {
				outputTruncated = true;
				return;
			}
			const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
			if (kept.length < chunk.length) outputTruncated = true;
			chunks.push(kept);
			bytes += kept.length;
		};
		const abort = (): void => {
			aborted = true;
			killGroup();
		};
		const timer = setTimeout(() => {
			timedOut = true;
			killGroup();
		}, options.timeoutMs);
		const finish = (result: Pick<ProcessResult, "exitCode" | "missing" | "spawnError">): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			clearTimeout(grace);
			options.signal?.removeEventListener("abort", abort);
			resolve({ ...result, output: Buffer.concat(chunks).toString("utf8"), timedOut, aborted, outputTruncated, leftProcesses });
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		child.on("error", (error: NodeJS.ErrnoException) => finish({ exitCode: null, missing: error.code === "ENOENT", spawnError: error.message }));
		child.on("close", (code) => finish({ exitCode: code, missing: false }));
		// "close" waits for every holder of the output pipes. A process the program left behind must not hold the call:
		// after a short grace it is killed with its group and the result is returned without waiting for the pipes.
		child.on("exit", (code) => {
			grace = setTimeout(() => {
				leftProcesses = true;
				killGroup();
				child.stdout.destroy();
				child.stderr.destroy();
				finish({ exitCode: code, missing: false });
			}, EXIT_GRACE_MS);
		});
		if (options.signal?.aborted) abort();
		else options.signal?.addEventListener("abort", abort, { once: true });
	});
}
