import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { connect, createServer } from "node:net";
import type { Server } from "node:net";

const HOLDER_ANSWER_MS = 1000;

export interface WorkspaceLock {
	release(): Promise<void>;
}

/** A second process (or a second `compose` in this one) asked for a workspace that is already being served. */
export class WorkspaceLockedError extends Error {}

/**
 * The lock is a Linux abstract-namespace socket named after the workspace's real path. The kernel frees it the
 * moment the holder dies (SIGKILL included), so there is no stale lock file to judge and no window between
 * "is it stale" and "take it". The holder answers a connection with its pid, for the refusal message.
 */
function socketName(realRoot: string): string {
	return `\0eisler-workspace-${createHash("sha256").update(realRoot).digest("hex")}`;
}

function holderPid(name: string): Promise<string | undefined> {
	return new Promise((done) => {
		let text = "";
		const socket = connect({ path: name });
		const finish = (): void => {
			socket.destroy();
			done(/^\d+$/.test(text.trim()) ? text.trim() : undefined);
		};
		socket.setTimeout(HOLDER_ANSWER_MS, finish);
		socket.on("data", (chunk) => (text += chunk.toString()));
		socket.on("end", finish);
		socket.on("error", finish);
	});
}

/**
 * Takes the exclusive lock on a workspace directory (which must exist), or throws `WorkspaceLockedError` naming
 * the process that holds it. One process per workspace: two harnesses on one workspace would both drive the same
 * runs. Linux only; elsewhere it locks nothing and says so through `log`.
 */
export async function lockWorkspace(root: string, log: (line: string) => void = () => undefined): Promise<WorkspaceLock> {
	if (process.platform !== "linux") {
		log(`WARNING: the workspace lock needs Linux; on ${process.platform} nothing stops a second Eisler process on ${root}`);
		return { release: async () => undefined };
	}
	const name = socketName(await realpath(root));
	const server: Server = createServer((socket) => {
		socket.on("error", () => undefined);
		socket.end(`${process.pid}\n`);
	});
	try {
		await new Promise<void>((done, fail) => {
			server.once("error", fail);
			server.listen({ path: name }, done);
		});
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw new Error(`Could not lock the workspace ${root}: ${(error as Error).message}`);
		const pid = await holderPid(name);
		const holder = pid === undefined ? "another Eisler process" : pid === String(process.pid) ? "this process" : `another Eisler process (pid ${pid})`;
		throw new WorkspaceLockedError(`The workspace ${root} is already in use by ${holder}. Only one process may run a workspace: stop that one first, or use the server it runs.`);
	}
	// The lock must not keep a process alive that forgot to release it; it lasts as long as the process anyway.
	server.unref();
	return {
		release: () => new Promise<void>((done) => server.close(() => done())),
	};
}
