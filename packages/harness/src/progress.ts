import type { CheckResult, CriticKind, Finding, RoundClass, StageProgress, StallAction } from "@eisler/contracts";

/**
 * Progress measurement and stall handling (docs/reviews/context-and-progress-rules.md, Part B). Pure functions:
 * the review gate stores their state in the generator's `eisler.agent` document.
 *
 * A stage never runs out of rounds. A round that does not improve the stage's figure counts as flat; two flat rounds
 * (or one in which the stage's files did not change) are a stall, and a stall is answered with new information —
 * critics diagnosing the failing state, a demand to change method, raised effort — never with a person.
 */

/** A round improves when the best figure falls by at least this share of it (and by at least one item). */
export const IMPROVEMENT_FRACTION = 0.05;
/** Consecutive rounds without improvement that make a stall. */
export const STALL_ROUNDS = 2;
/** Review rounds an issue may stay open before the generator must change method, and before an arbiter rules. */
export const CHANGE_METHOD_ROUNDS = 2;
export const ARBITRATION_ROUNDS = 3;
/** At most this many defect keys are kept between rounds (a board with thousands of DRC items still compares). */
const MAX_KEYS = 4000;

/**
 * What the gate keeps between rounds: the contract `StageProgress` figures plus the items of the latest round. A
 * plain JSON type, because it lives in a pi durable document.
 */
export type ProgressState = {
	kind: StageProgress["kind"];
	defects: number;
	best: number;
	bestIteration: number;
	history: number[];
	class: RoundClass;
	flatRounds: number;
	injections: number;
	action: StallAction;
	/** Defect keys (checkpoint rounds) or open issue keys (review rounds) of the latest round, sorted. */
	keys: string[];
};

const DECIMAL = /[-+]?\d+\.\d+(?:\s*(?:mm|mil|um|µm|deg|°|%|ohm|Ω|V|A|W))?/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_HEX = /\b[0-9a-f]{12,64}\b/gi;
const SPACES = /\s+/g;

/**
 * The key of one failing item, stable while the design changes around it: coordinates, lengths and UUIDs are
 * removed, references, pad numbers and net names are kept. `U3 pad 19 at (112.4, 98.1)` and the same pad after a
 * 0.2 mm move are one item.
 */
export function defectKey(checkId: string, code: string, message: string, path?: string): string {
	const text = message.replace(UUID, "").replace(LONG_HEX, "").replace(DECIMAL, "#").replace(SPACES, " ").trim();
	return `${checkId}|${code}|${path ?? ""}|${text}`;
}

/** Every failing item of a round's check results, by key, with its message for display. */
export function defectsOf(results: readonly CheckResult[]): Map<string, string> {
	const defects = new Map<string, string>();
	for (const result of results) {
		if (result.status === "pass") continue;
		if (result.status === "error") {
			defects.set(`${result.checkId}|could-not-run`, result.summary);
			continue;
		}
		const errors = result.issues.filter((issue) => issue.severity === "error" && issue.excluded !== true);
		if (errors.length === 0) defects.set(`${result.checkId}|failed`, result.summary);
		for (const issue of errors) defects.set(defectKey(result.checkId, issue.code, issue.message, issue.at?.path), issue.message);
	}
	return defects;
}

export interface RoundOutcome {
	readonly state: ProgressState;
	readonly closed: number;
	readonly opened: number;
}

function improvementThreshold(best: number): number {
	return Math.max(1, IMPROVEMENT_FRACTION * best);
}

/**
 * Classifies one round against the previous state of the same kind. `changed`: the stage's files changed since the
 * previous round (a checkpoint round only; a review round passes true).
 */
export function classifyRound(previous: ProgressState | undefined, kind: StageProgress["kind"], keys: readonly string[], changed: boolean, iteration: number): RoundOutcome {
	const sorted = [...new Set(keys)].sort();
	const defects = sorted.length;
	const stored = sorted.length > MAX_KEYS ? sorted.slice(0, MAX_KEYS) : sorted;
	if (previous === undefined || previous.kind !== kind) {
		const state: ProgressState = { kind, defects, best: defects, bestIteration: iteration, history: [defects], class: "first", flatRounds: 0, injections: 0, action: "continue", keys: stored };
		return { state, closed: 0, opened: 0 };
	}
	const before = new Set(previous.keys);
	const now = new Set(stored);
	const closed = previous.keys.filter((key) => !now.has(key)).length;
	const opened = stored.filter((key) => !before.has(key)).length;
	const improving = previous.best - defects >= improvementThreshold(previous.best);
	let roundClass: RoundClass;
	if (improving) roundClass = "improving";
	else if (defects > previous.best) roundClass = "regressed";
	else if (kind === "checkpoint" && !changed) roundClass = "gave-up";
	else if (closed + opened === 0) roundClass = "frozen";
	else if (closed - opened <= 0) roundClass = "churning";
	else roundClass = "slow";
	const best = Math.min(previous.best, defects);
	const state: ProgressState = {
		kind,
		defects,
		best,
		bestIteration: defects < previous.best ? iteration : previous.bestIteration,
		history: [...previous.history, defects].slice(-50),
		class: roundClass,
		flatRounds: improving ? 0 : previous.flatRounds + 1,
		injections: improving ? 0 : previous.injections,
		action: "continue",
		keys: stored,
	};
	return { state, closed, opened };
}

/** True when the state is a stall: two rounds without improvement, or a round in which nothing changed. */
export function isStall(state: ProgressState): boolean {
	return state.flatRounds >= STALL_ROUNDS || state.class === "gave-up";
}

/**
 * The new-information step for a stall, by how many steps were already taken since the last improvement. The
 * ladder cycles; it never ends in a person. `canRaiseEffort`: the generator's thinking level is not yet the highest
 * the harness raises it to.
 */
export function stallAction(state: ProgressState, canRaiseEffort: boolean, canReview: boolean): StallAction {
	if (!isStall(state)) return "continue";
	const ladder: StallAction[] = [...(canReview ? (["critics"] as const) : []), "change-method", ...(canRaiseEffort ? (["effort"] as const) : [])];
	return ladder[state.injections % ladder.length] ?? "change-method";
}

/** The state after a stall action was taken: the stall counter starts again, the step counter moves on. */
export function afterAction(state: ProgressState, action: StallAction): ProgressState {
	if (action === "continue" || action === "pass") return { ...state, action };
	return { ...state, action, flatRounds: 0, injections: state.injections + 1 };
}

/** How the gate tracks one blocking issue across review rounds (a plain JSON type: it lives in a document). */
export type IssueTrack = {
	critic: CriticKind;
	/** The iteration and finding id where the issue was first raised: its key. */
	iteration: number;
	findingId: string;
	title: string;
	/** Consecutive review rounds the issue was blocking, and the review round it was last seen in. */
	rounds: number;
	lastRound: number;
	/** The newest finding that restates it (iteration and id), so a later `restates` link can name either. */
	latest: { iteration: number; findingId: string };
	ruling?: { ruling: "uphold" | "overrule"; reason: string; requirement?: string; iteration: number };
};

export function issueKey(critic: CriticKind, iteration: number, findingId: string): string {
	return `${critic}:${iteration}:${findingId}`;
}

/**
 * The issue a finding belongs to: the issue whose newest finding it already is (the round was tracked), the one it
 * restates (by its first or its newest id), or a new one.
 */
export function issueOf(issues: Readonly<Record<string, IssueTrack>>, critic: CriticKind, iteration: number, finding: Finding): string {
	for (const [key, track] of Object.entries(issues)) {
		if (track.critic === critic && track.latest.iteration === iteration && track.latest.findingId === finding.id) return key;
	}
	const restated = finding.restates;
	if (restated !== undefined) {
		const direct = issueKey(critic, restated.iteration, restated.findingId);
		if (issues[direct] !== undefined) return direct;
		for (const [key, track] of Object.entries(issues)) {
			if (track.critic === critic && track.latest.iteration === restated.iteration && track.latest.findingId === restated.findingId) return key;
		}
	}
	return issueKey(critic, iteration, finding.id);
}

/**
 * Records one review round's blocking findings. Returns the updated tracks and the keys of the issues open after
 * the round (an overruled issue is closed and never open again).
 */
export function trackIssues(
	issues: Readonly<Record<string, IssueTrack>>,
	round: number,
	iteration: number,
	blocking: readonly { readonly critic: CriticKind; readonly finding: Finding }[],
): { issues: Record<string, IssueTrack>; open: string[] } {
	const next: Record<string, IssueTrack> = Object.fromEntries(Object.entries(issues).map(([key, track]) => [key, { ...track, latest: { ...track.latest } }]));
	const open = new Set<string>();
	for (const { critic, finding } of blocking) {
		const key = issueOf(next, critic, iteration, finding);
		const track = next[key];
		if (track?.ruling?.ruling === "overrule") continue;
		if (track === undefined) {
			next[key] = { critic, iteration, findingId: finding.id, title: finding.title, rounds: 1, lastRound: round, latest: { iteration, findingId: finding.id } };
		} else if (track.lastRound !== round) {
			track.rounds = track.lastRound === round - 1 ? track.rounds + 1 : 1;
			track.lastRound = round;
			track.latest = { iteration, findingId: finding.id };
			track.title = finding.title;
		}
		open.add(key);
	}
	return { issues: next, open: [...open].sort() };
}

/** Open issues that must change method now, and those an arbiter must rule on (not yet ruled). */
export function recurring(issues: Readonly<Record<string, IssueTrack>>, open: readonly string[]): { changeMethod: string[]; arbitrate: string[] } {
	const changeMethod: string[] = [];
	const arbitrate: string[] = [];
	for (const key of open) {
		const track = issues[key];
		if (track === undefined) continue;
		if (track.rounds >= ARBITRATION_ROUNDS && track.ruling === undefined) arbitrate.push(key);
		else if (track.rounds >= CHANGE_METHOD_ROUNDS) changeMethod.push(key);
	}
	return { changeMethod, arbitrate };
}

/** Thinking levels in order; the harness raises a stalled generator to `high`, never beyond. */
const EFFORT_ORDER = ["off", "minimal", "low", "medium", "high"] as const;
export type RaisableLevel = (typeof EFFORT_ORDER)[number];

/** The level a stall raises the generator to, or undefined when it is already at `high` or above. */
export function raisedEffort(current: string | null | undefined): RaisableLevel | undefined {
	const index = EFFORT_ORDER.indexOf((current ?? "medium") as RaisableLevel);
	if (index < 0 || index >= EFFORT_ORDER.length - 1) return undefined;
	return "high";
}
