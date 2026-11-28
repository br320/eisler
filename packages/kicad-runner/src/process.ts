import { spawn } from "node:child_process";

export interface CommandResult {
	args: string[];
	exitCode: number;
	stdout: string;
	stderr: string;
	durationMs: number;
}

/** A KiCad (or helper) command that failed. `command` holds everything needed to reproduce and diagnose it. */
export class KicadError extends Error {
	readonly command: CommandResult;

	constructor(message: string, command: CommandResult) {
		super(`${message}\n  command: ${command.args.join(" ")}\n  exit code: ${command.exitCode}${describeOutput(command)}`);
		this.name = "KicadError";
		this.command = command;
	}
}

function describeOutput(command: CommandResult): string {
	const text = [command.stderr.trim(), command.stdout.trim()].filter(Boolean).join("\n");
	if (!text) return "";
	const tail = text.split("\n").slice(-12).join("\n    ");
	return `\n  output:\n    ${tail}`;
}

export interface SpawnOptions {
	cwd?: string;
	signal?: AbortSignal;
	timeoutMs: number;
}

/**
 * Runs a program to completion and captures its output. Never rejects for a non-zero exit code (callers judge the
 * result); rejects when the program cannot start, times out, or is aborted.
 */
export function runProcess(program: string, args: string[], options: SpawnOptions): Promise<CommandResult> {
	const started = Date.now();
	const fullArgs = [program, ...args];
	return new Promise((resolve, reject) => {
		const child = spawn(program, args, { cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		let abortReason: string | undefined;
		const result = (exitCode: number): CommandResult => ({ args: fullArgs, exitCode, stdout, stderr, durationMs: Date.now() - started });

		const stop = (reason: string) => {
			abortReason = reason;
			child.kill("SIGTERM");
			setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
		};
		const timer = setTimeout(() => stop(`timed out after ${options.timeoutMs} ms`), options.timeoutMs);
		const onAbort = () => stop("aborted");
		if (options.signal?.aborted) onAbort();
		options.signal?.addEventListener("abort", onAbort, { once: true });
		const cleanup = () => {
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
		};

		child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
		child.on("error", (error) => {
			cleanup();
			reject(new KicadError(`could not start ${program}: ${error.message}`, result(-1)));
		});
		child.on("close", (code) => {
			cleanup();
			if (abortReason) reject(new KicadError(`${program} ${abortReason}`, result(code ?? -1)));
			else resolve(result(code ?? -1));
		});
	});
}

/** Runs at most `limit` jobs at a time, in the order they were queued. */
export class JobQueue {
	private active = 0;
	private readonly waiting: (() => void)[] = [];

	constructor(private readonly limit: number) {
		if (!Number.isInteger(limit) || limit < 1) throw new Error(`concurrency must be a positive integer, got ${limit}`);
	}

	async run<T>(job: () => Promise<T>): Promise<T> {
		if (this.active >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
		else this.active += 1;
		try {
			return await job();
		} finally {
			const next = this.waiting.shift();
			if (next) next();
			else this.active -= 1;
		}
	}
}
