import { readFile } from "node:fs/promises";
import { styleRules } from "@eisler/knowledge";
import { writeFileAtomic } from "@eisler/store";

const NAME_RULES: Record<"symbol" | "footprint" | "model3d", string> = { symbol: "name.symbol", footprint: "name.footprint", model3d: "name.footprint" };

/**
 * Refuses a name the house naming rule rejects. Names become file names, so this is also what keeps a tool
 * argument from leaving the library directory.
 */
export function assertItemName(kind: "symbol" | "footprint" | "model3d", name: string): void {
	const ruleId = NAME_RULES[kind];
	const pattern = styleRules().find((rule) => rule.id === ruleId)?.check?.value;
	if (typeof pattern !== "string") throw new Error(`House style rule "${ruleId}" has no pattern; cannot validate ${kind} name "${name}"`);
	if (!new RegExp(pattern).test(name)) throw new Error(`"${name}" is not a valid ${kind} name (${ruleId}: ${pattern})`);
}

async function readIfPresent(path: string): Promise<Buffer | undefined> {
	try {
		return await readFile(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

export interface WriteResult {
	path: string;
	/** False when the file already held exactly this content; nothing was written then. */
	changed: boolean;
	/** True when the file existed before the call. */
	existed: boolean;
}

/** Atomic write that leaves the file alone, and says so, when it already holds exactly `content`. */
export async function writeIfChanged(path: string, content: string): Promise<WriteResult> {
	const next = Buffer.from(content, "utf8");
	const current = await readIfPresent(path);
	if (current?.equals(next)) return { path, changed: false, existed: true };
	await writeFileAtomic(path, content);
	return { path, changed: true, existed: current !== undefined };
}
