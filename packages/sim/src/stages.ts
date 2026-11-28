import { STAGE_IDS } from "@eisler/contracts";

const stageIndex = (key: string): number => (STAGE_IDS as readonly string[]).indexOf(key.split(":")[0] ?? "");

/**
 * True when an analysis defined at `definedAt` must be current while `stageKey` runs: it has no stage, or its stage
 * is this one or an earlier one. A stage id this build does not know is treated as in scope, so a typo never hides
 * an analysis from the check.
 */
export function stageInScope(definedAt: string | undefined, stageKey: string): boolean {
	if (definedAt === undefined) return true;
	const defined = stageIndex(definedAt);
	const current = stageIndex(stageKey);
	return defined < 0 || current < 0 || defined <= current;
}
