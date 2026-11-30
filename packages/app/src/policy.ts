import type { AgentRole, AnyEislerTool, StageId } from "@eisler/contracts";

/**
 * Which domain write tools the generator is offered in each stage (spec "Tool policy"). Read tools go to every
 * role in every stage; the harness's own tools (`write_file`, `log_decision`, `resolve_feedback`, `submit_review`,
 * ...) and delegates (`library_verify`) are assigned by the harness and never pass through this table.
 *
 * Entries are exact tool names or a prefix ending in `*`. `test/policy.test.ts` fails on any entry no package
 * provides, and on any write tool no stage offers.
 */
const LIBRARY_AND_ANALYSIS = [
	"analysis_define",
	"analysis_run",
	"thermal_estimate",
	"parts_create",
	"parts_add_source",
	"source_fetch",
	"parts_add_offer",
	"datasheet_add",
	"bom_build",
	"sym_create",
	"fp_create",
	"model_create",
] as const;

/** The library stage makes, verifies and snapshots every item of the approved BOM before the schematic is drawn. */
const LIBRARY = [...LIBRARY_AND_ANALYSIS, "library_sync"] as const;

const SCHEMATIC = [...LIBRARY_AND_ANALYSIS, "sch_*", "library_sync"] as const;

/** Copper is not drawn before the placement is reviewed. */
const ROUTING_ONLY = ["pcb_route", "pcb_via", "pcb_zone", "pcb_fill_zones"] as const;

export const STAGE_WRITE_TOOLS: Readonly<Record<StageId, readonly string[]>> = {
	intake: [],
	concept: LIBRARY_AND_ANALYSIS,
	"concept-integration": LIBRARY_AND_ANALYSIS,
	gate: [],
	library: LIBRARY,
	schematic: SCHEMATIC,
	"pcb-setup": [...SCHEMATIC, "pcb_*"],
	placement: [...SCHEMATIC, "pcb_*"],
	routing: [...SCHEMATIC, "pcb_*"],
	release: ["release_build", "parts_record_release", "status_report_write", "pcb_text", "pcb_dimension", "pcb_fill_zones"],
	report: ["report_skeleton", "report_upsert_slide", "report_remove_slide", "report_render"],
};

/** Stages in which a listed `pcb_*` tool is withheld although the stage's list matches it. */
const WITHHELD: Readonly<Partial<Record<StageId, readonly string[]>>> = { "pcb-setup": ROUTING_ONLY };

function matches(entry: string, name: string): boolean {
	return entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : entry === name;
}

/** True when the stage's list offers a write tool of that name to the generator. */
export function stageOffersWriteTool(stage: StageId, name: string): boolean {
	if (WITHHELD[stage]?.includes(name) === true) return false;
	return STAGE_WRITE_TOOLS[stage].some((entry) => matches(entry, name));
}

/**
 * The harness default (a tool's own `roles`; read tools for everyone, write tools for the generator), narrowed by
 * stage for write tools.
 */
export function toolPolicy(role: AgentRole, stage: StageId, tool: AnyEislerTool): boolean {
	if (tool.roles !== undefined && !tool.roles.includes(role)) return false;
	if (tool.effect === "read") return true;
	// A write tool restricted to a non-generator role (the verifier's `verification_submit`) is that role's whole job.
	if (role !== "generator") return tool.roles !== undefined;
	return stageOffersWriteTool(stage, tool.name);
}
