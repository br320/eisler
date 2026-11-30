import type { Draft } from "@earendil-works/chord/delta";
import type { AgentChange, ConversationId, Extension, Task, ToolRegistration, Tx } from "@earendil-works/pi-durable";
import type {
	AgentIdentity,
	AgentRole,
	AnyAgentDelegate,
	CheckDefinition,
	LibraryPaths,
	ProjectPaths,
	RunEvent,
	StageId,
	StageRequirement,
	VersionStore,
} from "@eisler/contracts";
import { EislerAgentDoc, RunDoc } from "./docs.js";
import type { EislerAgentState, RunDocState, StageDocState } from "./docs.js";
import type { HarnessLimits, HarnessOptions } from "./types.js";

export type AnyDurableTask = Task<never, { phase: string }, unknown, object>;

/** Everything the tasks, hooks and tools of one project share. Built once per opened project. */
export interface ProjectContext {
	readonly options: HarnessOptions;
	readonly project: ProjectPaths;
	readonly library: LibraryPaths;
	readonly stages: readonly StageRequirement[];
	readonly checks: ReadonlyMap<string, CheckDefinition>;
	readonly versions: VersionStore;
	readonly limits: HarnessLimits & { readonly criticAttempts: number; readonly generatorContinues: number };
	readonly delegates: ReadonlyMap<string, AnyAgentDelegate>;
	now(): number;
	iso(): string;
	/** Sends an event to subscribers. Never throws, never blocks. */
	emit(event: RunEvent): void;
	report(kind: string, message: string): void;
	requirement(stage: StageId): StageRequirement;
	/** `provider/modelId` of a role. */
	modelOf(role: AgentRole): string;
	/** Agent configuration of a new conversation: model, tools, extensions, prompt. `tools` overrides the policy. */
	agentChange(role: AgentRole, stage: StageId, tools?: readonly string[]): AgentChange;
	/** Every pi durable tool by name (built-in, adapted domain tools, delegates). */
	readonly tools: ReadonlyMap<string, ToolRegistration>;
	/** Commits the project repository; resolves null when nothing changed. */
	commitRepository(message: string, author?: AgentIdentity): Promise<string | null>;
	/**
	 * Paths of a per-feature stage instance (undefined for a stage that runs alone): `inputs` are its own design
	 * files (artifact directory, analyses it defined), what its reviews bind to; `commit` adds its check results,
	 * reviews and the append-only logs, what its commits hold.
	 */
	stageScope(stageKey: string): Promise<{ inputs: string[]; commit: string[] } | undefined>;
	/** Commits a stage's work: only its own paths for a per-feature stage, everything otherwise. */
	commitStage(stageKey: string, message: string, author: AgentIdentity): Promise<string | null>;
	/** Per-feature concept stages that may run at once now (>= 1). */
	maxParallelAgents(): number;
	/** The newest run document seen by the project's runtime (for synchronous access rules). */
	latestRun(): Readonly<RunDocState> | undefined;
	/**
	 * Asks pi durable to compact a conversation with these instructions; the summary is placed at its next boundary.
	 * Resolves false when the conversation does not exist or the harness is not open yet.
	 */
	compact(conversationId: number, instructions: string): Promise<boolean>;
	/** Filled during assembly, before anything runs. */
	readonly extensions: { workflow?: Extension; domain?: Extension; generator?: Extension };
}

export function isoTime(ms: number): string {
	return new Date(ms).toISOString();
}

export async function agentDoc(tx: Tx, conversationId: number): Promise<Draft<EislerAgentState>> {
	return tx.doc(EislerAgentDoc, conversationId as ConversationId);
}

export async function runDoc(tx: Tx, context: ProjectContext): Promise<Draft<RunDocState>> {
	const run = await tx.doc(RunDoc);
	run.updatedAt = context.iso();
	if (run.project === "") run.project = context.project.slug;
	return run;
}

/** The stage entry of the run document, created as `pending` when the run has not reached it before. */
export function stageEntry(run: Draft<RunDocState>, requirement: StageRequirement, key: string, item: string | undefined): Draft<StageDocState> {
	const existing = run.stages.find((stage) => stage.key === key);
	if (existing !== undefined) return existing;
	const entry: StageDocState = {
		key,
		stage: requirement.stage,
		title: item === undefined ? requirement.title : `${requirement.title}: ${item}`,
		status: "pending",
		iteration: 0,
		checks: [],
		reviews: [],
		conversations: [],
	};
	if (item !== undefined) entry.item = item;
	run.stages.push(entry);
	return run.stages[run.stages.length - 1] as Draft<StageDocState>;
}

export function findStage(run: Draft<RunDocState>, key: string): Draft<StageDocState> | undefined {
	return run.stages.find((stage) => stage.key === key);
}

const MAX_RECENT_ERRORS = 30;
const MAX_WRITTEN = 300;

/**
 * Counts one finished tool call on the calling agent's document and remembers what it says about the stage: a
 * failed call (tool and message, deduplicated) and the project paths it changed. Both go into the continue
 * message's state block, so they survive context compaction.
 */
export function noteToolResult(doc: Draft<EislerAgentState>, call: { readonly tool: string; readonly isError: boolean; readonly message?: string; readonly changed?: readonly string[] }): void {
	doc.toolCalls += 1;
	if (call.isError) {
		doc.toolErrors += 1;
		const message = (call.message ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
		const errors = doc.recentErrors ?? (doc.recentErrors = []);
		const known = errors.findIndex((entry) => entry.tool === call.tool && entry.message.slice(0, 120) === message.slice(0, 120));
		if (known >= 0) {
			const [entry] = errors.splice(known, 1);
			if (entry !== undefined) errors.push({ tool: entry.tool, message, count: entry.count + 1 });
		} else errors.push({ tool: call.tool, message, count: 1 });
		if (errors.length > MAX_RECENT_ERRORS) errors.splice(0, errors.length - MAX_RECENT_ERRORS);
	}
	if (call.changed !== undefined && call.changed.length > 0) {
		const written = doc.written ?? (doc.written = []);
		for (const path of call.changed) if (!written.includes(path)) written.push(path);
		if (written.length > MAX_WRITTEN) written.splice(0, written.length - MAX_WRITTEN);
	}
}

export function identityOf(agent: Readonly<EislerAgentState>, conversationId: number): AgentIdentity {
	return { role: agent.role === "" ? "harness" : agent.role, model: agent.model, conversationId };
}

export const HARNESS_IDENTITY: AgentIdentity = { role: "harness" };
