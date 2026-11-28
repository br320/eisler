import type { ArtifactRef } from "./artifacts.js";
import type { JsonSchema, JsonValue } from "./json.js";
import type { AgentIdentity, AgentRole } from "./review.js";
import type { LibraryPaths, ProjectPaths } from "./workspace.js";

/** What a tool call is given. Tools never reach outside `project` and `library`. */
export interface ToolContext {
	readonly project: ProjectPaths;
	readonly library: LibraryPaths;
	/** Stage key the calling agent works on. */
	readonly stageKey: string;
	readonly caller: AgentIdentity;
	/** Set when the caller is a delegate agent (see {@link AgentDelegate}): the agent that asked for the work. */
	readonly delegatedBy?: AgentIdentity;
	readonly signal: AbortSignal;
	/** Streams progress text to the UI while the tool runs. */
	progress(text: string): void;
}

export interface ToolImage {
	/** Absolute path of a PNG or JPEG the model should see (e.g. a render of what the tool just changed). */
	readonly path: string;
	readonly mimeType: "image/png" | "image/jpeg";
}

export interface ToolResult {
	/** Text for the model. Keep it short and factual; put bulk data in files and name them. */
	readonly text: string;
	/** Machine-readable result for other tools and tests. */
	readonly data?: JsonValue;
	/** Files the call created or changed, so the harness can refresh the manifest and notify the UI. */
	readonly changed?: readonly ArtifactRef[];
	readonly images?: readonly ToolImage[];
	/** True when the call failed in a way the model should react to. Throw only for bugs. */
	readonly isError?: boolean;
}

/**
 * A tool an agent can call. Packages export arrays of these and stay free of pi durable; the harness adapts them
 * with `defineTool()`.
 *
 * `effect: "write"` tools change design or library files and MUST be idempotent: the same arguments applied twice
 * leave the same files (pi durable reruns a call after a crash; the adapter marks them `replay: "safe"`).
 * The harness runs write tools one at a time (`executionMode: "sequential"`), so a write tool may load, modify and
 * save a file without locking; read tools may run in parallel.
 */
export interface EislerTool<Args = unknown> {
	/** snake_case, prefixed by domain: `sch_add_symbol`, `pcb_route_segment`, `parts_search`. */
	readonly name: string;
	readonly description: string;
	/** JSON Schema for `Args` (an object schema). */
	readonly parameters: JsonSchema;
	/** JSON Schema of `ToolResult.data`, when the tool wants it validated and passed on as structured output. */
	readonly dataSchema?: JsonSchema;
	readonly effect: "read" | "write";
	/** Roles that may be offered this tool. Omitted: every role for `read`, `generator` only for `write`. */
	readonly roles?: readonly AgentRole[];
	execute(args: Args, context: ToolContext): Promise<ToolResult>;
}

/** Erases the argument type so differently typed tools fit in one array. */
export type AnyEislerTool = EislerTool<never>;

/** Identity helper that keeps `Args` inferred at the definition site. */
export function defineEislerTool<Args>(tool: EislerTool<Args>): EislerTool<Args> {
	return tool;
}

/**
 * A tool that hands a self-contained job to an independent agent (a fresh conversation that sees only `brief`),
 * waits for it, and returns what it produced. This is how critics and verifiers are "spun up as needed" by domain
 * packages without depending on pi durable: the harness creates the conversation, parks the call, and calls
 * `collect` when the delegate's run ends.
 */
export interface AgentDelegate<Args = unknown> {
	readonly name: string;
	readonly description: string;
	readonly parameters: JsonSchema;
	/** Role (and therefore model and prompt) of the independent agent. */
	readonly role: AgentRole;
	/** Names of the tools the delegate is offered. It gets nothing else. */
	readonly tools: readonly string[];
	/** The only context the delegate receives. Must not include the caller's reasoning. */
	brief(args: Args, context: ToolContext): Promise<string>;
	/** Reads what the delegate produced and builds the caller's result. `delegate` identifies the independent agent. */
	collect(args: Args, context: ToolContext, delegate: AgentIdentity): Promise<ToolResult>;
}
export type AnyAgentDelegate = AgentDelegate<never>;

/** What a domain package exports for the harness to assemble. */
export interface ToolPackage {
	/** Package name without scope, e.g. `kicad-sch`. */
	readonly name: string;
	readonly tools: readonly AnyEislerTool[];
	readonly delegates?: readonly AnyAgentDelegate[];
}
