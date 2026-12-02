# app — notes

Package `@eisler/app` (`packages/app/`, bin `eisler` = `dist/main.js`). The composition root: it owns the config
file, builds the model collection (real providers or faux), constructs every package and wires them, decides which
tools each role gets per stage, starts the server — and it holds the end-to-end demo. Depends on every other
`@eisler/*` package and on `@earendil-works/pi-ai@1.7.0` (already installed for the harness; added to this
package's `package.json` with the locked install command, which changed only this package's entry in the lock).

Build `npx tsc -b packages/app` · test `npx vitest run packages/app` (7 tests, ~2 minutes; the demo test needs
KiCad 10 and the built `dist/`, and is skipped without KiCad).

**The first real project has not been run.** No model API key exists on this host. What is proven is the whole
system with scripted (faux) agents on a different, trivial design. See "Verified" for exactly what ran.

## What exists

| File | Holds |
|---|---|
| `src/config.ts` | `EislerConfig`, `parseConfig` (every error names the file and the key), `loadConfig` (a missing file: `whenMissing` = `"create"` writes `{ "models": "faux" }`, `"defaults"` returns it unwritten, `"fail"` throws), defaults |
| `src/models.ts` | `createModelSetup`: faux = one `fauxProvider` per role, driven by an installable brain; configured = the pi-ai providers the config names, with `problems()` for doctor |
| `src/policy.ts` | `STAGE_WRITE_TOOLS`, `toolPolicy`, `stageOffersWriteTool` |
| `src/bind.ts` | `planBind`: `server.bind` → addresses, the token rule, `tailscale ip -4` |
| `src/lock.ts` | `lockWorkspace`, `WorkspaceLockedError`: one process per workspace |
| `src/compose.ts` | `compose`, `assertComposition`, `workspaceProblem`, `STATIC_DIR` |
| `src/doctor.ts` | `doctor`, `formatDoctor` |
| `src/main.ts` | the CLI (`serve`, `demo`, `doctor`, `url`, `project create`) |
| `src/demo/design.ts` | the demo design as data: library item specs, board geometry, names |
| `src/demo/fixtures.ts`, `pdf.ts` | the DEMO datasheets and distributor pages and the local HTTP server that serves them |
| `src/demo/seed.ts` | seeds the verified `RES-0603-330R-F` into a fresh library (the reuse path) |
| `src/demo/script.ts` | the script engine: `generatorBrain`, `scriptedBrain` — stateless, transcript-driven |
| `src/demo/scripts.ts` | the generator's turns for every stage, as data |
| `src/demo/reviewers.ts` | the scripted blind critic, design-review critic, report critic and library verifier |
| `src/demo/run.ts` | `runDemo`: operates the server over HTTP like a browser, then checks the outcome |
| `examples/usb-pd-source/` | the first project's brief and the README on configuring a real run |
| `test/app.test.ts` | config (and that only the default path is ever created), bind rules, the workspace lock and cleanup after a failed start, tool policy against the real composition, faux-without-scripts escalation, `project create` |
| `test/demo.test.ts` | the demo as a child process, killed with SIGKILL during routing, restarted, finishing clean |
| `docs/screenshots/` | the web UI on the demo run (acceptance 5) |

## Commands

```sh
node packages/app/dist/main.js doctor [--config <file>] [--json]     # exit 0 = the server can start; one line per check; JSON has `runsCanStart`
node packages/app/dist/main.js serve  [--config <file>]              # doctor first, then the server (also without usable models); SIGINT/SIGTERM stop it cleanly
node packages/app/dist/main.js url    [--config <file>]              # the URLs, with ?token= when EISLER_TOKEN is set (the only command that prints the token)
node packages/app/dist/main.js project create --name <n> --brief-file <f> [--no-start] [--config <file>]
node packages/app/dist/main.js demo [--workspace <dir>] [--auto-gate] [--keep-serving] [--port <n>] [--retry-escalation]
npm run demo                                                          # = demo --auto-gate, workspace packages/app/.tmp/demo
```

The config is `<workspace>/eisler.config.json`; the workspace is `$EISLER_WORKSPACE`, else `~/eisler-data`
(`--config` names another file; its directory is then the workspace unless the file says otherwise). Secrets come
from the environment only: `EISLER_TOKEN` and the providers' API keys.

**Who writes the config file**: only `serve` without `--config`, when `<workspace>/eisler.config.json` is missing
(it prints `Wrote a default config …`). `doctor`, `url` and `project create` on a missing default file work from
the same defaults in memory and write nothing. A `--config` path that does not exist is an error for every
command (`eisler: <file>: the config file does not exist`, exit 1) — a typo must not start a fresh faux workspace.

**One process per workspace.** `compose` locks the workspace before it opens anything; a second `serve` / `demo`
/ `compose` on the same workspace (any port, any config file) exits 1 with `The workspace … is already in use by
another Eisler process (pid N)` and has touched nothing. See "Workspace lock" below.

**`serve` does not print the token.** It logs `Eisler is listening on http://…` (bare) and, when a token is set,
a line pointing at `eisler url`. Under systemd the journal therefore holds no secret.

**`/api/health` needs the token when `EISLER_TOKEN` is set** (401 without it — the server protects every `/api`
route). A deploy health check must send `Authorization: Bearer $EISLER_TOKEN` (or `?token=`), or check the
process / the port instead.

`doctor` on this host (2026-11-28): node v26.13.1, KiCad 10.0.5, ngspice-36, poppler 22.02.0, ImageMagick (no
`rsvg-convert`), git, workspace, fab profile `advancedpcb-standard`, models faux, bind 127.0.0.1, frontend built →
`Ready.`, exit 0.

**Models that are not usable do not stop `serve`** (changed by the deploy builder, 2026-11-28 — the service
must not restart-loop on a missing API key). "Not usable" = `"models": "faux"` with no scripted agent installed
(every `serve`), or real providers with an unknown provider / model id or no API key. In that state:
`doctor` shows the reasons as `warn` lines (optional checks; exit 0; last line "Ready to serve. Design runs
cannot start until the models are configured."; `runsCanStart: false` in `--json`); `serve` starts and logs
"Models are not configured, so design runs are refused: …"; `/api/health` carries `modelProblems: string[]`
beside the contract's fields; `POST /api/projects` with `start` (the default) and `POST /api/projects/:p/run`
answer **409** with the reasons, and no project is created by a refused create-and-start (`start: false` still
stores a brief); the web UI shows "Models not configured" and disables "Create and start". Nothing falls back
to scripted agents: those exist only when `compose` is given `fauxBrains`, which only `eisler demo` does.
What is *not* gated: a run that was already in progress when the models became unusable is still resumed by the
harness and escalates `agent-failure` on its first model request, as before.

## Public API, one example each

```ts
import { compose, loadConfig, parseConfig, toolPolicy, doctor, formatDoctor, runDemo, demoBrains, planBind, createModelSetup, lockWorkspace, main } from "@eisler/app";

const config = await loadConfig("/home/me/eisler-data/eisler.config.json");   // validated; `workspace` always set; a missing file is created
await loadConfig(file, { whenMissing: "fail" });                               // or "defaults" (faux, nothing written); "create" is the default
const lock = await lockWorkspace("/home/me/eisler-data"); await lock.release(); // compose does this itself; throws WorkspaceLockedError
parseConfig({ models: "faux", server: { bind: ["127.0.0.1", "tailscale"] } }); // throws "<file>: <what is wrong>"
const app = await compose(config, { port: 0, log: console.log });              // options: serve (default true), fauxBrains, models + roles
app.harness; app.servers; app.urls;                                            // the spec's Composition
app.workspace; app.library; app.kicad; app.parts; app.verification; app.libraryService; app.analyses; app.modelSetup; app.toolPackages; app.checks;
app.modelProblems;                                                             // why no run can start; [] when the models are usable
await app.close();                                                             // servers, harness (waits for task code), parts database, workspace lock

toolPolicy("generator", "pcb-setup", tool);                                    // false for pcb_route, true for pcb_place
const report = await doctor(config); console.log(formatDoctor(report));        // { ready, checks: [{ name, ok, detail, optional? }] }
await planBind(["127.0.0.1", "tailscale"], process.env.EISLER_TOKEN);          // { addresses, waitingForTailscale, warnings }; throws BindError
const setup = await createModelSetup("faux"); setup.setBrain("generator", brain); await setup.problems();
const result = await runDemo({ workspace: "/home/me/eisler-demo", autoGate: true });   // { project, url, runState, durationMs, problems, close }
await main(["doctor", "--json"]);                                              // the CLI as a function; returns the exit code
```

`Composition` has more members than the spec's interface (the services), because the demo's seed and outcome
checks need them and a second composition root would be worse.

## How the composition is wired (decisions)

- **One KiCad runner** for tools, checks and the server (one queue). `kicad.*` config keys go to it.
- **`parts.recordChange` must be passed as a closure**, not as a bare method: `Parts` is a class with private
  fields, and `recordChange: parts.recordChange` fails inside kicad-lib with "Cannot read private member #writes"
  (found in the first demo run). Verification's methods are arrow properties and can be passed bare.
- **`resolvePart`** (kicad-sch) maps a part record to bare library names, the preferred source's MPN and
  manufacturer, and the datasheet's library document path.
- **Start-up assertion** (`assertComposition`): tool and delegate names unique across packages and the harness's
  own; no check id twice; every check id of `DEFAULT_STAGES` registered. It throws naming the offender.
- **`stageOf`** is the harness's own `owningStage` (now exported), so the artifact tree, `Feedback.routedTo` and
  the web's "re-run from <stage>" agree by construction.
- **`modelGlb`**: `kicadLib.renderModelGlb` into `library/.cache/glb/<name>-<16 hex of the STEP hash>/`, reused
  while that directory has the GLB.
- **`itemFrame`** is wired to `kicadLib.itemFrame`, which returns `undefined` for every item today (see
  `docs/notes/integrator-open.md`).
- **`health`**: KiCad from the runner, ngspice from `sim.toolVersions()`, models `faux` | `configured`.
- **Workspace lock** (`src/lock.ts`): a Linux abstract-namespace Unix socket named
  `\0eisler-workspace-<sha256 of the workspace's real path>`, listened on for the life of the composition. Chosen
  over a pid file because the kernel frees it the moment the holder dies (SIGKILL included — the demo test
  restarts on a killed workspace), so there is no stale lock to judge and no race between two starters; nothing
  is written into the workspace. The holder answers a connection with its pid, which is how the refusal names
  it. It is taken after `planBind` and before `initWorkspace` / `createHarness` (the harness resumes runs the
  moment it exists). Limits: per host and per network namespace (a workspace on a shared filesystem opened from
  two machines, or from two containers with separate network namespaces, is not caught); on a platform other
  than Linux it locks nothing and logs a WARNING.
- **A failed start closes what it opened.** Every resource pushes its closer onto one list as soon as it exists
  (lock, parts database, harness, servers); `close()` and the catch around the build both run that list in
  reverse. The harness still has to exist before the port is bound (the server takes it as its controller), so
  when the port is taken by something else, a harness has existed for a moment and may have begun resuming a
  run; it is closed the same way SIGTERM closes it and the run continues on the next start. That window can no
  longer overlap with another Eisler process on the workspace, which was the harm.
- **Bind**: `planBind` runs before anything is created, so a refused start leaves nothing behind. All resolved
  addresses go to one `startServer` (one port, shared event buffers). When `"tailscale"` has no address yet the
  other addresses are served and a 15 s timer retries **until a listen on the Tailscale address has succeeded**
  (`tailscale ip -4` can answer before the address is bindable; a failed listen is logged once per distinct
  message and tried again); when the address appears a second `startServer` binds it
  on the same port (same controller and services; its own event ring — a browser on that address replays from
  its own buffer). `0.0.0.0` / `::` are accepted only when written in `bind`, with a WARNING line.
- **`doctor` probes programs by running their version command**: missing (ENOENT) and "installed but does not
  run" (not executable, killed, timed out, or a failure with no output) are FAIL lines; a non-zero exit that
  still printed something passes, because some version flags exit that way. The line shown is the first output
  line that holds a digit (ngspice's first line is a row of asterisks).
- **`serve` runs `doctor` first** and refuses to start on any failed non-optional line (KiCad, ngspice, poppler,
  an SVG rasteriser, git, workspace outside the KiCad sandbox, fab profile, bind without token). The frontend
  not being built is a warning: the API is served alone. Unusable models are a warning too (see "Commands").
- **Faux without a scripted agent means "no model"**: `ModelSetup.problems()` returns `NO_MODEL_MESSAGE` then,
  `compose` turns any problem into `modelProblems` and the server's `runBlocked`, and a run cannot be started
  (tested through the HTTP API). Should a model request be made anyway (a resumed run), it answers with that
  message as an error and the stage escalates `agent-failure`.
- **Scripted agents are installed before the harness exists** (`ComposeOptions.fauxBrains`): `createHarness`
  resumes interrupted runs at once, so a brain installed after `compose` returned could miss the first request
  of a resumed run. This is the spec's "faux scripts installed by a test hook".
- **The faux model's context window is 50 M tokens.** A scripted agent finds its place by reading the whole
  transcript; pi durable's automatic compaction (which would start near 80 k tokens on the default 128 k faux
  model, and tool results carry renders) would replace the transcript with a summary the script cannot read.

### Tool policy

Read tools go to every role in every stage (subject to a tool's own `roles`). A write tool goes to the generator
only in the stages `STAGE_WRITE_TOOLS` lists it for — the table of the spec, as data:

| Stage | Domain write tools |
|---|---|
| intake, gate | none |
| concept, concept-integration | `analysis_define`, `analysis_run`, `thermal_estimate`, `parts_create`, `parts_add_source`, `source_fetch`, `parts_add_offer`, `datasheet_add`, `bom_build`, `sym_create`, `fp_create`, `model_create` |
| schematic | the above + `sch_*` + `library_sync` |
| pcb-setup | the schematic set + `pcb_*` except `pcb_route`, `pcb_via`, `pcb_zone`, `pcb_fill_zones` |
| placement, routing | the schematic set + all `pcb_*` |
| release | `release_build`, `parts_record_release`, `status_report_write`, `pcb_text`, `pcb_dimension`, `pcb_fill_zones` |
| report | `report_skeleton`, `report_upsert_slide`, `report_remove_slide`, `report_render` |

What the policy cannot narrow (the harness assigns these itself, not through `toolPolicy`): its own tools
(`write_file`, `log_decision`, `resolve_feedback`, `stage_status`, `run_checks` for the generator; `read_file`,
`list_files`, `view_image` for all; `submit_review` for critics) and **delegates** — `library_verify` is offered
to the generator in every stage. A write tool restricted to another role (`verification_submit`, the verifier's)
is that role's in any stage. A test builds the real composition and fails on a table entry no package provides
and on a generator write tool no stage offers.

## The demo

`eisler demo --auto-gate` — "status LED board": a 2-pin 2.54 mm header (5 V, GND), a 330 Ω 0603 resistor, a red
0603 LED and two M2 mounting holes on a 20 × 15 mm two-layer board. `runDemo` composes the real application
(`models: "faux"`, `127.0.0.1`, a free port, a token), starts a local fixture server, installs the scripted
agents, seeds the library, and then does only what a browser does:

1. `POST /api/projects` → 201; opens `GET …/events` and keeps every event.
2. Waits for `awaiting-gate`; `GET …/gate` (must contain a `risk` item); with `--auto-gate` `POST …/gate`
   approve, otherwise prints the gate URL and waits for the owner to decide in the UI — with no time limit: the
   25-minute deadline is moved back by however long the owner took, and a "revise" decision that brings the run
   back to the gate is waited for again.
3. When the schematic stage starts generating: `POST …/feedback` pinned to the LED on the schematic.
4. Waits for `completed`. For one artifact of every kind the UI shows (schematic, board in 2D and `?view=3d`,
   symbol, footprint, model, gerber set, drawing, STEP, analysis, check result, review, decision log, report —
   taken from `GET …/artifacts` — plus the library symbol, footprint and model through `/api/library/views/…`
   and through `library:` on the project route): `GET …/views/<path>` and every URL in the descriptor must
   answer 200, non-empty, with the right content type. Then `metrics`, `checks?iteration=all`, `reviews`,
   `status-report`, `feedback`, `decisions`, `analyses`, `gate`, `GET /api/library/parts`.
5. Posts a comment on a report slide (`report/report.json`, anchor `slide`, the form the web app uses), checks
   `routedTo === "report"`, starts a revision run with `POST …/run { fromStage: "report" }`, waits for it and
   checks the comment ended `addressed`.
6. Outcome checks (a problem is reported unless each holds): run `completed`; real `kicad.erc` and
   `kicad.drc({ parity: true })` pass on the final files; the latest `release.complete` and `report.valid`
   results pass; `schematic` and `routing` each took more than one iteration; a blind review of routing said
   `revise` and the generator's response is recorded; the status report lists three parts and, as items without
   a part, the three power symbols and the mounting hole's symbol and footprint, nothing at `draft`; the release
   manifest has a commit, the tag `release-A` exists, the zip is there; every line of the released BOM has a
   recorded offer that passes `parts.verifyOffer`; the library changelog has a committed `create` line for
   every item created; the schematic feedback ended `addressed`.

What the scripted agents do, stage by stage (all through the real tools):

| Stage | Generator | Notable |
|---|---|---|
| intake | `spec/*`, three assumptions logged with the assumption id as `key` | |
| concept:led-indicator | finds the seeded resistor (`parts_search`, `parts_get`); `analysis_define` + `analysis_run` (node script, two assertions) and `thermal_estimate`; `datasheet_add` ×3 and `source_fetch` ×2 from the fixture server; creates LED, header, mounting hole (symbol + footprint + model where there is one) and `GND`, `+5V`, `PWR_FLAG`; `parts_create` ×2, `parts_add_offer` ×2 (evidence ids read from the fetch results); **`library_verify` ×11** | each `library_verify` is a real pi durable delegate conversation: the scripted verifier calls `verification_dossier`, `datasheet_read`, `verification_submit` (36 s for the stage, almost all KiCad renders of the dossiers) |
| concept-integration | `bom_build`, budgets, gate package | the header's page states no stock → `stock-unknown` warning → gate item of kind `risk` |
| schematic | `sch_create_project`, `library_sync` (`extraSymbols`, `extraFootprints`), five `sch_add_symbol` in one turn, wiring, power symbols and flags | first attempt leaves the LED cathode open → `kicad.erc` fails → fixed on the gate's message. The owner's feedback arrives as a steer: `sch_add_text`, `resolve_feedback` |
| pcb-setup | board, outline, rules, sync, holes placed and locked, `pcb/plan.md` | |
| placement | `pcb_place`, `pcb_render` into `report/assets/placement.png`, `pcb/placement.md` | |
| routing | two keyed routes, a GND zone on both layers, fill | the +5V track is drawn 0.25 mm; the **blind critic reads `pcb/plan.md` and `pcb_describe`, finds it narrower than the plan's 0.5 mm, and sends it back**; the generator redraws the keyed route, answers in `reviews/routing/responses.json`; round 2 accepts |
| release | `release_build`, then `parts_record_release`, `status_report_write` | |
| report | three renders, `report_skeleton`, two narrative slides, `report_render` | report critic accepts |

Design choices in the demo worth knowing:

- **Scripts are data and brains are stateless.** A turn is a list of `[tool, args]`. A brain finds the stage in
  the brief, counts the assistant messages since the brief (or since the gate's "not accepted yet" message) and
  plays the next turn; results it needs (evidence ids, decision ids, the critic's finding ids) are read from the
  transcript. So a killed process continues at the right turn with no memory of its own.
- **The critics compute their verdict.** The routing finding is not scripted to "fail once": the blind critic
  compares the width `pcb_describe` reports with the width `pcb/plan.md` states.
- **Mounting holes are board features, not parts** (integrator ruling for this wave): symbol `MountingHole` with
  `inBom: false` and `footprint` naming `MountingHole_2.2mm_M2`, no part record, no IPN, no BOM line. Both items
  are verified against a stored drawing named in their `Datasheet` property. This replaces the spec's "`MEC-…`
  part through the creation path".
- **Everything fetched is plainly fictitious**: manufacturers "DEMO …", distributor "DEMO Distribution", and
  every document starts with a notice saying so.
- The demo workspace is `packages/app/.tmp/demo` (git-ignored) unless `--workspace` is given; it never touches
  the Eisler source repository. `<workspace>/demo.json` remembers the fixture port and the token so a continued
  run keeps the URLs it stored as evidence. A demo started on a workspace whose run is in progress or complete
  continues it instead of creating a project.
- `--retry-escalation` answers a pending escalation with "retry" before continuing: for developing the scripts.
  `EISLER_DEMO_TRACE=1` prints every scripted turn and every tool result (errors in full) to stderr.

## Changes made in other packages

Each is also recorded in that package's notes.

| Package | Change | Why |
|---|---|---|
| contracts | `VerificationRecord.refusedBecause?: readonly string[]`; doc comment: `datasheet.document === ""` means "none" | verification's contract request 1 granted; request 2 (optional `datasheet`) answered by documenting the convention it already used, which changes no reader |
| harness | `gate-task.ts`: the raw tool report is frozen as `checks/<stage>/<NN>/<checkId>.raw.json` and the stored result's `rawReport` points at that copy | **bug**: it was copied under its own base name, which for `kicad.erc` / `kicad.drc*` is `<checkId>.json` — the raw KiCad report overwrote the `CheckResult`, so the UI and the report lost every ERC/DRC result |
| harness | `owningStage` exported | one implementation for `stageOf` and feedback routing |
| kicad-lib | `SymbolSpec.inBom?: boolean` (default true) → `(in_bom no)`; in `sym_create`'s schema | non-BOM symbols (mounting holes) |
| parts | `library_sync` takes `extraFootprints` | the footprint of a symbol that has no part |
| verification | a dossier's `datasheets` also lists the document the item names in its own `Datasheet` property (when it is a stored `datasheets/…` file); `StoredVerificationRecord` is now an alias of the contract type | an item no part uses had no way to tell its verifier which drawing to compare with |
| knowledge | stage briefs (text): schematic — how to make and place `PWR_FLAG`, mounting holes as non-BOM items; pcb-setup — sync, then place and lock the holes; placement — `pcb_place { placements }`, `{slash}` net names; routing — `{slash}`, keyed routes, fill before judging a pour, open-connection count | the items the wave-3 notes asked the briefs to carry |
| web | `Library.tsx`: a verification record without a datasheet says so instead of an empty link; `refusedBecause` is listed | the contract ruling above |
| root | `tsconfig.json` references `packages/app`; `package.json` scripts `eisler`, `demo`; `package-lock.json` gained `@earendil-works/pi-ai` and `bin` under `packages/app` | |

Tests of the changed packages were rerun (see "Verified"). Nothing was redesigned.

## Facts discovered

- **pi durable / pi-ai**: a faux provider's response queue is finite — the app's faux step puts itself back on
  every request. Faux models default to a 128 k context window. `createHarness` starts resuming before it
  returns. A run killed with SIGKILL during a round of tool calls continues on restart: tools are `replay:
  "safe"` and idempotent, and the conversation carries on at the same turn.
- **Passing `--retry` to an escalation over HTTP and then reading the event stream** can still show the old
  `awaiting-human` snapshot for a moment; poll the project until it leaves that state (the demo does).
- **kicad-sch**: a box symbol with two right-side pins at origin (50.8, 73.66) has its pins at (58.42, 73.66) and
  (58.42, 76.2); a resistor at 90° has pin 1 on the left; an LED (K left, A right) at 180° has the anode on the
  left. `sch_add_power` at a point on the middle of a wire joins that wire (splitting it). Two power symbols
  closer than about 7 mm on one wire get the "drawn over" warning.
- **ERC**: with a passive header feeding the rails, `GND` and `+5V` both need a `PWR_FLAG`
  (`power_pin_not_driven` otherwise).
- **kicad-pcb**: the net between the resistor and the LED anode is `Net-(D1-A)` on the board. A GND zone on both
  layers with thermal relief connects a through-hole pad and an SMD pad without a track; DRC with parity is
  clean after `pcb_fill_zones`. A mounting hole's reference text lands on the board edge when the hole is near a
  corner (`silk_edge_clearance` warning) — the demo hides it with `pcb_move_ref_text`.
- **report**: `report.valid` invalidates the generated slide `metrics-human` when a feedback item changes status
  after `report_skeleton` ran; the fix is `report_skeleton` + `report_render` again (the demo's report script
  does that on the gate's message). The skeleton expects `report/assets/placement.png`; `pcb_render { out }`
  during placement provides it.
- **web**: the app's deep links, the gate decision, the report iframe and all viewers work against the real
  harness state (see "Verified", browser run).

## Verified (2026-11-28, this host, KiCad 10.0.5, Node 26.13.1)

- `npx tsc -b` from the root: clean, with `packages/app` in the references.
- `npx vitest run packages/app`: 6 passed. `demo.test.ts` (109 s): `node dist/main.js demo --auto-gate` as a
  child process; **SIGKILL 0.4 s after "stage routing: generating (iteration 1)"** (among the generator's routing
  tool calls); a second process on the same workspace prints "continuing it", resumes without any API call that
  changes the run, passes routing (two iterations, the critic's finding included), release and report, and ends
  "No problems", exit 0.
- `node packages/app/dist/main.js demo --auto-gate` on a fresh workspace, uninterrupted: completed in 108 s, no
  problems. Per stage (iterations / tool calls / tool errors): intake 1/13/0, concept 1/75/0,
  concept-integration 1/10/0, schematic 2/24/0 (`kicad.erc` failed once), pcb-setup 1/12/0, placement 1/9/0,
  routing 2/19/0 (blind: 1 major), release 1/9/0, report 1/9/0. Project repository: 22 commits, tags
  `gate-approved-1` and `release-A`; library: 51 commits. Release `A`: gerbers (9 layers + job), drill,
  position, assembly and fab drawings, schematic PDF, STEP, GLB, renders, BOM CSV + `bom.json`, IPC-D-356, zip,
  manifest with commit, `status-report.json`. The schematic, board and 3D renders were looked at.
- The same on a completed workspace: the revision run from the report stage (step 5) passes in 9 s.
- **Browser (acceptance 5)**: `demo --keep-serving` without `--auto-gate`, then headless Chromium 158 through
  `packages/web/dev/check-app.mjs` against the real server: the gate page listed the stock risk item and the
  click on **"Approve and continue" in the browser** released the run (the demo log shows the schematic stage
  starting right after); the run completed with no problems in 149 s. Then 16 routes were opened by direct
  navigation — run, schematic, board, gerbers, STEP, fab drawing PDF, analysis, reviews, decisions, metrics,
  feedback, report, library, a library footprint and a library 3D model — **all clean: no console error, no
  failed request, no request off the origin.** Screenshots: `packages/app/docs/screenshots/`; the run, board,
  gerbers, feedback and report pictures were looked at. The Feedback screen shows the schematic comment as
  "Addressed" and offers "Re-run from report" for the report comment. Not done in the browser: typing the
  feedback (the demo posts it through the same API route the dialog uses), and opening each artifact by clicking
  through the tree rather than by its link.
- `serve` (acceptance 4), config `bind: ["127.0.0.1", "tailscale"]`, port 18431: without `EISLER_TOKEN` it
  refuses with the line that says how to set one, exit 1; with a token `ss -ltn` shows exactly `127.0.0.1:18431`
  and `100.x.y.z:18431` (this node's Tailscale address); `/api/projects` is 401 without the token and 200
  with it; SIGTERM stops it and frees the port. With a `tailscale` command that fails first on `PATH` (the real
  Tailscale was not stopped): serves `127.0.0.1` only and logs "Tailscale has no address yet … checking again
  every 15 s"; when the command starts answering, "Tailscale is up: now also listening on …" and the second
  address answers.
- `doctor` with real providers configured and no keys: one FAIL line per role naming the missing key, the
  unknown model and the unknown provider; `serve` prints the same lines and exits 1.
- `project create` (acceptance 6): tested against a running faux server; the project appears and `brief.md` is
  the example brief byte for byte.
- Tests of the packages changed here, rerun after the changes: knowledge 14, harness 11, kicad-lib 13, parts 8,
  verification 9, web 21 — all pass. Full root suite (`npx vitest run`): 24 files, 196 tests, all pass (127 s).

- **After the deploy change (2026-11-28)**: `npx tsc -b` clean; `npx vitest run packages/app` 7 passed (116 s,
  the SIGKILL demo included — the demo still runs with scripted agents); the health test now asserts the 409
  refusal, that nothing is created, and five problems for a keyless real-provider config. By hand: `serve` on a
  config naming `anthropic` / an unknown provider with no key starts, health lists five `modelProblems`, create
  is 409. Server 10 and web 21 tests pass.
- **After the review (fixer)**: `npx tsc -b packages/app` clean; `npx vitest run packages/app` 7 passed (115 s,
  the SIGKILL demo included). By hand: a second `serve` on a served workspace, same port and another port, both
  exit 1 naming the holder's pid before any harness exists, and `serve` starts again after the first stops;
  `doctor --config <missing>` exits 1 and creates nothing; `doctor` / `url` on a fresh `$EISLER_WORKSPACE` create
  nothing; `serve` with a token logs no token; a fake `tailscale` (fails twice, then an unbindable address
  twice, then `127.0.0.2`) ends with both addresses listening; `runDemo` without `autoGate` and `timeoutMs`
  140 s, the gate approved over HTTP 100 s after it opened, completed in 213 s with no problems.

## Unfinished / known limits

- **No run with a real model.** The configured-provider path is exercised up to credential resolution only
  (`doctor`); the first request to a real provider has never been sent from this system.
- The policy cannot withhold a delegate per stage (see "Tool policy"): `library_verify` is offered in every
  stage, not only where the spec's table lists it. Needs the harness to pass delegates through `toolPolicy`
  (recorded under "Issues for other owners").
- The workspace lock is per host (see "Workspace lock").
- The second `startServer` for a late Tailscale address has its own event buffers; a browser that switches
  address mid-run replays from that address's buffer.
- `runDemo` checks one artifact per kind, not every file.
- The demo's scripted verifier passes every checklist item with a generic expected / observed text; it proves
  the delegate mechanics (independent conversation, dossier, datasheet read, record, promotion), not the
  judgement a real verifier must exercise.
- `eisler project create` posts to the first loopback address of the config (else the first address); it does
  not discover a server started with another config.
- `doctor` does not check that the configured models accept images or tools, nor their context windows.

## Issues for other owners

- **harness**: delegates are offered to the generator in every stage without consulting `toolPolicy`
  (`docs/notes/harness.md`, delegates), so app cannot keep `library_verify` to concept / concept-integration
  and the sets built on them as the spec's table has it. Integrator to decide whether it matters.
- **integrator**: the builder of this package changed contracts, harness, kicad-lib, parts, verification,
  knowledge, web and root files (table above). AGENTS.md reserves contracts and root files for the integrator;
  those changes need the integrator's confirmation. The fixer changed nothing outside `packages/app` and
  `docs/`.

## Ideas, not built

- `eisler doctor --probe-models`: one tiny request per configured role, to catch a wrong key before a run.
- A `--stop-after <stage>` option for the demo, to look at a stage's state in the UI.
- Per-role `maxTurns` defaults in the config written for a first real run.

## For the integrator

See `docs/notes/integrator-open.md` for everything left open across packages. From this package:

1. Decision D6 (model per role) and the stage cost cap are the owner's; the example README shows the mechanics
   with ids from the pinned pi-ai catalog and says they are an example.
2. `deploy` relies on: `node packages/app/dist/main.js serve`, the exit code of `doctor`, `doctor --json`'s
   `runsCanStart`, and `url`. `serve` exits 1 when doctor fails (missing API keys no longer count: see
   "Commands"); the unit limits restarts with `StartLimitBurst`. It also exits 1 when the workspace is already served by
   another process. The unit's `serve` should run without `--config` (or with a file that exists): only the
   default path is created. A health check against `/api/health` must send the token.

## Model sign-in (model-login builder, 2026-11-28)

Full account: `docs/notes/model-login.md`. What changed here:

- `src/models.ts` rewritten. `createModelSetup(config.models, options?)` always builds one collection (faux
  providers per role, `anthropic`, plus providers the config names) and returns `roles` as **one object updated
  in place** — sign-in, sign-out and `PUT /api/models/roles` change what the harness configures the next
  conversation with. New members: `service` (contract `ModelsService`), `close()`; `mode` is a getter. Options:
  `credentials`, `persistRoles`, `providers`, `limits`, `loginTtlMs`, `log`.
- New: `src/credentials.ts` (`FileCredentialStore`), `src/login.ts`, `src/limits.ts`, `saveModelRoles` in
  `src/config.ts`.
- `compose` options `credentials`, `configFile`, `modelProviders`. **Default credentials are in memory**: only
  `serve` / `doctor` in `main.ts` pass the file store, so tests and `eisler demo` never read the owner's sign-in.
  `Composition.modelProblems` is now the last computed value (a getter); `runBlocked` and health ask each time.
- `doctor(config, { credentials })`: the `models` line says "Anthropic: subscription sign-in — …" or
  "… API key from the environment — …".
- `NO_MODEL_MESSAGE` now starts by pointing at the Models page (still begins "No model is configured: ").
- "Secrets come from the environment only" no longer holds: the subscription sign-in is in
  `~/.config/eisler/credentials.json` (`EISLER_CREDENTIALS`), mode 600. API keys and `EISLER_TOKEN` are unchanged.
- Tests: `test/models.test.ts` (9). `npx vitest run packages/app` → 16 tests.

## Model switch mid-run (2026-11-28, `docs/notes/model-switch.md`)

- `ModelSetup.onRolesChanged(listener)`: called with `RoleChange[]` after the roles moved to other real models;
  `compose` wires it to `harness.rolesChanged`. Afterwards `LimitWaits.release(models)` ends the limit holds of
  the models a role left (retryable error, so pi durable prepares the request again on the new model).
- `LimitWaitOptions.retarget(model)`: the model to send a request to instead. `createModelSetup` uses it to send
  any request for a real model that no role uses any more to a role's current model (the one a role moved to from
  it, else the generator's). Needed because pi durable's compaction pins its model in its checkpoint.
- Test: `test/model-switch.test.ts` (2).

## Parallel concept agents (added 2026-11-28, see `docs/notes/parallel-concept.md`)

- Config key `maxParallelAgents` (integer 1..`MAX_PARALLEL_AGENTS` = 64 from contracts, default 1); `saveMaxParallelAgents(file, n)` (exported). Config
  writes (roles, this setting) are now queued so they cannot overwrite each other.
- `src/parallel.ts` `withParallelSetting(service, setting, persist, log)`: the models service the server gets,
  with `maxParallelAgents` in every status and `setMaxParallelAgents`. `compose` passes the harness
  `maxParallelAgents: () => setting.value` and `ownedPaths` = `analysis/<id>` of analyses defined by that stage.

## Tailnet sign-in and the Android app (added 2026-12-02)

- Config `server.tailnetSignIn?: boolean`. Default (`tailnetSignInEnabled`, `src/bind.ts`): on when `server.bind`
  contains `"tailscale"` or a Tailscale-range address. It only matters with `EISLER_TOKEN` set (which a non-loopback
  bind requires anyway): `compose` then passes one `createTailnetIdentity()` to every listener and logs
  "Tailnet sign-in is on". Reasoning and rules: `docs/notes/server.md`, "Tailnet identity sign-in".
- `compose` passes `androidApk: ANDROID_APK` = `<repo>/android/dist/eisler.apk` (built by `deploy/build-apk.sh`).
