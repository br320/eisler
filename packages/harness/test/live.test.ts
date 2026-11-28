import { fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import type { RunEvent, StageRequirement } from "@eisler/contracts";
import { afterEach, expect, test } from "vitest";
import type { EislerHarness } from "../src/index.js";
import { fauxModels, freshWorkspace, makeHarness, removeWorkspaces, say, simpleStage, watch } from "./helpers.js";
import type { Brain } from "./helpers.js";

let harness: EislerHarness | undefined;
afterEach(async () => {
	await harness?.close();
	harness = undefined;
	await removeWorkspaces();
});

const sleep = (ms: number): Promise<void> => new Promise((wake) => setTimeout(wake, ms));
const kinds = (events: readonly RunEvent[]): string[] => events.map((event) => (event.type === "live" ? `live:${event.live.phase}` : event.type === "activity" ? `activity:${event.activity.kind}` : event.type));

test("a long thinking phase is visible as live state, also after the harness is closed and reopened mid-stream", async () => {
	const workspace = await freshWorkspace("live");
	const stages: StageRequirement[] = [simpleStage("intake", "spec/spec.md")];
	// About 7 s of thinking at 50 tokens per second, then one tool call.
	const thought = Array.from({ length: 180 }, (_, index) => `step ${index} `).join("");
	const generator: Brain = (turn) =>
		turn.last.role === "toolResult" ? say("done") : fauxAssistantMessage([fauxThinking(thought), fauxToolCall("write_file", { path: "spec/spec.md", content: "# Spec\n" })], { stopReason: "toolUse" });

	harness = await makeHarness(workspace, fauxModels({ generator }, { tokensPerSecond: 50 }), { stages, storage: "sqlite" });
	const { slug } = await harness.createProject({ name: "Live", brief: "b" });
	const seen = watch(harness, slug);
	await harness.startRun(slug);
	await seen.until((s) => s.stages[0]?.status === "generating", "the generator to start");
	const startedAt = (await harness.getRun(slug)).updatedAt;
	await sleep(3500);

	// While the model only thinks: events arrive, and the run state itself says what is going on.
	const thinking = seen.events.filter((event) => event.type === "live" && event.live.phase === "thinking");
	expect(thinking.length, `events so far: ${kinds(seen.events).join(" ")}`).toBeGreaterThanOrEqual(2);
	expect(thinking.length).toBeLessThanOrEqual(6); // throttled to about one per second
	const state = await harness.getRun(slug);
	expect(state.live).toHaveLength(1);
	expect(state.live?.[0]).toMatchObject({ role: "generator", stageKey: "intake", phase: "thinking" });
	expect(state.live?.[0]?.thinking).toContain("step 1 ");
	expect(Date.parse(state.lastActivityAt ?? "")).toBeGreaterThan(Date.parse(startedAt));

	// A restart in the middle of the stream: the request is sent again, and the first state a client reads is live.
	await harness.close();
	harness = await makeHarness(workspace, fauxModels({ generator }, { tokensPerSecond: 50 }), { stages, storage: "sqlite" });
	const seen2 = watch(harness, slug);
	await sleep(2500);
	const resumed = await harness.getRun(slug);
	expect(resumed.live?.[0], `events after reopen: ${kinds(seen2.events).join(" ")}`).toMatchObject({ role: "generator", phase: "thinking" });
	expect(seen2.events.some((event) => event.type === "live" && event.live.phase === "thinking")).toBe(true);

	// The partial the first process left is in the transcript as an interrupted, thinking-only entry.
	const generatorId = resumed.stages[0]?.conversations.find((c) => c.role === "generator")?.conversationId ?? 0;
	const transcript = await harness.transcript(slug, generatorId);
	const partial = transcript.find((item) => item.role === "assistant");
	expect(partial).toMatchObject({ interrupted: true, text: "" });
	expect(partial?.thinking).toContain("step 1 ");

	const done = await seen2.until((s) => s.status === "completed", "the run to complete");
	expect(done.live ?? []).toEqual([]);
	expect(seen2.events.findLast((event) => event.type === "live")).toMatchObject({ live: { phase: "idle", role: "generator" } });
});
