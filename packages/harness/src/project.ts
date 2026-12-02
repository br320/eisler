import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	AgentDoc,
	ConversationIdle,
	GenerationTask,
	Harness,
	LiveDoc,
	MemoryStorage,
	configure,
	createRegistry,
	defineExtension,
	hook,
	hookTask,
} from "@earendil-works/pi-durable";
import type { AgentChange, Conversation, ConversationId, EntryRecord, LiveState, Observation, Storage, TaskId, ToolRegistration } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { isOwnerWaiver, libraryPaths, waiverKey } from "@eisler/contracts";
import type {
	AgentIdentity,
	AgentLive,
	AgentRole,
	AnyAgentDelegate,
	AnyEislerTool,
	DecisionEntry,
	Escalation,
	EscalationResolution,
	Feedback,
	GateDecision,
	LibraryWaiverTarget,
	NewFeedback,
	ProjectPaths,
	ReviewDespiteChecksChange,
	RunEvent,
	RunState,
	StageId,
	StageState,
	TranscriptItem,
} from "@eisler/contracts";
import { rolePrompt } from "@eisler/knowledge";
import { PROJECT_GITIGNORE, openVersionStore, writeJson } from "@eisler/store";
import { defaultToolPolicy, toPiTool } from "./adapter.js";
import type { ToolContextResolver } from "./adapter.js";
import { createBuiltinTools } from "./builtin-tools.js";
import { DEFAULT_CONTEXT_TARGET_TOKENS, maskStaleContext } from "./context.js";
import { createHarnessChecks } from "./checks.js";
import { toDelegateTool } from "./delegates.js";
import { EislerAgentDoc, EscalationSignal, GateSignal, RunDoc } from "./docs.js";
import type { EscalationDocState, RunDocState } from "./docs.js";
import { humanDecision } from "./escalations.js";
import { createGateTasks, stageCostUsd } from "./gate-task.js";
import { LiveTracker } from "./live.js";
import { createFeedback, describeFeedback, logDecision, updateFeedback } from "./project-files.js";
import { createRunTask } from "./run-task.js";
import type { QueuedStage, RunTaskInput } from "./run-task.js";
import { HARNESS_IDENTITY, agentDoc, findStage, identityOf, isoTime, noteToolResult, runDoc } from "./runtime.js";
import type { ProjectContext } from "./runtime.js";
import { createStageTask } from "./stage-task.js";
import { createFeatureTask } from "./feature-task.js";
import { DEFAULT_STAGES, isUnder, itemArtifactRoots, owningStage, parseStageKey, stageDirName } from "./stages.js";
import type { HarnessOptions, RoleChange, RoleConfig } from "./types.js";

const ctx = BACKGROUND_CONTEXT;
const ACTIVE_RUN: readonly RunState["status"][] = ["running", "awaiting-gate", "awaiting-human"];

export const RUN_STATE_FILE = "run-state.json";
/** Append-only project logs whose lines are whole entries: a per-feature stage's commit takes them as they are. */
const SHARED_LOGS = ["decisions/log.jsonl", "metrics/stages.jsonl", "feedback"];

/** The contract view of the run document: the same data without the harness's own bookkeeping. */
export function toRunState(doc: Readonly<RunDocState>, slug: string, fallbackTime: string): RunState {
	const { runTaskId: _task, escalationCount: _count, pending: _pending, escalation, escalationQueue, ...state } = JSON.parse(JSON.stringify(doc)) as RunDocState;
	const shown = (entry: EscalationDocState): Escalation => {
		const { taskId: _owner, ...rest } = entry;
		return rest;
	};
	return {
		...state,
		...(escalation === undefined ? {} : { escalation: shown(escalation) }),
		...(escalationQueue === undefined || escalationQueue.length === 0 ? {} : { escalationQueue: escalationQueue.map(shown) }),
		project: state.project === "" ? slug : state.project,
		updatedAt: state.updatedAt === "" ? fallbackTime : state.updatedAt,
	};
}

interface ContentPart {
	readonly type?: string;
	readonly text?: string;
	readonly thinking?: string;
	readonly name?: string;
	readonly arguments?: unknown;
}

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return (content as readonly ContentPart[])
		.map((part) => (part.type === "text" ? (part.text ?? "") : part.type === "toolCall" ? `[tool call ${part.name} ${JSON.stringify(part.arguments)}]` : part.type === "image" ? "[image]" : ""))
		.filter((text) => text !== "")
		.join("\n");
}

/** The entry as text. An assistant entry also says what the model reasoned and whether the answer was cut off. */
function entryText(entry: EntryRecord): Omit<TranscriptItem, "entryId"> {
	const message = entry.model?.[0];
	if (message === undefined) return { role: "system", text: entry.kind };
	const at = typeof message.timestamp === "number" ? { at: isoTime(message.timestamp) } : {};
	if (message.role === "user") return { role: "user", text: contentText(message.content), ...at };
	if (message.role === "assistant") {
		const thinking = (message.content as readonly ContentPart[])
			.filter((part) => part.type === "thinking" && (part.thinking ?? "") !== "")
			.map((part) => part.thinking)
			.join("\n\n");
		return {
			role: "assistant",
			text: contentText(message.content),
			...at,
			...(thinking === "" ? {} : { thinking }),
			...(message.stopReason === "aborted" ? { interrupted: true } : {}),
			...(message.stopReason === "error" ? { error: message.errorMessage ?? "The model request failed" } : {}),
		};
	}
	if (message.role === "toolResult") return { role: "tool", text: contentText(message.content), tool: { name: message.toolName, isError: message.isError }, ...at };
	return { role: "system", text: contentText((message as { content?: unknown }).content) || entry.kind };
}

/** One opened project: its pi durable harness, the tasks and tools bound to its paths, and its event stream. */
export class ProjectRuntime {
	readonly #context: ProjectContext;
	readonly #harness: Harness;
	readonly #root: Conversation;
	readonly #runTask: ReturnType<typeof createRunTask>;
	readonly #listeners: Set<(event: RunEvent) => void>;
	#latest: Readonly<RunDocState>;
	#emitted = new Map<string, string>();
	#emittedRun = "";
	#flushScheduled = false;
	#writes: Promise<void> = Promise.resolve();
	#observation: Observation<Readonly<RunDocState>> | undefined;
	readonly #activity = new Map<number, { readonly role: AgentRole; readonly stageKey: string; readonly tracker: LiveTracker; detach(): void }>();
	#stateChangedAt = 0;
	#closed = false;

	private constructor(context: ProjectContext, harness: Harness, root: Conversation, runTask: ReturnType<typeof createRunTask>, listeners: Set<(event: RunEvent) => void>, latest: Readonly<RunDocState>) {
		this.#context = context;
		this.#harness = harness;
		this.#root = root;
		this.#runTask = runTask;
		this.#listeners = listeners;
		this.#latest = latest;
	}

	static async open(options: HarnessOptions, project: ProjectPaths, listeners: Set<(event: RunEvent) => void>): Promise<ProjectRuntime> {
		const stages = options.stages ?? DEFAULT_STAGES;
		const policy = options.toolPolicy ?? defaultToolPolicy;
		const now = options.now ?? Date.now;
		const report = (kind: string, message: string): void => {
			try {
				options.onReport?.({ kind, message });
			} catch {
				// A reporting callback must never break the run.
			}
		};
		const emit = (event: RunEvent): void => {
			for (const listener of listeners) {
				try {
					listener(event);
				} catch (error) {
					report("listener-error", (error as Error).message);
				}
			}
		};
		const versions = openVersionStore(project.root, { gitignore: [...PROJECT_GITIGNORE] });
		const domainTools = new Map<string, AnyEislerTool>();
		const delegates = new Map<string, AnyAgentDelegate>();
		for (const pkg of options.toolPackages) {
			for (const tool of pkg.tools) domainTools.set(tool.name, tool);
			for (const delegate of pkg.delegates ?? []) delegates.set(delegate.name, delegate);
		}
		const tools = new Map<string, ToolRegistration>();
		const extensions: ProjectContext["extensions"] = {};
		let builtinRoles: (name: string) => readonly AgentRole[] = () => [];
		let runtime: ProjectRuntime | undefined;
		let openedHarness: Harness | undefined;

		/**
		 * Compaction of a generator conversation: back to the configured target size on every large-window model (any
		 * model a role may be switched to), keeping the last 40k tokens verbatim. Configured overrides win.
		 */
		const generatorCompaction = (): NonNullable<AgentChange["compaction"]> => {
			const target = options.limits?.contextTargetTokens ?? DEFAULT_CONTEXT_TARGET_TOKENS;
			const computed: Record<string, { reserveTokens: number; backgroundTokens: number }> = {};
			try {
				const models = typeof options.models === "function" ? options.models() : options.models;
				for (const model of models.getModels()) {
					if (model.contextWindow > target + 32_768) computed[`${model.provider}/${model.id}`] = { reserveTokens: model.contextWindow - target, backgroundTokens: 60_000 };
				}
			} catch (error) {
				report("compaction-settings", `The model catalog could not be read for compaction thresholds: ${(error as Error).message}`);
			}
			const modelOverrides = { ...computed, ...(options.limits?.compactionModelOverrides ?? {}) };
			return { enabled: true, keepRecentTokens: 80_000, ...(Object.keys(modelOverrides).length > 0 ? { modelOverrides } : {}) };
		};

		const context: ProjectContext = {
			options,
			project,
			library: libraryPaths(options.workspace),
			stages,
			checks: new Map([...createHarnessChecks(stages), ...options.checks].map((check) => [check.id, check])),
			versions,
			limits: { ...options.limits, criticAttempts: options.limits?.criticAttempts ?? 2, generatorContinues: options.limits?.generatorContinues ?? 2 },
			delegates,
			now,
			iso: () => isoTime(now()),
			emit,
			report,
			requirement: (stage) => {
				const requirement = stages.find((s) => s.stage === stage);
				if (requirement === undefined) throw new Error(`The stage table has no stage "${stage}"`);
				return requirement;
			},
			modelOf: (role) => `${options.roles[role].model.provider}/${options.roles[role].model.modelId}`,
			agentChange: (role, stage, only) => {
				const config = options.roles[role];
				if (config === undefined) throw new Error(`No model is configured for role "${role}"`);
				const names =
					only ??
					[...tools.keys()].filter((name) => {
						const domain = domainTools.get(name);
						if (domain !== undefined) return policy(role, stage, domain);
						return delegates.has(name) ? role === "generator" : builtinRoles(name).includes(role);
					});
				const selected: ToolRegistration[] = [];
				for (const name of names) {
					const tool = tools.get(name);
					if (tool === undefined) report("unknown-tool", `Role ${role} was to be offered tool "${name}", which is not registered`);
					else selected.push(tool);
				}
				const { workflow, domain, generator } = extensions;
				if (workflow === undefined || domain === undefined || generator === undefined) throw new Error("Extensions are not assembled yet");
				const change: AgentChange = {
					model: config.model,
					thinkingLevel: config.thinkingLevel ?? null,
					maxTurns: config.maxTurns ?? null,
					tools: selected,
					extensions: role === "generator" ? [workflow, domain, generator] : [workflow, domain],
					instructions: rolePrompt(role),
					compaction: role === "generator" ? generatorCompaction() : null,
				};
				return change;
			},
			tools,
			commitRepository: (message, author: AgentIdentity = HARNESS_IDENTITY) => versions.commit({ message, author }),
			stageScope: async (stageKey) => {
				const { stage, item } = parseStageKey(stageKey);
				const requirement = stages.find((s) => s.stage === stage);
				if (item === undefined || requirement?.perFeature !== true) return undefined;
				const owned = (await options.ownedPaths?.(project, stageKey)) ?? [];
				const inputs = [...itemArtifactRoots(requirement, project.slug, item), ...owned];
				const dir = stageDirName(stageKey);
				return { inputs, commit: [...inputs, `checks/${dir}`, `reviews/${dir}`, ...SHARED_LOGS] };
			},
			commitStage: async (stageKey, message, author) => {
				const scope = await context.stageScope(stageKey);
				return versions.commit({ message, author, ...(scope === undefined ? {} : { paths: scope.commit }) });
			},
			maxParallelAgents: () => {
				const setting = options.maxParallelAgents;
				const value = typeof setting === "function" ? setting() : (setting ?? 1);
				return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 1;
			},
			latestRun: () => runtime?.document,
			compact: async (conversationId, instructions) => {
				const conversation = await openedHarness?.conversation(conversationId as ConversationId, ctx);
				if (conversation === undefined) return false;
				await conversation.compact(instructions, ctx);
				return true;
			},
			extensions,
		};

		const resolve: ToolContextResolver = async (api, callContext) => {
			const agent = await api.snapshot(EislerAgentDoc, api.conversationId, callContext);
			if (agent === undefined || agent.role === "") throw new Error("This conversation is not an Eisler agent");
			return {
				context: {
					project,
					library: context.library,
					stageKey: agent.stageKey,
					caller: identityOf(agent, api.conversationId),
					...(agent.delegatedBy === undefined ? {} : { delegatedBy: agent.delegatedBy }),
				},
				onResult: async ({ tool, isError, message, changed }) => {
					if (changed.length > 0) emit({ type: "artifacts", changed });
					await api.commit(async (tx) => {
						noteToolResult(await agentDoc(tx, api.conversationId), { tool, isError, ...(message === undefined ? {} : { message }), changed: changed.map((ref) => ref.path) });
					}, callContext);
				},
			};
		};

		const builtin = createBuiltinTools(context);
		builtinRoles = builtin.rolesOf;
		const adapted = [...domainTools.values()].map((tool) => toPiTool(tool, resolve));
		const delegateTools = [...delegates.values()].map((delegate) => toDelegateTool(delegate, context));
		for (const tool of [...builtin.tools, ...adapted, ...delegateTools]) {
			if (tools.has(tool.name)) throw new Error(`Two tools are named "${tool.name}"; tool names must be unique across packages`);
			tools.set(tool.name, tool);
		}

		const { ReviewGateTask, BudgetGuardTask } = createGateTasks(context);
		const StageTask = createStageTask(context);
		const FeatureTask = createFeatureTask(context, StageTask);
		const RunTask = createRunTask(context, StageTask, FeatureTask);
		extensions.workflow = defineExtension({ name: "eisler-workflow", tools: builtin.tools, tasks: [RunTask, StageTask, FeatureTask, ReviewGateTask, BudgetGuardTask] });
		extensions.domain = defineExtension({ name: "eisler-domain", tools: [...adapted, ...delegateTools] });
		extensions.generator = defineExtension({
			name: "eisler-generator",
			hooks: [
				hook(GenerationTask, {
					// Stale, re-fetchable tool output is masked per request; the stored history is unchanged.
					beforeRequest: (request) => {
						const messages = maskStaleContext(request.messages);
						return messages === request.messages ? undefined : { messages };
					},
					onYield: async () => ({ kind: "tasks", tasks: [hookTask(ReviewGateTask, null)] }),
					afterTools: async (_assistant, _results, api, hookContext) => {
						const limit = context.limits.stageCostUsd;
						if (limit === undefined) return undefined;
						const cost = await stageCostUsd(api, api.conversationId, hookContext);
						return cost >= limit ? { tasks: [hookTask(BudgetGuardTask, null)] } : undefined;
					},
				}),
			],
		});
		const registry = createRegistry();
		registry.install(extensions.workflow);
		registry.install(extensions.domain);
		registry.install(extensions.generator);

		let storage: Storage;
		if (options.storage === "memory") storage = new MemoryStorage();
		else {
			await mkdir(dirname(project.runDatabase), { recursive: true });
			storage = await openNodeSqliteStorage(project.runDatabase);
		}
		const harness = await Harness.open(
			storage,
			{
				models: options.models,
				registry,
				settings: { extensions: [extensions.workflow, extensions.domain] },
				now,
				onReport: (piReport) => {
					const message = piReport.error instanceof Error ? piReport.error.message : String(piReport.error);
					const faulted = "task" in piReport ? piReport.task : undefined;
					const task = faulted === undefined ? "" : ` (${faulted.kind} #${faulted.id})`;
					report(piReport.kind, `${message}${task}`);
					if (piReport.kind === "task_faulted" && faulted?.kind === "eisler.run") void runtime?.fail(`The run task faulted: ${message}`);
				},
			},
			ctx,
		);
		openedHarness = harness;
		const root = await harness.root(ctx);
		await versions.init();
		const latest = await harness.commit(async (tx) => {
			const run = await tx.doc(RunDoc);
			if (run.project === "") {
				run.project = project.slug;
				run.updatedAt = context.iso();
			}
			return JSON.parse(JSON.stringify(run)) as RunDocState;
		}, ctx);
		runtime = new ProjectRuntime(context, harness, root, RunTask, listeners, latest);
		// Roles may have changed while the project was closed (config edited, service restarted mid-run).
		await runtime.followRoles().catch((error: Error) => report("roles-follow-failed", `${project.slug}: ${error.message}`));
		await runtime.#observe();
		harness.resume();
		return runtime;
	}

	/** The newest run document (harness bookkeeping included). */
	get document(): Readonly<RunDocState> {
		return this.#latest;
	}

	/** The run state with what the agents are doing at this moment. */
	get state(): RunState {
		return this.#withLive(this.#stored());
	}

	/** The run document as the contract's run state: what is compared, announced on change and written to disk. */
	#stored(): RunState {
		return toRunState(this.#latest, this.#context.project.slug, this.#context.iso());
	}

	#withLive(state: RunState): RunState {
		const live: AgentLive[] = [];
		let lastActivityAt = Math.max(Date.parse(state.updatedAt) || 0, this.#stateChangedAt);
		for (const { tracker } of this.#activity.values()) {
			const current = tracker.current;
			if (current !== undefined) live.push(current);
			lastActivityAt = Math.max(lastActivityAt, tracker.lastActivityAt);
		}
		return { ...state, live, lastActivityAt: isoTime(lastActivityAt) };
	}

	get stages() {
		return this.#context.stages;
	}

	// ---- events ----------------------------------------------------------------------------------------------

	async #observe(): Promise<void> {
		this.#emittedRun = JSON.stringify(this.#stored());
		for (const stage of this.#latest.stages) this.#emitted.set(stage.key, JSON.stringify(stage));
		this.#observation = await this.#harness.observeDoc(
			RunDoc,
			{
				advance: (call) => {
					if (call.kind !== "value") return;
					this.#latest = call.value;
					if (this.#flushScheduled) return;
					this.#flushScheduled = true;
					queueMicrotask(() => this.#flush());
				},
				end: () => undefined,
			},
			ctx,
		);
		if (this.#observation !== undefined) this.#latest = this.#observation.value;
		// Attached before the project is handed out, so the first state a client reads after a restart is live.
		await Promise.all(this.#syncActivity(this.#stored()));
	}

	/** Turns the newest run document into `run`, `stage`, `gate` and `escalation` events and the state snapshot file. */
	#flush(): void {
		this.#flushScheduled = false;
		const state = this.#stored();
		const serialized = JSON.stringify(state);
		if (serialized === this.#emittedRun) return;
		this.#stateChangedAt = this.#context.now();
		const previous = this.#emittedRun === "" ? undefined : (JSON.parse(this.#emittedRun) as RunState);
		this.#emittedRun = serialized;
		for (const stage of state.stages) {
			const text = JSON.stringify(stage);
			if (this.#emitted.get(stage.key) === text) continue;
			this.#emitted.set(stage.key, text);
			this.#context.emit({ type: "stage", stage });
		}
		if (state.gate !== undefined && JSON.stringify(state.gate) !== JSON.stringify(previous?.gate)) this.#context.emit({ type: "gate", open: state.gate.open, round: state.gate.round });
		if (state.escalation !== undefined && state.escalation.id !== previous?.escalation?.id) this.#context.emit({ type: "escalation", escalation: state.escalation });
		this.#syncActivity(state);
		this.#context.emit({ type: "run", state: this.#withLive(state) });
		this.#writes = this.#writes
			.then(() => writeJson(`${this.#context.project.state}/${RUN_STATE_FILE}`, state))
			.catch((error: Error) => this.#context.report("run-state-write", error.message));
	}

	/** Follows the live state of the conversations the run document lists as active. */
	#syncActivity(state: RunState): Promise<void>[] {
		const active = new Map<number, { role: AgentRole; stageKey: string }>();
		for (const stage of state.stages) for (const c of stage.conversations) if (c.active) active.set(c.conversationId, { role: c.role, stageKey: stage.key });
		for (const [id, watch] of this.#activity) {
			if (active.has(id)) continue;
			this.#activity.delete(id);
			watch.detach();
			watch.tracker.stop();
			this.#context.emit({ type: "activity", activity: { conversationId: id, role: watch.role, stageKey: watch.stageKey, kind: "idle" } });
		}
		const attaching: Promise<void>[] = [];
		for (const [id, { role, stageKey }] of active) {
			if (this.#activity.has(id) || this.#closed) continue;
			attaching.push(this.#watchConversation(id, role, stageKey));
		}
		return attaching;
	}

	#watchConversation(conversationId: number, role: AgentRole, stageKey: string): Promise<void> {
		const tracker = new LiveTracker({
			conversationId,
			role,
			stageKey,
			now: this.#context.now,
			onLive: (live) => this.#context.emit({ type: "live", live }),
			onActivity: (activity) => this.#context.emit({ type: "activity", activity }),
		});
		let attached: { detach(): void } | undefined;
		let detached = false;
		let advanced = false;
		this.#activity.set(conversationId, {
			role,
			stageKey,
			tracker,
			detach: () => {
				detached = true;
				attached?.detach();
			},
		});
		const liveOf = (view: { readonly docs: { readonly [name: string]: unknown } }): LiveState | undefined => view.docs["pi.live"] as LiveState | undefined;
		return this.#harness
			.observeConversation(
				conversationId as ConversationId,
				{
					advance: (call) => {
						if (call.kind !== "value") return;
						advanced = true;
						tracker.update(liveOf(call.value));
					},
					end: () => undefined,
				},
				ctx,
				{ min: 1, max: 2 },
			)
			.then(
				(observation) => {
					attached = observation;
					if (detached) return observation.detach();
					// What the conversation was doing when the watch attached (after a restart: mid-request, mid-tool).
					if (!advanced) tracker.update(liveOf(observation.value), true);
				},
				(error: Error) => this.#context.report("activity-watch", error.message),
			);
	}

	// ---- run control -----------------------------------------------------------------------------------------

	async start(options: { fromStage?: StageId } = {}): Promise<RunState> {
		const { stages } = this.#context;
		const all: QueuedStage[] = stages.map((s) => ({ stage: s.stage }));
		await this.#harness.commit(async (tx) => {
			const run = await runDoc(tx, this.#context);
			if (ACTIVE_RUN.includes(run.status)) return;
			let input: RunTaskInput;
			if (options.fromStage !== undefined) {
				const index = stages.findIndex((s) => s.stage === options.fromStage);
				if (index < 0) throw new Error(`The stage table has no stage "${options.fromStage}"`);
				const queue = all.slice(index).map((entry) => ({ ...entry, force: true }));
				const passesGate = queue.some((entry) => entry.stage === "gate");
				input = { queue, round: passesGate ? (run.gate?.round ?? 0) + 1 : (run.gate?.round ?? 1), skipPassed: false };
			} else if (run.status === "completed") {
				return;
			} else if (run.pending !== undefined) {
				// A stopped or failed run: the same queue, notes and gate round the run task last recorded.
				input = { queue: run.pending.queue.map((entry) => ({ ...entry })), round: run.pending.round, skipPassed: true };
			} else {
				input = { queue: all, round: run.gate?.round ?? 1, skipPassed: run.status !== "idle" };
			}
			run.pending = { queue: input.queue.map((entry) => ({ ...entry })), round: input.round };
			const taskId = await tx.createTask(this.#runTask, input, { ownership: { kind: "conversation" }, conversationId: this.#root.id });
			run.runTaskId = taskId;
			run.status = "running";
			run.startedAt = this.#context.iso();
			delete run.detail;
			delete run.escalation;
			delete run.escalationQueue;
		}, ctx);
		this.#harness.resume();
		return this.#snapshot();
	}

	async stop(): Promise<RunState> {
		const taskId = this.#latest.runTaskId;
		if (taskId !== undefined && ACTIVE_RUN.includes(this.#latest.status)) {
			await this.#harness.abortTask(taskId as TaskId, ctx);
			await this.#harness.waitForTask(taskId as TaskId, ctx);
		}
		await this.#harness.commit(async (tx) => {
			const run = await runDoc(tx, this.#context);
			if (ACTIVE_RUN.includes(run.status)) run.status = "stopped";
		}, ctx);
		return this.#snapshot();
	}

	/** Marks the run failed; used when the run task itself faults. */
	async fail(detail: string): Promise<void> {
		if (this.#closed) return;
		await this.#harness.commit(async (tx) => {
			const run = await runDoc(tx, this.#context);
			run.status = "failed";
			run.detail = detail;
		}, ctx);
	}

	/**
	 * Moves every live conversation of the run to its role's current model and thinking level; pi durable applies
	 * it from the conversation's next request (a request already prepared keeps its model; a retry prepares again).
	 * With `changes`, logs each as a human decision while a run is active. Returns how many conversations moved.
	 * Idempotent: a conversation already on its role's model is left alone, and a decision key names the change.
	 */
	async followRoles(changes: readonly RoleChange[] = [], at: string = this.#context.iso()): Promise<number> {
		const { options } = this.#context;
		const moved = await this.#harness.commit(async (tx) => {
			const run = await tx.doc(RunDoc);
			let count = 0;
			for (const stage of run.stages) {
				for (const listed of stage.conversations) {
					const role = options.roles[listed.role] as RoleConfig | undefined;
					if (!listed.active || role === undefined) continue;
					const id = listed.conversationId as ConversationId;
					const stored = await tx.doc(AgentDoc, id);
					// A running generator follows the current compaction policy too, not the one it was created with.
					if (listed.role === "generator") {
						const current = this.#context.agentChange("generator", stage.stage);
						const compaction = current.compaction ?? null;
						const instructions = current.instructions ?? null;
						if (JSON.stringify(stored.compaction ?? null) !== JSON.stringify(compaction) || (stored.instructions ?? null) !== instructions) {
							await configure(tx, id, { compaction, instructions });
							count += 1;
						}
					}
					if (stored.model?.provider === role.model.provider && stored.model.modelId === role.model.modelId && stored.thinkingLevel === role.thinkingLevel) continue;
					await configure(tx, id, { model: role.model, thinkingLevel: role.thinkingLevel ?? null });
					(await agentDoc(tx, listed.conversationId)).model = this.#context.modelOf(listed.role);
					count += 1;
				}
			}
			return count;
		}, ctx);
		if (moved > 0) this.#context.report("roles-followed", `${this.#context.project.slug}: ${moved} live conversation(s) moved to their role's current model`);
		if (changes.length > 0 && ACTIVE_RUN.includes(this.#latest.status)) await this.#logRoleChanges(changes, at);
		return moved;
	}

	async #logRoleChanges(changes: readonly RoleChange[], at: string): Promise<void> {
		const stageKey = this.#latest.currentStage ?? "run";
		const name = (config: RoleConfig): string => `${config.model.provider}/${config.model.modelId}${config.thinkingLevel === undefined ? "" : ` (thinking ${config.thinkingLevel})`}`;
		for (const { role, from, to } of changes) {
			const switched = `${role} switched from ${name(from)} to ${name(to)}`;
			const { entry, created } = await logDecision(
				this.#context.project,
				{
					key: `model-switch:${role}:${name(from)}->${name(to)}:${at}`,
					kind: "human",
					stageKey,
					title: switched,
					decision: `${switched} at stage ${stageKey}`,
					rationale: "The owner changed the role's model while the run was active. Every live conversation of the role uses the new model from its next request; usage lines name the model of each request.",
					author: { role: "human" },
				},
				at,
			);
			if (created) this.#context.emit({ type: "decision", entry });
		}
	}

	async #snapshot(): Promise<RunState> {
		const doc = await this.#harness.snapshot(RunDoc, ctx);
		if (doc !== undefined) this.#latest = doc;
		return this.state;
	}

	async decideGate(decision: GateDecision): Promise<{ accepted: boolean; reason?: string }> {
		const { runTaskId, gate } = this.#latest;
		if (runTaskId === undefined || gate === undefined) return { accepted: false, reason: "no-gate" };
		if (decision.round !== gate.round) return { accepted: false, reason: "wrong-round" };
		if (decision.action !== "approve" && decision.action !== "redirect") return { accepted: false, reason: "invalid" };
		const value = {
			round: decision.round,
			action: decision.action,
			...(decision.items === undefined ? {} : { items: decision.items.map((item) => ({ id: item.id, action: item.action, ...(item.note === undefined ? {} : { note: item.note }) })) }),
			...(decision.note === undefined ? {} : { note: decision.note }),
			...(decision.decidedBy === undefined ? {} : { decidedBy: decision.decidedBy }),
			...(decision.decidedAt === undefined ? {} : { decidedAt: decision.decidedAt }),
		};
		const result = await this.#harness.signal(runTaskId as TaskId, GateSignal, `gate-${gate.round}`, value, ctx);
		return result === "delivered" ? { accepted: true } : { accepted: false, reason: result };
	}

	async resolveEscalation(resolution: EscalationResolution): Promise<{ accepted: boolean; reason?: string }> {
		const { runTaskId, escalation } = this.#latest;
		if (runTaskId === undefined) return { accepted: false, reason: "not_found" };
		if (escalation !== undefined && escalation.id !== resolution.escalationId) return { accepted: false, reason: "not_found" };
		if (resolution.reviewDespiteChecks === true && resolution.action === "retry") {
			const raised = [escalation, ...(this.#latest.escalationQueue ?? [])].find((entry) => entry?.id === resolution.escalationId);
			if (raised === undefined) return { accepted: false, reason: "not_found" };
			const note = resolution.note?.trim();
			await this.setReviewDespiteChecks({
				stageKey: raised.stageKey,
				enabled: true,
				reason: note === undefined || note === "" ? `Retry of escalation ${raised.id}: let the critics review despite failing checks.` : note,
				...(resolution.decidedBy === undefined ? {} : { decidedBy: resolution.decidedBy }),
			});
		}
		const value = { escalationId: resolution.escalationId, action: resolution.action, ...(resolution.note === undefined ? {} : { note: resolution.note }) };
		// A per-feature stage's escalation is resolved by its own slot task; the others by the run task.
		const target = escalation?.taskId ?? runTaskId;
		const result = await this.#harness.signal(target as TaskId, EscalationSignal, resolution.escalationId, value, ctx);
		return result === "delivered" ? { accepted: true } : { accepted: false, reason: result };
	}

	/**
	 * Turns a stage's "review even when checks fail" override on or off and logs the change as a human decision.
	 * Only a person reaches this (through the server); no agent tool writes the field. Idempotent: asking for the
	 * state the stage is already in changes and logs nothing.
	 */
	async setReviewDespiteChecks(change: ReviewDespiteChecksChange): Promise<StageState> {
		const { stageKey, enabled } = change;
		const reason = change.reason?.trim() ?? "";
		if (enabled && reason === "") throw new Error(`turning on "review even when checks fail" for stage ${stageKey} needs a written reason`);
		const decidedBy = change.decidedBy?.trim() || undefined;
		const at = this.#context.iso();
		const outcome = await this.#harness.commit(async (tx) => {
			const run = await runDoc(tx, this.#context);
			const stage = findStage(run, stageKey);
			if (stage === undefined) return "no-stage" as const;
			if (enabled === (stage.reviewDespiteChecks !== undefined)) return "unchanged" as const;
			if (enabled) stage.reviewDespiteChecks = { reason, since: at, ...(decidedBy === undefined ? {} : { decidedBy }) };
			else delete stage.reviewDespiteChecks;
			return "changed" as const;
		}, ctx);
		if (outcome === "no-stage") throw new Error(`stage ${stageKey} has not started in this run; the override can be set on a stage the run has reached`);
		if (outcome === "changed") {
			await humanDecision(
				this.#context,
				`review-despite-checks:${stageKey}:${enabled ? "on" : "off"}:${at}`,
				stageKey,
				enabled ? `Owner lets the critics review ${stageKey} despite failing checks` : `Owner turns off critic review despite failing checks for ${stageKey}`,
				enabled
					? `The critics review stage ${stageKey} even while deterministic checks fail (status fail; a check that cannot run still stops the round). The stage still passes only once every check passes. Holds for this attempt and every retry until turned off.`
					: `Stage ${stageKey} goes back to the critics only when every check passes.`,
				reason === "" ? "No reason given." : reason,
				decidedBy,
			);
		}
		const state = await this.#snapshot();
		const stage = state.stages.find((entry) => entry.key === stageKey);
		if (stage === undefined) throw new Error(`stage ${stageKey} vanished from the run state`);
		return stage;
	}

	// ---- feedback --------------------------------------------------------------------------------------------

	/**
	 * A person accepts one library item, at one content hash, for this design although it is below the minimum
	 * release status. Logged as a human `exclusion` with `waives`; `verification.status` then reports the item as
	 * a warning. Idempotent: the key names item and hash. Only this path writes such an entry (`log_decision`
	 * refuses waiver keys and has no `waives`).
	 */
	async waiveLibraryItem(waiver: { readonly target: LibraryWaiverTarget; readonly reason: string; readonly decidedBy?: string }): Promise<DecisionEntry> {
		const { target } = waiver;
		const reason = waiver.reason.trim();
		if (reason === "") throw new Error(`a waiver of ${target.kind} ${target.name} needs a written reason`);
		if (!/^[0-9a-f]{64}$/.test(target.contentHash)) throw new Error(`a waiver must name the item's content hash (64 hex digits); got "${target.contentHash}"`);
		const waives: LibraryWaiverTarget = { kind: target.kind, name: target.name, contentHash: target.contentHash };
		const { entry, created } = await logDecision(
			this.#context.project,
			{
				key: waiverKey(waives),
				kind: "exclusion",
				stageKey: this.#latest.currentStage ?? "run",
				title: `Owner accepts ${target.kind} ${target.name} for this design`,
				decision: `${target.kind} ${target.name} (content ${target.contentHash.slice(0, 12)}…) may be used in this design below the minimum release status. Accepted by the owner for this design: ${reason}`,
				rationale: reason,
				waives,
				author: { role: "human", ...(waiver.decidedBy === undefined || waiver.decidedBy.trim() === "" ? {} : { name: waiver.decidedBy.trim() }) },
			},
			this.#context.iso(),
		);
		if (!isOwnerWaiver(entry)) throw new Error(`decision ${entry.id} already uses the key ${entry.key} and is not an owner's waiver; nothing was waived`);
		if (created) this.#context.emit({ type: "decision", entry });
		return entry;
	}

	async submitFeedback(feedback: NewFeedback): Promise<Feedback> {
		const { project, stages } = this.#context;
		const state = this.state;
		const owner = owningStage(stages, project.slug, feedback.target.path) ?? state.currentStage;
		const created = await createFeedback(project, (id) => ({
			id,
			target: feedback.target,
			text: feedback.text,
			...(feedback.author === undefined ? {} : { author: feedback.author }),
			status: "open",
			createdAt: this.#context.iso(),
			...(owner === undefined ? {} : { routedTo: owner }),
		}));
		this.#context.emit({ type: "feedback", feedback: created });
		const current = this.#steeredStage(state, feedback.target.path);
		const generator = current?.conversations.find((c) => c.role === "generator" && c.active);
		if (current === undefined || generator === undefined) return created;
		const delivered = await this.#steer(generator.conversationId, created);
		if (!delivered) return created;
		const updated = (await updateFeedback(project, created.id, (item) => (item.status === "open" ? { ...item, status: "delivered", deliveredTo: current.key } : item))) ?? created;
		this.#context.emit({ type: "feedback", feedback: updated });
		return updated;
	}

	/**
	 * The working stage a feedback item steers: with features in parallel, the one whose own files the item is on,
	 * else the current stage. Undefined when no stage's generator is working.
	 */
	#steeredStage(state: RunState, path: string): StageState | undefined {
		if (state.status !== "running" && state.status !== "awaiting-human") return undefined;
		const working = state.stages.filter((stage) => stage.conversations.some((c) => c.role === "generator" && c.active));
		const owner = working.find((stage) => {
			const requirement = this.#context.stages.find((s) => s.stage === stage.stage);
			return stage.item !== undefined && requirement !== undefined && itemArtifactRoots(requirement, this.#context.project.slug, stage.item).some((root) => isUnder(root, path));
		});
		return owner ?? working.find((stage) => stage.key === state.currentStage);
	}

	/**
	 * Admits the item as a steer when the generator is working and has not yielded; otherwise holds it for the
	 * gate's next `continue` message. Returns true when it was steered.
	 */
	async #steer(conversationId: number, item: Feedback): Promise<boolean> {
		const conversation = await this.#harness.conversation(conversationId as ConversationId, ctx);
		if (conversation === undefined) return false;
		const content = `Owner feedback ${describeFeedback(item)}\nAct on it in this stage, then close it with resolve_feedback (id ${item.id}).`;
		const steered = await this.#harness.commit(async (tx) => {
			const live = await tx.doc(LiveDoc, conversation.id);
			const agent = await agentDoc(tx, conversationId);
			if (agent.status === "passed" || agent.status === "escalated") return undefined;
			const hold = (): boolean => {
				if (!agent.held.includes(item.id)) agent.held.push(item.id);
				return false;
			};
			if (agent.status !== "generating" || live.run === undefined || live.run.yield !== undefined) return hold();
			try {
				await conversation.admit(tx, { type: "input", content, whenBusy: "steer", whenIdle: "reject" });
			} catch (error) {
				if (error instanceof ConversationIdle) return hold();
				throw error;
			}
			agent.delivered.push(item.id);
			return true;
		}, ctx);
		return steered === true;
	}

	// ---- transcript ------------------------------------------------------------------------------------------

	async transcript(conversationId: number, options: { before?: number; limit?: number } = {}): Promise<TranscriptItem[]> {
		const conversation = await this.#harness.conversation(conversationId as ConversationId, ctx);
		if (conversation === undefined) return [];
		const query = { order: "descending" as const, ...(options.before === undefined ? {} : { maxEntryId: (options.before - 1) as EntryRecord["id"] }) };
		const page = await conversation.entries(query, options.limit ?? 50, undefined, ctx);
		return [...page.items].reverse().map((entry) => ({ entryId: entry.id, ...entryText(entry) }));
	}

	async close(): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		this.#observation?.detach();
		for (const watch of this.#activity.values()) {
			watch.detach();
			watch.tracker.stop(false);
		}
		this.#activity.clear();
		await this.#harness.close(ctx);
		await this.#writes;
	}
}
