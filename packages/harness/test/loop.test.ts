import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { defineEislerTool, projectPaths } from "@eisler/contracts";
import type { DecisionEntry, Review, StageMetrics, ToolPackage } from "@eisler/contracts";
import { afterEach, expect, test } from "vitest";
import type { EislerHarness } from "../src/index.js";
import { call, fakeCheck, fauxModels, freshWorkspace, listDir, makeHarness, readJsonFile, removeWorkspaces, say, simpleStage, watch } from "./helpers.js";
import type { Brain } from "./helpers.js";

let harness: EislerHarness | undefined;
afterEach(async () => {
	await harness?.close();
	harness = undefined;
	await removeWorkspaces();
});

/** A write tool that loads, waits, appends and saves: two calls in one round lose a line unless they run in order. */
const appendTool = defineEislerTool<{ line: string }>({
	name: "test_append",
	description: "Append a line to spec/lines.txt",
	parameters: { type: "object", properties: { line: { type: "string" } }, required: ["line"] },
	effect: "write",
	execute: async (args, context) => {
		const path = `${context.project.spec}/lines.txt`;
		const before = await readFile(path, "utf8").catch(() => "");
		await new Promise((done) => setTimeout(done, 30));
		await writeFile(path, `${before}${args.line}\n`);
		return { text: `appended ${args.line}`, changed: [{ path: "spec/lines.txt" }] };
	},
});
const tools: ToolPackage = { name: "test", tools: [appendTool as never] };

test("a stage loops through checks, blind critic and design-review critic until it passes", async () => {
	const workspace = await freshWorkspace("loop");
	let flakyRuns = 0;

	const generator: Brain = (turn) => {
		if (turn.last.role === "toolResult") return say("GENERATOR-PRIVATE-REASONING: the stage is complete.");
		if (turn.text.includes("Blocking review findings")) {
			return call(
				["log_decision", { key: "keep-b1", kind: "deviation", title: "Keep the fuse", decision: "DEVIATION-DECISION-TEXT", rationale: "The fuse is required." }],
				[
					"write_file",
					{
						path: "reviews/intake/responses.json",
						content: JSON.stringify([
							{ critic: "blind", iteration: 2, findingId: "B1", action: "deviation", note: "BLIND-RESPONSE-NOTE", decisionId: "D-0002" },
							{ critic: "design-review", iteration: 2, findingId: "R1", action: "fixed", note: "REVIEW-RESPONSE-NOTE" },
						]),
					},
				],
			);
		}
		if (turn.text.includes("is not accepted")) {
			return call(["write_file", { path: "reviews/intake/package.md", content: "# Review package\nDecisions: D-0001 (regulator choice).\n" }]);
		}
		// The stage brief: do the work, but forget the review package.
		return call(
			["log_decision", { key: "regulator", title: "Regulator", decision: "FIRST-DECISION-TEXT", rationale: "Cheapest part that meets the load." }],
			["write_file", { path: "spec/spec.md", content: "# Spec\n" }],
			["test_append", { line: "one" }],
			["test_append", { line: "two" }],
			["write_file", { path: "kicad/x.kicad_sch", content: "nope" }],
			["write_file", { path: "spec/../kicad/evil.kicad_sch", content: "nope" }],
			["write_file", { path: "spec/../decisions/log.jsonl", content: "" }],
			["read_file", { path: "spec/../.eisler/run-state.json" }],
		);
	};
	const probes: Record<string, string[]> = {};
	// The literal path and spellings that reach the same file: `..`, `./`, doubled slashes, a symlink (spec/peek).
	const BLIND_CLOSED = ["decisions/log.jsonl", "spec/../decisions/log.jsonl", "././reviews/intake/package.md", "spec/..//reviews/intake/./package.md", "reviews/intake/../../decisions", "spec/peek/log.jsonl"];
	const REVIEW_CLOSED = ["reviews/intake/02/blind.json", "spec/../reviews/intake/02/blind.json", "./reviews//intake/02/x/../blind.json"];
	/** Each critic first tries to open files that are closed to it, one spelling after another, then submits its review. */
	const critic = (id: string, title: string, closed: readonly string[]): Brain => {
		let reviews = 0;
		let next = 0;
		const probe = () => call(["read_file", { path: closed[next++] as string }]);
		return (turn) => {
			if (turn.last.role !== "toolResult") {
				next = 0;
				return probe();
			}
			(probes[id] ??= []).push(turn.text);
			if (next < closed.length) return probe();
			reviews += 1;
			const findings = reviews === 1 ? [{ id, severity: "major", title, detail: `${title} detail` }] : [{ id: `${id}n`, severity: "note", title: "Looks fine", detail: "Nothing further." }];
			return call(["submit_review", { verdict: reviews === 1 ? "revise" : "accept", summary: `${id} review ${reviews}`, findings }]);
		};
	};
	const faux = fauxModels({ generator, "blind-critic": critic("B1", "BLIND-FINDING-TITLE", BLIND_CLOSED), "design-review-critic": critic("R1", "REVIEW-FINDING-TITLE", REVIEW_CLOSED) });

	harness = await makeHarness(workspace, faux, {
		stages: [simpleStage("intake", "spec/spec.md", { checks: ["harness.artifacts", "test.flaky"], critics: ["blind", "design-review"] })],
		checks: [fakeCheck("test.flaky", () => (++flakyRuns === 1 ? "fail" : "pass"))],
		toolPackages: [tools],
	});
	const { slug } = await harness.createProject({ name: "Loop", brief: "A small board." });
	const project = projectPaths(workspace, slug);
	await mkdir(project.spec, { recursive: true });
	await symlink("../decisions", `${project.spec}/peek`);
	const seen = watch(harness, slug);
	await harness.startRun(slug);
	const state = await seen.until((s) => s.status === "completed", "the run to complete");

	// Checks before critics, three iterations on disk.
	expect(await listDir(`${project.checks}/intake`)).toEqual(["01", "02", "03"]);
	expect(await listDir(`${project.reviews}/intake`)).toEqual(["02", "03", "package.md", "responses.json"]);
	for (const iteration of ["02", "03"]) {
		expect(await listDir(`${project.reviews}/intake/${iteration}`)).toEqual(expect.arrayContaining(["blind.json", "design-review.json", "package.md"]));
	}
	expect((await readJsonFile<{ status: string }>(`${project.checks}/intake/01/harness.review-package.json`)).status).toBe("fail");
	expect((await readJsonFile<{ status: string }>(`${project.checks}/intake/01/test.flaky.json`)).status).toBe("fail");
	expect((await readJsonFile<{ status: string }>(`${project.checks}/intake/02/harness.review-package.json`)).status).toBe("pass");

	const [metrics] = await harness.listStageMetrics(slug);
	expect(await harness.listStageMetrics(slug)).toHaveLength(1);
	expect(metrics).toMatchObject<Partial<StageMetrics>>({
		stageKey: "intake",
		iterations: 3,
		outcome: "passed",
		checkFailures: { "test.flaky": 1, "harness.review-package": 1 },
		findings: { blind: { major: 1, note: 1 }, "design-review": { major: 1, note: 1 } },
	});
	expect(metrics?.usage.find((u) => u.role === "generator")?.outputTokens).toBeGreaterThan(0);
	expect(metrics?.usage.map((u) => u.role).sort()).toEqual(["blind-critic", "design-review-critic", "generator"]);
	expect(metrics?.toolCalls).toBeGreaterThanOrEqual(10);
	// Three refused generator writes, one refused generator read, and every refused critic read of both review rounds.
	expect(metrics?.toolErrors).toBe(4 + 2 * (BLIND_CLOSED.length + REVIEW_CLOSED.length));

	expect(seen.stageStatuses("intake")).toEqual(["pending", "generating", "checking", "generating", "checking", "reviewing", "generating", "checking", "reviewing", "passed"]);
	expect(state.stages[0]).toMatchObject({ status: "passed", iteration: 3 });
	expect(seen.events.some((e) => e.type === "decision")).toBe(true);
	expect(seen.events.some((e) => e.type === "metrics")).toBe(true);

	// Tools: the write tool ran in order, was offered to the generator only, and write_file refuses KiCad files.
	expect(await readFile(`${project.spec}/lines.txt`, "utf8")).toBe("one\ntwo\n");
	const generatorSaw = faux.seen.generator.map((turn) => turn.raw).join("\n");
	expect(generatorSaw).toMatch(/kicad\/x\.kicad_sch\\" is not written with write_file; use the schematic, PCB and library tools \(sch_\*/);
	expect(generatorSaw).toMatch(/kicad\/evil\.kicad_sch\\" is not written with write_file/);
	expect(generatorSaw).toMatch(/decisions\/log\.jsonl\\" is not written with write_file; use log_decision/);
	expect(generatorSaw).toMatch(/run-state\.json\\" is internal state/);
	expect(await listDir(project.kicad)).not.toContain("evil.kicad_sch");
	expect(faux.seen.generator[0]?.raw).toContain("test_append");
	expect(faux.seen["blind-critic"][0]?.raw).not.toContain("test_append");
	expect(faux.seen["blind-critic"][0]?.raw).not.toContain("write_file");
	expect(faux.seen["blind-critic"][0]?.raw).toContain("submit_review");

	// Independence: the critics never see the generator's transcript; briefs carry only what the plan allows.
	const briefsOf = (role: "blind-critic" | "design-review-critic") => faux.seen[role].filter((turn) => turn.last.role === "user").map((turn) => turn.text);
	const [blind1, blind2] = briefsOf("blind-critic");
	const [review1, review2] = briefsOf("design-review-critic");
	expect(probes.B1).toHaveLength(2 * BLIND_CLOSED.length);
	expect(probes.R1).toHaveLength(2 * REVIEW_CLOSED.length);
	for (const result of probes.B1 ?? []) expect(result).toContain("closed to the blind critic");
	for (const result of probes.R1 ?? []) expect(result).toContain("closed to the design-review critic");
	for (const turn of faux.seen["blind-critic"]) expect(turn.raw).not.toContain("FIRST-DECISION-TEXT");
	for (const turn of [...faux.seen["blind-critic"], ...faux.seen["design-review-critic"]]) expect(turn.raw).not.toContain("GENERATOR-PRIVATE-REASONING");
	expect(blind1).not.toContain("package.md");
	expect(blind1).not.toContain("FIRST-DECISION-TEXT");
	expect(review1).toContain("reviews/intake/02/package.md");
	expect(blind2).toContain("BLIND-FINDING-TITLE");
	expect(blind2).toContain("BLIND-RESPONSE-NOTE");
	expect(blind2).toContain("DEVIATION-DECISION-TEXT");
	expect(blind2).not.toContain("FIRST-DECISION-TEXT");
	expect(blind2).not.toContain("REVIEW-FINDING-TITLE");
	expect(review2).toContain("REVIEW-FINDING-TITLE");
	expect(review2).toContain("REVIEW-RESPONSE-NOTE");
	expect(review2).not.toContain("BLIND-FINDING-TITLE");

	const blindReview = await readJsonFile<Review>(`${project.reviews}/intake/02/blind.json`);
	const designReview = await readJsonFile<Review>(`${project.reviews}/intake/02/design-review.json`);
	const generatorId = state.stages[0]?.conversations.find((c) => c.role === "generator")?.conversationId;
	const ids = [generatorId, blindReview.reviewer.conversationId, designReview.reviewer.conversationId];
	expect(new Set(ids).size).toBe(3);
	expect(blindReview).toMatchObject({ critic: "blind", iteration: 2, stageKey: "intake", reviewer: { role: "blind-critic" } });
	expect(blindReview.inputs.join(" ")).not.toContain("package.md");
	expect(designReview.inputs).toContain("reviews/intake/02/package.md");
	const blindTranscript = await harness.transcript(slug, blindReview.reviewer.conversationId as number);
	expect(blindTranscript.length).toBeGreaterThan(0);
	expect(JSON.stringify(blindTranscript)).not.toContain("GENERATOR-PRIVATE-REASONING");

	const decisions = (await readFile(project.decisionLog, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as DecisionEntry);
	expect(decisions.map((d) => [d.id, d.kind])).toEqual([["D-0001", "decision"], ["D-0002", "deviation"]]);
});
