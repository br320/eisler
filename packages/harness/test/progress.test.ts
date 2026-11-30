import type { Message } from "@earendil-works/pi-ai";
import type { Finding } from "@eisler/contracts";
import { expect, test } from "vitest";
import { maskStaleContext, messageTokens } from "../src/context.js";
import { afterAction, classifyRound, defectKey, isStall, recurring, stallAction, trackIssues } from "../src/progress.js";
import type { ProgressState } from "../src/progress.js";

/** Open-connection counts of the first USB-PD run's routing stage, rounds 1-20 (checks/routing/NN/kicad.drc.json). */
const ROUTING = [201, 161, 129, 117, 99, 99, 76, 70, 67, 67, 67, 67, 61, 53, 42, 40, 40, 40, 27, 24];

/** Replays a series of failing-item counts; each round's items are the first n of a fixed list, so fixes close items. */
function replay(series: readonly number[]): { round: number; state: ProgressState; stalled: boolean }[] {
	let state: ProgressState | undefined;
	const out: { round: number; state: ProgressState; stalled: boolean }[] = [];
	series.forEach((count, index) => {
		const keys = Array.from({ length: count }, (_, i) => `kicad.drc|unconnected_items||item ${i}`);
		const round = index + 1;
		const next = classifyRound(state, "checkpoint", keys, true, round).state;
		const stalled = isStall(next);
		state = stalled ? afterAction(next, stallAction(next, true, true)) : next;
		out.push({ round, state, stalled });
	});
	return out;
}

test("the stall rule, backtested on the first run's routing: stalls at rounds 10, 12 and 17, never while progress is steady", () => {
	const rounds = replay(ROUTING);
	// 70 → 67 is below the 5 % threshold and 67 holds: stall at 10. The recorded counts stay at 67, so the next step
	// follows at 12. Progress resumes at 13; 42 → 40 → 40 stalls again at 17, and the ladder starts from the critics.
	expect(rounds.filter((r) => r.stalled).map((r) => [r.round, r.state.action])).toEqual([
		[10, "critics"],
		[12, "change-method"],
		[17, "critics"],
	]);
	expect(rounds[19]?.state).toMatchObject({ defects: 24, best: 24, bestIteration: 20, class: "improving" });
});

test("a stall that the new information does not break climbs the ladder: critics, change of method, effort, then round again", () => {
	const rounds = replay([10, 10, 10, 10, 10, 10, 10, 10, 10]);
	expect(rounds.filter((r) => r.stalled).map((r) => [r.round, r.state.action])).toEqual([
		[3, "critics"],
		[5, "change-method"],
		[7, "effort"],
		[9, "critics"],
	]);
});

test("rounds are classified: frozen, churning, slow, gave-up, regressed", () => {
	const first = classifyRound(undefined, "checkpoint", ["a", "b", "c"], true, 1).state;
	expect(classifyRound(first, "checkpoint", ["a", "b", "c"], true, 2).state.class).toBe("frozen");
	expect(classifyRound(first, "checkpoint", ["a", "b", "d"], true, 2).state.class).toBe("churning");
	expect(classifyRound(first, "checkpoint", ["a", "b", "c"], false, 2).state.class).toBe("gave-up");
	expect(isStall(classifyRound(first, "checkpoint", ["a", "b", "c"], false, 2).state)).toBe(true);
	expect(classifyRound(first, "checkpoint", ["a", "b", "c", "d"], true, 2).state.class).toBe("regressed");
	const big = classifyRound(undefined, "checkpoint", Array.from({ length: 100 }, (_, i) => `k${i}`), true, 1).state;
	expect(classifyRound(big, "checkpoint", Array.from({ length: 97 }, (_, i) => `k${i}`), true, 2).state.class).toBe("slow");
});

test("defect keys survive moved coordinates and lengths but keep references, pads and nets", () => {
	const a = defectKey("kicad.drc", "unconnected_items", "Missing connection — Pad 2 [/buck-boost/SW2] of L1 on F.Cu; Track [/buck-boost/SW2] on B.Cu, length 1.5750 mm at (119.90, 125.525)");
	const b = defectKey("kicad.drc", "unconnected_items", "Missing connection — Pad 2 [/buck-boost/SW2] of L1 on F.Cu; Track [/buck-boost/SW2] on B.Cu, length 2.0100 mm at (120.10, 125.000)");
	const c = defectKey("kicad.drc", "unconnected_items", "Missing connection — Pad 3 [/buck-boost/SW2] of L1 on F.Cu; Track [/buck-boost/SW2] on B.Cu, length 2.0100 mm at (120.10, 125.000)");
	expect(a).toBe(b);
	expect(a).not.toBe(c);
});

test("a restated finding joins its issue: two rounds ask for a change of method, three for an arbiter", () => {
	const finding = (id: string, restates?: { iteration: number; findingId: string }): Finding => ({ id, severity: "major", title: `R-PD-05 hard short (${id})`, detail: "d", ...(restates ? { restates } : {}) });
	let issues = trackIssues({}, 1, 1, [{ critic: "blind", finding: finding("F-01") }]).issues;
	const second = trackIssues(issues, 2, 2, [{ critic: "blind", finding: finding("F-01", { iteration: 1, findingId: "F-01" }) }]);
	issues = second.issues;
	expect(recurring(issues, second.open)).toEqual({ changeMethod: ["blind:1:F-01"], arbitrate: [] });
	// The third round restates the second round's finding id: still the same issue.
	const third = trackIssues(issues, 3, 4, [{ critic: "blind", finding: finding("F-07", { iteration: 2, findingId: "F-01" }) }]);
	expect(third.open).toEqual(["blind:1:F-01"]);
	expect(recurring(third.issues, third.open)).toEqual({ changeMethod: [], arbitrate: ["blind:1:F-01"] });
	// An overruled issue never blocks again.
	const ruled = { ...third.issues, "blind:1:F-01": { ...(third.issues["blind:1:F-01"] as NonNullable<(typeof third.issues)[string]>), ruling: { ruling: "overrule" as const, reason: "r", iteration: 4 } } };
	expect(trackIssues(ruled, 4, 5, [{ critic: "blind", finding: finding("F-02", { iteration: 4, findingId: "F-07" }) }]).open).toEqual([]);
});

const toolCall = (id: string, name: string, args: Record<string, unknown>): Message => ({
	role: "assistant",
	content: [{ type: "toolCall", id, name, arguments: args }],
	api: "faux",
	provider: "faux",
	model: "faux",
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	stopReason: "toolUse",
	timestamp: 0,
}) as unknown as Message;
const result = (id: string, name: string, content: Extract<Message, { role: "toolResult" }>["content"], isError = false): Message =>
	({ role: "toolResult", toolCallId: id, toolName: name, content, isError, timestamp: 0 }) as Message;
const image = { type: "image" as const, data: "x".repeat(10), mimeType: "image/png" };

test("masking: nothing below 150k; above it old images and superseded results are masked, errors and the newest part kept, and the prefix is stable", () => {
	const small = [toolCall("a", "pcb_render", {}), result("a", "pcb_render", [image])];
	expect(maskStaleContext(small)).toBe(small);

	const messages: Message[] = [];
	for (let i = 0; i < 60; i++) {
		messages.push(toolCall(`r${i}`, "pcb_render", { region: i % 3 }));
		messages.push(result(`r${i}`, "pcb_render", [{ type: "text", text: "x".repeat(12_000) }, image]));
	}
	messages.push(toolCall("e", "pcb_route", {}), result("e", "pcb_route", [{ type: "text", text: "Net is not on the board" }], true));
	const total = messages.reduce((sum, message) => sum + messageTokens(message), 0);
	expect(total).toBeGreaterThan(150_000);
	const masked = maskStaleContext(messages);
	const first = masked[1] as Extract<Message, { role: "toolResult" }>;
	expect(first.content.some((block) => block.type === "image")).toBe(false);
	expect(JSON.stringify(first.content)).toContain("superseded by a later pcb_render call");
	// The newest results keep their images; the error result is untouched.
	const last = masked.at(-3) as Extract<Message, { role: "toolResult" }>;
	expect(last.content.some((block) => block.type === "image")).toBe(true);
	expect(masked.at(-1)).toBe(messages.at(-1));
	// A message appended within the same step leaves the masked prefix exactly as it was (the prompt cache holds).
	const grown = maskStaleContext([...messages, toolCall("z", "read_file", { path: "a" }), result("z", "read_file", [{ type: "text", text: "ok" }])]);
	expect(JSON.stringify(grown.slice(0, 40))).toBe(JSON.stringify(masked.slice(0, 40)));
});
