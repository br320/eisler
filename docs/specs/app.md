# Spec: app

Wave 4 · owns `packages/app/` · package `@eisler/app` (bin `eisler`) · depends on every other `@eisler/*` package.

Third-party dependencies: none. Tests: vitest, node environment. Revision 3: every package this one composes
exists — **read each package's `docs/notes/<package>.md` "Public API" and "Issues for other owners" before wiring
it**; those notes, not the older specs, say how each is constructed.

## Purpose

The composition root and the proof that the whole system works. It owns the configuration file, builds the model
collection (real providers or faux), constructs every package and wires them together, decides which tools each
agent role gets in each stage, starts the server — and it contains the **end-to-end demo**: a complete design run
of a tiny board, driven by scripted faux models through the real tools and the real KiCad, **operated the way the
owner operates it: through the HTTP API of the real server**.

Nothing here is specific to the owner's first project. The demo is a different, trivial design on purpose; the
first project ships only as a ready-to-run brief (below).

## Configuration and commands

```ts
export interface EislerConfig {
  workspace?: string;                               // default $EISLER_WORKSPACE, else ~/eisler-data (must be under $HOME for the KiCad Flatpak)
  server?: {
    /** Addresses to listen on. "tailscale" = this node's Tailscale IPv4 (from `tailscale ip -4`). Default ["127.0.0.1"]. Never "0.0.0.0" unless written here explicitly. */
    bind?: string[];
    port?: number;                                  // default 8080
  };
  models: "faux" | { [role in import("@eisler/contracts").AgentRole]: { provider: string; modelId: string; thinkingLevel?: "off" | "low" | "medium" | "high"; maxTurns?: number } };
  limits?: { stageCostUsd?: number; criticAttempts?: number; generatorContinues?: number };
  library?: { minimumStatus?: import("@eisler/contracts").ReleaseStatus };   // default "datasheet-verified"; also given to report (`ReportDeps.minimumStatus`)
  fab?: string;                                     // knowledge fab profile id, default "advancedpcb-standard"
  kicad?: { cli?: string; python?: string; timeoutMs?: number; sandboxRoot?: string | null };
  fetch?: { allowLocal?: boolean };                 // lets source_fetch reach loopback addresses (demo and tests only)
}
/** `<workspace>/eisler.config.json`. app owns this file: validates it with clear errors and writes a default (`models: "faux"`) when absent. */
export function loadConfig(path?: string): Promise<EislerConfig>;
export function compose(config: EislerConfig, options?: { serve?: boolean; models?: import("@earendil-works/pi-ai").Models; port?: number }): Promise<Composition>;
export interface Composition { harness: import("@eisler/harness").EislerHarness; servers: import("@eisler/server").EislerServer[]; urls: string[]; close(): Promise<void> }
export function toolPolicy(role, stage, tool): boolean;
export function runDemo(options: { workspace: string; autoGate?: boolean; keepServing?: boolean }): Promise<DemoResult>;
```

```
eisler serve   [--config <file>]                 run the server; unfinished runs resume by themselves
eisler demo    [--workspace <dir>] [--auto-gate] [--keep-serving]
eisler doctor  [--json]                          check the environment; exit 0 = ready
eisler url                                       print the URLs the server listens on, with the token query when one is set
eisler project create --name <n> --brief-file <f> [--no-start]     POST to the running server (uses the config's port and token)
```

`package.json` `bin: { "eisler": "./dist/main.js" }`; deploy runs `node packages/app/dist/main.js serve` and relies
on `eisler doctor`'s exit code and on `eisler url`.

**Secrets** come from the environment only: `EISLER_TOKEN` (server auth token) and the provider API keys pi-ai
reads. Never from the config file.

**Bind and token rules** (REQUIREMENTS §4): the server library takes one `host` (a list after its wave-2
follow-up); app starts a listener per address in `server.bind` — `startServer` once per address until the follow-up
lands, sharing the controller and services. `"tailscale"` is resolved with `tailscale ip -4`; if Tailscale is not
up yet, app serves the other addresses and retries every 15 s, logging once. **If any address is not loopback and
`EISLER_TOKEN` is unset, `serve` refuses to start** and says how to set it. `0.0.0.0` / `::` are accepted only
when literally present in `bind`, and logged as a warning.

## Composition (what `compose` wires)

1. `workspacePaths` → `store.initWorkspace`. **One** `createKicadRunner` (shared queue; `sandboxRoot` from
   config), the library `VersionStore`, `openParts({ library, versions, kicad })` (default supplier
   `webFetchProvider`; `fetch.allowLocal` sets `EISLER_ALLOW_LOCAL_FETCH`), `createVerification`, `createSim`,
   knowledge.
2. Tool packages for the harness: `kicadRunner.createToolPackage(runner)`, `knowledge.toolPackage`,
   `kicadLib.createToolPackage({ kicad: runner, recordChange: parts.recordChange })` (kicad-lib calls it on every
   write and relies on it returning null for clean paths — it does), kicad-sch (`resolvePart` → `parts.get`,
   adding nothing: kicad-sch adds the `eisler:` nickname), kicad-pcb (`fab` → `knowledge.fabProfile(config.fab)`),
   `parts.createToolPackage(parts)`, verification (with its `library_verify` delegate), sim, report
   (`{ analyses: sim, library, minimumStatus }`).
3. Checks: `kicadRunner.createChecks(runner)`, `kicadLib.checks`, `parts.createChecks(parts)`, kicad-pcb,
   verification, sim, report. The harness adds its own. A start-up assertion verifies that every check id named in
   the harness's `DEFAULT_STAGES` is registered and that tool names are unique — fail fast with the name.
4. `LibraryService` = `parts.libraryService(parts, verification.statusReport, verification.attest)`;
   `AnalysisService` = sim.
5. Models: `"faux"` → one `fauxProvider({ provider: "faux-<role>" })` per role (the demo installs its scripts);
   otherwise `createModels()` plus the provider factories for the providers named in the config (pi-ai README
   "Provider Factories"). `eisler doctor` reports a role whose model cannot be resolved.
6. `createHarness({ workspace, models, roles, toolPackages, checks, toolPolicy, limits, onReport })` — it resumes
   projects that were `running` by itself; app then calls `harness.subscribe` for every listed project only
   through the server (the server subscribes permanently per project).
7. `startServer({ workspace, controller: harness, library, analyses, kicad: runner, staticDir, host, port,
   authToken: process.env.EISLER_TOKEN, health, modelGlb, itemFrame, stageOf })`:
   - `staticDir` = `packages/web/dist-static` when it exists, else API only with a logged hint to run `build:web`;
   - `health` reports ngspice (`sim.toolVersions()`) and whether models are configured or faux;
   - `modelGlb(stepPath)`: `kicadLib.renderModelGlb` (wave-2 follow-up; until it exists: read the footprint named
     like the model, `kicadLib.previewBoard(node, { modelPath })` into the library's `.cache/`, `runner.boardGlb`),
     cached by the STEP file's hash;
   - `itemFrame(path)`: `kicadLib.itemFrame` for symbol and footprint files, so their views get exact anchors
     (server and kicad-lib follow-ups; omit until both exist);
   - `stageOf(project, path)`: the stage whose required-artifact patterns match the path (server follow-up; omit
     until it exists).
8. SIGINT/SIGTERM: stop the servers, `harness.close()` (waits for running task code), exit 0.

## Tool policy

Start from the harness default (read tools for every role, write tools for the generator) and narrow by stage. The
names are the ones the packages export today — a unit test builds the composition and fails on any name in this
table that no package provides.

| Stage | Generator write tools (cumulative with "every stage") |
|---|---|
| every stage | `write_file`, `log_decision`, `resolve_feedback` |
| concept, concept-integration | `analysis_define`, `analysis_run`, `thermal_estimate`, `parts_create`, `parts_add_source`, `source_fetch`, `parts_add_offer`, `datasheet_add`, `bom_build`, `sym_create`, `fp_create`, `model_create`, `library_verify` |
| schematic | the concept set + `sch_*`, `library_sync` |
| pcb-setup | the schematic set + `pcb_*` except `pcb_route`, `pcb_via`, `pcb_zone`, `pcb_fill_zones` |
| placement, routing | the schematic set + all `pcb_*` |
| release | `release_build`, `parts_record_release`, `status_report_write`, `pcb_text`, `pcb_dimension`, `pcb_fill_zones` |
| report | `report_skeleton`, `report_upsert_slide`, `report_remove_slide`, `report_render` |

Every role gets the read tools: `kb_*`, `read_file`, `list_files`, `view_image`, `stage_status`, `run_checks`,
`*_inspect`, `lib_list`, `parts_search`, `parts_get`, `source_text`, `datasheet_read`, `datasheet_page`,
`library_changelog`, `library_status`, `library_outstanding`, `status_report`, `analysis_list`, `analysis_get`,
`analysis_compare`, `analysis_rerun`, `sch_describe` and the other schematic/board read tools, `kicad_erc`,
`kicad_drc`, `render_*`, `report_get`. Critics add `submit_review`; the verifier adds `verification_dossier` and
`verification_submit`.

## The end-to-end demo — through the real server

`runDemo` composes the real application with `models: "faux"`, `server.bind: ["127.0.0.1"]`, a free port, a token,
and a local fixture HTTP server; then it behaves as a browser would:

1. `POST /api/projects` with the demo brief → 201; open `GET …/events` and keep every event.
2. Wait for `awaiting-gate` (from events); `GET …/gate`; with `autoGate`, `POST …/gate` approve — otherwise print
   `eisler url` and wait for the owner to decide in the UI.
3. During the schematic stage, `POST …/feedback` anchored to a point on the schematic.
4. Wait for `completed`. Then, for one artifact of **every** kind the UI must show — schematic, board (2D and
   `?view=3d`), a library symbol, footprint and model, the gerber set, a drawing PDF, the STEP, an analysis, a
   check result, a review, the decision log, the report — `GET …/artifacts`, `GET …/views/<path>` and every URL in
   the descriptor must answer 200 with a non-empty body of the right content type.
5. `GET …/metrics`, `…/checks?iteration=all`, `…/reviews`, `…/status-report`, `…/feedback`,
   `GET /api/library/parts`.

**Design:** "status LED board" — a 2-pin 2.54 mm header (5 V, GND), one 0603 resistor, one 0603 LED, two M2
mounting holes, on a 20 × 15 mm two-layer board.

**Scripts** (`src/demo/`): one scripted brain per role, written as data (a list of turns; each turn is tool calls
with concrete arguments, or a final text) plus a few response functions that branch on the last message. They must
follow the tools as built:

- **intake** → `spec/*` in the contract shapes; each assumption logged with `log_decision` using the assumption id
  as `key` (what `harness.spec-shape` matches).
- **concept** → proposal; a node calculation for the LED resistor with an assertion; a thermal estimate. Parts: the
  resistor through the **reuse path** (the demo seeds `RES-0603-330R-F` — record, symbol, footprint, model,
  datasheet, evidence, `datasheet-verified` status — into the fresh library before the run); an LED, a header and
  an M2 mounting-hole part (`MEC-…`) through the **creation path**. Everything fetched comes from the fixture
  server on `127.0.0.1` (`src/demo/fixtures/`: plainly fictitious "DEMO" datasheet PDFs and distributor pages
  whose text contains the MPN, the unit price and the stock, because `parts_add_offer` requires the unit price in
  the quote and the MPN in the evidence). `sym_create` takes the `SymbolSpec` itself; the LED's pins are named `K`
  and `A`; `fp_create` takes `{ spec, options }`; `model_create` `{ footprint }`. Power symbols `GND` and `+5V`
  (`power: true`). `library_verify` for each item: the faux verifier calls `verification_dossier`, reads the
  datasheet with `datasheet_read` (document path), and submits a passing record (power symbols: the class
  checklist without datasheet items).
- **concept-integration** → `bom_build`, `budgets.json`, gate package (one line has no stated stock: it appears
  as a gate item, as the brief requires).
- **schematic** → `sch_*` (several `sch_add_symbol` calls in one faux turn — sequential execution),
  `library_sync` with `extraSymbols`. The first attempt leaves the LED cathode unconnected; ERC fails; the script
  fixes it on the gate's continue message.
- **pcb-setup, placement, routing** → outline, rules, sync, placement, routes, a ground zone. The blind critic
  raises one `major` finding in the first routing review (a track narrower than `pcb/plan.md` states); the
  generator widens it, answers in `responses.json`, and the second round accepts.
- **release** → `release_build`, `parts_record_release`, `status_report_write`.
- **report** → `render_schematic { out: "report/assets/sch.png" }`, `render_board` → `board-top.png`,
  `render_board_3d` → `board-3d.png` (the names the report package picks up), `report_skeleton`, two narrative
  slides, `report_render`.

Each generator script writes `reviews/<stage>/package.md` citing a logged decision.

**`DemoResult`** `{ project, url, runState, durationMs, problems }`. `runDemo` reports a problem unless: the run is
`completed`; real `kicad.erc` and `kicad.drc({ parity: true })` pass on the final files; `release.complete` and
`report.valid` pass; `metrics/stages.jsonl` shows more than one iteration for `schematic` and `routing`; the status
report shows every item used (`otherItems` included) `datasheet-verified`; the release manifest has a commit and
the tag exists; every offer in the released BOM passes `verifyOffer`; the library log has a commit and changelog
line for every item created; the posted feedback ended `addressed`; and every HTTP check in steps 4–5 held.

## The first project, ready to run

`packages/app/examples/usb-pd-source/brief.md` — the owner's first project as a brief in the owner's voice (no
requirement ids, no formal spec; the harness derives those):

> A USB-C Power Delivery source for drones and field gear. It runs from a battery — anything from 8 V up to a full
> 6S LiPo (25.2 V) — and offers 5 V, 9 V and 15 V at 3 A and 20 V at 5 A on one USB-C port. It should have the
> same footprint and mounting as a "30x30" flight-controller board (30.5 mm M3 hole pattern) so it stacks with
> one. Keep the cost reasonable for a small batch; it will be built at AdvancedPCB.

and `README.md` beside it: how to configure real models (`eisler.config.json` `models` per role, API keys in the
environment — decision D6), a suggested `limits.stageCostUsd`, what the run needs that the demo does not (network
access for `source_fetch`; decision D3 on supplier data), and the one command:
`eisler project create --name "USB-PD source" --brief-file packages/app/examples/usb-pd-source/brief.md`.
Nothing in the code refers to this project. A test checks only that the brief file exists and that
`project create` posts it.

## Behaviour that matters

- **Fail fast, say why.** Missing KiCad, wrong KiCad major version, missing ngspice / poppler / an SVG rasteriser,
  a workspace outside `$HOME` with the Flatpak KiCad, an unknown provider, a missing API key, a non-loopback bind
  without a token, the frontend not built: each is one clear line from `eisler doctor` and from `serve`.
- **Faux is not a test-only path.** `models: "faux"` with no scripts installed still serves the UI; starting a run
  then escalates with "no model configured" rather than hanging.
- The demo leaves the Eisler source repository's git state untouched: its workspace lives under
  `packages/app/.tmp/` or a directory the user passes.

## Acceptance

1. Root `npm run build` compiles every package; `eisler doctor` exits 0 on the dev host and prints versions.
2. **`eisler demo --auto-gate`** completes on the dev host with no problems (target under 10 minutes). Wire it as
   one vitest test with a long timeout, skipped when KiCad is unavailable.
3. Killing the demo process during routing and starting again on the same workspace (with the faux scripts
   installed by a test hook) resumes without any API call and finishes.
4. `serve` with `bind: ["127.0.0.1", "tailscale"]` on this host listens on `127.0.0.1` and on the Tailscale address
   and on nothing else (`ss -ltn`); without `EISLER_TOKEN` it refuses to start; with Tailscale stopped it serves
   localhost and logs that it is waiting.
5. With `eisler demo --keep-serving` (no auto-gate) and the built frontend: the web UI shows the run live, the gate
   is approved in the browser, feedback posted on the schematic reaches the generator, and every artifact type
   opens. Do this once by hand and record it, with screenshots, in the notes.
6. `eisler project create` posts the USB-PD brief to a running faux server and the project appears.

## Out of scope

Feature logic of any kind; real-model prompt tuning; running the first project; installation and service set-up
(deploy).
