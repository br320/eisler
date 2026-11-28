# Review: sim (wave 2)

Reviewer: independent critic. Code under review: `packages/sim/` as of 2026-11-28. No feature code was edited.

## Verdict

**Fail, on one contained defect.** The package is otherwise in good shape: it builds clean, its 6 tests pass, the
public API matches the spec, and the node / python / thermal / chart paths behaved correctly in everything I tried.
The blocker is in the ngspice status logic: simulations that ngspice itself reports as aborted or malformed are
stored as `status: "ok"`, so `sim.analyses` passes on them. The fix is small and local to `runNgspice`.

## What I ran

- `npx tsc -b packages/sim` — clean.
- `npx vitest run packages/sim` — 6 passed, ~2 s.
- Three exercise scripts against the built `dist/`, each on a fresh project made with `initWorkspace` /
  `initProject` under `packages/sim/.tmp/critic/ws/` (host: ngspice-36, Python 3.10.12, node v26.13.1, ImageMagick
  `convert`; no `rsvg-convert`):
  - `packages/sim/.tmp/critic/spice.mjs` — 11 netlists: failed `.meas`, malformed element, no analysis line, AC with
    `vdb`/`vp` and a limit, `.op`, `.dc`, params with extreme values and a string input, a transient forced to abort,
    mixed voltage/current vectors, a netlist with its own `.control`, a limit naming a non-existent measure.
  - `packages/sim/.tmp/critic/calc.mjs` — define idempotency (re-ordered keys), `dependsOn` staleness, reuse, path
    traversal, script error cases (exit code, no draft, bad JSON, null value, timeout, grandchild, 3 MiB stdout,
    stray files, odd series ids), python and missing python, crashed/corrupt run directories, stage scoping,
    `runAll`, all seven tools, abort.
  - `packages/sim/.tmp/critic/misc.mjs` — `analysis_rerun` against the gate, parallel runs, `renderChart` edge cases
    (validated with `xmllint`, rasterised and looked at), `evaluateThermal` hand calculations.
- Evidence kept in `packages/sim/.tmp/critic/evidence/` and the run directories under `.tmp/critic/ws/`.

## Findings

### 1. BLOCKER — ngspice runs that failed are stored as `ok` and pass the gate

`runNgspice` (`packages/sim/src/sim.ts:392-431`) treats a run as evaluated whenever ngspice exits 0 and `raw.txt`
exists. ngspice-36 exits 0 and writes a raw file in all of these cases, each of which I ran and got `status: "ok"`:

| Case | What the log says | Stored result |
|---|---|---|
| Transient aborts (`abort-mid`) | `doAnalyses: TRAN: Timestep too small; time = 0.001 …` / `run simulation(s) aborted` | `ok`, 1010-row `voltage.csv` of the partial waveform, declared `.meas vend` absent |
| Malformed element (`broken`: `R1 in out`, no value) | `Error: Missing token in line 4 … Please correct the input file`, `Warning: r1: resistance to low, set to 1 mOhm`, `source stepping failed` | `ok`, 508-row series from a circuit that is not the one written |
| No analysis line (`no-analysis`) | nothing simulated; raw file is the `constants` plot | `ok`, no outputs, no series |
| `.meas` fails, no limit on it (`meas-fail`, `dc`) | `Error: measure never (TRIG) : out of interval` / `.meas … failed!` | `ok`; the only trace is `[eisler] .meas without a result: …` in `log.txt` |
| Invalid `.meas` (`params`: `.meas op …`) | `Error: unrecognized analysis type 'op'` | `ok`, measure absent |

With these in the project, `sim.analyses` reported only the one analysis that had a `spice.limits` entry on a missing
measure; the other ten counted as proven. A limit on the measure does turn a missing measure into `failed`
(`limitAssertions`, `sim.ts:208-215`), so the hole is "no limit, or the limits happen to be on measures that still
evaluate". The notes record that ngspice exits 0 on failure and name the missing raw file as "the reliable signal";
the cases above show it is not sufficient.

Needed: treat as `error` at least (a) `simulation(s) aborted` / `Simulation interrupted` in the log, (b)
`Please correct the input file`, (c) a raw file whose plot is `constants` (nothing ran), and (d) a declared `.meas`
with no result. A test with a deliberately aborted transient would guard this; nothing guards it today.

### 2. MAJOR — a plain SPICE title line in the entry netlist is parsed as a component; the notes say the opposite

`docs/notes/sim.md` ("Facts found on ngspice 36") says an `.include`d netlist "may keep its own first-line title".
That holds only for a `.title` line or a `*` comment. Because the entry is `.include`d from `wrapper.cir`
(`sim.ts:401`), its first line is ordinary netlist text. Observed:

- Title `rc`: log shows `Error: Missing token in line 3: rc`, `Warning: rc: resistance to low, set to 1 mOhm`,
  repeated `singular matrix`, and the run is still **`ok`** with `vmax=0.9932623`
  (`packages/sim/.tmp/critic/evidence/title-line-rc.log.txt`). A title that happens to parse fully (for example
  `RC lowpass filter 1k`) would add a resistor without any message.
- Titles `ac`, `dc`, `op`, `m`, `abort`, `p`: `error` runs with messages that do not point at the cause
  (`Missing model on A type device`, `could not find a valid modelname`, `malloc: Internal Error: can't allocate -8
  bytes`).

The same netlists run correctly once the first line is `* …`. KiCad exports start with `.title`, so they are
unaffected; hand-written netlists from an agent follow the usual convention and are affected. The
`analysis_define` description (`tools.ts:211`) does not mention it. Needed: either drop/neutralise a first line that
is not a comment or dot-command before including (keeping the stored entry unchanged), or reject it in `define` with
a message, and correct the notes.

### 3. MAJOR — the timeout (and abort) does not bound a run whose script left a child process

`runProcess` resolves on the child's `close` event (`packages/sim/src/process.ts:64`), which waits for stdout/stderr
to be closed by every process holding them. A node script that spawned `sleep 20` with inherited stdio, under
`timeoutMs: 3000`, returned after **20 099 ms** (reported as "stopped after the 3000 ms time limit"). A long-lived
grandchild would block `run()` indefinitely, and since write tools run one at a time, the whole harness with it.
The notes say a timeout "kills the started process only, not grandchildren" but not that `run()` keeps waiting for
them. Python scripts that use `subprocess`/`multiprocessing` are the realistic trigger. Needed: spawn detached and
kill the process group, or resolve on `exit` after a short grace period.

### 4. MAJOR — `analysis_rerun` (declared `read`) changes what the gate sees and reports no changed files

Already raised by the builder under "For the integrator"; I confirm the consequence. With a stale latest run,
`sim.analyses` reported `analysis-stale`; after a critic's `analysis_rerun` the same check reported
`analysis-failed` — the re-run became the latest run and is current. In the other direction a critic's re-run of a
stale but passing analysis clears the stale failure without the designer running anything, and a re-run on a
machine missing the runtime would store an `error` run as latest. The tool result also carries no `changed`
(`tools.ts:289-311`), so the harness will not refresh the manifest/UI for the new run directory. This needs a
decision before critics get the tool: store re-runs where `runs()` does not read them, or exclude them from
"latest", or declare the tool `write`.

### 5. MAJOR — a `dependsOn` path that does not exist is accepted silently, voiding the revision binding

`define` only checks that each `dependsOn` path stays inside the project (`sim.ts:306`). I defined an analysis with
`dependsOn: ["design/board.kicad_sch", "design/missing.txt"]`; define, run and `sim.analyses` all passed with no
mention of the missing file. A mistyped schematic path therefore yields an analysis that never goes stale when the
design changes, which is the requirement this package exists for ("results tied to the design revision"). It did go
stale when the file later appeared, so the hash is sound; what is missing is any signal. Needed: at minimum a line
in the run's `log.txt` and in the `analysis_define` / `analysis_run` text naming paths that do not exist; an
`error` from `define` is arguably right.

### 6. MINOR — one unreadable analysis makes `list()` throw for the whole project

A `definition.json` that fails validation, or a `result.json` that is not valid JSON, makes `sim.list` reject
(`sim.ts:248-256`, `276`). Observed: `analysis_list` unusable and `sim.analyses` returning `error` ("Could not read
the project's analyses: …") for all analyses until the one file is fixed. The messages name the file and are
actionable, and both files are written atomically, so this needs a hand edit or a bad merge to occur. Reporting the
broken analysis as one `error` issue and listing the rest would be more useful to the server and report, which read
through the same service.

### 7. MINOR — runs with no assertions (or no outputs at all) are `ok` and count as proven

A script that writes `{ outputs: [] }` gets `status: "ok"` and satisfies `sim.analyses`. This follows the spec's
wording ("a failed assertion → failed; otherwise ok"), so it is not a deviation, but an analysis that asserts
nothing proves nothing. Suggest a `warning` issue from the check; the integrator may prefer to leave it to critics.

### 8. MINOR — `renderChart` drops non-positive points on a log axis without saying so

Rendering `[[0,1],[10,-1],[100,5],[1000,50]]` with log x and y produced a clean chart of two points
(`evidence/lognonpos.png`); nothing in the SVG says two were omitted. The CSV keeps them. A one-line note in the
chart when points are skipped would stop a reader from trusting a truncated curve.

## Things checked that held up

- Acceptance 1–5 reproduce. Define is idempotent including with re-ordered keys; redefine keeps old runs and makes
  them stale; editing a `dependsOn` file makes the run stale; `reuseIfCurrent` reuses only current non-error runs.
- Path safety: `..`, absolute paths, `definition.json` / `runs/` as file targets and bad ids are rejected with clear
  messages.
- Script errors (non-zero exit, no draft, invalid JSON, non-finite value, timeout, missing runtime) are stored
  `error` runs with the reason and the log tail; 3 MiB of stdout is capped; stray files a script writes do not reach
  the run directory; the scratch directory is removed.
- Crashed run directories (no `result.json`) are ignored; three concurrent runs of one analysis got distinct, ordered
  run ids. Abort removes the half-made run and rejects.
- ngspice: AC (`vdb`, `vp`, magnitude) produced separate dB / phase / voltage series with a log frequency axis and
  `f3db=998.6` for a 1 kΩ / 159 nF RC (analytic 1001 Hz); DC sweep, `.op`, a netlist with its own `.control`, and a
  limit on a non-existent measure (`failed`, "not measured") behaved sensibly.
- Thermal: 40 + 0.8 × 62 = 89.6 °C, margin 35.4, pass; doubling power gives 139.2 °C and fails; copper-area part
  1000 mm² + θJC 3 gives θ = 53 °C/W flagged `estimate`; malformed models are `error` runs with the field named.
- Check: `error` with `runtime-missing` when python is pointed at a non-existent binary; stage scoping as specified.
- Charts: all six edge cases are well-formed XML with no `NaN`, no scripts and no external references, and look
  right when rasterised.

## Notes file

`docs/notes/sim.md` is thorough and sufficient for the next builder, with one wrong fact to correct (finding 2: the
first-line title claim) and one to add (finding 3: `run()` waits for any process still holding the script's
stdout/stderr). The builder's own open items — the unverified TI AN-2020 citation, the meaning of
`AnalysisRun.log`, and the `analysis_rerun` storage decision — are stated plainly and still open.

## Resolution

Fixer pass, 2026-11-28. All changes are in `packages/sim/`. `npx tsc -b packages/sim` is clean and
`npx vitest run packages/sim` passes 10/10 (4 new tests). Each blocker/major was reproduced first (critic scripts
against the old `dist/`), then re-checked after the fix.

1. **ngspice failed runs stored as ok — fixed.** `runNgspice` now returns an `error` run when the log contains
   `Please correct the input file`, `simulation(s) aborted` or `Simulation interrupted` (`simulationFailure`,
   `src/rawfile.ts`), when the raw file's plot is `constants`, and when a declared `.meas` has no result. Re-running
   `.tmp/critic/spice.mjs`: `meas-fail`, `broken`, `no-analysis`, `dc`, `params`, `abort-mid` are now `error` with a
   message naming the cause; `ac`, `op-only`, `multi`, `own-control` stay `ok`; `limit-typo` stays `failed`;
   `sim.analyses` reports 7 of 11 unproven (was 1). Guarded by the test "stores an ngspice run that did not simulate
   the circuit as an error, not ok" (aborted transient, malformed element, no analysis line, failed `.meas`).
2. **Plain title line parsed as a component — fixed (rejected, not neutralised).** `define` refuses an ngspice entry
   whose first non-blank line is neither a `*` comment nor a dot-command, with a message saying why; a file already
   on disk in that state gives an `error` run without starting ngspice. Rejecting was chosen over silently
   commenting the line out because a first line that is a real component cannot be told from a title. The
   `analysis_define` description states the rule and the notes are corrected. Covered by the same test.
3. **Timeout/abort not bounding a run — fixed.** `runProcess` spawns the program in its own process group and kills
   the group on timeout and abort. If the program exits and something still holds its output, the group is killed
   after 1 s and the call returns. Test: a script that spawns `sleep 30` with inherited stdio under a 1500 ms limit
   returns in about 1.5 s (was the full sleep), and one that exits normally leaving the same child returns in about
   1 s with a note in `log.txt`.
4. **`analysis_rerun` changes the gate — fixed, with one point for the integrator to confirm.** Re-runs are now
   written to `.eisler/sim-reruns/<id>/<runId>/` (git-ignored state) through a new `Sim.rerun`; they are not in
   `runs()`, never become the latest run, and the tool changes no project file, so `effect: "read"` and the absent
   `changed` are now accurate. Test: with a stale recorded run whose re-run fails, the check reports
   `analysis-stale` before and after the re-run and `get().latest` is unchanged. To confirm: the re-run is not kept
   as project evidence (only the newest per analysis, locally).
5. **Non-existent `dependsOn` path accepted — fixed.** `define` rejects it, naming the path. If a path disappears
   after definition, the next run is an `error` run naming it (nothing is executed), so `sim.analyses` reports
   `analysis-error`. Test: "refuses a dependsOn path that does not exist and reports one that disappears".
6. **One unreadable analysis makes `list()` throw — still open (minor).** Listing the rest and reporting the broken
   one needs somewhere to put the problem in `AnalysisService.list`'s result, which is a contracts type; skipping the
   analysis silently would hide it from the gate. Recorded under "Unfinished / known limits" in the notes.
7. **Runs without assertions count as proven — fixed as suggested.** `sim.analyses` adds a `warning` issue
   `analysis-no-assertions` for a current `ok` run with no assertion; the status stays `pass`.
8. **`renderChart` drops non-positive points silently — fixed.** The chart prints "N points ≤ 0 not shown (log
   axis)" when it leaves any out; asserted in the chart test.
9. **Notes file — fixed.** The first-line-title claim is corrected and the ngspice-36 failure behaviour, the
   process-group handling, the re-run storage and the `dependsOn` rule are recorded in `docs/notes/sim.md`.
