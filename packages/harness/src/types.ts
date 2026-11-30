import type { Models } from "@earendil-works/pi-ai";
import type {
	AgentRole,
	AnyEislerTool,
	CheckDefinition,
	ProjectPaths,
	RunController,
	StageId,
	StageRequirement,
	ToolPackage,
	WorkspacePaths,
} from "@eisler/contracts";

export interface RoleConfig {
	model: { provider: string; modelId: string };
	thinkingLevel?: "off" | "low" | "medium" | "high";
	maxTurns?: number;
}

export interface HarnessLimits {
	/** Cost (USD) of one stage's conversations at which the stage is stopped and escalates with reason `budget`. */
	stageCostUsd?: number;
	/** How often a critic is asked for its review before the round counts as an agent failure. Default 2. */
	criticAttempts?: number;
	/** How often an unanswered generator run is continued before the stage escalates. Default 2. */
	generatorContinues?: number;
	/** Per-model compaction overrides for generator conversations, keyed by `provider/modelId`; they win over the computed ones. */
	compactionModelOverrides?: Readonly<Record<string, { reserveTokens?: number; keepRecentTokens?: number; backgroundTokens?: number }>>;
	/**
	 * Size a generator conversation is compacted back from (default 250 000 tokens). On every model whose context
	 * window is larger, compaction starts 50 000 tokens before it, instead of near the end of the window.
	 */
	contextTargetTokens?: number;
}

export type ToolPolicy = (role: AgentRole, stage: StageId, tool: AnyEislerTool) => boolean;

export interface HarnessOptions {
	workspace: WorkspacePaths;
	models: Models | (() => Models);
	roles: Record<AgentRole, RoleConfig>;
	/** Domain tools (kicad-sch, parts, sim, ...). */
	toolPackages: readonly ToolPackage[];
	/** Domain checks; the harness adds its own. */
	checks: readonly CheckDefinition[];
	/** Default `DEFAULT_STAGES` (PLAN section 3.2). */
	stages?: readonly StageRequirement[];
	/** Which tools a role is offered in a stage. Default `defaultToolPolicy`. */
	toolPolicy?: ToolPolicy;
	limits?: HarnessLimits;
	/**
	 * How many per-feature concept stages run at once (integer >= 1, default 1). A function is asked each time a
	 * slot frees up, so a changed setting applies without a restart. Every other stage runs alone.
	 */
	maxParallelAgents?: number | (() => number);
	/**
	 * Extra project-relative paths a per-feature stage instance owns besides its artifact directory, `checks/` and
	 * `reviews/` (the analyses it defined). They go into that stage's path-scoped commits and review revisions.
	 */
	ownedPaths?: (project: ProjectPaths, stageKey: string) => Promise<readonly string[]>;
	/** `memory` keeps run state in process memory (tests); default `sqlite`. */
	storage?: "sqlite" | "memory";
	now?: () => number;
	onReport?: (report: { kind: string; message: string }) => void;
}

/** One role's model as it was and as it is now; what `EislerHarness.rolesChanged` is told. */
export interface RoleChange {
	role: AgentRole;
	from: RoleConfig;
	to: RoleConfig;
}

export interface EislerHarness extends RunController {
	waiveLibraryItem: NonNullable<RunController["waiveLibraryItem"]>;
	setReviewDespiteChecks: NonNullable<RunController["setReviewDespiteChecks"]>;
	/**
	 * Call after `options.roles` was changed in place. Every live conversation of every active run is moved to its
	 * role's current model from its next request, and each change is logged as a human decision in those runs.
	 */
	rolesChanged(changes: readonly RoleChange[]): Promise<void>;
	close(): Promise<void>;
}
