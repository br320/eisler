import { mkdir, readFile, writeFile } from "node:fs/promises";
import { defineEislerTool, projectPaths } from "@eisler/contracts";
import type { AgentDelegate, DecisionEntry, Feedback, GateDecision, GatePackage, ReleaseManifest, StageRequirement, ToolPackage } from "@eisler/contracts";
import { afterEach, expect, test } from "vitest";
import type { EislerHarness } from "../src/index.js";
import { call, fakeCheck, fauxModels, freshWorkspace, git, listDir, makeHarness, readJsonFile, removeWorkspaces, say, simpleStage, stageKeyOf, watch } from "./helpers.js";
import type { Brain } from "./helpers.js";

let harness: EislerHarness | undefined;
afterEach(async () => {
	await harness?.close();
	harness = undefined;
	await removeWorkspaces();
});

const acceptingCritic: Brain = () => call(["submit_review", { verdict: "accept", summary: "fine", findings: [] }]);

test("the run stops at the single human gate; approve continues, redirect re-enters concept, a repeat is refused", async () => {
	const workspace = await freshWorkspace("gate");
	const briefs: string[] = [];
	const generator: Brain = (turn) => {
		if (turn.last.role === "toolResult") return say("done");
		const key = stageKeyOf(turn.text);
		briefs.push(key);
		if (key === "intake") {
			const features = [
				{ id: "power", title: "Power", summary: "Input stage" },
				{ id: "usb", title: "USB", summary: "USB port" },
			];
			return call(["write_file", { path: "spec/features.json", content: JSON.stringify(features) }]);
		}
		if (key.startsWith("concept:")) return call(["write_file", { path: `concept/${key.slice(8)}/proposal.md`, content: `# ${key}\n` }]);
		if (key === "concept-integration") {
			const gate = { schema: 1, project: "gate", round: 1, summary: "s", items: [{ id: "G1", kind: "decision", feature: "power", title: "Buck", proposal: "Use a buck" }], bom: { path: "concept/bom.json" }, createdAt: "2026-11-27T00:00:00Z" };
			return call(["write_file", { path: "gate/package.json", content: JSON.stringify(gate) }]);
		}
		const plan: [string, Record<string, unknown>] = ["write_file", { path: "pcb/plan.md", content: "# Plan\n" }];
		// Feedback posted at the gate arrives in the brief of the stage after it.
		return turn.text.includes("GATE-FEEDBACK") ? call(plan, ["resolve_feedback", { id: "F-0001", status: "addressed", note: "done" }]) : call(plan);
	};
	const stages: StageRequirement[] = [
		simpleStage("intake", "spec/features.json"),
		simpleStage("concept", "concept/{item}/proposal.md", { perFeature: true }),
		simpleStage("concept-integration", "gate/package.json"),
		{ stage: "gate", title: "Gate", artifacts: [], checks: [], critics: [] },
		simpleStage("pcb-setup", "pcb/plan.md"),
	];
	harness = await makeHarness(workspace, fauxModels({ generator }), { stages });

	// Run 1: approve.
	const first = await harness.createProject({ name: "Gate", brief: "b" });
	const seen = watch(harness, first.slug);
	await harness.startRun(first.slug);
	const waiting = await seen.until((s) => s.status === "awaiting-gate", "the gate");
	expect(waiting.gate).toEqual({ open: true, round: 1 });
	expect(waiting.stages.map((s) => [s.key, s.status])).toEqual([
		["intake", "passed"],
		["concept:power", "passed"],
		["concept:usb", "passed"],
		["concept-integration", "passed"],
		["gate", "awaiting-human"],
	]);
	expect(await harness.getGate(first.slug)).toMatchObject({ items: [{ id: "G1" }], feedback: [] });
	// Feedback posted while the run waits is returned with the package, not written into it.
	await harness.submitFeedback(first.slug, { target: { path: "gate/package.json" }, text: "GATE-FEEDBACK" });
	expect((await harness.getGate(first.slug))?.feedback).toMatchObject([{ id: "F-0001", status: "open", text: "GATE-FEEDBACK" }]);
	expect(await readJsonFile<GatePackage>(`${projectPaths(workspace, first.slug).gate}/package.json`)).not.toHaveProperty("feedback");
	expect((await harness.listProjects())[0]).toMatchObject({ slug: first.slug, status: "awaiting-gate" });
	expect(await harness.decideGate(first.slug, { round: 2, action: "approve" })).toEqual({ accepted: false, reason: "wrong-round" });
	expect(await harness.decideGate(first.slug, { round: 1, action: "approve", decidedBy: "owner" })).toEqual({ accepted: true });
	await seen.until((s) => s.status === "completed", "the run to complete");
	const repeated = await harness.decideGate(first.slug, { round: 1, action: "approve" });
	expect(repeated.accepted).toBe(false);
	const project = projectPaths(workspace, first.slug);
	expect(await readJsonFile<Feedback>(`${project.feedback}/F-0001.json`)).toMatchObject({ status: "addressed", deliveredTo: "pcb-setup" });
	expect((await harness.getGate(first.slug))?.feedback).toEqual([]);
	expect(await readJsonFile<GateDecision>(`${project.gate}/decision.json`)).toMatchObject({ round: 1, action: "approve", decidedBy: "owner" });
	expect(await git(project.root, "tag", "--list")).toContain("gate-approved-1");
	expect(seen.events.filter((e) => e.type === "gate").map((e) => (e.type === "gate" ? e.open : null))).toEqual([true, false]);

	// Run 2 (another project): redirect one item, which re-runs only its feature's concept.
	const second = await harness.createProject({ name: "Gate two", brief: "b" });
	const seen2 = watch(harness, second.slug);
	briefs.length = 0;
	await harness.startRun(second.slug);
	await seen2.until((s) => s.status === "awaiting-gate", "the gate");
	const redirect: GateDecision = { round: 1, action: "redirect", items: [{ id: "G1", action: "change", note: "Use an LDO instead" }] };
	expect(await harness.decideGate(second.slug, redirect)).toEqual({ accepted: true });
	const again = await seen2.until((s) => s.status === "awaiting-gate" && s.gate?.round === 2, "the gate, round 2");
	const decisionFile = `${projectPaths(workspace, second.slug).gate}/decision.json`;
	const redirected = await readJsonFile<GateDecision>(decisionFile);
	expect(again.gate).toEqual({ open: true, round: 2 });
	expect(briefs).toEqual(["intake", "concept:power", "concept:usb", "concept-integration", "concept:power", "concept-integration"]);
	expect(await harness.decideGate(second.slug, redirect)).toMatchObject({ accepted: false });
	expect(await harness.decideGate(second.slug, { round: 2, action: "approve" })).toEqual({ accepted: true });
	await seen2.until((s) => s.status === "completed", "the run to complete");
	const approved = await readJsonFile<GateDecision>(decisionFile);
	expect(approved).toMatchObject({ round: 2, action: "approve" });
	expect(Date.parse(approved.decidedAt ?? "")).toBeGreaterThan(Date.parse(redirected.decidedAt ?? ""));
	const decisions = (await readFile(projectPaths(workspace, second.slug).decisionLog, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as DecisionEntry);
	expect(decisions.filter((d) => d.kind === "human")).toHaveLength(1);
	expect(decisions[0]?.decision).toContain("Use an LDO instead");
});

test("a redirect survives a stop and start during the rework: every redirected stage runs again and the gate opens as the next round", async () => {
	const workspace = await freshWorkspace("redirect-stop");
	const briefs: { key: string; text: string }[] = [];
	let hangOn: string | undefined;
	const generator: Brain = (turn) => {
		if (turn.last.role === "toolResult") return say("done");
		const key = stageKeyOf(turn.text);
		briefs.push({ key, text: turn.text });
		if (key === hangOn) return new Promise((_resolve, reject) => turn.signal?.addEventListener("abort", () => reject(new Error("request aborted"))));
		if (key === "intake") return call(["write_file", { path: "spec/features.json", content: JSON.stringify([{ id: "a", title: "A", summary: "a" }, { id: "b", title: "B", summary: "b" }]) }]);
		if (key.startsWith("concept:")) return call(["write_file", { path: `concept/${key.slice(8)}/proposal.md`, content: `# ${key}\n` }]);
		return call(["write_file", { path: "gate/package.json", content: "{}" }]);
	};
	const stages: StageRequirement[] = [
		simpleStage("intake", "spec/features.json"),
		simpleStage("concept", "concept/{item}/proposal.md", { perFeature: true }),
		simpleStage("concept-integration", "gate/package.json"),
		{ stage: "gate", title: "Gate", artifacts: [], checks: [], critics: [] },
	];
	harness = await makeHarness(workspace, fauxModels({ generator }), { stages });
	const { slug } = await harness.createProject({ name: "Redirect stop", brief: "b" });
	const seen = watch(harness, slug);
	await harness.startRun(slug);
	await seen.until((s) => s.status === "awaiting-gate", "the gate");

	briefs.length = 0;
	hangOn = "concept:a";
	expect(await harness.decideGate(slug, { round: 1, action: "redirect", note: "REDIRECT-NOTE" })).toEqual({ accepted: true });
	await seen.until((s) => s.currentStage === "concept:a" && briefs.length === 1, "the redone concept:a to be in flight");
	expect((await harness.stopRun(slug)).status).toBe("stopped");

	briefs.length = 0;
	hangOn = undefined;
	await harness.startRun(slug);
	const again = await seen.until((s) => s.status === "awaiting-gate", "the gate after the rework");
	expect(again.gate).toEqual({ open: true, round: 2 });
	expect(briefs.map((brief) => brief.key)).toEqual(["concept:a", "concept:b", "concept-integration"]);
	for (const brief of briefs) expect(brief.text).toContain("REDIRECT-NOTE");

	// Stopping at the gate and starting again re-opens the same round, and the rework is not repeated.
	await harness.stopRun(slug);
	await harness.startRun(slug);
	expect((await seen.until((s) => s.status === "awaiting-gate", "the gate after a stop")).gate).toEqual({ open: true, round: 2 });
	expect(briefs).toHaveLength(3);
	expect(await harness.decideGate(slug, { round: 2, action: "approve" })).toEqual({ accepted: true });
	await seen.until((s) => s.status === "completed", "the run to complete");
});

test("a run resumes after the SQLite storage is closed while the blind critic is pending", async () => {
	const workspace = await freshWorkspace("restart");
	const stages: StageRequirement[] = [
		simpleStage("intake", "spec/spec.md", { critics: ["blind", "design-review"] }),
		{ stage: "gate", title: "Gate", artifacts: [], checks: [], critics: [] },
		simpleStage("pcb-setup", "pcb/plan.md"),
	];
	const generator: Brain = (turn) =>
		turn.last.role === "toolResult"
			? say("done")
			: stageKeyOf(turn.text) === "pcb-setup"
				? call(["write_file", { path: "pcb/plan.md", content: "# Plan\n" }])
				: call(
					["log_decision", { key: "k", title: "T", decision: "d", rationale: "r" }],
					["write_file", { path: "spec/spec.md", content: "# Spec\n" }],
					["write_file", { path: "reviews/intake/package.md", content: "D-0001\n" }],
				);
	// The first process's blind critic never answers: its request hangs until the harness closes.
	const hanging: Brain = (turn) => new Promise((_resolve, reject) => turn.signal?.addEventListener("abort", () => reject(new Error("request aborted"))));
	const faux1 = fauxModels({ generator, "blind-critic": hanging, "design-review-critic": acceptingCritic });
	harness = await makeHarness(workspace, faux1, { stages, storage: "sqlite" });
	const { slug } = await harness.createProject({ name: "Restart", brief: "b" });
	const seen = watch(harness, slug);
	await harness.startRun(slug);
	await seen.until((s) => s.stages[0]?.status === "reviewing" && faux1.seen["blind-critic"].length === 1, "the blind critic's request");
	await harness.close();
	const project = projectPaths(workspace, slug);
	expect(await listDir(`${project.reviews}/intake/01`)).toEqual(["package.md"]);

	// A new process: fresh providers, fresh scripts, the same SQLite file.
	const faux2 = fauxModels({ generator, "blind-critic": acceptingCritic, "design-review-critic": acceptingCritic });
	harness = await makeHarness(workspace, faux2, { stages, storage: "sqlite" });
	expect((await harness.listProjects())[0]).toMatchObject({ slug, status: "running", currentStage: "intake" });
	const seen2 = watch(harness, slug);
	const state = await seen2.until((s) => s.status === "awaiting-gate", "the resumed run to reach the gate");
	expect(await listDir(`${project.reviews}/intake`)).toEqual(["01", "package.md"]);
	expect(await listDir(`${project.reviews}/intake/01`)).toEqual(["blind.json", "design-review.json", "package.md"]);
	expect(state.stages[0]?.conversations.map((c) => c.role)).toEqual(["generator", "blind-critic", "design-review-critic"]);
	expect(faux2.seen.generator).toHaveLength(0);
	expect(faux2.seen["blind-critic"]).toHaveLength(1);
	expect(await harness.listStageMetrics(slug)).toHaveLength(1);

	// A third process: the gate decision arrives after another restart and is not lost.
	await harness.close();
	const faux3 = fauxModels({ generator });
	harness = await makeHarness(workspace, faux3, { stages, storage: "sqlite" });
	expect((await harness.listProjects())[0]).toMatchObject({ slug, status: "awaiting-gate" });
	expect(await harness.decideGate(slug, { round: 1, action: "approve" })).toEqual({ accepted: true });
	const done = await watch(harness, slug).until((s) => s.status === "completed", "the run to complete");
	expect(done.stages.map((s) => s.status)).toEqual(["passed", "passed", "passed"]);
	expect(faux3.seen.generator.length).toBeGreaterThan(0);
});

test("only a check that cannot run escalates: retry runs the stage again, accept-as-is moves on", async () => {
	const workspace = await freshWorkspace("escalation");
	let intakeBroken = true;
	const briefs: string[] = [];
	const generator: Brain = (turn) => {
		if (turn.last.role === "toolResult") return say("done");
		const key = stageKeyOf(turn.text);
		briefs.push(turn.text);
		return call(["write_file", key === "intake" ? { path: "spec/spec.md", content: `# Spec ${turn.call}\n` } : { path: "pcb/plan.md", content: `# Plan ${turn.call}\n` }]);
	};
	harness = await makeHarness(workspace, fauxModels({ generator }), {
		stages: [
			simpleStage("intake", "spec/spec.md", { checks: ["harness.artifacts", "test.intake"] }),
			simpleStage("pcb-setup", "pcb/plan.md", { checks: ["harness.artifacts", "test.never"] }),
		],
		checks: [fakeCheck("test.intake", () => (intakeBroken ? "error" : "pass")), fakeCheck("test.never", () => "error")],
	});
	const { slug } = await harness.createProject({ name: "Escalation", brief: "b" });
	const project = projectPaths(workspace, slug);
	const seen = watch(harness, slug);
	await harness.startRun(slug);

	// A check whose tool cannot run is not a design problem: three such rounds in a row need the owner.
	const stuck = await seen.until((s) => s.status === "awaiting-human", "the first escalation");
	expect(stuck.escalation).toMatchObject({ id: "E-0001", stageKey: "intake", reason: "check-error" });
	expect(stuck.escalation?.summary).toContain("could not run three rounds in a row");
	expect(stuck.escalation?.open.map((ref) => ref.path)).toEqual(["checks/intake/03/test.intake.json"]);
	expect(stuck.stages[0]).toMatchObject({ status: "escalated", iteration: 3 });
	expect(await harness.resolveEscalation(slug, { escalationId: "E-9999", action: "retry" })).toMatchObject({ accepted: false });
	intakeBroken = false;
	expect(await harness.resolveEscalation(slug, { escalationId: "E-0001", action: "retry", note: "RETRY-GUIDANCE" })).toEqual({ accepted: true });

	const stuckAgain = await seen.until((s) => s.status === "awaiting-human" && s.escalation?.id === "E-0002", "the second escalation");
	expect(stuckAgain.stages[0]).toMatchObject({ status: "passed", iteration: 4 });
	const retryBrief = briefs.find((text) => text.includes("RETRY-GUIDANCE"));
	expect(retryBrief).toContain("The previous attempt was escalated (check-error)");
	expect(retryBrief).toContain("Still open: checks/intake/03/test.intake.json");
	expect(await listDir(`${project.checks}/intake`)).toEqual(["01", "02", "03", "04"]);
	expect(stuckAgain.escalation).toMatchObject({ stageKey: "pcb-setup", reason: "check-error" });
	expect(await harness.resolveEscalation(slug, { escalationId: "E-0002", action: "accept-as-is", note: "Good enough" })).toEqual({ accepted: true });
	const done = await seen.until((s) => s.status === "completed", "the run to complete");
	expect(done.escalation).toBeUndefined();
	expect(done.stages.map((s) => [s.key, s.status])).toEqual([["intake", "passed"], ["pcb-setup", "accepted"]]);

	const decisions = (await readFile(project.decisionLog, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as DecisionEntry);
	expect(decisions.map((d) => [d.kind, d.stageKey])).toEqual([["human", "intake"], ["human", "pcb-setup"]]);
	expect(decisions[1]?.rationale).toBe("Good enough");
	// Each line counts the rounds of its own attempt; the stage's round numbering continues (4 above).
	expect((await harness.listStageMetrics(slug)).map((m) => [m.stageKey, m.outcome, m.iterations])).toEqual([["intake", "escalated", 3], ["intake", "passed", 1], ["pcb-setup", "escalated", 3]]);
	expect(seen.events.filter((e) => e.type === "escalation")).toHaveLength(2);
});

test("a retried stage is told the blocking findings the escalated attempt left open", async () => {
	const workspace = await freshWorkspace("retry-findings");
	const briefs: string[] = [];
	let broken = false;
	const generator: Brain = (turn) => {
		if (turn.last.role === "toolResult") return say("done");
		briefs.push(turn.text);
		return call(["write_file", { path: "spec/spec.md", content: `# Spec ${turn.call}\n` }]);
	};
	let reviews = 0;
	const blind: Brain = () => {
		reviews += 1;
		// The first review raises a finding; then the check's tool breaks, so the attempt escalates with it open.
		if (reviews === 1) broken = true;
		const findings = reviews === 1 ? [{ id: "B1", severity: "major", title: "OPEN-FINDING-TITLE", detail: "The input is unprotected." }] : [];
		return call(["submit_review", { verdict: reviews === 1 ? "revise" : "accept", summary: "s", findings }]);
	};
	harness = await makeHarness(workspace, fauxModels({ generator, "blind-critic": blind }), {
		stages: [simpleStage("intake", "spec/spec.md", { checks: ["harness.artifacts", "test.tool"], critics: ["blind"] })],
		checks: [fakeCheck("test.tool", () => (broken ? "error" : "pass"))],
	});
	const { slug } = await harness.createProject({ name: "Retry findings", brief: "b" });
	const seen = watch(harness, slug);
	await harness.startRun(slug);
	const stuck = await seen.until((s) => s.status === "awaiting-human", "the escalation");
	expect(stuck.escalation).toMatchObject({ reason: "check-error" });
	expect(briefs[0]).not.toContain("Blocking findings left by the previous attempt");

	broken = false;
	expect(await harness.resolveEscalation(slug, { escalationId: stuck.escalation?.id ?? "", action: "retry" })).toEqual({ accepted: true });
	const done = await seen.until((s) => s.status === "completed", "the run to complete");
	expect(done.stages[0]).toMatchObject({ status: "passed", iteration: 5 });
	const retry = briefs.find((text) => text.includes("Blocking findings left by the previous attempt")) ?? "";
	expect(retry).toContain("Blocking findings left by the previous attempt (full reviews: reviews/intake/01/)");
	expect(retry).toContain("blind B1 (major, round 1) OPEN-FINDING-TITLE");
	expect(retry).toContain("reviews/intake/responses.json");
});

test("a check that cannot run three rounds in a row escalates as check-error, and a stopped run resumes", async () => {
	const workspace = await freshWorkspace("stop");
	let broken = true;
	let hang = true;
	const generator: Brain = (turn) => {
		if (hang) return new Promise((_resolve, reject) => turn.signal?.addEventListener("abort", () => reject(new Error("request aborted"))));
		return turn.last.role === "toolResult" ? say("done") : call(["write_file", { path: "spec/spec.md", content: "# Spec\n" }]);
	};
	const faux = fauxModels({ generator });
	harness = await makeHarness(workspace, faux, {
		stages: [simpleStage("intake", "spec/spec.md", { checks: ["harness.artifacts", "test.broken"] })],
		checks: [fakeCheck("test.broken", () => (broken ? "error" : "pass"))],
	});
	const { slug } = await harness.createProject({ name: "Stop", brief: "b" });
	const seen = watch(harness, slug);
	await harness.startRun(slug);

	// Stop while the generator's request is in flight, then start again.
	await seen.until((s) => s.stages[0]?.status === "generating" && faux.seen.generator.length === 1, "the generator's request");
	const stopped = await harness.stopRun(slug);
	expect(stopped).toMatchObject({ status: "stopped", stages: [{ key: "intake", status: "pending" }] });
	// The stopped attempt has its own metrics line, so its tokens and cost are not lost.
	expect((await harness.listStageMetrics(slug)).map((m) => [m.stageKey, m.outcome])).toEqual([["intake", "stopped"]]);
	hang = false;
	expect((await harness.startRun(slug)).status).toBe("running");

	const stuck = await seen.until((s) => s.status === "awaiting-human", "the escalation");
	expect(stuck.escalation).toMatchObject({ reason: "check-error" });
	expect(stuck.stages[0]?.iteration).toBe(4);

	expect((await harness.stopRun(slug)).status).toBe("stopped");
	expect(await harness.resolveEscalation(slug, { escalationId: stuck.escalation?.id ?? "", action: "retry" })).toMatchObject({ accepted: false });
	broken = false;
	await harness.startRun(slug);
	const done = await seen.until((s) => s.status === "completed", "the resumed run to complete");
	expect(done.stages[0]).toMatchObject({ status: "passed", iteration: 5 });
	expect((await harness.startRun(slug)).status).toBe("completed");
});

test("release: a delegate runs as an independent agent, and the release commit is stamped and tagged", async () => {
	const workspace = await freshWorkspace("release");
	const releaseTool = defineEislerTool<Record<string, never>>({
		name: "test_release",
		description: "Write a release manifest",
		parameters: { type: "object", properties: {} },
		effect: "write",
		execute: async (_args, context) => {
			const manifest: ReleaseManifest = { schema: 1, project: context.project.slug, revision: "A", createdAt: "2026-11-27T00:00:00Z", kicadVersion: "10.0.5", commit: null, inputs: [], files: [] };
			await mkdir(`${context.project.release}/A`, { recursive: true });
			await writeFile(`${context.project.release}/A/manifest.json`, JSON.stringify(manifest));
			return { text: "release written", changed: [{ path: "release/A/manifest.json" }] };
		},
	});
	const whoAmI = defineEislerTool<Record<string, never>>({
		name: "test_whoami",
		description: "Report the caller",
		parameters: { type: "object", properties: {} },
		effect: "read",
		execute: async (_args, context) => ({ text: `caller=${context.caller.role} delegatedBy=${context.delegatedBy?.role ?? "nobody"}` }),
	});
	const verify: AgentDelegate<{ item: string }> = {
		name: "test_verify",
		description: "Have an independent agent verify an item",
		parameters: { type: "object", properties: { item: { type: "string" } }, required: ["item"] },
		role: "library-verifier",
		tools: ["test_whoami"],
		brief: async (args) => `VERIFY-BRIEF for ${args.item}`,
		collect: async (args, _context, delegate) => ({ text: `verified ${args.item} by ${delegate.role} in conversation ${delegate.conversationId}` }),
	};
	const tools: ToolPackage = { name: "test", tools: [releaseTool as never, whoAmI as never], delegates: [verify as never] };

	const results: string[] = [];
	const generator: Brain = (turn) => {
		if (turn.last.role !== "toolResult") return call(["test_verify", { item: "R1" }]);
		results.push(turn.text);
		return results.length === 1 ? call(["test_release", {}]) : say("GENERATOR-SECRET done");
	};
	const verifierResults: string[] = [];
	const verifier: Brain = (turn) => {
		if (turn.last.role !== "toolResult") return call(["test_whoami", {}]);
		verifierResults.push(turn.text);
		return say("verified");
	};
	const faux = fauxModels({ generator, "library-verifier": verifier });
	harness = await makeHarness(workspace, faux, { stages: [simpleStage("release", "release/*/manifest.json")], toolPackages: [tools] });
	const { slug } = await harness.createProject({ name: "Release", brief: "b" });
	const project = projectPaths(workspace, slug);
	const seen = watch(harness, slug);
	await harness.startRun(slug);
	const state = await seen.until((s) => s.status === "completed", "the run to complete");

	// The delegate saw only its brief, got exactly its tools, and its tool calls know who delegated.
	expect(faux.seen["library-verifier"][0]?.text).toBe("VERIFY-BRIEF for R1");
	expect(faux.seen["library-verifier"][0]?.raw).not.toContain("test_release");
	expect(faux.seen["library-verifier"][0]?.raw).not.toContain("read_file");
	expect(verifierResults).toEqual(["caller=library-verifier delegatedBy=generator"]);
	const verifierConversation = state.stages[0]?.conversations.find((c) => c.role === "library-verifier")?.conversationId;
	expect(results[0]).toBe(`verified R1 by library-verifier in conversation ${verifierConversation}`);
	const [metrics] = await harness.listStageMetrics(slug);
	expect(metrics?.usage.map((u) => u.role).sort()).toEqual(["generator", "library-verifier"]);
	expect(metrics?.toolCalls).toBe(3);

	// The manifest holds the stage commit; a second commit records it and carries the tag.
	const manifest = await readJsonFile<ReleaseManifest>(`${project.release}/A/manifest.json`);
	const log = (await git(project.root, "log", "--format=%H %s")).split("\n");
	expect(log[0]).toMatch(/ release\(A\): record commit$/);
	expect(log[1]).toMatch(/ stage\(release\): passed$/);
	expect(manifest.commit).toBe(log[1]?.split(" ")[0]);
	expect(await git(project.root, "rev-parse", "release-A")).toBe(log[0]?.split(" ")[0]);
	expect(await listDir(project.root)).toContain("artifacts.json");
});
