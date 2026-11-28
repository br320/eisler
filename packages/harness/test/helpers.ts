import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { AssistantMessage, FauxProviderHandle, Message } from "@earendil-works/pi-ai";
import { AGENT_ROLES, workspacePaths } from "@eisler/contracts";
import type { AgentRole, CheckDefinition, CheckResult, RunEvent, RunState, StageRequirement, ToolPackage, WorkspacePaths } from "@eisler/contracts";
import { createHarness } from "../src/index.js";
import type { EislerHarness, HarnessOptions, RoleConfig } from "../src/index.js";

const TMP = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".tmp");

const created: string[] = [];

export async function freshWorkspace(name: string): Promise<WorkspacePaths> {
	const root = `${TMP}/${name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	await mkdir(root, { recursive: true });
	created.push(root);
	return workspacePaths(root);
}

/** Removes the workspaces this test file created (call after the harness is closed). */
export async function removeWorkspaces(): Promise<void> {
	for (const root of created.splice(0)) await rm(root, { recursive: true, force: true });
}

/** What a scripted agent is shown on each model request. */
export interface Turn {
	readonly last: Message;
	/** Text of the last message (user input or tool result). */
	readonly text: string;
	readonly messages: readonly Message[];
	/** Everything in the request, serialised: system prompt, tool declarations and transcript. */
	readonly raw: string;
	/** Number of this request for the role, starting at 1. */
	readonly call: number;
	readonly signal: AbortSignal | undefined;
}

export type Brain = (turn: Turn) => AssistantMessage | Promise<AssistantMessage>;

export const say = (text: string): AssistantMessage => fauxAssistantMessage([fauxText(text)]);
export const call = (...calls: [name: string, args: Record<string, unknown>][]): AssistantMessage =>
	fauxAssistantMessage(calls.map(([name, args]) => fauxToolCall(name, args as never)), { stopReason: "toolUse" });

function messageText(message: Message): string {
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((part: { type?: string; text?: string }) => (part.type === "text" ? (part.text ?? "") : "")).join("\n");
}

export interface Faux {
	readonly models: ReturnType<typeof createModels>;
	readonly roles: Record<AgentRole, RoleConfig>;
	readonly handles: Record<AgentRole, FauxProviderHandle>;
	/** Requests each role has received so far, in order. */
	readonly seen: Record<AgentRole, Turn[]>;
}

/** One faux provider per role (so concurrent conversations never share a response queue), each driven by a brain. */
export function fauxModels(brains: Partial<Record<AgentRole, Brain>>, pace: { tokensPerSecond?: number } = {}): Faux {
	const models = createModels();
	const roles = {} as Record<AgentRole, RoleConfig>;
	const handles = {} as Record<AgentRole, FauxProviderHandle>;
	const seen = {} as Record<AgentRole, Turn[]>;
	for (const role of AGENT_ROLES) {
		const handle = fauxProvider({ provider: `faux-${role}`, ...pace });
		models.setProvider(handle.provider);
		handles[role] = handle;
		roles[role] = { model: { provider: `faux-${role}`, modelId: handle.getModel().id } };
		seen[role] = [];
		const brain = brains[role] ?? (() => say(`(${role} has no script)`));
		const step = (context: { messages: Message[] }, options: { signal?: AbortSignal } | undefined) => {
			const last = context.messages.at(-1) as Message;
			const turn: Turn = { last, text: messageText(last), messages: context.messages, raw: JSON.stringify(context.messages), call: seen[role].length + 1, signal: options?.signal };
			seen[role].push(turn);
			return brain(turn);
		};
		handle.setResponses(Array.from({ length: 300 }, () => step));
	}
	return { models, roles, handles, seen };
}

export async function makeHarness(workspace: WorkspacePaths, faux: Faux, options: Partial<HarnessOptions> & { stages: readonly StageRequirement[] }): Promise<EislerHarness> {
	return createHarness({
		workspace,
		models: faux.models,
		roles: faux.roles,
		toolPackages: [],
		checks: [],
		storage: "memory",
		...options,
	});
}

/** Collects a project's events and waits for run states. */
export function watch(harness: EislerHarness, slug: string) {
	const events: RunEvent[] = [];
	const waiters: (() => void)[] = [];
	const unsubscribe = harness.subscribe(slug, (event) => {
		events.push(event);
		for (const wake of waiters.splice(0)) wake();
	});
	async function until(predicate: (state: RunState) => boolean, what: string, timeoutMs = 30_000): Promise<RunState> {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const state = await harness.getRun(slug);
			if (predicate(state)) return state;
			if (state.status === "failed") throw new Error(`Run failed while waiting for ${what}: ${state.detail}`);
			if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}; state: ${JSON.stringify(state, null, 1)}`);
			await new Promise<void>((wake) => {
				const timer = setTimeout(wake, 100);
				waiters.push(() => {
					clearTimeout(timer);
					wake();
				});
			});
		}
	}
	const stageStatuses = (key: string): string[] => {
		const out: string[] = [];
		for (const event of events) if (event.type === "stage" && event.stage.key === key && out.at(-1) !== event.stage.status) out.push(event.stage.status);
		return out;
	};
	return { events, until, stageStatuses, unsubscribe };
}

export async function readJsonFile<T>(path: string): Promise<T> {
	return JSON.parse(await readFile(path, "utf8")) as T;
}

export async function listDir(path: string): Promise<string[]> {
	return (await readdir(path).catch(() => [])).sort();
}

export async function git(root: string, ...args: string[]): Promise<string> {
	const { stdout } = await promisify(execFile)("git", args, { cwd: root, env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) } });
	return stdout.trim();
}

/** A stage with one text artifact the scripted generator writes with `write_file`. */
export function simpleStage(stage: StageRequirement["stage"], pattern: string, extra: Partial<StageRequirement> = {}): StageRequirement {
	return {
		stage,
		title: stage,
		artifacts: [{ pattern, kind: "other", description: `${stage} artifact` }],
		checks: ["harness.artifacts"],
		critics: [],
		maxIterations: 3,
		...extra,
	};
}

export function fakeCheck(id: string, run: () => "pass" | "fail" | "error"): CheckDefinition {
	return {
		id,
		title: id,
		description: "test check",
		run: async (): Promise<CheckResult> => {
			const status = run();
			const issues = status === "pass" ? [] : [{ code: "test-problem", severity: "error" as const, message: `${id} says no` }];
			return { checkId: id, title: id, status, summary: status === "pass" ? "ok" : `${id} says no`, issues, counts: { error: issues.length, warning: 0, info: 0, excluded: 0 }, startedAt: new Date().toISOString(), durationMs: 1 };
		},
	};
}

/** The stage key a generator brief or continue message is about. */
export function stageKeyOf(text: string): string {
	return /\(([a-z-]+(?::[a-z0-9-]+)?), iterations/.exec(text)?.[1] ?? /\(([a-z-]+(?::[a-z0-9-]+)?)\) is not accepted/.exec(text)?.[1] ?? "";
}

export type { ToolPackage };
