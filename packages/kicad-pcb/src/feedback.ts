import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { CheckIssue, CheckResult, ProjectPaths } from "@eisler/contracts";
import { checkData } from "@eisler/kicad-runner";
import type { ViolationDetail } from "@eisler/kicad-runner";
import { rulesFile } from "./rules.js";
import type { BoardDeps } from "./types.js";

/** KiCad stops reporting a violation type at this many entries (knowledge notes, KiCad 10.0.5). */
export const DRC_TYPE_CAP = 199;

/** Identity of a violation across two DRC runs: its type, the items it names (uuids) and where, to 0.01 mm. */
function violationKey(issue: CheckIssue, detail: ViolationDetail | undefined): string {
	if (!detail) return `${issue.code}|${issue.message}`;
	const uuids = detail.items.map((item) => item.uuid ?? item.description).sort();
	const first = detail.items[0];
	const position = first?.x === undefined || first.y === undefined ? "" : `${first.x.toFixed(2)},${first.y.toFixed(2)}`;
	return `${detail.list}|${detail.type}|${uuids.join(",")}|${position}`;
}

interface Keyed {
	key: string;
	issue: CheckIssue;
	type: string;
}

/**
 * The violations two runs can be compared on. `unconnected_items` are left out: they are a ratsnest, and KiCad
 * pairs the open ends differently after any edit, so the same open net shows up as "new" entries. They are
 * compared by count instead ({@link unconnectedFor}).
 */
function comparable(result: CheckResult): Keyed[] {
	const details = checkData(result)?.violations;
	return result.issues
		.map((issue, index) => ({ key: violationKey(issue, details?.[index]), issue, type: issue.code, list: details?.[index]?.list }))
		.filter(({ issue, list }) => !issue.excluded && list !== "unconnected_items");
}

function cappedTypes(...results: CheckResult[]): Set<string> {
	const capped = new Set<string>();
	for (const result of results) {
		const counts = new Map<string, number>();
		for (const issue of result.issues) counts.set(issue.code, (counts.get(issue.code) ?? 0) + 1);
		for (const [type, count] of counts) if (count >= DRC_TYPE_CAP) capped.add(type);
	}
	return capped;
}

/**
 * New and resolved DRC violations between two `kicad.drc` results, keyed by type + items + rounded position.
 * `total` counts every violation that remains (excluded ones left out). Two kinds of entry are not compared one
 * by one: unconnected items (compare their count), and any type KiCad capped at 199 in either run — which 199 it
 * reports is arbitrary, so their difference would be noise.
 */
export function drcDelta(before: CheckResult, after: CheckResult): { added: CheckIssue[]; resolved: number; total: number } {
	const capped = cappedTypes(before, after);
	const remaining = new Map<string, number>();
	for (const { key, type } of comparable(before)) if (!capped.has(type)) remaining.set(key, (remaining.get(key) ?? 0) + 1);
	const added: CheckIssue[] = [];
	for (const { key, issue, type } of comparable(after)) {
		if (capped.has(type)) continue;
		const count = remaining.get(key) ?? 0;
		if (count > 0) remaining.set(key, count - 1);
		else added.push(issue);
	}
	const resolved = [...remaining.values()].reduce((sum, count) => sum + count, 0);
	return { added, resolved, total: after.issues.filter((issue) => !issue.excluded).length };
}

/** Violation counts per type, as text: `clearance 3, track_width 199+`. */
export function countsByType(result: CheckResult): { text: string; capped: string[]; counts: Record<string, number> } {
	const counts: Record<string, number> = {};
	for (const issue of result.issues) if (!issue.excluded) counts[issue.code] = (counts[issue.code] ?? 0) + 1;
	const capped = Object.keys(counts).filter((type) => (counts[type] as number) >= DRC_TYPE_CAP);
	const text = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)).map(([type, count]) => `${type} ${count >= DRC_TYPE_CAP ? `${DRC_TYPE_CAP}+` : count}`).join(", ");
	return { text: text || "none", capped, counts };
}

/** `unconnected_items` entries that name the net (KiCad writes the net in brackets: `Pad 2 [GND] of R1`). */
export function unconnectedFor(result: CheckResult, net?: string): number {
	const details = checkData(result)?.violations ?? [];
	return details.filter((detail) => detail.list === "unconnected_items" && !detail.excluded && (net === undefined || detail.items.some((item) => item.description.includes(`[${net}]`)))).length;
}

const where = (issue: CheckIssue): string => {
	const anchor = issue.at?.anchor;
	return anchor?.kind === "point" ? ` at (${anchor.x}, ${anchor.y})` : "";
};

export interface DrcFeedback {
	status: CheckResult["status"];
	added: CheckIssue[];
	resolved: number;
	total: number;
	/** Open connections on the whole board before and after the edit (KiCad's `unconnected_items`). */
	unconnectedBefore: number;
	unconnectedAfter: number;
	/** Remaining unconnected items of the edited net, when the edit named one. */
	unconnected?: number;
	/** Remaining unconnected items per edited net, when the edit named several (a batch). */
	unconnectedByNet?: Record<string, number>;
	text: string;
}

const MAX_LISTED = 12;

function netLine(before: CheckResult, after: CheckResult, net: string): string {
	const open = unconnectedFor(after, net);
	return open === 0 ? `Net "${net}" is fully connected.` : `Net "${net}" still has ${open} open connection(s) (was ${unconnectedFor(before, net)}).`;
}

function describe(before: CheckResult, after: CheckResult, nets: readonly string[] | undefined): DrcFeedback {
	const delta = drcDelta(before, after);
	const counts = countsByType(after);
	const [unconnectedBefore, unconnectedAfter] = [unconnectedFor(before), unconnectedFor(after)];
	const lines = [`DRC after this edit: ${delta.added.length} new violation(s), ${delta.resolved} resolved, ${delta.total} remaining (${counts.text}). Open connections on the board: ${unconnectedBefore} → ${unconnectedAfter}.`];
	for (const issue of delta.added.slice(0, MAX_LISTED)) lines.push(`  + [${issue.severity}] ${issue.code}${where(issue)}: ${issue.message}`);
	if (delta.added.length > MAX_LISTED) lines.push(`  … ${delta.added.length - MAX_LISTED} more new violations; run kicad_drc for the full list`);
	const capped = [...cappedTypes(before, after)];
	if (capped.length > 0) lines.push(`  KiCad reports at most ${DRC_TYPE_CAP} violations per type, so ${capped.join(", ")} cannot be compared before/after: fix those to see the rest.`);
	const feedback: DrcFeedback = { status: after.status, ...delta, unconnectedBefore, unconnectedAfter, text: "" };
	const named = [...new Set(nets ?? [])];
	if (named.length === 1) {
		const net = named[0] as string;
		feedback.unconnected = unconnectedFor(after, net);
		lines.push(netLine(before, after, net));
	} else if (named.length > 1) {
		feedback.unconnectedByNet = Object.fromEntries(named.map((net) => [net, unconnectedFor(after, net)]));
		for (const net of named.slice(0, MAX_LISTED)) lines.push(netLine(before, after, net));
		if (named.length > MAX_LISTED) lines.push(`  … ${named.length - MAX_LISTED} more nets; pcb_airwires lists what is open`);
	}
	if (after.status === "error" || before.status === "error") lines.splice(0, lines.length, `DRC could not run ${after.status === "error" ? "after" : "before"} this edit: ${(after.status === "error" ? after : before).summary}`);
	feedback.text = lines.join("\n");
	return feedback;
}

async function hashOf(paths: string[]): Promise<string> {
	const hash = createHash("sha256");
	for (const path of paths) {
		hash.update(path);
		hash.update(await readFile(path).catch(() => "absent"));
	}
	return hash.digest("hex");
}

/** The last DRC result per board, reused as the "before" of the next edit while the design files are unchanged. */
const lastResult = new Map<string, { hash: string; result: CheckResult }>();

async function snapshot(project: ProjectPaths, deps: BoardDeps, signal?: AbortSignal): Promise<CheckResult> {
	const hash = await hashOf([project.kicadBoard, project.kicadProject, rulesFile(project)]);
	const cached = lastResult.get(project.kicadBoard);
	if (cached?.hash === hash) return cached.result;
	// Never refills zones and never compares with the schematic: that is the kicad.drc check's job.
	const result = await deps.kicad.drc(project.kicadBoard, { parity: false, relativeTo: project.root, ...(signal ? { signal } : {}) });
	if (result.status !== "error") lastResult.set(project.kicadBoard, { hash, result });
	return result;
}

/**
 * Runs an edit between two DRC runs and reports what the edit changed in DRC terms. The "before" run is skipped
 * when the previous edit's "after" still describes the files. Zones are not refilled, so copper poured before the
 * edit is checked as it was filled.
 */
export async function withDrcFeedback<T>(project: ProjectPaths, deps: BoardDeps, options: { net?: string; nets?: readonly string[]; signal?: AbortSignal }, edit: () => Promise<T>): Promise<{ result: T; drc: DrcFeedback }> {
	const before = await snapshot(project, deps, options.signal);
	const result = await edit();
	const after = await snapshot(project, deps, options.signal);
	const nets = [...(options.net === undefined ? [] : [options.net]), ...(options.nets ?? [])];
	return { result, drc: describe(before, after, nets.length > 0 ? nets : undefined) };
}
