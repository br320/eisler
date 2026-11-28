# Spec: sim

Wave 2 · owns `packages/sim/` · package `@eisler/sim` · depends on `@eisler/contracts`, `@eisler/store`.

Third-party dependencies: none. Tests: vitest, node environment. store is built — see `docs/notes/store.md`:
`VersionStore.revision(dependsOn)` hashes the working tree, skips git-ignored files inside directories and never
throws for a missing path; `init()` must have been called on the store. Write tools run one at a time (the harness
guarantees it). `concept/budgets.json` (`Budgets.thermal.analyses`) names analysis ids, and `harness.budgets`
reads each one's latest `result.json` directly, so the run layout below is a contract.

## Purpose

Simulation and thermal management (PLAN §6): define, run, store, compare and present calculations, ngspice
simulations and thermal estimates, with every result tied to the design revision it was run against. It is the
single place calculation scripts are executed, so that every number in a review or the report can be traced to a
script, its inputs and their sources, and re-run by anyone.

## Public API

```ts
import type { AnalysisDefinition, AnalysisRun, AnalysisSummary, AnalysisService, AnalysisSeries, CheckDefinition, ToolPackage,
  ProjectPaths, VersionStore } from "@eisler/contracts";

export interface SimOptions {
  versions: (project: ProjectPaths) => VersionStore;     // project repository, for DesignRevision
  ngspice?: string;                                      // default "ngspice"
  node?: string;                                         // default process.execPath
  python?: string;                                       // default "python3"
  timeoutMs?: number;                                    // default 120_000
  now?: () => Date;
}
export function createSim(options: SimOptions): Sim;

export interface Sim extends AnalysisService {
  define(project: ProjectPaths, definition: AnalysisDefinition, files: { path: string; content: string }[]): Promise<{ changed: boolean }>;
  get(project: ProjectPaths, analysisId: string): Promise<AnalysisSummary | undefined>;
  run(project: ProjectPaths, analysisId: string, options?: { signal?: AbortSignal; reuseIfCurrent?: boolean }): Promise<AnalysisRun>;
  runAll(project: ProjectPaths, options?: { stageKey?: string; onlyStale?: boolean }): Promise<AnalysisRun[]>;
  compare(project: ProjectPaths, analysisId: string, runA: string, runB: string): Promise<RunComparison>;
  toolVersions(): Promise<{ ngspice?: string; node: string; python?: string }>;
}
export interface RunComparison {
  outputs: { name: string; a?: number | string | boolean; b?: number | string | boolean; delta?: number; relative?: number }[];
  assertions: { id: string; a?: boolean; b?: boolean }[];
  inputsChanged: boolean;
}

export function createChecks(sim: Sim): CheckDefinition[];     // sim.analyses
export function createToolPackage(sim: Sim): ToolPackage;      // analysis_define, analysis_run, analysis_get, analysis_list, analysis_compare, thermal_estimate
export function renderChart(series: { title: string; x: Axis; y: Axis; lines: { name: string; points: [number, number][] }[] }): string; // standalone SVG
export function parseRawFile(text: string): { title: string; plot: string; variables: { name: string; type: string }[]; values: number[][] }; // ngspice ASCII raw

// builtin-thermal model
export interface ThermalModel {
  ambientC: number;
  limitMarginC?: number;                                  // required margin below each part's Tj max; default 15
  parts: { ref: string; powerW: number; thetaJaCPerW?: number; thetaJcCPerW?: number; thetaCaCPerW?: number; tjMaxC: number;
           copperAreaMm2?: number; source?: import("@eisler/contracts").SourceRef | string }[];
  board?: { areaMm2: number; copperLayers: number; note?: string };
}
export function evaluateThermal(model: ThermalModel): { parts: { ref: string; riseC: number; tjC: number; marginC: number; pass: boolean }[]; totalPowerW: number; boardRiseC?: number; notes: string[] };
```

## Storage (contract layout — the server, report and viewers read these files directly)

```
analysis/<id>/
  definition.json                 AnalysisDefinition
  <entry>                         calc.mjs | calc.py | circuit.cir | thermal.json   (+ any helper files)
  runs/<runId>/
    result.json                   AnalysisRun
    inputs.json                   the exact inputs handed to the script
    log.txt                       stdout + stderr
    <series-id>.csv               header row, first column x
    <series-id>.svg               chart rendered by renderChart
    raw.txt                       ngspice ASCII raw file (spice runs only)
```

`runId` = `YYYYMMDDTHHMMSSZ-<first 8 hex of inputsHash>`.

## Runtimes

- **`node`** (default; zero extra dependencies, runs on the Pi as is): `node <entry> <inputs.json> <result-draft.json>`
  with `cwd` = the run directory copy of the analysis files. The script reads inputs
  (`{ name: { value, unit } }`) and writes a draft: `{ outputs: AnalysisQuantity[], assertions: AnalysisAssertion[],
  series?: { id, title, x, y, columns: string[], rows: number[][] }[], sources?: SourceRef[] }`. Eisler validates the
  draft, writes CSV + SVG for each series, and assembles `result.json`.
- **`python`**: same protocol with `python3 <entry> …`. Allowed because numpy/matplotlib users will reach for it;
  scripts must not write their own image files into the result (charts are rendered by Eisler so they look the same
  everywhere). Report `error` clearly if `python3` is missing.
- **`ngspice`**: Eisler generates two files in the run directory — `params.inc` (one `.param name=value` line per
  numeric input; the netlist is expected to `.include params.inc`) and `wrapper.cir`, which `.include`s the entry
  netlist and adds a `.control` block (`run`, `set filetype=ascii`, `write raw.txt <vectors>`, `quit`) — and runs
  `ngspice -b -o log.txt wrapper.cir`. Outputs: every `.meas` result parsed from the log. Series: the vectors named
  in `definition.spice.plot` (all node voltages, capped at 8, when absent), read from the ASCII raw file.
  Assertions: `definition.spice.limits` (a `.meas` name with `min`/`max`). Host has ngspice 36 (verified).
  `kicad-cli sch export netlist --format spice` can produce a netlist from the schematic; calling it is the
  agent's job through kicad-runner tools — this package only runs netlists it is given.
- **`builtin-thermal`**: entry is a `ThermalModel` JSON; `evaluateThermal` is a lumped estimate: per part
  `Tj = Ta + P × θJA` (or `θJC + θCA` when given); when `copperAreaMm2` is given without θ, a documented empirical
  copper-area correlation is used and the result is flagged `estimate`; optional whole-board rise from total power
  and board area by natural convection. Assertions: each part's margin ≥ `limitMarginC`. Every formula, its source
  and its validity range is stated in `notes` and in the package notes — this is a first-order estimate, and the
  result says so.

## Behaviour that matters

- **Revision binding.** Before a run, compute `revision = versions(project).revision([analysis dir files except
  runs/, ...definition.dependsOn])`. `stale` = latest run's `inputsHash` ≠ current. `reuseIfCurrent` returns the
  latest run instead of re-running when not stale.
- **Determinism.** Scripts run with `cwd` in a scratch copy, a fixed environment (`TZ=UTC`, `LC_ALL=C`, no network
  expectation), a timeout, and an output-size cap. The exact `command` and tool version are stored. A non-zero exit
  or invalid draft → `status: "error"` with the log; a failed assertion → `status: "failed"`; otherwise `ok`.
- **Idempotent define.** `define` writes the definition and files atomically; identical content → `changed: false`.
  Analysis ids are kebab-case and unique; redefining keeps old runs (they become stale).
- **Check `sim.analyses`** for a stage: every analysis whose `definition.stageKey` is unset or names this stage or
  an earlier one (order from `STAGE_IDS`) has a latest run that is `ok` and not stale. A project with no analyses
  passes with an `info` issue — whether a stage *needs* an analysis is the critics' judgement, not this check's.
- **Charts.** `renderChart` produces a self-contained SVG (axes, ticks, grid, legend, log scales, units in labels,
  light/dark neutral colours) with no external fonts or scripts, so it works offline on the Pi and inside the report.
- Scripts never get write access outside their run directory by convention (cwd + documented contract); this is not
  a sandbox, and the notes must say so.

## Tools

| Tool | Effect | Summary |
|---|---|---|
| `analysis_define` | write | definition + file contents → `analysis/<id>/` |
| `analysis_run` | write | run one analysis; returns outputs, assertions, chart images |
| `analysis_list`, `analysis_get` | read | summaries with stale flags; one analysis with its latest run |
| `analysis_compare` | read | diff of two runs |
| `analysis_rerun` | read | for critics: re-runs into a new run directory and reports whether the results match the recorded run. Declared `effect: "read"` because it changes no design file. |
| `thermal_estimate` | write | convenience: `ThermalModel` → defines and runs a `builtin-thermal` analysis |

## Contracts used

Everything in `analysis.ts`; `AnalysisService`; `DesignRevision`, `VersionStore`; `CheckDefinition`; `EislerTool`.

## Acceptance (project repository under `packages/sim/.tmp/`)

1. A node calculation (voltage divider with a tolerance sweep series) runs: `result.json` has outputs, a passing
   assertion, a CSV and an SVG; editing an input makes `stale` true; re-running clears it; `compare` shows the delta.
2. An ngspice RC low-pass (`.tran` + `.meas` rise time, `.param` from inputs) runs on the host ngspice: the measured
   value is within 2 % of the analytic value, the series CSV has > 10 rows, the raw file parses.
3. `evaluateThermal` for one regulator (P, θJA, Tj max) reproduces a hand calculation and fails its assertion when
   power is doubled.
4. `sim.analyses` passes with current runs, fails with a stale or failed one, and reports `error` when a runtime is
   missing (simulate by pointing `ngspice` at a non-existent binary).
5. The same definition defined twice reports `changed: false`.

## Out of scope

Field solvers, FEM, IBIS, signal-integrity extraction; generating netlists from schematics; choosing which analyses
a design needs; UI (viewers renders the stored files); a security sandbox for scripts.
