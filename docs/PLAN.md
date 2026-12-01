# Eisler — architecture and build plan

Status: plan of record, 2026-11-28, **revision 3**. Waves 1 and 2 are built (twelve packages, root `tsc -b` clean,
128 tests); this revision brings the plan and the wave 3–4 specs in line with what exists and adds the owner's new
requirement of desktop deployment over Tailscale. Revision 2 followed the independent plan review
(`docs/reviews/plan.md`, "Resolution"). **For a built package, `docs/notes/<package>.md` is the reference** — it
wins over this plan and over the package's spec wherever they differ (§2.4 lists the differences that matter). Source of truth for requirements is `docs/REQUIREMENTS.md`; this file says how
they are met and in what order the work is built. Each feature has a spec in `docs/specs/`. Shared types live in
`packages/contracts` (compiles today with `npx tsc -b`).

Contents: 1 Overview · 2 Verified facts · 3 Design-run state machine · 4 Workspace layout · 5 Parts and library ·
6 Simulation and thermal · 7 Features and waves · 8 Requirement coverage · 9 Risks · 10 Rejected options ·
11 Not verified · 12 Integrator actions and open decisions

---

## 1. System overview

Eisler is one Node process (the **app**) that serves a web UI and runs design projects. Each project is a directory
holding a git repository of design files plus a pi durable SQLite file holding the run state. Agents never touch
files directly: they call **tools** that Eisler's own TypeScript packages implement, and KiCad 10 itself
(`bin/kicad-cli`, `bin/kicad-python`) is used only as the oracle that checks and exports what those tools wrote.

```mermaid
flowchart LR
  owner([Owner in a browser])

  subgraph app["Eisler app — one Node process"]
    web["web + viewers<br/>static frontend"]
    server["server<br/>REST + SSE, derived views"]
    subgraph harness["harness (pi durable)"]
      run["RunTask<br/>stage order, human gate, escalation"]
      stage["StageTask<br/>one stage, one generator conversation"]
      gate["ReviewGateTask (onYield hook)<br/>checks → blind critic → design-review critic"]
      gen(["generator<br/>conversation"])
      crit(["critic / verifier<br/>conversations"])
    end
    subgraph tools["tool and check packages"]
      sch["kicad-sch"]
      pcb["kicad-pcb"]
      lib["kicad-lib"]
      parts["parts"]
      verif["verification"]
      sim["sim"]
      runner["kicad-runner"]
      know["knowledge"]
      report["report"]
    end
    core["kicad-core<br/>S-expressions, project files"]
    store["store<br/>files + git"]
  end

  kicad[["KiCad 10<br/>kicad-cli / pcbnew"]]
  ngspice[["ngspice"]]
  models[["model providers<br/>(faux in tests)"]]

  subgraph disk["workspace/ (local filesystem)"]
    projrepo[("projects/&lt;slug&gt;/<br/>git: design files, analysis,<br/>reviews, decisions, release")]
    librepo[("library/<br/>git: part records, symbols,<br/>footprints, models, evidence")]
    sqlite[("projects/&lt;slug&gt;/.eisler/run.sqlite<br/>pi durable run state")]
    partsdb[("library/db/parts.sqlite<br/>generated")]
  end

  owner -->|brief, gate decision, feedback| web
  web <-->|REST, SSE events| server
  server -->|RunController| run
  server -->|renders| runner
  run --> stage --> gen
  gen -.->|yields| gate
  gate -->|continue with failures / findings| gen
  gate --> crit
  gen -->|tool calls| tools
  crit -->|read-only tools| tools
  gate -->|deterministic checks| tools
  gen & crit <--> models
  sch & pcb & lib --> core
  tools --> store
  runner --> kicad
  sim --> ngspice
  store --> projrepo & librepo
  parts --> partsdb
  harness --> sqlite
  report -->|slideshow| projrepo
```

Data flow in one sentence: the owner's brief becomes files in a project repository; each stage's generator changes
those files through tools; deterministic checks, then two independent critics, decide whether the stage's answer
stands; every result (check, review, decision, analysis run, metric) is itself a file in the repository, which is what
the web UI shows and the report cites.

Two stores, one boundary each:

| Store | Holds | Only touched by |
|---|---|---|
| pi durable SQLite, one file per project | conversations, tasks, signals, run/stage documents, usage | `harness` |
| git repositories (`library/`, `projects/<slug>/`) | everything a person or KiCad reads | `store` (`VersionStore` in contracts) |
| `library/db/parts.sqlite` | generated query index over part records; disposable | `parts` |

---

## 2. Verified facts

Checked on this host on 2026-11-27 by running the tools. Specs repeat the ones a builder needs; this is the full list.

### 2.1 pi durable 1.7.0 / pi-ai 1.7.0

Verified with a probe (Node 26.13.1, `openNodeSqliteStorage`, `fauxProvider`):

- An `onYield` hook that returns `{ kind: "tasks", tasks: [hookTask(Gate, input)] }` runs the task before the answer
  stands. **The type requires `kind: "tasks"`** (`GenerationHooks.onYield` in `dist/harness/types.d.ts`); the README
  example omits it.
- A hook task that completes with `{ continue: "<text>" }` sends the generator back to work in the same run; the
  submission's `wait()` resolved only after the task completed with `null`. Two gate rounds, three model calls.
- Faux responses may be functions `(context, options, state, model) => AssistantMessage`, so a scripted "brain" can
  react to the last message. Responses are consumed in request order per provider handle; the README says to use one
  faux provider (distinct `provider` id) per independent concurrent flow.
- `harness.usage(ctx)` returns per-`provider/model` token and cost totals (cost is 0 for faux).
- SQLite storage is opened with `openNodeSqliteStorage` from `@earendil-works/pi-durable/storage/sqlite/node`; no
  native npm module is installed (`node:sqlite` works on Node 26). Good for arm64.
- **A round's tool calls run in parallel by default** (`HarnessSettings.toolExecution ?? "parallel"`,
  `dist/harness/agent.js`); `ToolRegistration.executionMode: "sequential"` overrides per tool, and one sequential
  call makes its whole round sequential (found by the plan reviewer). Eisler's write tools are load-modify-save on
  one file, so the adapter marks every write tool and delegate sequential (§3.1).
- Generation compacts long conversations on its own (README "Compaction"); whether it is on by default was not
  checked. The harness sets it explicitly and re-sends what must survive a summary (§3.3).
- Hook tasks, tool calls and tasks may park on signals and hold no process (README "Signals", "Tools that park").
  `harness.signal(taskId, token, key, value)` results: `delivered | duplicate | invalid | closed | not_found`.
  One wait per key; a second wait needs a new key.
- A task-owned conversation "starts as a copy of its owner's conversation's agent" (configuration only; the
  transcript is not copied unless you fork). Reconfigure it in the creating commit with `configure(tx, id, change)`.
- Tool calls rerun after a crash only when declared `replay: "safe"`; otherwise the model gets an `interrupted`
  error result.
- A queued user message wins over an `onYield` `{ continue }`. Eisler therefore never submits human feedback into a
  conversation while its gate is running (section 3.6).
- Read from README, not exercised: `afterTools` tasks completing `{ terminate: true }`, `maxTurns`, `submit` with
  `notify` + `SubmissionSettled`, `watch()`/`observeConversation()`, `readOnly` opens.

### 2.2 KiCad 10.0.5 (Flatpak, through `bin/kicad-cli`)

Format tokens (all files are tab-indented S-expressions, one token per line as KiCad saves them):

| File | Header as saved by 10.0.5 |
|---|---|
| `.kicad_sch` | `(kicad_sch (version 20260306) (generator "eeschema") (generator_version "10.0") (uuid …) (paper "A4") …` |
| `.kicad_pcb` | `(kicad_pcb (version 20260206) (generator "pcbnew") (generator_version "10.0") (general …) (paper …) (layers …) (setup …) …` |
| `.kicad_sym` | `(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor") (generator_version "10.0") (symbol "NAME" …) …)` |
| `.kicad_mod` | `(footprint "NAME" (version 20260206) (generator "pcbnew") (generator_version "10.0") (layer "F.Cu") …)` |
| `sym-lib-table`, `fp-lib-table` | `(sym_lib_table (version 7) (lib (name "x")(type "KiCad")(uri "${KIPRJMOD}/…")(options "")(descr "")))` |
| `.kicad_pro` | JSON; `meta.version` 3; top keys `board, boards, component_class_settings, cvpcb, erc, legacy, libraries, meta, net_settings, pcbnew, schematic, sheets, text_variables, tuning_profiles` |

- The stock demo `pic_programmer` is the only demo saved natively by 10.0 (`.kicad_sch` 20260101, `.kicad_pcb`
  20260206). `sch upgrade --force` on it changes exactly two things: version → 20260306 and the trailing
  `(embedded_fonts no)` is dropped. `pcb upgrade --force` leaves the board byte-identical. So **`upgrade --force` is
  the canonical formatter**: a writer is correct when KiCad's re-save of its output is identical apart from the
  `generator`/`generator_version` tokens.
- A minimal schematic (`version, generator, generator_version, uuid, paper, (lib_symbols), (sheet_instances (path "/"
  (page "1")))`) loads and passes ERC. A minimal board (`version, generator, generator_version, (general (thickness
  1.6)), (paper "A4"), (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (25 "Edge.Cuts" user))`) loads; KiCad fills in
  `setup` and missing layers on save.
- Copper layer numbering in v10: `F.Cu` 0, `B.Cu` 2, inner layers 4, 6, …; technical layers are odd numbers
  (`F.SilkS` 5, `B.SilkS` 7, `F.Mask` 1, `B.Mask` 3, `F.Paste` 13, `B.Paste` 15, `Edge.Cuts` 25, `Margin` 27,
  `B.CrtYd` 29, `F.CrtYd` 31, `B.Fab` 33, `F.Fab` 35, `Dwgs.User` 17, `Cmts.User` 19).
- **Boards have no net table.** Tracks, vias, zones and pads carry the net by name: `(net "VCC")`. There is no
  top-level `(net N "name")` list and no net numbers.
- Placed schematic symbols carry `(lib_id "lib:NAME") (at x y rot) (unit 1) (body_style 1) (exclude_from_sim no)
  (in_bom yes) (on_board yes) (in_pos_files yes) (dnp no) (uuid …)`, properties with `(show_name no)
  (do_not_autoplace no)`, one `(pin "N" (uuid …))` per pin, and `(instances (project "name" (path "/<root-uuid>"
  (reference "J1") (unit 1))))`. Library symbols are embedded under `(lib_symbols (symbol "lib:NAME" …))`.
- Library symbols: sub-symbols are named `NAME_<unit>_<bodyStyle>` (`R_0_1` graphics common to all units, `R_1_1`
  pins of unit 1); pins are `(pin <electrical> <shape> (at x y angle) (length l) (name "…" (effects …)) (number "…"
  (effects …)))`; derived symbols use `(extends "PARENT")`. Symbol Y axis points up; schematic Y axis points down.
- Library footprints from the stock generator have no `uuid`s and no `generator_version`; `fp upgrade --force` adds
  uuids, `generator "pcbnew"`, and empty `Datasheet`/`Description` properties. Footprints on a board add `(uuid)`,
  `(at x y rot)`, `(path "/<symbol-uuid>")`, `(sheetname)`, `(sheetfile)`, and per-pad `(net "NAME")`, `(pintype …)`.
- A directory of single-symbol `.kicad_sym` files is accepted wherever `kicad-cli sym` takes a library
  (`sym export svg <dir>` worked).
- Project-local library tables are honoured by `kicad-cli`: adding a `${KIPRJMOD}/lib/…​.pretty` entry to the
  project's `fp-lib-table` removed that library's `footprint_link_issues` / `lib_footprint_issues` warnings. The
  global tables on this host are empty, so the stock libraries are *not* visible to ERC/DRC unless a project lists
  them — which Eisler projects never do.
- ERC and DRC read severities, net classes and rules from the `.kicad_pro` beside the file (ERC on the same
  schematic without its `.kicad_pro` reported 190 violations instead of 44).

Running KiCad:

| Command | Observed |
|---|---|
| `sch erc --format json --severity-all --exit-code-violations -o out.json x.kicad_sch` | ~1 s. Exit 5 when violations exist, 0 otherwise. JSON: `sheets[].violations[]{type, severity, description, items[]{description, pos{x,y}, uuid}}`, plus `ignored_checks`, `kicad_version`. **`pos` is in units of 100 mm** (49.53 mm is reported as 0.4953): multiply by 100. |
| `pcb drc --format json --schematic-parity --severity-all --exit-code-violations -o out.json x.kicad_pcb` | ~1.2 s. JSON top level `violations[]`, `unconnected_items[]`, `schematic_parity[]`; `pos` in mm (correct scale). Exit 5 on violations. |
| `pcb drc --refill-zones --save-board …` | Refills zones and saves the board. Zone fill needs no Python. |
| `pcb export gerbers -o dir/` · `drill` · `pos --format csv --units mm` · `svg` · `pdf` · `glb` · `stats --format json` · `ipcd356` · `pcb render` | 0.6–2.4 s each on the demo. Gerbers use Protel extensions and write a `.gbrjob`. |
| `pcb export step` | Exit **2** with the STEP file written, because the board referenced `.wrl` models ("Cannot use VRML models when exporting to non-mesh formats"). Judge exports by output file and log, not exit code alone. |
| `fp export svg -o dir lib.pretty` | Fails with "Failed to create file" **and exit 0** when `dir` does not exist. Create output directories first; always verify outputs exist. |
| `sch export netlist --format kicadxml|spice`, `sch export bom --fields … --group-by …`, `sch export pdf|svg`, `sym export svg`, `sym|fp|sch|pcb upgrade --force` | work as documented in `--help`. |
| `bin/kicad-python` | `pcbnew.Version()` = 10.0.5; `LoadBoard`, `ZONE_FILLER(board).Fill(board.Zones())` work. |

- KiCad writes a `<name>.kicad_prl` beside any project it opens (git-ignored already).
- **SVG scale and frame** (plan reviewer, confirmed): `pcb export svg` without `--fit-page-to-board` has
  `viewBox="0 0 297.0022 210.0072"` and path data in file coordinates, 1 unit = 1 mm. With `--fit-page-to-board`
  the origin moves to the board's corner. Eisler's board views therefore never use fit-to-board (§7 server).
- **Custom rules replace, board-setup minimums floor** (knowledge builder, measured): a matching `.kicad_dru` rule
  overrides net-class and board-setup values for its constraint; `board.design_settings.rules` minimums in
  `.kicad_pro` are true floors. A `.kicad_dru` with a syntax error is ignored silently. DRC reports at most 199
  violations per type. KiCad does not complete a partial net class (a class without `clearance` disables the check).
- **Schematic-parity rules default to `warning`**; kicad-runner raises unexcluded parity entries to `error`
  (approved). `pcb drc --schematic-parity` with no readable schematic exits 0 with an empty list; the runner
  reports `status: "error"`.
- `fp upgrade --force` on a generator-written footprint also reorders top-level children into KiCad's own order;
  after one KiCad save a footprint is stable. Library items are therefore written in KiCad's saved form (§5.4).

Wave 1 recorded many more facts; they are in `docs/notes/{kicad-core,kicad-runner,store,knowledge}.md`, which are
now the reference for those packages' behaviour (they win over this plan and over their specs where they differ).
- The Flatpak sandbox sees only `$HOME`. Scratch directories go under the repo (`<package>/.tmp/`).

Sample corpus (read-only; **format reference and tests only, never a source of parts**):

```
KICAD_APP=/var/lib/flatpak/app/org.kicad.KiCad/x86_64/stable/active/files/share/kicad
  $KICAD_APP/demos/pic_programmer/            native v10 sch + pcb + pro + sym + lib tables (2 sheets, 63 footprints)
  $KICAD_APP/demos/complex_hierarchy/         v9 hierarchy (upgrade test)
  $KICAD_APP/demos/simulation/…               schematics with SPICE models
  $KICAD_APP/demos/*/…​.kicad_dru              custom rule files (jetson-agx-thor-baseboard, vme-wren)
KICAD_SYM=/var/lib/flatpak/runtime/org.kicad.KiCad.Library.Symbols/x86_64/stable/active/files/symbols      224 libs
KICAD_FP=/var/lib/flatpak/runtime/org.kicad.KiCad.Library.Footprints/x86_64/stable/active/files/footprints 155 .pretty dirs
KICAD_3D=/var/lib/flatpak/runtime/org.kicad.KiCad.Library.Packages3D/x86_64/stable/active/files/3dmodels
KICAD_TPL=/var/lib/flatpak/runtime/org.kicad.KiCad.Library.Templates/x86_64/stable/active/files/template   .kicad_wks sheets
```

Tests locate these through `kicad-runner`'s `kicadCorpus()` (spec `kicad-runner.md`) and skip with a clear message
when the corpus is absent (e.g. on the Pi).

### 2.3 Host tools

`ngspice` 36 (native), `pdftotext`/`pdftoppm` (poppler), `git`, `python3` with numpy and matplotlib, ImageMagick
`convert`, `inkscape`. `rsvg-convert` is **not** installed.

---

### 2.4 As built: what differs from the specs (waves 1–2)

Builders deviated where a spec was wrong or silent and recorded why; the integrator ruled that the built behaviour
stands. What a wave 3–4 builder must know (details in each package's notes):

| Package | As built |
|---|---|
| harness | A generator model failure **escalates** (`agent-failure`) instead of failing the run. Iteration numbers **never restart**: a retry, redirect or revision run continues the numbering, so `checks/<stage>/NN/` and `reviews/<stage>/NN/` are never overwritten; `StageMetrics.iterations` counts the rounds of that attempt. `accept-as-is` gives the stage status `accepted` (contracts; today the code still writes `passed` — follow-up). A stopped attempt writes a metrics line with outcome `stopped` (follow-up; today `pending`). Projects whose last state was `running` are **resumed in the background** when the harness is created; `subscribe` must still be called per project to receive events. Gate phases are generic (`critic` …). Tool `data` travels in pi durable `details.data`. Delegates are offered to the generator only. Feedback posted while the run waits at the gate stays `open` and is returned with the gate package (`GatePackage.feedback`, follow-up) and listed in the next stage's brief. |
| kicad-lib | Tool arguments: `sym_create` takes the `SymbolSpec` itself; `fp_create` `{ spec, options }`; `model_create` `{ footprint }` or `{ name, solids }`; `*_inspect` `{ name, source?: "library" \| "project" }`. `recordChange` is called on **every** successful write-tool call (it returns null for clean paths), so an interrupted write is committed on retry. Polarised graphics require pins named `K`/`A` or `+`/`-`; discrete graphics take exactly their nominal pin count. Pads are rounded to the pad grid. Extra exports: `previewBoard`, `symbolClasses`, `footprintClasses`, `houseStyle`, `footprintPlan`, `renderFootprint`, `modelReference`, `SNAPSHOT`. `FootprintModel.pads` include unnumbered paste-only windows. |
| parts | Schematic contents are read from the `.kicad_sch` files (`schematicUse`) and from a `kicad.bom` CSV (`schematicComponents`), not from `kicad.netlist()` (which has no DNP / in-BOM flag). An offer's quote must contain the **unit price** (and the stock, when given) and its evidence must name the MPN. Stock below the build need is an error; **unknown stock is a warning** — and the concept-integration brief requires each such line to appear as a gate item so the owner decides. Fourteen tools: the planned thirteen plus `source_text`. `datasheet_read` / `datasheet_page` take the library **document path** (from `parts_get`), not an IPN. `PartRecord.symbol` / `footprint` / `model3d` are bare names (no `eisler:`). |
| sim | ngspice runs with `set ngbehavior=ltpsa`. `analysis_rerun` stores its run under `.eisler/sim-reruns/` (git-ignored): a critic's re-run is compared, not kept as evidence. Series are per quantity. `AnalysisRun.log` is the file name `log.txt`. `define` rejects a `dependsOn` path that does not exist. |
| server | Binds **`127.0.0.1` by default**. Extra error codes `unauthorized` (401) and `range_not_satisfiable` (416). SSE ids start at `Date.now() × 1000`; the first `run` snapshot has no id. `library:<path>` works in the project files and views routes. Schematic page ids are `/` and `/<sheet>/`. `POST /api/projects` can return 201 with a run that is not running. `describeView` takes `variant`, `modelGlb`, `cacheLimitBytes`. The library view cache is `library/.cache/views/`. |
| viewers | `pcb-stackup` is vendored into the package (its browser bundle is not importable). `ViewerProps` gained `focusToken`, `onOpenSource` and `loaders.analysis().fileUrl`. Extra exports `ImageViewer`, `HtmlViewer`, `DownloadView`. Board layers are CSS masks; the host must give a sized container, import `@eisler/viewers/viewers.css`, and remount the viewer when an artifact's content changes. Theme through `--ev-*` CSS variables. `vite build` produces the JavaScript; `tsc -b` only declarations. |
| report | Extra types `ValueSource`, `bars`, `Report.omitted`; `renderReport` returns the path of `index.html` (plus `assets`, `changed`); pictures are picked up from `report/assets/` by name prefix (`sch*`, `placement*`, `board*`, `board-3d*`); links to artifacts are `/projects/<slug>/artifacts/<path>?anchor=<JSON>`; `report_skeleton` takes `discardUnreadable`. |
| wave 1 | See §2.2 and the notes; the revision-2 follow-ups are applied (single library hash, file-coordinate board SVG, render `out`, `.cache/` ignored, checklist classes). |

## 3. The design run on pi durable

### 3.1 Shape

One pi durable `Harness` per project, on `projects/<slug>/.eisler/run.sqlite`. The root conversation is only an
anchor for tasks; agents work in their own conversations.

| Element | pi durable primitive | Role |
|---|---|---|
| `RunTask` (`eisler.run`) | `defineTask`, owned by the root conversation | Walks the stage list; creates one `StageTask` per stage (per feature where a stage is per-feature) and waits (`status: "waiting"`). Implements the human gate and escalations by sleeping on signals. |
| `StageTask` (`eisler.stage`) | task owned by `RunTask` | Creates the stage's generator conversation (owned by the task), configures role/model/tools, submits the stage brief with `notify`, sleeps on `SubmissionSettled`, then records the outcome, metrics and a git commit. |
| Generator | task-owned conversation | Does the stage's work with tools. Yields when it believes the stage is complete. |
| `ReviewGateTask` (`eisler.review-gate`) | `hookTask` returned from the generator's **`onYield`** hook | Decides whether the answer stands: required artifacts → deterministic checks → blind critic → design-review critic → verdict. Completes with `{ continue }` (send back) or `null` (stands). |
| Critics | conversations owned by `ReviewGateTask`, fresh (not forks) | Read-only tools; must end by calling `submit_review`. |
| `BudgetGuardTask` | `hookTask` from **`afterTools`** | Ends a run (`{ terminate: true }`) when the stage's cost or turn budget is exhausted; the stage then escalates. |
| Delegates (library verifier) | conversation owned by a parking tool call (`AgentDelegate` in contracts; parks on `SubmissionSettled`) | An independent agent spun up on demand with only a brief — e.g. `library_verify`, the datasheet check of one symbol / footprint / model. |
| Human gate, escalation | `defineSignal` + `harness.signal()` to the sleeping `RunTask` | The only two places a person is waited for. |
| Run / stage state | `defineDoc` session and conversation documents | What the server watches and turns into `RunEvent`s. |

Tool calls: the adapter registers every `effect: "write"` tool and every delegate with
`executionMode: "sequential"`, so a model that emits ten `sch_add_symbol` calls in one turn gets them applied one
after another; read tools stay parallel.

`afterRun` is deliberately unused: end-of-stage work happens in `StageTask` after its sleep, which is crash-safe by
the same mechanism and keeps all orchestration in tasks.

### 3.2 Stages

Stages declare **what must exist and which checks must pass** — not how to get there. The table is data
(`StageRequirement` in contracts; the instance lives in `harness`), so adding a stage or a check is an edit to one
table.

| # | Stage | Required artifacts (project-relative) | Deterministic checks (owner package) | Critics | Upstream (v2) |
|---|---|---|---|---|---|
| 1 | `intake` | `spec/spec.md`, `spec/assumptions.json` (`SpecAssumption[]`), `spec/questions.json` (`IntakeQuestion[]`, ≤ 3, each with the default the harness will assume), `spec/features.json` (`FeatureEntry[]`) | `harness.artifacts`, `harness.spec-shape` | blind, design-review | — |
| 2 | `concept` (once per feature) | `concept/<feature>/proposal.md`, `block-diagram.mmd`, `components.json` (`ConceptComponent[]`); analyses the proposal relies on | `harness.artifacts`, `sim.analyses`, `parts.selection` | blind, design-review | — |
| 3 | `concept-integration` | `concept/block-diagram.mmd`, `concept/bom.json` (`ProjectBom`), `concept/budgets.json` (`Budgets`: cost, area, thermal), `gate/package.json` | `harness.artifacts`, `parts.bom`, `sim.analyses`, `harness.budgets`, `harness.gate-package` | blind, design-review | — |
| 4 | **`gate`** | `gate/decision.json` (written from the owner's answer) | — | — (human) | — |
| 4a | `library` (v2) | `kicad/lib/lock.json`: every BOM part's symbol, footprint and 3D model made from its datasheet, verified independently, snapshotted with the board features | `library.lint`, `verification.status` (all kinds), `library.coverage` | blind | — |
| 5 | `schematic` | `kicad/<slug>.kicad_pro`, `kicad/<slug>.kicad_sch` (+ sheets), `kicad/lib/` snapshot + `lock.json` | `kicad.sch-loads`, `kicad.erc`, `parts.bom-match`, `parts.library-sync`, `library.lint`, `verification.status` (symbols), `sch.layout`, `sim.analyses` | blind, design-review | library |
| 6 | `pcb-setup` | `kicad/<slug>.kicad_pcb` with closed outline, mounting holes and stackup; `kicad/<slug>.kicad_dru`; `pcb/plan.md` (layer use, critical current loops, placement and routing order) | `kicad.pcb-loads`, `pcb.outline`, `pcb.stackup`, `pcb.fab-rules`, `sim.analyses` | blind, design-review | schematic |
| 7 | `placement` | every schematic part placed; `pcb/placement.md` | `kicad.erc`, `kicad.drc-placement` (parity included, unconnected ignored), `pcb.fab-rules`, `pcb.escape`, `kicad.silkscreen`, `verification.status` (footprints, models), `sim.analyses` | blind, design-review | schematic, pcb-setup |
| 8 | `routing` | fully routed board, zones filled | `kicad.erc`, `kicad.drc` (full, with parity, zero unconnected; refills zones), `kicad.silkscreen`, `pcb.fab-rules`, `sim.analyses` | blind, design-review | placement, schematic |
| 9 | `release` | `release/<rev>/` gerbers, drill, position, BOM, fab + assembly drawings, schematic PDF, STEP, `manifest.json` (`ReleaseManifest`), `status-report.json` | `kicad.drc`, `release.complete`, `kicad.silkscreen`, `verification.status` (all, report file matches), `parts.usage-recorded` | blind, design-review | routing |
| 10 | `report` | `report/report.json`, `report/index.html` | `report.valid` | blind (role `report-critic`) | — |

**v2 (2026-11-30):** there is no round limit (the former "max iterations" column is gone). Every stage but the gate
also runs `harness.progress-note`. A generator may reopen the stages in its "Upstream" column with
`request_upstream_change`. How stalls are handled instead of escalating: `docs/reviews/context-and-progress-rules.md`
and `docs/notes/harness.md` ("Harness v2").

Every stage with a design-review critic also runs `harness.review-package` (the generator's review package exists
and cites at least one logged decision). The file shapes named in the table are contracts types
(`project-files.ts`), so every reader agrees on them. `kicad.parity` still exists as a check id but no stage names
it: `kicad.drc-placement` reports the same parity entries from the same DRC run.

Every stage also runs `harness.feedback-resolved` (no open human feedback routed to it).

How each REQUIREMENTS §2 flow step maps: intake → 1; concept per feature with calculations, part selection, BOM,
cost, availability, area and thermal budget → 2–3; the single human gate → 4; schematic, ERC clean → 5; outline and
stackup first, recorded plan for loops and layers → 6; placement most-critical-first → 7; routing power-first, DRC
clean, parity → 8; release outputs → 9; slideshow report → 10. The *order of work inside a stage* (connectors and
mounting first, power nets first) is guidance in the stage brief and something critics check against `pcb/plan.md`,
not something code enforces. No autorouter tool exists; routing tools are segment/via/zone level with good feedback
(section 7, `kicad-pcb`).

### 3.3 One stage, step by step

```mermaid
sequenceDiagram
  participant S as StageTask
  participant G as Generator conversation
  participant R as ReviewGateTask (onYield)
  participant C as Checks
  participant B as Blind critic
  participant D as Design-review critic
  S->>G: submit(stage brief, notify)
  S-->>S: sleep on SubmissionSettled
  loop until pass (no round limit; stalls get new information, see v2)
    G->>G: tool calls (edit files, run analyses, log decisions, write review package)
    G-->>R: yields an answer
    R->>C: required artifacts + all checks for the stage
    alt any check fails
      R-->>G: continue("checks failed: …")
    else checks pass
      R->>R: git commit (reviews bind to a revision)
      R->>B: brief + artifacts, no generator reasoning
      B-->>R: submit_review
      R->>D: review package + artifacts
      D-->>R: submit_review
      alt blocking findings or open feedback
        R-->>G: continue("findings: …")
      else
        R-->>G: null (answer stands)
      end
    end
  end
  G-->>S: SubmissionSettled
  S->>S: metrics, manifest, git commit, outcome
```

Rules the gate applies, in order:

1. **Artifacts and checks before critics** (owner requirement). All checks run, not fail-fast, so the generator
   gets the whole list. Results go to `checks/<stageKey>/<iteration>/<checkId>.json`. `status: "error"` (a check that
   could not run) is never a pass; three consecutive errors of the same check escalate with `check-error` (v2).
2. **Blind first, then design-review** (design decision in REQUIREMENTS). They run sequentially; the design-review
   critic is *not* shown the blind findings, so the two reviews are independent and the blind report is on disk
   before the other starts. Both always run, so one round returns every finding.
3. **Verdict.** `blocker` and `major` findings block; `minor` and `note` are recorded only. The generator must answer
   each blocking finding in `reviews/<stageKey>/responses.json` (`FindingResponse[]`): `fixed`, or `deviation` with
   the id of the decision that records why. The gate copies that file into the iteration directory.
4. **Critics remember their own findings, nothing else.** Critic conversations are fresh every iteration. From
   iteration 2 on, each critic's brief contains *its own* earlier blocking findings and the generator's response to
   each (for a deviation, the text of that one decision), with the instruction "confirm fixed, accept the
   deviation, or restate with reasons". That is a reply to the critic's finding, not the generator's design
   reasoning, so the first blind pass stays blind and a rebutted finding can converge.
5. **The review package is required.** The generator keeps one stable file, `reviews/<stageKey>/package.md`
   (decisions with ids, alternatives, calculations). Check `harness.review-package` fails the round when it is
   missing, empty, or cites no decision id found in `decisions/log.jsonl`. Before the critics run, the gate copies
   it to `reviews/<stageKey>/<iteration>/package.md`, which is what the design-review critic reads.
6. **Compaction.** Generator conversations run with pi durable's automatic compaction on (settings in
   `specs/harness.md`). Every `continue` message restates the stage requirement summary, the open findings and the
   current check status, so nothing the stage depends on lives only in summarised history.
7. **No iteration cap (v2, owner 2026-11-30).** A stage runs until it passes or the owner stops the run. Two rounds
   without improvement are a stall, answered with new information: critics diagnose the failing state, the
   generator must change method, its thinking effort is raised. A blocking issue open two review rounds demands a
   change of method; three rounds, an independent arbiter rules on it. Escalations remain for infrastructure only;
   their resolution is still `retry`, `accept-as-is` or `stop`.
8. **Agent failure escalates.** A generator whose model request keeps failing is continued twice, then the stage
   escalates with reason `agent-failure` and the model error in the summary; the run fails only when a task itself
   faults. A check that returns `error` three rounds running escalates `check-error`.

Context given to each participant ("sufficient but limited"):

| Participant | Sees | Never sees |
|---|---|---|
| Generator | stage brief, spec + assumptions, approved gate decisions, prior stages' summaries, knowledge-base sections for the stage, the project through tools | other stages' transcripts |
| Blind critic | stage requirement, spec + assumptions + gate decision, the stage's artifacts and check results through read-only tools, knowledge-base sections; from iteration 2, its own earlier blocking findings with the generator's responses | generator transcript, review package, the decision log (other than a deviation cited in a response to its own finding), the other critic's review |
| Design-review critic | everything the blind critic sees **plus** `reviews/<stageKey>/<iteration>/package.md` and the decision log | generator transcript, the blind critic's review |
| Library verifier | one item's file, its extracted facts and render, the datasheet, the checklist | the author's transcript and reasoning |

Independence is recorded, not assumed: every `Review` and `VerificationRecord` carries the reviewer's conversation id
and model, and the `inputs` it was given.

### 3.4 The human gate

After `concept-integration` passes, `RunTask` writes nothing new (the gate package is a required artifact of that
stage), marks the run `awaiting-gate`, and sleeps on `GateSignal.key("gate-<round>")` with no deadline. The web UI
shows `gate/package.json`: a list of `GateItem`s, each a **proposal to approve or change** (decisions, assumptions,
unanswered intake questions with their defaults, BOM, budgets, risks). There is no free-text question to answer.

- `approve` → `gate/decision.json` is written and committed, tag `gate-approved-<round>`, the run continues and does
  not come back unless a stage escalates.
- `redirect` (any item changed, or a note) → the decision is logged as a human decision, `round` increments, and the
  run re-enters `concept` for the features named by the changed items (`GateItem.feature`); when a changed item has
  no feature, or only a general note was given, every feature is re-run. `concept-integration` always re-runs.

Intake questions do not block. Each has a default assumption; the owner may answer them early as feedback, and any
left unanswered appear at the gate as items. This keeps exactly one human gate (open decision D1, section 12).

### 3.5 Decision log and metrics

- **Decision log**: `decisions/log.jsonl`, append-only `DecisionEntry` lines written by the `log_decision` tool
  (idempotent on a caller key) and by the harness for human decisions. Kinds: decision, assumption, exclusion (a
  waived check issue — the only way a check issue becomes `excluded`), deviation (a rebutted finding), human.
  The design-review package must cite decision ids; `harness.spec-shape` requires every assumption in
  `spec/assumptions.json` to have a log entry.
- **Metrics for the capability assessment**: `StageMetrics` per stage key in `metrics/stages.jsonl` and a session
  document: iterations, check runs and failures per check, findings per critic and severity, tool calls and tool
  errors, tokens and cost per role and model (from each conversation's `pi.usage`), wall time, feedback items,
  outcome. The report has a capability-assessment slide built from this file; the web UI shows it live.

### 3.6 Human feedback routing

A feedback item is a `NewFeedback` (artifact path + `Anchor` + text) posted from any viewer. `harness.submitFeedback`:

1. Persists `feedback/<id>.json` (`open`) and emits a `feedback` event.
2. Finds the **owning stage** (the stage whose required-artifact patterns match the path; fallback: the current
   stage) and records it in `Feedback.routedTo`.
3. While a run is active, delivers the item to the **current** stage, whatever stage owns the artifact — a comment
   on the schematic made during routing is acted on during routing (the PCB stages have the schematic tools). The
   message names the owning stage and the artifact. Delivery depends on the current stage's status:
   - `generating` → submitted to the generator conversation as a **steer**, status `delivered`. The steer is
     admitted inside a commit with `whenBusy: "steer"`, `whenIdle: "reject"`, and only if the conversation has no
     pending yield (`pi.live.run.yield` unset); otherwise it is held as below. This closes the window in which a
     steer queued just as the generator answers would cancel the gate's `continue` (§2.1).
   - `checking` / `reviewing` (or a pending yield) → held; the gate includes every held item in its `continue`
     message, and a held item alone is enough to send the generator back.
   - `awaiting-gate` → the item stays `open`; `getGate` returns it in `GatePackage.feedback`, so the gate screen
     shows it beside the items, and it is listed in the brief of the next stage that starts.
4. Only when **no run is active** (completed or stopped) does an item stay `open`; the UI then offers "re-run from
   <owning stage>", which starts a revision run (`startRun({ fromStage })`) whose brief lists the open feedback.
5. The agent closes each item with `resolve_feedback` (`addressed` or `declined` + note). The check
   `harness.feedback-resolved` blocks the current stage while items delivered to it are neither. The gate resets
   the stage status at its start, so a run that continues after `passed` (late steer) is reviewed again.

### 3.7 Roles, models, faux

`eisler.config.json` maps each `AgentRole` to `{ provider, modelId, thinkingLevel }`, or `"models": "faux"`. In faux
mode the app registers one `fauxProvider({ provider: "faux-<role>" })` per role and a scripted brain per role, so
concurrent conversations never share a response queue. Nothing in `harness` knows which mode it is in.

---

## 4. Workspace layout

`EISLER_WORKSPACE` (default `./workspace`, git-ignored by this repo). Path builders: `workspacePaths`,
`libraryPaths`, `projectPaths` in contracts — no package concatenates these paths itself.

```
workspace/
  eisler.config.json                    written and read only by `app` (store creates directories, not this file)
  library/                              git repository (section 5)
  projects/<slug>/                      git repository, one per design
    project.json                        ProjectRecord
    brief.md                            the owner's words, verbatim
    spec/        spec.md  assumptions.json  questions.json  features.json
    concept/     block-diagram.mmd  bom.json  budgets.json
                 <feature>/ proposal.md  block-diagram.mmd  components.json
    gate/        package.json  decision.json
    kicad/       <slug>.kicad_pro  <slug>.kicad_sch  <sheet>.kicad_sch  <slug>.kicad_pcb  <slug>.kicad_dru
                 sym-lib-table  fp-lib-table
                 lib/  eisler.kicad_sym  eisler.pretty/  3d/  lock.json      snapshot of the library items used
    pcb/         plan.md  placement.md
    analysis/<id>/  definition.json  <entry script or netlist>  runs/<runId>/ result.json  log.txt  *.csv  *.svg
    checks/<stageKey>/<iteration>/<checkId>.json   (+ raw KiCad reports beside them)
    reviews/<stageKey>/  package.md  responses.json                 the generator's working copies
    reviews/<stageKey>/<iteration>/  package.md  blind.json  design-review.json  responses.json   frozen per round
    decisions/log.jsonl
    feedback/<id>.json
    metrics/stages.jsonl
    sources/                            reference material fetched for this project (not part data), with provenance
    release/<rev>/  gerbers/  drill/  assembly/  drawings/  3d/  bom/  netlist/  manifest.json  status-report.json
                    <slug>-<rev>.zip
    report/      report.json  index.html  assets/
    artifacts.json                      ArtifactManifest, regenerated
    .eisler/     run.sqlite  views/  renders/  kicad/   run state, derived views, agent renders, raw KiCad reports; git-ignored
```

Commits to a project repository are made by the harness only: after each gate round whose checks pass
(`stage(<key>) i<n>: checks pass`), when a stage passes, at the gate decision, and at release. After the `release`
stage's commit the harness stamps that commit hash into the newest `release/*/manifest.json` (`commit` was null),
commits the stamp and tags `release-<revision>`; the manifest's `inputs` hashes are what tie the outputs to the
design files. These are Eisler's runtime commits into the *workspace* repositories; they have nothing to do with
the rule that builder agents do not commit to the Eisler source repository. Tests use throw-away repositories under
`<package>/.tmp/`.

---

## 5. Parts and library

### 5.1 Repository layout

```
library/                                git repository; every change is one commit + one changelog.jsonl line
  parts/<CLASS>/<IPN>.json              PartRecord — the source of truth for the parts database
  symbols/<Name>.kicad_sym              one symbol per file (clean diffs; a directory of these is a valid library)
  footprints/eisler.pretty/<Name>.kicad_mod
  models/<Name>.step
  datasheets/<manufacturer>/<mpn>.pdf   downloaded and stored; + <mpn>.meta.json (the FetchEvidence id, url, sha256)
  evidence/<id>.json + <id>.<ext>       FetchEvidence: what was fetched from the web, when, with the stored body
  verification/<kind>/<name>/<nnnn>.json   VerificationRecord | AttestationRecord (append-only evidence)
  status/<kind>/<name>.json             LibraryItemStatus (current status + evidence ids + content hash)
  usage/usage.jsonl                     UsageEntry lines
  changelog.jsonl                       LibraryChange lines (the first line is written with the first commit)
  db/parts.sqlite                       generated from the files above; git-ignored; safe to delete
  .cache/                               renders and scratch; git-ignored
```

Text records are JSON (stable key order, two-space indent, trailing newline): no parser dependency, schema-checkable,
no ambiguous scalars.

**Every library change is committed and logged, whoever makes it.** `parts.recordChange(change, paths)` is the one
function that writes a `changelog.jsonl` line and commits. kicad-lib's authoring tools receive it as an injected
callback (they are built in the same wave as parts and cannot import it), verification calls it directly, and app
wires them together. No tool leaves a library file uncommitted.

### 5.2 Internal part numbers

- **Generic parts** get a *semantic* number computed from the specification, so the same request always yields the
  same IPN and no lookup or counter is needed:
  `RES-<package>-<value>-<tol>` e.g. `RES-0603-10K0-F`; `CAP-<package>-<value>-<tol>-<voltage>-<dielectric>` e.g.
  `CAP-0603-100N-K-50V-X7R`. Values use the IEC 60062 RKM code with three significant digits (`4K70`, `10R0`,
  `100N`, `4U70`); tolerance uses the IEC 60062 letter (`B` 0.1 %, `D` 0.5 %, `F` 1 %, `G` 2 %, `J` 5 %, `K` 10 %,
  `M` 20 %). Optional suffixes appear only when they deviate from the class default (`-0W25`, `-25PPM`). A generic
  record lists one or more interchangeable `sources` (manufacturer + MPN), each datasheet-backed.
- **Specific parts** get `<CLASS>-<5-digit sequence>`: `ICS-00012`, `CON-00003`. Classes are `PART_CLASSES` in
  contracts. The sequence is the next free number in the class directory. Mounting holes and other mechanical
  items are ordinary `MEC-…` parts with a mechanical drawing as their datasheet.
- The IPN is stamped on every placed symbol as field `IPN` (with `MPN`, `Manufacturer`, `Datasheet`), which is what
  the BOM, the usage history and the status report key on.

### 5.3 Reuse bias, usage history, and evidence for cost and availability

- `parts_search` always ranks existing records first: parametric fit, then release status, then usage count and
  recency (from `usage.jsonl`). The tool result lists the candidates it found.
- `parts_create` refuses to create a part when a fitting record exists unless given `creationNote` explaining why
  the existing part is unsuitable; the note is stored on the record and shown to critics. Generic IPNs collapse
  duplicates by construction.
- Usage is appended when a part is selected into a project BOM (`selected`), when a release is cut
  (`parts_record_release` → `released`, with the release revision), and when it is removed. Metrics report the
  reuse ratio per project.
- **Cost, availability and datasheets are evidence-backed, never recalled.** Agents get a fetch capability
  (`source_fetch`): the response body is stored under `library/evidence/` with URL, retrieval time, HTTP status and
  SHA-256 (`FetchEvidence`). An `Offer` (price, quantity break, stock) is accepted only with the id of such a
  record **and** a quote that occurs in the stored body; `parts.bom` fails any BOM line whose offer has no
  evidence, a missing or altered snapshot, a quote not found in it, or is older than 30 days. Datasheets are
  downloaded through the same path and stored in `library/datasheets/` with their hash.
- Supplier lookup sits behind a pluggable `SupplierProvider` interface (parts). No distributor API keys exist
  today, so the first provider is `web-fetch`: it retrieves a URL the agent supplies and records the evidence; the
  agent reads the price from the stored page. An API provider added later returns offers whose evidence is the
  stored API response — the check does not change.

### 5.4 Release status — per symbol, per footprint, per 3D model

Status belongs to the **item content**, identified by one content hash defined in one place:
`libraryItemHash` in kicad-core. For a symbol it is `canonicalHash` of the `(symbol "NAME" …)` node (the same node
whether it sits in its own library file or inside a project's composed `eisler.kicad_sym`); for a footprint, of the
`(footprint …)` root; both with every `uuid`/`tstamp` and the root's `version`, `generator` and
`generator_version` ignored. For a STEP model it is the SHA-256 of the file. kicad-lib, parts (lock file) and
verification all call that one function. kicad-lib writes items in KiCad's own saved form (child order, hidden
`Datasheet` and `Description` properties present), so the hash does not change when KiCad first saves the item or
bumps the format version. Any real content change returns the item to `draft` automatically; old evidence stays in
the repository against the old hash.

| Status | Evidence required | Who may set it |
|---|---|---|
| `draft` | none — set on creation or on any content change | the harness, automatically |
| `datasheet-verified` | a passing `VerificationRecord` for the current hash: every checklist item for the kind compared against a named datasheet page, by a verifier whose conversation differs from the author's; plus passing `library.lint` | the harness (`verification.promote`) on the verifier's record — never the authoring agent |
| `prototype-proven` | an `AttestationRecord`: a person states the item was built and worked on a named board revision | a person, through the web UI |
| `production` | an `AttestationRecord` granting production (a production build reference) | a person, through the web UI |

Checklists (ids in `knowledge`): symbol — pin count, each pin number ↔ name ↔ electrical type against the datasheet
pin table, unit split, power pins; footprint — pad count and numbering, pitch, pad size against the recommended land
pattern, body and courtyard, pin-1 marking, thermal pad and paste; model — body dimensions, height, origin and
rotation against the footprint. The verification package extracts the facts (pin table, pad table, bounding boxes)
deterministically so the verifier compares facts to the datasheet instead of reading S-expressions, and it checks
symbol-pin ↔ footprint-pad number agreement without a model.

**Items without a datasheet.** Power symbols (`GND`, `+5V`, `PWR_FLAG`) belong to no part and have no datasheet.
Their checklist is the subset of symbol items that need none (lint, pin type and name, reference prefix), so the
same independent verification promotes them to `datasheet-verified` without citing one. They enter a project
through `library_sync`'s `extraSymbols` and are reported under `StatusReport.otherItems`.

A part's status is the lowest of its items. A design reports status through `StatusReport` (per part: refs, each
item's status and evidence, whether the project snapshot is out of date; plus `otherItems`): written into the
release (`release/<rev>/status-report.json`), shown in the UI, included in the report. Policy for which minimum
status a stage requires is one config value (`minimumStatus`, default `datasheet-verified`), enforced by
`verification.status`.

### 5.5 Library style and "made from scratch"

The library style is **Eisler's documented house style** (REQUIREMENTS §3, as changed by the owner on 2026-11-27):
built on generic conventions (IEC 60617 symbol shapes, IPC-7351 land-pattern practice and zero orientation),
authoritative, written down in `packages/knowledge/content/style/` and enforced by `library.lint`. It fixes line
widths per layer (silkscreen 0.15 mm, fab 0.10 mm, courtyard 0.05 mm, symbol graphics 0.254 mm), text sizes, pin-1
marking on silkscreen and fab layers, zero orientation, origins (symbol body centre; SMD footprint body centre;
through-hole pad 1), assembly-layer content (outline, `${REFERENCE}`, value, polarity), courtyard, silkscreen
clearances and naming (descriptive KiCad-style footprint names; reference prefixes R, C, U, J, Q …). The rules and
the decisions behind them are listed in `docs/notes/knowledge.md` "Library house style". 43 rules are
machine-checked by lint; the rest are judged by the verifier and the critics, and say so.

There is no tool that imports a symbol, footprint or model from the KiCad libraries or a vendor. Authoring tools
build items from parameters taken from the datasheet (pin tables; package dimensions → land pattern; body dimensions
→ a STEP solid). The stock libraries are a test corpus for the file tooling only.

### 5.6 How KiCad consumes the library

`parts.syncProjectLibrary` copies exactly the items a design uses — the items of its parts plus any extra items
named (power symbols) — into `kicad/lib/` (`eisler.kicad_sym` composed from the per-symbol files with
kicad-core's `composeSymbolLibrary`, `eisler.pretty/`, `3d/`), writes project `sym-lib-table` / `fp-lib-table`
entries with nickname `eisler` and `${KIPRJMOD}/lib/…` URIs (verified to resolve under `kicad-cli`), and writes
`lock.json` with the library commit and each item's `libraryItemHash`. The project is therefore self-contained — it
opens in KiCad 10 on any machine and a release is reproducible — and `parts.library-sync` fails when the snapshot
and the lock disagree. Footprint models are referenced as `${KIPRJMOD}/lib/3d/<Name>.step`.

## 6. Simulation and thermal management

One mechanism for calculations, SPICE and thermal estimates (`sim` package, types in contracts `analysis`):

- **Define**: `analysis/<id>/definition.json` (`AnalysisDefinition`): purpose, runtime, entry file, named inputs each
  with a unit and a source (datasheet page, spec item), `dependsOn` design files, and the requirement ids it
  supports.
- **Run**: `node` or `python` scripts receive `inputs.json` and write `result.json` (outputs, assertions, series);
  `ngspice` runs a netlist in batch mode and Eisler parses measurements and the raw file; `builtin-thermal` evaluates
  a lumped model (per-part dissipation × θ from the datasheet, copper-area correction, ambient) — an estimate with
  stated limits, not a field solver.
- **Store**: every run is a directory `runs/<runId>/` with `result.json` (`AnalysisRun`: exact command, tool
  version, `DesignRevision` = project commit + hash of the definition, entry file and `dependsOn` files), the log,
  CSV series and SVG charts rendered by Eisler.
- **Compare**: `compareRuns` diffs outputs and assertions between two runs; a run is **stale** when its
  `inputsHash` differs from the current inputs.
- **Gate**: the `sim.analyses` check fails a stage when an analysis attached to it has no run, a failed assertion,
  an error, or a stale latest run. Re-running is deterministic, so a critic can re-run any analysis with a read-only
  tool and compare.
- **Present**: the web UI has an analysis viewer (inputs with sources, outputs, assertions, charts, run history and
  diff); the report embeds the same data and links each number to script, inputs and datasheet page.

---

## 7. Features, owners and waves

Seventeen features plus the contracts package. One feature = one directory = one builder + one critic. Features in a
wave share no files and depend only on earlier waves and on `@eisler/contracts`.

| Wave | Feature | Owns | Depends on | Spec |
|---|---|---|---|---|
| 0 | contracts *(done)* | `packages/contracts` | — | `packages/contracts/README.md` |
| 1 | kicad-core | `packages/kicad-core` | contracts | `specs/kicad-core.md` |
| 1 | kicad-runner | `packages/kicad-runner` | contracts | `specs/kicad-runner.md` |
| 1 | store | `packages/store` | contracts | `specs/store.md` |
| 1 | knowledge | `packages/knowledge` | contracts | `specs/knowledge.md` |
| 2 | harness | `packages/harness` | contracts, store, knowledge | `specs/harness.md` |
| 2 | kicad-lib | `packages/kicad-lib` | kicad-core, kicad-runner, knowledge, store | `specs/kicad-lib.md` |
| 2 | parts | `packages/parts` | kicad-core, kicad-runner, store, knowledge | `specs/parts.md` |
| 2 | sim | `packages/sim` | store | `specs/sim.md` |
| 2 | server | `packages/server` | kicad-runner, store | `specs/server.md` |
| 2 | viewers | `packages/viewers` | contracts | `specs/viewers.md` |
| 2 | report | `packages/report` | store | `specs/report.md` |
| 3 | kicad-sch | `packages/kicad-sch` | kicad-core, kicad-lib, kicad-runner, store | `specs/kicad-sch.md` |
| 3 | kicad-pcb | `packages/kicad-pcb` | kicad-core, kicad-lib, kicad-runner, knowledge, store | `specs/kicad-pcb.md` |
| 3 | verification | `packages/verification` | kicad-lib, parts, store, knowledge, kicad-runner | `specs/verification.md` |
| 3 | web | `packages/web` | viewers, contracts (API types) | `specs/web.md` |
| 4 | app | `packages/app` | everything | `specs/app.md` |
| 4 | deploy | `deploy/` | the app's entry command only; targets the Linux desktop (x86_64) and the Raspberry Pi with one install path | `specs/deploy.md` |

Why this split differs from the brief's list:

- **kicad-core is "sexpr core" plus the three tiny project-level formats** (`.kicad_pro` JSON, library tables, uuid
  and number formatting). Three packages need them; a package per 80-line module would be noise.
- **store is added.** Git and atomic file writes are needed by six packages and are the "storage boundary" the
  requirements ask to keep clean.
- **Release outputs live in kicad-runner**, not a package of their own: a release is a fixed set of KiCad exports
  plus a manifest and a completeness check, and needs nothing but the runner.
- **The wave order has not changed.** Waves 1 and 2 are built; wave 3 is kicad-sch, kicad-pcb, verification, web;
  wave 4 is app and deploy.
- **Verification is separate from parts** (wave 3) because it needs `kicad-lib` to extract pin and pad facts; parts
  only needs file layouts. Status files are owned by verification; parts reads them.
- **Tool adapters are not a package.** Each domain package exports `EislerTool[]` and `CheckDefinition[]`
  (contracts shapes, no pi durable). The generic adapter to `defineTool` is 60 lines inside `harness`; choosing which
  tools each role gets is composition, so it lives in `app` together with the faux end-to-end demo that proves the
  composition.
- **viewers is split from web** so the artifact viewers (the bulk of the frontend risk) can be built and tested
  against fixture files a wave before the application shell exists.

Check and tool ownership (so no id is defined twice). The tool column is the complete list of names; app's
tool-policy test uses it.

| Package | Checks | Tools |
|---|---|---|
| harness | `harness.artifacts`, `harness.spec-shape`, `harness.budgets`, `harness.gate-package`, `harness.review-package`, `harness.feedback-resolved` | `read_file`, `list_files`, `view_image`, `write_file`, `log_decision`, `resolve_feedback`, `stage_status`, `run_checks`, `submit_review` |
| kicad-runner | `kicad.sch-loads`, `kicad.pcb-loads`, `kicad.erc`, `kicad.drc`, `kicad.drc-placement`, `kicad.parity` (unused by stages), `release.complete` | `kicad_erc`, `kicad_drc`, `render_schematic`, `render_board`, `render_board_3d`, `release_build` |
| knowledge | — | `kb_search`, `kb_read`, `kb_fab_rules`, `kb_checklist`, `kb_style_rules`, `kb_schematic_references`, `kb_schematic_reference` |
| kicad-lib | `library.lint` | `sym_create`, `sym_inspect`, `fp_create`, `fp_inspect`, `model_create`, `model_inspect`, `lib_list` |
| parts | `parts.selection`, `parts.bom`, `parts.bom-match`, `parts.library-sync`, `parts.usage-recorded` | `parts_search`, `parts_get`, `parts_create`, `parts_add_source`, `parts_add_offer`, `parts_record_release`, `source_fetch`, `source_text`, `datasheet_add`, `datasheet_read`, `datasheet_page`, `bom_build`, `library_sync`, `library_changelog` |
| sim | `sim.analyses` | `analysis_define`, `analysis_run`, `analysis_list`, `analysis_get`, `analysis_compare`, `analysis_rerun`, `thermal_estimate` |
| report | `report.valid` | `report_skeleton`, `report_get`, `report_upsert_slide`, `report_remove_slide`, `report_render` |
| kicad-sch | `sch.layout` | `sch_*` (list in `specs/kicad-sch.md`; `sch_move_field` and `sch_layout_check` added 2026-11-29, see `notes/kicad-sch.md`) |
| kicad-pcb | `pcb.outline`, `pcb.stackup`, `pcb.fab-rules` | `pcb_*` (list in `specs/kicad-pcb.md`) |
| verification | `verification.status` | `library_verify` (delegate), `library_status`, `library_outstanding`, `verification_dossier`, `verification_submit`, `status_report`, `status_report_write` |

Package conventions (all packages): `package.json` name `@eisler/<dir>`, `"type": "module"`, `main`/`types` in
`dist/`, `tsconfig.json` extending `../../tsconfig.base.json` with `rootDir: src`, `outDir: dist`, and `references`
to the packages it imports; tests in `test/*.test.ts` (vitest), scratch in `<package>/.tmp/`. Workspace
dependencies are declared as `"@eisler/x": "*"`. From wave 2 on, builders do **not** install third-party packages:
the integrator installs the pinned set in §12 once, and a builder who needs something else writes it to
`docs/notes/<feature>.md` and works without it meanwhile. Wave-1 packages already export more than their original
specs listed; dependants code against `docs/notes/<package>.md`.

---

## 8. Requirement coverage

| Requirement (owner) | Where |
|---|---|
| Manufacturing-ready KiCad-compatible outputs | kicad-sch, kicad-pcb (files), kicad-runner (`release`), stage 9 |
| One human gate, autonomous after | §3.4; escalation only on non-convergence §3.3 |
| Customer-meeting intake, assumptions recorded, few questions | stage 1, `harness.spec-shape`, §3.4 |
| Frontier models, no autorouter, per-phase metrics | §3.7 config; kicad-pcb tool design; §3.5 |
| Flow steps 1–7 | §3.2 |
| Cost and availability before schematic | §5.3 (fetched, stored evidence; `parts.bom`), `Budgets` + `harness.budgets` |
| Generator/critic, one feature at a time, limited context | §3.1, §3.3 |
| Blind + design-review critics | §3.3 |
| Deterministic checks before critics | §3.3 rule 1 |
| Decisions logged | §3.5 |
| Calculations as scripts, ngspice, charts, reviewable | §6 |
| Thermal and simulation management tied to revision | §6 |
| JLCPCB design rules and cost (owner 2026-11-30; AdvancedPCB before) | knowledge (fab profile `jlcpcb-standard`, `design.fab-cost`), kicad-pcb (`pcb.fab-rules`) |
| Custom KiCad file tools, KiCad as oracle, KiCad 10 | kicad-core, kicad-lib, kicad-sch, kicad-pcb, kicad-runner |
| Parts database, usage history, reuse bias | §5.1, §5.3 |
| Internal part numbers incl. generic R/C | §5.2 |
| Documented internal house style (IEC 60617, IPC-7351 practice), consistent and enforced | §5.5; knowledge (rules), kicad-lib (`library.lint`), verification (judged rules) |
| Parts from scratch | §5.5 |
| Design-rules reference, library-management tasks | knowledge; parts + verification tools |
| Libraries revision-controlled with change log | §5.1 (`parts.recordChange` for every library write), store |
| Symbols/footprints/models checked, with the information to do it | §5.4, verification |
| Release status per item, visible to designs | §5.4 `StatusReport` |
| Built on pi durable, not over-constrained | §3 |
| Raspberry Pi | deploy; no native npm modules; static frontend; §9 R4 |
| Linux desktop, reachable over Tailscale, never bound to all interfaces by default | deploy (one install path: user systemd service); server binds `127.0.0.1` plus the Tailscale address only; auth token required for any non-loopback bind (§7 deploy, `specs/deploy.md`) |
| Web UI: start, watch, gate, view every artifact, feedback | server, viewers, web; §3.6 |
| Local filesystem now, clean storage boundary | store, `VersionStore` |
| Idempotent editing tools | contracts `EislerTool.effect`; every tool spec |
| First project not hard-coded | the demo in `app` is a different, tiny design |
| Lean tests | each spec's acceptance list is the test list |

Nothing in REQUIREMENTS is left without an owner.

---

## 9. Risks, in the order to retire them

| # | Risk | Retired by | When |
|---|---|---|---|
| R1 | pi durable is experimental; the review loop might not be expressible; parallel tool calls corrupt files | Probe already run (§2.1). `harness` acceptance repeats it with real tasks, a crash/reopen, and two write calls in one round. | wave 2, first |
| R2 | Our writers produce files KiCad 10 loads but silently changes or mis-reads | Canonical-form round trip against `upgrade --force` in kicad-core/-lib/-sch/-pcb acceptance lists | waves 1–3 |
| R3 | Models cannot place and route with segment-level tools; iteration cost explodes | Not a build risk — it is the capability assessment. Mitigation is tool quality: every PCB edit returns local DRC and connectivity feedback and a render. Budget guard and escalation bound the cost. | first real run |
| R4 | KiCad 10 on Raspberry Pi OS arm64 (Flatpak build availability, speed, memory) | `deploy` acceptance: `bin/kicad-cli version` ≥ 10 and one ERC + one DRC + one STEP export on the Pi. Fallback: run KiCad on another host through `EISLER_KICAD_CLI` (the wrappers already honour it). | wave 4; check earlier if a Pi is at hand |
| R5 | STEP models "from scratch" need a B-rep writer | kicad-lib writes planar-faced solids only (extruded polygons); acceptance: KiCad's STEP export includes the model. Fallback: envelope box per part. | wave 2 |
| R7 | Browser viewing of gerbers and 3D on a Pi without CDNs | viewers bundles all JS; gerber library choice is verified in viewers' acceptance; fallback is KiCad-rendered SVG of the same layers | wave 2 |
| R8 | Supplier price/availability without API keys: distributor pages may refuse automated fetches, and the agent must already know or construct the URL (no search tool) | Offers are only accepted with stored evidence, so a blocked fetch shows up as a failing `parts.bom`, not as an invented price. The `SupplierProvider` interface takes an API provider without other changes (decision D3) | wave 2; first real run |
| R10 | KiCad silently ignores a malformed `.kicad_dru` or `.kicad_pro` (wave-1 finding) | kicad-pcb verifies effect, not exit code: `pcb.fab-rules` runs a canary (a rule name must appear when a known-bad probe is checked) | wave 3 |
| R9 | Crash mid-tool corrupts a design file | all writes are atomic (temp file + rename) through `store`; all write tools idempotent and `replay: "safe"` | waves 1–3 |

---

## 10. Options rejected

- **One global Harness for all projects** — one SQLite per project keeps a project a self-contained directory.
- **Orchestrating reviews from `StageTask` by submitting follow-ups** — `onYield` keeps the submission open until
  the answer truly stands and is the pattern pi durable documents (example 45).
- **Critics as forks of the generator conversation** — a fork inherits the transcript; the blind critic must not.
- **Running both critics in parallel** — sequential makes "blind reports first" literally true and keeps faux runs
  deterministic.
- **KiCad Python (`pcbnew`) as the editing engine** — the requirement is own file tooling with KiCad as oracle;
  Python stays for the few things only KiCad's engine can do.
- **KiCanvas for viewing** — KiCad 10 format support unverified; KiCad's own SVG output is always correct.
- **KiCad database library (`.kicad_dbl` + ODBC)** — needs per-machine ODBC setup and is not read by `kicad-cli`
  workflows; the project-local snapshot is simpler and reproducible. Can be added later for GUI browsing.
- **YAML part records** — extra dependency and ambiguous scalars; JSON suffices.
- **A field-solver thermal tool** — too heavy for a Pi; a lumped estimate with stated limits meets the requirement.
- **An autorouter tool** — excluded by the owner.
- **A separate "tool adapters" package** — see §7.
- **Board views fitted to the board** — shifts the SVG origin, so anchors and DRC markers would be offset (review
  M6); views stay in file coordinates and the viewer zooms to the board.
- **A server route for the report** (`/projects/:p/report/*`) — collides with the web route; the files route
  already serves it.
- **Two hash implementations** (kicad-lib and parts) — one function in kicad-core instead (review M5).
- **Offers typed in by the agent** — replaced by fetched, stored evidence (review M2).
- **Octopart style guide** — unreadable behind a CAPTCHA; replaced by the owner with the house style.
- **`tailscale serve` as the way onto the tailnet** — it keeps the server on localhost and adds HTTPS, but needs
  HTTPS certificates enabled for the tailnet in the admin console and hides the service behind a second moving
  part. Binding to `127.0.0.1` and the node's Tailscale address needs nothing outside the host and is checked
  with one `curl`. `tailscale serve` stays documented as an optional HTTPS front (`specs/deploy.md`).
- **Committing the built frontend** — it goes stale silently; both hosts build it at install and update time
  (decision D4, closed).

---

## 11. Not verified

| Item | State | Consequence |
|---|---|---|
| IPC-7351 and IEC 60617 texts | Paywalled; not read. The house style is Eisler's own (`provenance: "internal"`), built on common practice, and cites no clause. | The style is authoritative because the owner made it so, not because a standard says so; a rule can be changed by one JSON edit. |
| JLCPCB board price, aspect ratio, some stackups | The board price for a size and quantity comes only from the online quote (JavaScript); no aspect ratio is published; 4-layer stackups other than 1.6 mm and 6-layer other than 1.6 mm render only in the browser; LCSC part prices are not in visible page text. Every rule value is verified against the saved pages (two via values are derived). | Budgets state the board cost as a floor or allowance and make it a gate item; `pcb.stackup` matches layer count and thickness. |
| KiCad 10 on arm64 | Not tested (no Pi at hand). | R4. |
| `sym-lib-table` entry pointing at a *directory* of symbol files | Not tested. | The project snapshot uses one composed `.kicad_sym` file, which is the verified form. |
| Distributor pages reachable by plain fetch | Not tested. | R8. |
| Gerber rendering in the browser (`pcb-stackup`) | Not tested. | viewers verifies first; fallback is board-layer SVGs. |
| DRC exclusions in a report | ERC exclusions verified by the kicad-runner reviewer; DRC ones never observed. | kicad-pcb/harness exclusion flow tests it. |
| pi durable: default of automatic compaction; `afterTools` terminate; read-only opens | Read, not exercised. | `harness` sets compaction explicitly and tests the rest it uses. |

## 12. Integrator actions and open decisions

### 12.1 Before wave 3 starts

1. Apply `docs/notes/wave2-followups.md` (knowledge, kicad-runner, store, parts, server, harness, viewers, sim,
   report, kicad-lib). The ones wave 3–4 work depends on: kicad-runner `Netlist` flags and `boardSvg` drill
   option; server `host` list, `stageOf` and the new descriptor fields; harness `accepted` / `stopped` /
   `GatePackage.feedback` / `CheckContext.iteration`; knowledge brief and rule corrections.
2. **No new third-party dependency is needed for waves 3 and 4.** web uses what was installed for viewers
   (`react@19.3.1`, `react-dom@19.3.1`, `vite@7.3.8`, `@vitejs/plugin-react@5.2.0`, `@types/react@19.3.3`,
   `@types/react-dom@19.3.0`, `happy-dom@21.0.4`, `@testing-library/react@16.3.3`, `@testing-library/dom@10.4.2`);
   kicad-sch, kicad-pcb, verification, app and deploy use Node built-ins and the workspace packages only. Check that
   `packages/web/package.json` lists the react and dev packages above (they are in `node_modules` already).
3. vitest environments: kicad-sch, kicad-pcb, verification, app → node; web → happy-dom per file
   (`// @vitest-environment happy-dom`, `test/**/*.test.tsx`); deploy → none. Note from viewers: Node 26's global
   `localStorage` shadows happy-dom's — see `docs/notes/viewers.md` "Tooling" for the workaround web must copy.
4. Root `package.json`: `"build:web": "npm run build -w @eisler/viewers && npm run build -w @eisler/web"` (web
   cannot bundle before viewers is built). Add `packages/web/dist-static/` to `.gitignore` (decision D4: the
   frontend is built at install time, not committed).
5. Add wave 3–4 packages to the root `tsconfig.json` references as they land (`kicad-sch`, `kicad-pcb`,
   `verification`, `web` — declarations only, like viewers —, `app`).
6. Contracts changed additively in revision 3 (`StageStatus` `accepted`; `StageMetrics.outcome` may be `stopped`;
   `Feedback.deliveredTo`; `CheckContext.iteration`; `EislerTool.dataSchema`; `GatePackage.feedback`;
   `AnalysisSummary.loadError`; `SvgFrame`, `previewUrl`, `filesUrl` on view descriptors; `FetchEvidence.seen`).
   The root builds clean against them with no feature code changed.

### 12.2 Decisions still needed

- **D1 — intake questions.** Plan: non-blocking, each with a default assumption, surfaced again at the gate
  (keeps exactly one human gate). Alternative: a short blocking Q&A before concept (a second, lighter gate).
- **D3 — supplier data.** Prices and stock are only as good as pages the agent can fetch with a URL it knows or
  can construct: no search tool, no distributor API key. Before the first real run, provide one API key (Nexar,
  DigiKey or Mouser — a `SupplierProvider` is a small addition to parts) or accept that part selection may stall on
  `parts.bom` when distributor pages refuse automated requests.
- **D5 — minimum library status for release.** Plan default `datasheet-verified`; confirm.
- **D6 — model/provider per role** for the first real run (the USB-PD example in `specs/app.md`), and the
  per-stage cost cap.
- **D7 — reference designators.** Common IEEE-315-style letters (R, C, U, J, Q), not IEC 81346 classes; accepted
  by the integrator, listed for the owner to overrule.
- **D8 — fab facility.** Closed 2026-11-30: the owner chose JLCPCB (`jlcpcb-standard`, 0.10 mm track and space,
  0.3 mm via drill on a 0.4 mm pad at the normal price). Was: the most conservative AdvancedPCB Standard value
  across facilities (0.14 mm track / 0.15 mm space / 0.41 mm via pad on 0.15 mm drill), kept as the alternative
  profile `advancedpcb-standard`.
- **D9 — evidence of a critic's re-run.** `analysis_rerun` compares and discards; say if re-runs must be kept in
  the project history (needs a tracked location and makes the tool a write tool).

Closed: D2 (style-guide source — house style). **D4 (frontend build) — built at install and update time on both
hosts**; Vite and its native helpers ship arm64 Linux binaries, `npm ci` installs them anyway, and one path for
both hosts beats a committed build that can go stale. Not yet proven on a Pi: if the build fails there (memory),
`eislerctl update --prebuilt <dir>` takes a `dist-static/` built on the desktop (`specs/deploy.md`).
