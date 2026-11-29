# sim — notes

Package `@eisler/sim` (`packages/sim/`). Depends on `@eisler/contracts` and `@eisler/store`; no third-party
dependencies. Runs calculation scripts (node, python), ngspice netlists and a built-in lumped thermal estimate,
stores every run under `analysis/<id>/runs/<runId>/` bound to a `DesignRevision`, and exposes the `sim.analyses`
check and seven agent tools.

Build `npx tsc -b packages/sim`; test `npx vitest run packages/sim` (11 tests, ~7 s, needs `ngspice` and
`convert` or `rsvg-convert` on PATH; the test projects live in `packages/sim/.tmp/test/`).

## What exists

| File | Holds |
|---|---|
| `src/sim.ts` | `createSim`: define, run (all four runtimes), list/get/runs, runAll, compare, toolVersions |
| `src/definition.ts` | `parseDefinition`, `parseDraft` — validation of definitions and script result drafts; `recoverDefinition` — the placeholder definition of an analysis that cannot be loaded |
| `src/process.ts` | `runProcess`: spawn without a shell in its own process group, timeout, output cap, abort; never rejects |
| `src/rawfile.ts` | `parseRawFile` (ngspice ASCII raw), `declaredMeasures`, `parseMeasures` (`.meas` from the log), `simulationFailure` (failures ngspice reports with exit 0), `plainTitleLine` |
| `src/thermal.ts` | `ThermalModel`, `evaluateThermal` |
| `src/chart.ts` | `renderChart` — standalone SVG line chart |
| `src/stages.ts` | `stageInScope` — which analyses a stage must keep current |
| `src/checks.ts` | `createChecks` → `sim.analyses` |
| `src/tools.ts` | `createToolPackage`, `rasterizeSvg` |
| `test/sim.test.ts` | the five acceptance items, load errors (truncated `definition.json` / `result.json`), error runs, ngspice failure cases, `dependsOn` binding, timeout with a left-over child, reviewer re-run, the tools, the chart |

## Public API, one example each

```ts
import { createSim, createChecks, createToolPackage, evaluateThermal, renderChart, parseRawFile } from "@eisler/sim";
import { openVersionStore, PROJECT_GITIGNORE } from "@eisler/store";

const sim = createSim({ versions: (project) => openVersionStore(project.root, { gitignore: PROJECT_GITIGNORE }) });
// options: ngspice ("ngspice"), node (process.execPath), python ("python3"), timeoutMs (120 000), now

await sim.define(project, definition, [{ path: "calc.mjs", content }]);   // { changed: boolean }
const run = await sim.run(project, "adc-divider", { reuseIfCurrent: true }); // AnalysisRun (stored as result.json)
const all = await sim.runAll(project, { stageKey: "schematic", onlyStale: true });
const one = await sim.get(project, "adc-divider");                         // AnalysisSummary | undefined (no definition.json)
const summaries = await sim.list(project);                                 // AnalysisService; never throws for one damaged analysis
const broken = summaries.filter((summary) => summary.loadError !== undefined); // see "Load errors": definition is a placeholder
const history = await sim.runs(project, "adc-divider");                    // oldest first; .at(-1) is the latest
const diff = await sim.compare(project, "adc-divider", runA, runB);        // outputs with delta/relative, assertions, inputsChanged
const check = await sim.rerun(project, "adc-divider");                     // { recorded, recordedWasStale, rerun, directory, comparison } — not stored in runs/
const versions = await sim.toolVersions();                                 // { node: "node v26.13.1", ngspice?: "ngspice-36", python?: "Python 3.10.12" }

const checks = createChecks(sim);                                          // [sim.analyses]
const pkg = createToolPackage(sim /*, { rasterize } */);                   // ToolPackage "sim", 7 tools

const t = evaluateThermal({ ambientC: 40, parts: [{ ref: "U1", powerW: 0.8, thetaJaCPerW: 62, tjMaxC: 125 }] });
// t.parts[0] = { ref, riseC: 49.6, tjC: 89.6, marginC: 35.4, pass: true, thetaCPerW: 62, method: "theta-ja", estimate: false }
const svg = renderChart({ title: "Gain", x: { label: "Frequency", unit: "Hz", scale: "log" }, y: { label: "Gain", unit: "dB" },
  lines: [{ name: "v(out)", points: [[10, 0], [1000, -3]] }] });
const raw = parseRawFile(text);                                            // { title, plot, variables, values }
```

Also exported: `parseDefinition`, `parseDraft`, `recoverDefinition`, `declaredMeasures`, `parseMeasures`, `simulationFailure`, `plainTitleLine`, `stageInScope`, `rasterizeSvg`,
`ANALYSIS_ID_PATTERN`, the thermal constants, and the types.

## Storage (as the spec; the additions are marked)

```
analysis/<id>/
  definition.json
  <entry> (+ helper files)
  runs/<runId>/
    result.json      AnalysisRun; written LAST — a run directory without it is a crashed run and every reader ignores it
    inputs.json      { name: { value, unit? } } exactly as handed to the script
    log.txt          script stdout+stderr / ngspice log / thermal method notes; "[eisler] ERROR: …" appended on error
    <series-id>.csv  header row, first column x
    <series-id>.svg
    raw.txt          ngspice only
    params.inc, wrapper.cir     (addition) ngspice only: the two generated files, kept so the run can be replayed by hand
```

`runId` = `YYYYMMDDTHHMMSSZ-<8 hex of inputsHash>`. The time part is forced to be later than every existing run's
(bumped by whole seconds when needed), so sorting run ids always gives run order even for runs started in the same
second; it can therefore be a few seconds ahead of `startedAt`. The latest run is the greatest run id.

Verification re-runs (`sim.rerun`, tool `analysis_rerun`) are **not** in `analysis/`: they go to
`.eisler/sim-reruns/<id>/<runId>/` (same files as a run directory, git-ignored). Only the newest finished one per
analysis is kept. `runs()`, `list()`, `get()` and `harness.budgets` never see them.

## Script contract (node / python)

`<program> <entry> inputs.json result-draft.json`, `cwd` = a scratch copy of the analysis directory (without
`runs/`) at `.eisler/sim/<id>.<runId>/`, removed after the run. The script reads `inputs.json` and writes
`{ outputs: [{name,value,unit?,description?}], assertions?: [{id,description,pass,actual,limit}],
series?: [{id,title,x:{label,unit?,scale?},y:{…},columns:[x,…],rows:number[][]}], sources?: SourceRef[] }`.
Limits: finite numbers only; ids unique; ≤ 32 series; ≤ 200 000 rows per series; draft ≤ 32 MiB; captured output
≤ 1 MiB (truncated with a marker, the script keeps running).

The script runs in its own process group (`spawn` with `detached: true`). A timeout or abort kills the whole group,
so child processes the script started die with it. If the script exits but something it started still holds its
stdout/stderr, `run()` waits 1 s, kills the group, notes it in `log.txt` and returns (the exit code and the draft
decide the status as usual). Only a process that moved itself to another session/process group survives; it no longer
delays `run()`.

Environment (nothing else is passed): `PATH`, `HOME`, `TZ=UTC`, `LC_ALL=C`, `LANG=C`, `PYTHONHASHSEED=0`,
`PYTHONDONTWRITEBYTECODE=1`, `MPLBACKEND=Agg`, `EISLER_PROJECT_ROOT` (absolute project root, so a script can read the
files it named in `dependsOn`), `EISLER_ANALYSIS_ID`.

**This is not a sandbox.** A script runs with the harness's own permissions; "write only inside the run directory"
is a convention (cwd + this contract), not something that is enforced.

## ngspice

- Generated in the scratch directory: `params.inc` (`.param name=value` for every input whose value is a finite
  number and whose name is an identifier; others are noted in the log), `wrapper.cir` (title line, `.include <entry>`,
  `.control` / `set filetype=ascii` / `run` / `write raw.txt <spice.plot vectors>` / `quit` / `.endc`, `.end`), and a
  `.spiceinit` with `set ngbehavior=ltpsa` unless the analysis ships its own. Command: `ngspice -b -o log.txt wrapper.cir`
  with `HOME` set to the scratch directory.
- Outputs: every `.meas` result in the log whose name is declared by a `.meas`/`.measure` line in any analysis file.
  A declared measure without a result makes the run an `error` (`.meas without a result: …`). A limit that names a
  measure no `.meas` line declares fails with `actual: "not measured"`.
- **What counts as a failed simulation** (all `status: "error"`; ngspice exits 0 and writes a raw file for each):
  the log contains `Please correct the input file` (a rejected line — ngspice then simulates a different circuit),
  `simulation(s) aborted` or `Simulation interrupted` (`simulationFailure` in `rawfile.ts`); the raw file's plot is
  `constants` (no analysis line, nothing ran); a declared `.meas` has no result; no raw file. `raw.txt` is still
  kept in the run directory for these, no series are written.
- **First line of the entry netlist** must be a `*` comment or a dot-command (`.title …`, `.include …`). `define`
  rejects anything else and a run of such a file already on disk is an `error` run, because of the title fact below.
- Series: one per quantity type in the raw file (`voltage.csv`, `current.csv`, `decibel.csv`, …) so one chart never
  mixes units. With `spice.plot` every written vector is kept; without it only node voltages, at most 8.
  Frequency sweeps spanning ≥ 2 decades get a log x axis.
- `spice.plot` entries must be single tokens (`v(out)`, `vdb(out)`, `i(v1)`); `define` rejects anything with spaces.

Facts found on ngspice 36:
- An `.include`d netlist may keep its `.title` line and its own `.end`; the wrapper still works. So a KiCad-exported
  netlist (which starts with `.title`) can be the entry unchanged, provided it has an analysis line.
- A **plain** first-line title (the stand-alone SPICE convention) does not work in an included file: it is ordinary
  netlist text and is parsed as a component. Title `rc` gave `Error: Missing token … rc`, `rc: resistance to low, set
  to 1 mOhm` and a simulated circuit with an extra 1 mΩ resistor; titles starting with other element letters (`ac`,
  `dc`, `m…`, `p…`) gave unrelated errors (`Missing model on A type device`, `malloc: Internal Error`). (An earlier
  version of these notes claimed the opposite.)
- With exit code 0 and a raw file written, ngspice still reports in the log: `Error: Missing token in line N` /
  `Please correct the input file` for a malformed element (and carries on with a substitute), and
  `doAnalyses: TRAN: Timestep too small` / `run simulation(s) aborted` for a transient that stops part-way (the raw
  file then holds the partial waveform). A netlist without an analysis line writes the `constants` plot
  (`Plotname: constants`, 12 complex variables, 1 point).
- With `-b`, a `.control` block that ends in `quit` runs the analysis once and prints `.meas` results to the `-o` log
  as `name   =  1.234e-03 targ= … trig= …`. A measure that cannot be evaluated prints `Error: measure  name …` and
  `.meas … failed!`; ngspice still exits 0.
- `write file` without vectors writes all vectors of the current plot. The ASCII raw file starts with a `Date:` line,
  so `raw.txt` differs byte-for-byte between identical runs (outputs and CSVs do not).
- ngspice exits 0 for many failures. A bad vector name in `write` leaves no `raw.txt`; the other failures above do
  write one, so a present raw file proves nothing by itself.
- AC raw files are `Flags: complex` with `re,im` pairs for every variable, including frequency and `vdb()`.
  `parseRawFile` keeps the signed real part of a variable whose imaginary part is zero everywhere and the magnitude
  of every other one (phase is lost — plot `vp(out)` or `vdb(out)` explicitly when it is wanted).
- This host has a `~/.spiceinit` with `set ngbehavior=pslta`; without the scratch `HOME` + `.spiceinit` a netlist
  would behave differently on a machine without that file.

## builtin-thermal

Entry is a `ThermalModel` JSON. `definition.inputs` is not used by this runtime (the model file is the input and is
hashed into the revision). Per part, in this order of preference:

1. `thetaJaCPerW`: `Tj = Ta + P × θJA`. Valid for the board θJA was measured on (JEDEC JESD51 still air, one heat
   source).
2. `thetaJcCPerW` + `thetaCaCPerW`: `Tj = Ta + P × (θJC + θCA)`.
3. `copperAreaMm2` (flagged `estimate: true`): `θ = θJC + 1 / (h × 2A)` with `h = 10 W/(m²·K)` (combined natural
   convection + radiation, both board faces), i.e. `θCA ≈ 50 000 / A[mm²]` °C/W — the "500 °C·cm²/W ÷ area" rule of
   thumb. Stated validity: 100–10 000 mm² of continuous copper, ≥ 2 copper layers, still open air; outside the
   range a note is added. Missing θJC is taken as 0 and noted as optimistic.
   **No source document is on file for this rule**, so the run's `notes` / `log.txt` say "empirical correlation;
   source not on file" and name no document (follow-up ruling: a report must not cite a document nobody stored).
   The builder recalled it from TI application report AN-2020 (SNVA419) but never fetched or checked that document.
   When the PDF is stored under `packages/knowledge/sources/` and the figure is confirmed, put the citation back in
   the copper-area note in `src/thermal.ts` (see "Issues for other owners"). The formula itself is plain `1/(hA)`
   with a conventional `h`.

Board (optional): mean rise `ΔT = P_total / (h × 2 × A_board)`, reported as `board_rise` and **not** added to the
per-part Tj; `copperLayers < 2` adds a warning note. Assertion per part: `Tj max − Tj >= limitMarginC` (default 15).
Run outputs: `total_power`, `board_rise`, and per part `<ref>.tj`, `.rise`, `.margin`, `.theta`, `.estimate`.
The notes (every formula, source and validity range) are returned by `evaluateThermal` and written to the run's
`log.txt`.

## Behaviour and decisions

- **Revision** = `versions(project).revision([every file in analysis/<id>/ except runs/, ...dependsOn])`. Inputs live
  in `definition.json`, so editing an input, the script, a helper file or a `dependsOn` file makes the latest run stale.
- **`stale` is `false` for an analysis that has never run** (the contract defines it in terms of `latest`). Test
  `latest === undefined` separately; the check reports it as `analysis-not-run`.
- **Status**: `error` = could not evaluate (runtime missing, non-zero exit, timeout, missing/invalid draft, a failed
  ngspice simulation as listed under "ngspice", a missing `dependsOn` path, bad thermal model); `failed` = evaluated and an assertion is false; else `ok`. Error runs are stored like any
  other run, with `error` = the reason plus the last 25 log lines.
- **`reuseIfCurrent` never reuses an `error` run** (the spec says "not stale"): an error is often the environment,
  and returning it forever would hide that it has been fixed. `runAll({ onlyStale })` uses the same rule.
- **`AnalysisRun.log` holds the file name `"log.txt"`** (relative to the run directory, like `series[].data`), not
  the log text. Confirmed by the integrator; the contract now says so.
- **Load errors.** `list()` and `get()` do not throw for a damaged analysis. When `definition.json` is not JSON or
  not a valid definition, or the newest `runs/<runId>/result.json` is not JSON or not a run (`runId`, `status`,
  `revision.inputsHash`, `outputs`, `assertions`, `series` are checked), the summary has `loadError`
  (`"analysis/<id>/definition.json cannot be read: …"`, `"… is not a valid analysis definition: …"`,
  `"analysis/<id>/runs/<runId>/result.json cannot be read: …"` — always starting with the project-relative file),
  `stale: true`, and `runCount` = the number of run directories that have a `result.json`. With a bad definition,
  `definition` is `recoverDefinition(id, stored)`: `id` is the directory name; `kind`, `runtime`, `title`,
  `purpose`, `entry`, `dependsOn`, `stageKey` are kept when the stored value has a usable type, otherwise
  `"calculation"` / `"node"` / `""` / `[]` / unset; `inputs` is always `{}`. `latest` is still given when the newest
  result is readable. With a good definition and a bad newest result, `definition` is the real one and `latest` is
  absent (an older run is not presented as the latest). **Always test `loadError` before using `definition`.**
  A directory without `definition.json` is still not an analysis and is left out. Only the newest result is read
  for a summary; `runs()` and `compare()` read every `result.json` and still throw (naming the file) on a damaged
  one. `run()` on a bad definition throws as before (so `runAll` stops there); `run()` on a good definition with a
  bad newest result works and the new run clears the load error (`reuseIfCurrent`, i.e. `analysis_run` without
  `force`, reads the history and throws until then — use `force: true` or remove the file).
- **`dependsOn` paths must exist.** `define` rejects a definition naming a path that is not in the project (a
  mistyped schematic path would otherwise give a result that never goes stale). If a path disappears later, the next
  run is an `error` run that names it and runs nothing (`command: []`).
- **`define`** validates the whole definition (kebab id ≤ 64, known kind/runtime, relative paths, `dependsOn` inside
  the project and existing, ngspice entry not starting with a plain title line), upserts the given files and writes `definition.json` last, each with `writeFileAtomic`. Files that
  are not resent are kept, so changing an input needs no script upload. The entry must be in `files` or already on
  disk. `definition.json` and `runs/` cannot be written through `files`.
- **Abort** (`options.signal`): the child is killed, the half-made run directory is removed and `run` rejects.
  Nothing is stored. A timeout, by contrast, is a stored `error` run.
- **`sim.analyses`** never runs anything. In scope: `definition.stageKey` unset, or its stage id (the part before
  `:`) is at or before the checked stage in `STAGE_IDS`; unknown stage ids count as in scope. Issue codes:
  `no-analyses` (info, pass), `analysis-not-run`, `analysis-stale`, `analysis-failed`, `analysis-error`,
  `analysis-unreadable` (error, fails the check: the summary has `loadError`; the message is `Analysis "<id>" could
  not be loaded: <loadError>…`, `at.path` is `analysis/<id>`; no runtime test is made for it),
  `runtime-missing`, and `analysis-no-assertions` (warning, does not fail: a current `ok` run that asserts nothing). Status is `error` when an analysis that is not proven needs a runtime `toolVersions()` cannot
  find (it cannot be fixed on this machine), `fail` for any other unproven analysis. A current `ok` run stays a pass
  even if its runtime is no longer installed (the report machine need not have ngspice).
- **Tools.** `analysis_run` and `thermal_estimate` are write tools and therefore reuse the latest run when it is
  current (`force: true` runs again), so a replayed call creates no second run. `analysis_define` defaults
  `stageKey` to the caller's stage. A run that is not `ok` returns `isError: true`. Chart PNGs for the model go to
  `.eisler/renders/analysis/<id>/<runId>/<series>.png` (first 4 series); if no rasteriser is installed the text says
  so and the call still succeeds. `analysis_list` shows an unloadable analysis as `<id> — UNREADABLE: <loadError>`
  and adds `loadError` (string or null) to each `data` row; `analysis_get` on one returns `isError: true` with the
  message and the summary as `data`.
- **`analysis_rerun`** (`effect: "read"`) calls `sim.rerun`: it evaluates the analysis again into
  `.eisler/sim-reruns/<id>/<runId>/` and compares it with the latest stored run (numbers within relative `tolerance`,
  default 1e-9; everything else exact; status too). It writes nothing under `analysis/`, returns no `changed`, and
  the recorded run stays the latest, so a reviewer cannot change what `sim.analyses` or `harness.budgets` see (the
  first version stored the re-run as the latest run; the review showed that turned `analysis-stale` into
  `analysis-failed`). An analysis that has never run is an error ("run it with analysis_run first"). It says when
  the recorded run was already stale. `data.rerun` is the full re-run, `data.rerunDirectory` where its files are.
- **Charts**: 720×420, light colours as attributes plus a `prefers-color-scheme: dark` style block, explicit
  background, eight fixed categorical colours (dash patterns after eight lines), legend only for ≥ 2 lines, lines
  over 1500 points decimated by min/max buckets (the CSV keeps every point). Points ≤ 0 cannot be drawn on a log
  axis; the chart prints "N points ≤ 0 not shown (log axis)" top right when it leaves any out. No hover layer: the SVG must stay
  script-free.

## Differences from the spec

- Scripts run in `.eisler/sim/<id>.<runId>/`, not in the run directory, so a run directory holds only the contract
  files (plus `params.inc`/`wrapper.cir`) and nothing a script happened to write.
- `createToolPackage(sim, options?)` takes an optional `{ rasterize }`; `SimOptions` is as specified.
- `Sim` has one method the spec does not list, `rerun`, and `analysis_rerun` writes its run directory under
  `.eisler/sim-reruns/` instead of `analysis/<id>/runs/` (see above).
- `define` rejects `dependsOn` paths that do not exist and ngspice entries that start with a plain title line.
- ngspice: a declared `.meas` without a result is an `error` run (the spec only says outputs are the parsed results).
- `evaluateThermal` returns more than the spec lists (`thetaCPerW`, `method`, `estimate` per part; `limitMarginC`).
- One series per quantity type for ngspice instead of one series of all vectors.

## Unfinished / known limits

- No sandbox, no network isolation, no memory limit; only the timeout and size caps.
- A timeout kills the script's process group; a grandchild that put itself in another session is not killed (it
  does not delay `run()` either).
- A damaged analysis is reported by `list`/`get`/`sim.analyses` (see "Load errors"), but `runs()`, `compare()` and
  `runAll()` still throw when they meet the damaged file.
- The ngspice failure detection is a list of log phrases seen on ngspice 36; another version may word them
  differently. The `constants` plot and the missing-`.meas` rules do not depend on wording.
- `raw.txt` is stored whole (cap 64 MiB) and committed with the project; name vectors in `spice.plot` for long runs.
- Only the first plot of a raw file is parsed (a netlist with several analyses writes the last one run).
- `.meas` results have no unit; `.meas` names that contain characters outside `[\w.#]` are not recognised.
- Thermal: no mutual heating, airflow, enclosure or transient; `definition.inputs` cannot override model values.
- `runAll` runs sequentially and does not take an abort signal (the interface has none).
- Python was exercised by hand (numpy not required), not in the test suite.

## For the integrator

- `define` now rejects a `dependsOn` path that does not exist. If analyses must be definable before the files they
  depend on exist, relax that to a warning in the tool text (the run-time `error` already covers the gate).
- Confirmed as built by the wave-2 ruling (questions removed): `AnalysisRun.log` is the file name `log.txt`;
  `analysis_rerun` does not keep its run as evidence (PLAN decision D9); `ltpsa`; one series per quantity.
- `get()` returns the same `loadError` summary as `list()` instead of throwing (the follow-up only names `list`);
  say so if callers should rather get an exception from `get`.
- No dependency was added.

## Issues for other owners

- **knowledge**: the copper-area rule of thumb used by `builtin-thermal` (θCA ≈ 500 °C·cm²/W ÷ area) has no stored
  source. Wanted: TI application report AN-2020 / SNVA419 "Thermal Design By Insight, Not Hindsight" as a PDF under
  `packages/knowledge/sources/` with a `sources.json` entry, and a check that it really states this figure (the
  attribution is from the builder's memory). Until then sim's notes say "empirical correlation; source not on
  file" and cite nothing.

## Sibling features (added 2026-11-28, see `docs/notes/parallel-concept.md`)

`stageInScope`: an analysis defined at `concept:b` is not in scope of `concept:a` (features may run in
parallel; b's work in progress must not fail a's `sim.analyses`). Later stages still see all.
