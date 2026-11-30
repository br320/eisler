import type { Draft } from "@earendil-works/chord/delta";
import type { Escalation } from "@eisler/contracts";
import type { EscalationDocState, RunDocState } from "./docs.js";
import { logDecision } from "./project-files.js";
import type { ProjectContext } from "./runtime.js";

/** Logs a human decision (escalation answer, gate redirect) once per key and announces it. */
export async function humanDecision(project: ProjectContext, key: string, stageKey: string, title: string, decision: string, rationale: string, name?: string): Promise<void> {
	const { entry, created } = await logDecision(
		project.project,
		{ key, kind: "human", stageKey, title, decision, rationale, author: { role: "human", ...(name === undefined ? {} : { name }) } },
		project.iso(),
	);
	if (created) project.emit({ type: "decision", entry });
}

/** Told to a retried stage whose "review even when checks fail" override is on. */
export const REVIEW_DESPITE_CHECKS_NOTE =
	"The owner turned on \"review even when checks fail\" for this stage: when you finish, the critics review your work even if deterministic checks still fail, and their findings come back to you with the failing checks. The stage still passes only once every check passes.";

/**
 * What a retried stage is told: why the last attempt was escalated, where the open items are, the owner's note,
 * and whether the critics will review despite failing checks.
 */
export function retryNote(escalation: Readonly<EscalationDocState> | undefined, ownerNote: string | undefined, reviewDespiteChecks = false): string {
	const lines: string[] = [];
	if (escalation !== undefined) {
		lines.push(`The previous attempt was escalated (${escalation.reason}): ${escalation.summary}`);
		if (escalation.open.length > 0) lines.push(`Still open: ${escalation.open.map((ref) => ref.path).join(", ")}`);
	}
	lines.push(ownerNote === undefined ? "The owner asked for a retry without a note." : `Owner's note: ${ownerNote}`);
	if (reviewDespiteChecks) lines.push(REVIEW_DESPITE_CHECKS_NOTE);
	return lines.join("\n");
}

/**
 * Records a new escalation in the run document and returns its id. It becomes the open escalation, or waits in
 * `escalationQueue` while another is open, so the owner resolves them one at a time.
 */
export function raiseEscalation(
	run: Draft<RunDocState>,
	project: ProjectContext,
	stageKey: string,
	raised: { reason: Escalation["reason"]; summary: string; open: readonly string[] },
	taskId?: number,
): string {
	const id = `E-${String(run.escalationCount + 1).padStart(4, "0")}`;
	run.escalationCount += 1;
	const entry: EscalationDocState = { id, stageKey, reason: raised.reason, summary: raised.summary, open: raised.open.map((path) => ({ path })), raisedAt: project.iso(), ...(taskId === undefined ? {} : { taskId }) };
	if (run.escalation === undefined) run.escalation = entry;
	else run.escalationQueue = [...(run.escalationQueue ?? []).map((queued) => ({ ...queued, open: queued.open.map((ref) => ({ ...ref })) })), entry];
	run.status = "awaiting-human";
	return id;
}

/** Removes an escalation (open or queued) and returns it; the next queued one becomes the open escalation. */
export function takeEscalation(run: Draft<RunDocState>, id: string): EscalationDocState | undefined {
	const plain = (entry: Readonly<EscalationDocState>): EscalationDocState => JSON.parse(JSON.stringify(entry)) as EscalationDocState;
	let taken: EscalationDocState | undefined;
	if (run.escalation?.id === id) {
		taken = plain(run.escalation);
		const [next, ...rest] = (run.escalationQueue ?? []).map(plain);
		if (next === undefined) delete run.escalation;
		else run.escalation = next;
		if (rest.length === 0) delete run.escalationQueue;
		else run.escalationQueue = rest;
	} else {
		const queue = (run.escalationQueue ?? []).map(plain);
		taken = queue.find((entry) => entry.id === id);
		const rest = queue.filter((entry) => entry.id !== id);
		if (rest.length === 0) delete run.escalationQueue;
		else run.escalationQueue = rest;
	}
	if (run.escalation === undefined && run.status === "awaiting-human") run.status = "running";
	return taken;
}
