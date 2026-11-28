import type { Models } from "@earendil-works/pi-ai";
import type {
	AgentRole,
	AnyEislerTool,
	CheckDefinition,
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
	/** Per-model compaction overrides for generator conversations, keyed by `provider/modelId`. */
	compactionModelOverrides?: Readonly<Record<string, { reserveTokens?: number; keepRecentTokens?: number; backgroundTokens?: number }>>;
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
	/** `memory` keeps run state in process memory (tests); default `sqlite`. */
	storage?: "sqlite" | "memory";
	now?: () => number;
	onReport?: (report: { kind: string; message: string }) => void;
}

export interface EislerHarness extends RunController {
	close(): Promise<void>;
}
