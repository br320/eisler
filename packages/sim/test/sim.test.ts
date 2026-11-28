import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryPaths, projectPaths, workspacePaths } from "@eisler/contracts";
import type { AnalysisDefinition, CheckContext, CheckResult, ProjectPaths, ToolContext, ToolResult } from "@eisler/contracts";
import { initProject, initWorkspace, openVersionStore, PROJECT_GITIGNORE } from "@eisler/store";
import { describe, expect, it } from "vitest";
import { createChecks, createSim, createToolPackage, evaluateThermal, parseRawFile, renderChart } from "../src/index.js";
import type { Sim, SimOptions } from "../src/index.js";

const scratch = join(dirname(fileURLToPath(import.meta.url)), "..", ".tmp", "test");
const versions = (project: ProjectPaths) => openVersionStore(project.root, { gitignore: PROJECT_GITIGNORE });

async function freshProject(name: string): Promise<ProjectPaths> {
	const workspace = workspacePaths(join(scratch, name));
	rmSync(workspace.root, { recursive: true, force: true });
	await initWorkspace(workspace);
	const project = projectPaths(workspace, "demo");
	await initProject(project, { name: "Demo", brief: "sim test" });
	return project;
}

const sim = (options: Partial<SimOptions> = {}): Sim => createSim({ versions, ...options });
const library = (project: ProjectPaths) => libraryPaths(workspacePaths(join(project.root, "..", "..")));
const check = (instance: Sim, project: ProjectPaths, stageKey = "schematic"): Promise<CheckResult> => {
	const context: CheckContext = { project, library: library(project), stageKey, signal: new AbortController().signal };
	const definition = createChecks(instance)[0];
	if (!definition) throw new Error("no check");
	return definition.run(context);
};

const DIVIDER_SCRIPT = `
import { readFileSync, writeFileSync } from "node:fs";
const inputs = JSON.parse(readFileSync(process.argv[2], "utf8"));
const vin = inputs.vin.value, r1 = inputs.r1.value, r2 = inputs.r2.value, tol = inputs.tolerance.value;
const vout = (top, bottom) => vin * bottom / (top + bottom);
const rows = [];
for (let step = -10; step <= 10; step += 1) {
  const d = (tol * step) / 10;
  rows.push([d * 100, vout(r1 * (1 + d), r2 * (1 - d)), vout(r1 * (1 - d), r2 * (1 + d))]);
}
const nominal = vout(r1, r2);
const low = vout(r1 * (1 + tol), r2 * (1 - tol));
const high = vout(r1 * (1 - tol), r2 * (1 + tol));
console.log("nominal", nominal);
writeFileSync(process.argv[3], JSON.stringify({
  outputs: [{ name: "vout_nominal", value: nominal, unit: "V" }, { name: "vout_min", value: low, unit: "V" }, { name: "vout_max", value: high, unit: "V" }],
  assertions: [{ id: "vout-window", description: "Divider output stays inside the ADC window", pass: low >= 1.5 && high <= 1.8, actual: high, limit: "1.5 V <= vout <= 1.8 V" }],
  series: [{ id: "tolerance-sweep", title: "Divider output over resistor tolerance", x: { label: "Resistor deviation", unit: "%" }, y: { label: "Output", unit: "V" }, columns: ["deviation", "vout low corner", "vout high corner"], rows }],
}));
`;

const divider = (r2: number): AnalysisDefinition => ({
	schema: 1,
	id: "adc-divider",
	kind: "calculation",
	title: "ADC input divider",
	purpose: "Shows the divided 3.3 V rail stays inside the ADC input window over resistor tolerance.",
	entry: "calc.mjs",
	runtime: "node",
	inputs: { vin: { value: 3.3, unit: "V", source: "spec" }, r1: { value: 10_000, unit: "Ω" }, r2: { value: r2, unit: "Ω" }, tolerance: { value: 0.01, source: { document: "datasheets/yageo/rc0402.pdf", page: 2 } } },
	dependsOn: [],
	stageKey: "concept:adc",
});

const RC_NETLIST = `.title RC low-pass
.include params.inc
V1 in 0 PULSE(0 1 0 1n 1n 1 2)
R1 in out {r}
C1 out 0 {c}
.tran 10u 6m
.meas tran trise TRIG v(out) VAL=0.1 RISE=1 TARG v(out) VAL=0.9 RISE=1
.end
`;

const rcLowPass: AnalysisDefinition = {
	schema: 1,
	id: "rc-rise-time",
	kind: "spice",
	title: "RC low-pass rise time",
	purpose: "10-90 % rise time of the RC filter is below 2.5 ms.",
	entry: "circuit.cir",
	runtime: "ngspice",
	inputs: { r: { value: 1000, unit: "Ω" }, c: { value: 1e-6, unit: "F" } },
	dependsOn: [],
	stageKey: "schematic",
	spice: { plot: ["v(out)", "v(in)"], limits: [{ id: "rise-time", description: "Rise time below 2.5 ms", measure: "trise", max: 2.5e-3 }] },
};

describe("sim", () => {
	it("runs a node calculation, binds it to the revision, detects staleness and compares runs", async () => {
		const project = await freshProject("node");
		const instance = sim();
		expect(await instance.define(project, divider(10_000), [{ path: "calc.mjs", content: DIVIDER_SCRIPT }])).toEqual({ changed: true });
		expect(await instance.define(project, divider(10_000), [{ path: "calc.mjs", content: DIVIDER_SCRIPT }])).toEqual({ changed: false });

		const first = await instance.run(project, "adc-divider");
		expect(first.status).toBe("ok");
		expect(first.outputs.find((output) => output.name === "vout_nominal")?.value).toBeCloseTo(1.65, 12);
		expect(first.assertions).toMatchObject([{ id: "vout-window", pass: true }]);
		expect(first.runId).toMatch(new RegExp(`^\\d{8}T\\d{6}Z-${first.revision.inputsHash.slice(0, 8)}$`));
		expect(first.sources).toEqual([{ document: "datasheets/yageo/rc0402.pdf", page: 2 }]);
		const runDir = join(project.analysis, "adc-divider", "runs", first.runId);
		expect(JSON.parse(readFileSync(join(runDir, "result.json"), "utf8"))).toEqual(first);
		expect(JSON.parse(readFileSync(join(runDir, "inputs.json"), "utf8")).r2).toEqual({ value: 10_000, unit: "Ω" });
		expect(readFileSync(join(runDir, "log.txt"), "utf8")).toContain("nominal 1.65");
		const csv = readFileSync(join(runDir, "tolerance-sweep.csv"), "utf8").trim().split("\n");
		expect(csv[0]).toBe("deviation,vout low corner,vout high corner");
		expect(csv).toHaveLength(22);
		expect(readFileSync(join(runDir, "tolerance-sweep.svg"), "utf8")).toMatch(/^<svg[\s\S]*Resistor deviation \(%\)[\s\S]*<\/svg>\n$/);
		expect(existsSync(join(project.state, "sim", `adc-divider.${first.runId}`))).toBe(false);

		expect((await instance.get(project, "adc-divider"))?.stale).toBe(false);
		expect((await instance.run(project, "adc-divider", { reuseIfCurrent: true })).runId).toBe(first.runId);
		expect((await check(instance, project, "concept:adc")).status).toBe("pass");

		// Editing an input makes the latest run stale; the divider now leaves the window, so the re-run fails its assertion.
		expect(await instance.define(project, divider(12_000), [])).toEqual({ changed: true });
		expect(await instance.get(project, "adc-divider")).toMatchObject({ stale: true, runCount: 1 });
		const stale = await check(instance, project, "schematic");
		expect(stale.status).toBe("fail");
		expect(stale.issues.map((issue) => issue.code)).toEqual(["analysis-stale"]);
		// An analysis defined at a later stage is not this stage's business.
		expect((await check(instance, project, "intake")).status).toBe("pass");

		const second = await instance.run(project, "adc-divider", { reuseIfCurrent: true });
		expect(second.runId > first.runId).toBe(true);
		expect(second.status).toBe("failed");
		expect(await instance.get(project, "adc-divider")).toMatchObject({ stale: false, runCount: 2 });
		const failing = await check(instance, project);
		expect(failing.status).toBe("fail");
		expect(failing.issues[0]?.code).toBe("analysis-failed");

		const comparison = await instance.compare(project, "adc-divider", first.runId, second.runId);
		expect(comparison.inputsChanged).toBe(true);
		expect(comparison.outputs.find((output) => output.name === "vout_nominal")?.delta).toBeCloseTo(1.8 - 1.65, 12);
		expect(comparison.assertions).toEqual([{ id: "vout-window", a: true, b: false }]);
	});

	it("lists an analysis it cannot load with loadError instead of failing the whole list", async () => {
		const project = await freshProject("load-error");
		const instance = sim();
		await instance.define(project, divider(10_000), [{ path: "calc.mjs", content: DIVIDER_SCRIPT }]);
		const run = await instance.run(project, "adc-divider");
		const broken = { ...divider(10_000), id: "broken-divider", title: "Broken divider" };
		await instance.define(project, broken, [{ path: "calc.mjs", content: DIVIDER_SCRIPT }]);
		await instance.run(project, "broken-divider");
		const definitionFile = join(project.analysis, "broken-divider", "definition.json");
		writeFileSync(definitionFile, readFileSync(definitionFile, "utf8").slice(0, 40));

		const summaries = await instance.list(project);
		expect(summaries.map((summary) => summary.definition.id)).toEqual(["adc-divider", "broken-divider"]);
		expect(summaries[0]).toMatchObject({ stale: false, runCount: 1 });
		expect(summaries[0]?.loadError).toBeUndefined();
		expect(summaries[1]).toMatchObject({ definition: { schema: 1, id: "broken-divider", title: "", inputs: {}, dependsOn: [] }, stale: true, runCount: 1 });
		expect(summaries[1]?.loadError).toMatch(/^analysis\/broken-divider\/definition\.json cannot be read: /);
		const result = await check(instance, project);
		expect(result.status).toBe("fail");
		expect(result.issues).toMatchObject([{ code: "analysis-unreadable", severity: "error" }]);
		expect(result.issues[0]?.message).toContain(summaries[1]?.loadError);

		// A damaged newest result.json is reported the same way; the definition is intact, so a new run repairs it.
		const resultFile = join(project.analysis, "adc-divider", "runs", run.runId, "result.json");
		writeFileSync(resultFile, readFileSync(resultFile, "utf8").slice(0, 40));
		const damaged = await instance.get(project, "adc-divider");
		expect(damaged).toMatchObject({ definition: { title: "ADC input divider" }, stale: true, runCount: 1 });
		expect(damaged?.latest).toBeUndefined();
		expect(damaged?.loadError).toContain(`analysis/adc-divider/runs/${run.runId}/result.json`);
		await instance.run(project, "adc-divider");
		expect(await instance.get(project, "adc-divider")).toMatchObject({ stale: false, runCount: 2, latest: { status: "ok" } });
	});

	it("reports a script that fails or writes a bad draft as an error run", async () => {
		const project = await freshProject("errors");
		const instance = sim();
		const base = { ...divider(10_000), id: "broken", inputs: {} };
		await instance.define(project, base, [{ path: "calc.mjs", content: "console.error('boom'); process.exit(3);" }]);
		const crashed = await instance.run(project, "broken");
		expect(crashed.status).toBe("error");
		expect(crashed.error).toMatch(/exited with code 3[\s\S]*boom/);
		await instance.define(project, base, [{ path: "calc.mjs", content: "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[3], JSON.stringify({ outputs: [{ name: 'x', value: null }] }));" }]);
		const invalid = await instance.run(project, "broken");
		expect(invalid.status).toBe("error");
		expect(invalid.error).toContain("draft.outputs[0].value");
		await expect(instance.define(project, { ...base, id: "Not_Kebab" }, [])).rejects.toThrow(/kebab-case/);
		await expect(instance.define(project, { ...base, id: "escape" }, [{ path: "../x.mjs", content: "" }])).rejects.toThrow(/relative path/);
	});

	it("runs an ngspice RC low-pass and reports a missing runtime as a check error", async () => {
		const project = await freshProject("ngspice");
		const instance = sim();
		await instance.define(project, rcLowPass, [{ path: "circuit.cir", content: RC_NETLIST }]);
		const run = await instance.run(project, "rc-rise-time");
		expect(run.error).toBeUndefined();
		expect(run.status).toBe("ok");
		expect(run.toolVersion).toMatch(/^ngspice-/);
		const analytic = 1000 * 1e-6 * Math.log(9);
		const measured = run.outputs.find((output) => output.name === "trise")?.value as number;
		expect(Math.abs(measured - analytic) / analytic).toBeLessThan(0.02);
		expect(run.assertions).toMatchObject([{ id: "rise-time", pass: true }]);
		const runDir = join(project.analysis, "rc-rise-time", "runs", run.runId);
		expect(readFileSync(join(runDir, "params.inc"), "utf8")).toContain(".param r=1000");
		const raw = parseRawFile(readFileSync(join(runDir, "raw.txt"), "utf8"));
		expect(raw.variables.map((variable) => variable.name)).toEqual(["time", "v(out)", "v(in)"]);
		expect(raw.values.length).toBeGreaterThan(10);
		expect(run.series).toMatchObject([{ id: "voltage", data: "voltage.csv", plot: "voltage.svg", x: { label: "Time", unit: "s" } }]);
		expect(readFileSync(join(runDir, "voltage.csv"), "utf8").trim().split("\n").length).toBeGreaterThan(10);
		expect((await check(instance, project)).status).toBe("pass");

		// The parameter really comes from the inputs: twice the capacitance, twice the rise time, limit broken.
		await instance.define(project, { ...rcLowPass, inputs: { ...rcLowPass.inputs, c: { value: 2e-6, unit: "F" } } }, []);
		const slower = await instance.run(project, "rc-rise-time");
		expect(slower.status).toBe("failed");
		expect((slower.outputs.find((output) => output.name === "trise")?.value as number) / measured).toBeCloseTo(2, 2);

		const withoutNgspice = sim({ ngspice: join(scratch, "no-such-ngspice") });
		const missing = await withoutNgspice.run(project, "rc-rise-time");
		expect(missing.status).toBe("error");
		expect(missing.error).toMatch(/runtime "ngspice" is not available/);
		const result = await check(withoutNgspice, project);
		expect(result.status).toBe("error");
		expect(result.issues.map((issue) => issue.code)).toEqual(["analysis-error", "runtime-missing"]);
	});

	it("stores an ngspice run that did not simulate the circuit as an error, not ok", async () => {
		const project = await freshProject("ngspice-failures");
		const instance = sim();
		const spice = (id: string): AnalysisDefinition => ({ ...rcLowPass, id, inputs: {}, spice: {} });
		const status = async (id: string, netlist: string): Promise<string> => {
			await instance.define(project, spice(id), [{ path: "circuit.cir", content: netlist }]);
			const run = await instance.run(project, id);
			return `${run.status}: ${run.error?.split("\n")[0] ?? ""}`;
		};
		// ngspice exits 0 and writes a raw file in every one of these cases.
		const aborted = "* abort\nV1 in 0 PULSE(0 10 1m 1p 1p 1 2)\nR1 in a 1\nD1 a 0 dm\nD2 0 a dm\nL1 a b 1n\nC1 b 0 1p\n.model dm D(is=1e-30 n=0.01)\n.options itl4=2 reltol=1e-12 abstol=1e-18 vntol=1e-15\n.tran 1u 5m\n.end\n";
		expect(await status("aborted", aborted)).toMatch(/^error: ngspice aborted the simulation/);
		expect(await status("malformed", "* bad\nV1 in 0 1\nR1 in out\n.tran 10u 5m\n.end\n")).toMatch(/^error: ngspice rejected a line of the netlist/);
		expect(await status("no-analysis", "* none\nV1 in 0 1\nR1 in 0 1k\n.end\n")).toMatch(/^error: ngspice ran no analysis/);
		const unmeasured = "* rc\nV1 in 0 PULSE(0 1 0 1n 1n 1 2)\nR1 in out 1k\nC1 out 0 1u\n.tran 10u 5m\n.meas tran never TRIG v(out) VAL=5 RISE=1 TARG v(out) VAL=6 RISE=1\n.end\n";
		expect(await status("unmeasured", unmeasured)).toMatch(/^error: \.meas without a result: never/);
		const result = await check(instance, project);
		expect(result.status).toBe("fail");
		expect(result.issues.map((issue) => issue.code)).toEqual(["analysis-error", "analysis-error", "analysis-error", "analysis-error"]);
		// The entry is .included, so a plain title line would be parsed as a component: it is refused when defined.
		await expect(instance.define(project, spice("titled"), [{ path: "circuit.cir", content: "rc\nV1 in 0 1\nR1 in 0 1k\n.op\n.end\n" }])).rejects.toThrow(/starts with the plain line "rc"/);
	});

	it("refuses a dependsOn path that does not exist and reports one that disappears", async () => {
		const project = await freshProject("depends");
		const instance = sim();
		const script = "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[3], JSON.stringify({ outputs: [{ name: 'x', value: 1 }] }));";
		const bound = { ...divider(10_000), id: "bound", inputs: {}, dependsOn: ["design/notes.txt"] };
		await expect(instance.define(project, bound, [{ path: "calc.mjs", content: script }])).rejects.toThrow(/dependsOn names "design\/notes.txt", which does not exist/);
		mkdirSync(join(project.root, "design"), { recursive: true });
		writeFileSync(join(project.root, "design", "notes.txt"), "v1\n");
		await instance.define(project, bound, [{ path: "calc.mjs", content: script }]);
		expect((await instance.run(project, "bound")).status).toBe("ok");
		// An ok run without any assertion passes, with a warning that it compares nothing with a limit.
		const passing = await check(instance, project);
		expect(passing.status).toBe("pass");
		expect(passing.issues.map((issue) => `${issue.severity}:${issue.code}`)).toEqual(["warning:analysis-no-assertions"]);
		rmSync(join(project.root, "design", "notes.txt"));
		const unbound = await instance.run(project, "bound");
		expect(unbound.status).toBe("error");
		expect(unbound.error).toMatch(/dependsOn names "design\/notes.txt"/);
	});

	it("bounds a run by the time limit even when the script leaves a child process holding its output", async () => {
		const project = await freshProject("timeout");
		const instance = sim({ timeoutMs: 1500 });
		const script = "import { spawn } from 'node:child_process'; spawn('sleep', ['30'], { stdio: 'inherit' }); setTimeout(() => {}, 60000);";
		await instance.define(project, { ...divider(10_000), id: "lingering", inputs: {} }, [{ path: "calc.mjs", content: script }]);
		const started = Date.now();
		const run = await instance.run(project, "lingering");
		expect(run.status).toBe("error");
		expect(run.error).toMatch(/stopped after the 1500 ms time limit/);
		expect(Date.now() - started).toBeLessThan(10_000);
		// A script that exits normally but leaves a process behind does not hold the run either.
		const leaving = "import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs'; spawn('sleep', ['30'], { stdio: 'inherit' }); writeFileSync(process.argv[3], JSON.stringify({ outputs: [{ name: 'x', value: 1 }] })); process.exit(0);";
		await instance.define(project, { ...divider(10_000), id: "lingering", inputs: {} }, [{ path: "calc.mjs", content: leaving }]);
		const second = Date.now();
		const left = await instance.run(project, "lingering");
		expect(left.status).toBe("ok");
		expect(Date.now() - second).toBeLessThan(10_000);
		expect(readFileSync(join(project.analysis, "lingering", "runs", left.runId, "log.txt"), "utf8")).toContain("left a process running");
	});

	it("re-runs for a reviewer without changing what the gate sees", async () => {
		const project = await freshProject("rerun");
		const instance = sim();
		await instance.define(project, divider(10_000), [{ path: "calc.mjs", content: DIVIDER_SCRIPT }]);
		const recorded = await instance.run(project, "adc-divider");
		// Stale and, if run again, failing: the gate must keep saying "stale" after a reviewer's re-run.
		await instance.define(project, divider(12_000), []);
		const before = (await check(instance, project)).issues.map((issue) => issue.code);
		const verification = await instance.rerun(project, "adc-divider");
		expect(verification).toMatchObject({ recorded: { runId: recorded.runId }, recordedWasStale: true, rerun: { status: "failed" } });
		expect(verification.comparison.assertions).toEqual([{ id: "vout-window", a: true, b: false }]);
		expect(verification.directory.startsWith(".eisler/")).toBe(true);
		expect(existsSync(join(project.root, verification.directory, "result.json"))).toBe(true);
		expect((await instance.get(project, "adc-divider"))?.latest?.runId).toBe(recorded.runId);
		expect((await check(instance, project)).issues.map((issue) => issue.code)).toEqual(before);
		expect(before).toEqual(["analysis-stale"]);
	});

	it("estimates junction temperature like a hand calculation", () => {
		const regulator = { ref: "U1", powerW: 0.8, thetaJaCPerW: 62, tjMaxC: 125 };
		const result = evaluateThermal({ ambientC: 40, parts: [regulator] });
		// Tj = 40 + 0.8 × 62 = 89.6 °C; margin = 125 − 89.6 = 35.4 °C ≥ 15 °C.
		expect(result.parts[0]).toMatchObject({ ref: "U1", pass: true, estimate: false });
		expect(result.parts[0]?.tjC).toBeCloseTo(89.6, 9);
		expect(result.parts[0]?.marginC).toBeCloseTo(35.4, 9);
		// Doubled power: Tj = 40 + 1.6 × 62 = 139.2 °C, above Tj max.
		const doubled = evaluateThermal({ ambientC: 40, parts: [{ ...regulator, powerW: 1.6 }] });
		expect(doubled.parts[0]?.pass).toBe(false);
		expect(doubled.parts[0]?.tjC).toBeCloseTo(139.2, 9);
		// Copper-area estimate: θ = 2 + 50000 / 1000 mm² = 52 °C/W, flagged; board rise = 0.5 W / (10 × 2 × 0.005 m²) = 5 °C.
		const copper = evaluateThermal({ ambientC: 25, parts: [{ ref: "Q1", powerW: 0.5, thetaJcCPerW: 2, copperAreaMm2: 1000, tjMaxC: 150 }], board: { areaMm2: 5000, copperLayers: 2 } });
		expect(copper.parts[0]).toMatchObject({ estimate: true, method: "copper-area" });
		expect(copper.parts[0]?.thetaCPerW).toBeCloseTo(52, 9);
		expect(copper.boardRiseC).toBeCloseTo(5, 9);
		expect(copper.notes.join("\n")).toMatch(/ESTIMATE[\s\S]*empirical correlation; source not on file/);
		expect(copper.notes.join("\n")).not.toMatch(/SNVA419|AN-2020/);
		expect(() => evaluateThermal({ ambientC: 25, parts: [{ ref: "U2", powerW: 1, tjMaxC: 125 }] })).toThrow(/U2 needs thetaJaCPerW/);
	});

	it("drives define, run, re-run and the thermal estimate through the agent tools", async () => {
		const project = await freshProject("tools");
		const instance = sim();
		const tools = createToolPackage(instance).tools;
		const context: ToolContext = { project, library: library(project), stageKey: "concept:power", caller: { role: "generator", model: "test/model" }, signal: new AbortController().signal, progress: () => undefined };
		const call = (name: string, args: unknown): Promise<ToolResult> => {
			const tool = tools.find((candidate) => candidate.name === name);
			if (!tool) throw new Error(`no tool ${name}`);
			return tool.execute(args as never, context);
		};
		expect(tools.map((tool) => `${tool.name}:${tool.effect}`)).toEqual(["analysis_define:write", "analysis_run:write", "analysis_list:read", "analysis_get:read", "analysis_compare:read", "analysis_rerun:read", "thermal_estimate:write"]);

		const { stageKey: _stage, schema: _schema, dependsOn: _depends, ...definition } = divider(10_000);
		expect((await call("analysis_define", { definition, files: [{ path: "calc.mjs", content: DIVIDER_SCRIPT }] })).data).toEqual({ id: "adc-divider", changed: true });
		expect((await instance.get(project, "adc-divider"))?.definition.stageKey).toBe("concept:power");
		const ran = await call("analysis_run", { id: "adc-divider" });
		expect(ran.isError).toBeUndefined();
		expect(ran.text).toContain("vout_nominal = 1.65 V");
		expect(ran.images).toHaveLength(1);
		expect(readFileSync(ran.images?.[0]?.path ?? "").subarray(1, 4).toString()).toBe("PNG");
		// A write tool replayed with the same arguments must not create another run.
		expect((await call("analysis_run", { id: "adc-divider" })).changed).toBeUndefined();
		expect(await instance.runs(project, "adc-divider")).toHaveLength(1);
		// A reviewer's re-run verifies the recorded run without joining the run history or changing a project file.
		const rerun = await call("analysis_rerun", { id: "adc-divider" });
		expect(rerun.text).toMatch(/^MATCH/);
		expect(rerun.changed).toBeUndefined();
		expect(await instance.runs(project, "adc-divider")).toHaveLength(1);

		const model = { ambientC: 40, parts: [{ ref: "U1", powerW: 0.8, thetaJaCPerW: 62, tjMaxC: 125, source: { document: "datasheets/ti/lm1117.pdf", page: 4 } }] };
		const thermal = await call("thermal_estimate", { id: "ldo-thermal", title: "LDO junction temperature", model });
		expect(thermal.isError).toBeUndefined();
		expect(thermal.text).toContain("PASS u1-tj-margin");
		const hot = await call("thermal_estimate", { id: "ldo-thermal", title: "LDO junction temperature", model: { ...model, parts: [{ ...model.parts[0], powerW: 1.6 }] } });
		expect(hot.isError).toBe(true);
		expect(hot.text).toContain("FAIL u1-tj-margin");
		expect((await call("analysis_list", {})).text).toMatch(/adc-divider[\s\S]*ldo-thermal .*failed/);
	});

	it("renders a self-contained chart with log axes", () => {
		const points = Array.from({ length: 31 }, (_, index): [number, number] => [10 ** (1 + index / 10), 1 / Math.hypot(1, 10 ** (1 + index / 10) / 1000)]);
		const svg = renderChart({ title: "Gain <1 kHz corner>", x: { label: "Frequency", unit: "Hz", scale: "log" }, y: { label: "Gain", scale: "log" }, lines: [{ name: "a", points }, { name: "b", points: points.map(([x, y]) => [x, y / 2]) }] });
		expect(svg).toContain("Gain &lt;1 kHz corner&gt;");
		expect(svg).toContain("prefers-color-scheme: dark");
		expect(svg.match(/<path /g)).toHaveLength(2);
		expect(svg).not.toMatch(/NaN|Infinity|href=|<script|@import|url\(|not shown/);
		// A log axis cannot show values <= 0; the chart says how many points it left out.
		const clipped = renderChart({ title: "t", x: { label: "x", scale: "log" }, y: { label: "y", scale: "log" }, lines: [{ name: "a", points: [[0, 1], [10, -1], [100, 5], [1000, 50]] }] });
		expect(clipped).toContain("2 points ≤ 0 not shown (log axis)");
	});
});
