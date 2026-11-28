# Review of the Eisler build plan

Reviewer: independent (did not write the plan). Date: 2026-11-27.
Read: `docs/REQUIREMENTS.md`, `docs/PLAN.md`, all 17 files in `docs/specs/`, all of `packages/contracts/src`.
Checked against: `node_modules/@earendil-works/pi-durable` 1.7.0 (README and `dist/**/*.d.ts`, `dist/harness/agent.js`)
and KiCad 10.0.5 through `bin/kicad-cli` on a copy of the `pic_programmer` demo.

Verdict: **pass with fixes.** The architecture holds and the pi durable and KiCad claims I tested are almost all
right. Three gaps would stop wave 3/4 work or corrupt design files (B1-B3); eight more leave an owner requirement
delivered only on paper or make two specs disagree (M1-M8). All have small fixes, most of them in contracts or in one
spec paragraph, and are cheapest to make before wave 2 starts.

Severity: **blocker** = a later wave cannot finish its acceptance, or design files get corrupted; **major** = an owner
requirement is not really met, or two owners will build incompatible things; **minor** = costs time, easy to fix.

---

## Blockers

### B1. The release stage cannot pass: two of its checks need files and records that no tool writes

- `specs/parts.md` Checks: `parts.usage-recorded` needs "a `released` usage entry ... for every BOM line at the
  release's project commit". PLAN §5.3 says usage is appended "when a release is cut". The only tool that records
  usage is `bom_build` (`selected`). `release_build` lives in kicad-runner, which does not depend on parts, and
  `Parts.recordUsage` is not exposed by any tool.
- `specs/verification.md` "Status report and check": "The release stage writes it to
  `release/<rev>/status-report.json`" and `verification.status` at release "requires the status report file to exist
  and match". The `status_report` tool is `read`; `write_file` (harness spec) refuses `release/**`; app's release
  tool list is `release_build, pcb_text, pcb_dimension, status_report, write_file`.
- PLAN §4 says the harness tags `release-<rev>`; `specs/harness.md` never mentions a release tag and the harness
  has no way to learn `<rev>` (it "contains no domain knowledge").
- "At the release's project commit" is not defined: the harness commits *after* the checks pass, so the commit that
  contains the release does not exist when the check runs.

Proposed change:
1. `specs/parts.md`: add write tool `parts_record_release({ revision })` that reads `release/<rev>/manifest.json`
   and the release BOM and calls `recordUsage({ event: "released", projectCommit: manifest.commit })`. Define
   "release's project commit" as `ReleaseManifest.commit` (HEAD when `release_build` ran).
2. `specs/verification.md`: make `status_report` a write tool when given `{ revision }` (writes
   `release/<rev>/status-report.json`), or have the check compute the report itself and drop the file requirement.
3. `specs/harness.md` StageTask `settled`: after the `release` stage passes, read the newest
   `release/*/manifest.json` and tag `release-<revision>`; or drop the tag from PLAN §4.
4. `specs/app.md` tool-policy table, release row: add the two tools.

### B2. Power symbols and other non-part library items cannot reach a project or pass `verification.status`

- `specs/kicad-sch.md` "Power": `addPower` places `eisler:GND`, `eisler:+5V`, `PWR_FLAG` "created in the library like
  any other symbol", copied "from `kicad/lib/eisler.kicad_sym` (the project snapshot)". `addSymbol` also takes a bare
  `symbol` "for power symbols, mounting holes".
- `specs/parts.md`: `syncProjectLibrary(parts, project, ipns)` and the `library_sync` tool snapshot only "the library
  items for the BOM's IPNs". A power symbol has no IPN, so it never enters the snapshot and `addPower` always fails.
- `specs/verification.md` status rules: `datasheet-verified` needs every checklist item, and each `needsDatasheet`
  check must cite a datasheet whose SHA-256 is stored in the library. A power symbol has no datasheet. With
  `minimumStatus` defaulting to `datasheet-verified`, stage 5's `verification.status` (symbols) can never pass for a
  schematic that has a ground symbol. `StatusReport` (contracts `parts.ts`) is also keyed by IPN only.
- `specs/app.md` demo relies on power symbols and mounting holes and expects the run to complete.

Proposed change:
1. `specs/parts.md`: `syncProjectLibrary(parts, project, { ipns, extraItems?: LibraryItemRef[] })`; `library_sync`
   takes `extraSymbols: string[]`. `LibraryLock.items` already allows items without a part.
2. `specs/verification.md` + `specs/knowledge.md` K4: add a checklist variant for symbols with `flags.power` (no
   `needsDatasheet` items; lint plus pin type/name checks), so they can be promoted without a datasheet. State that
   mounting holes are ordinary `MEC-…` parts with an IPN and a mechanical drawing as datasheet.
3. contracts `StatusReport`: add `otherItems: LibraryItemStatus[]` (integrator).

### B3. pi durable runs a round's tool calls in parallel by default; the write tools are load-modify-write on one file

Verified: `HarnessSettings.toolExecution` defaults to `"parallel"` (`dist/harness/agent.js:56`:
`settings?.toolExecution ?? "parallel"`); `ToolRegistration.executionMode` overrides per tool and "one sequential
call makes its whole round sequential" (`dist/harness/types.d.ts:353`).

`specs/kicad-sch.md` ("each editing function loads the file, applies the change, writes atomically"),
`specs/kicad-pcb.md`, `specs/parts.md`, the decision log and `nextId` counters all assume one writer at a time.
Frontier models routinely emit ten `sch_add_symbol` calls in one turn. With the default, they interleave and all but
the last write is lost; nothing in `specs/harness.md` "Tool adapter" sets the mode.

Proposed change: `specs/harness.md` "Tool adapter": `toPiTool` sets `executionMode: "sequential"` for every
`effect: "write"` tool (and for delegates). Add one line to harness acceptance 7: two write calls in one faux
assistant message run in order.

---

## Major

### M1. Symbol, footprint and model changes are never committed or logged (owner: "revision controlled with a log of every change")

- `specs/kicad-lib.md` "Behaviour": "This package does not commit, set status or write part records."
- `specs/parts.md`: `recordChange` "commits library files written by other packages (symbols, footprints, models,
  evidence) with a changelog line" - but no tool calls it for `sym_create` / `fp_create` / `model_create`, and
  kicad-lib (same wave) cannot import parts. Only verification calls it, for its own status and evidence files.
- Result: new items sit uncommitted in `library/`; `LibraryLock.libraryCommit` names a commit that does not contain
  them; the changelog has status changes for items it never saw created.

Proposed change: `specs/kicad-lib.md`: replace `export const toolPackage` with
`createToolPackage(deps: { kicad: KicadRunner; recordChange: (change, paths) => Promise<string | null> })`; each
write tool calls `recordChange` when `changed` is true. `specs/app.md` composition step 2 wires it to
`parts.recordChange`. Add to kicad-lib acceptance 7: the fake `recordChange` is called once, not on the repeat.

### M2. Cost and availability before schematic are delivered only on paper

REQUIREMENTS §2 step 2: "part selection with BOM, cost and availability *before* schematic". In
`specs/parts.md` offers are "entered by the agent with `parts_add_offer`", and `parts.bom` only checks that an offer
exists and is under 30 days old. No spec gives an agent any way to look anything up: there is no search or fetch tool
in any tool list (`datasheet_add` downloads a URL the agent must already know). A model will fill in prices, stock
and datasheet URLs from memory and the check will pass. PLAN R8/D3 treats this as "which API first", but the plan
default ("dated manual observations") has nobody to make the observation.

Proposed change (smallest that makes the requirement real):
1. `specs/parts.md`: add read tool `source_fetch({ url })` that saves the response under `sources/` with
   `{ url, sha256, retrievedAt }` (PLAN §4 already reserves `sources/` "with provenance") and returns its text.
2. `parts_add_offer` requires `evidence`: a path under `sources/`. `parts.bom` fails an offer whose evidence file is
   missing; the stored page is what critics and the owner check.
3. PLAN §12 D3: say plainly that until a supplier API is chosen, prices are only as good as pages the agent can
   fetch, and that a search tool or API key is needed before the first real run.

### M3. The blind critic can never see a deviation, so a rebutted finding cannot converge

- PLAN §3.3 rule 3: a blocking finding is answered "by fixing it or by logging a `deviation` decision that the next
  round's critics see".
- PLAN §3.3 context table and `specs/harness.md` (built-in tools; acceptance 2): the blind critic never sees the
  decision log, `reviews/**` is denied, and its brief must contain no decision-log text.
- Critic conversations are fresh each iteration and neither spec says a critic is given its own earlier findings.

So a blind finding the generator rebuts is raised again every round until the stage escalates, and a fresh critic may
raise unrelated new majors each round with no memory of what was already settled.

Proposed change: PLAN §3.3 and `specs/harness.md` `blindBrief` / `designReviewBrief`: from iteration 2 on, each
critic's brief includes *its own* previous blocking findings and the generator's response to each (the
`responses.json` entry and the text of any `deviation` it cites), with the instruction "confirm fixed, accept the
deviation, or restate". That is a reply to the critic's finding, not the generator's design reasoning, so the first
blind pass stays blind. Adjust harness acceptance 2 to assert this only for iteration 1.

### M4. The design-review package is not required to exist (owner: critic "gets a review package prepared by the generator")

`reviews/<stageKey>/<iteration>/package.md` is not in any stage's required artifacts (PLAN §3.2), no check looks at
it, and it lives in a per-iteration directory, so the generator must rewrite it at a new path every round. PLAN §3.5
says "the design-review package must cite decision ids"; nothing enforces it. A design-review critic can run with no
package and nothing fails.

Proposed change: `specs/harness.md`: the generator writes one stable file `reviews/<stageKey>/package.md`
(`write_file` allow-list); the gate copies it to `reviews/<stageKey>/<iteration>/package.md` before the critics run.
Add check `harness.review-package` to every stage with a design-review critic: file exists, is non-empty, and cites
at least one decision id present in `decisions/log.jsonl`. Add the id to the PLAN §7 ownership table.

### M5. The library content hash is defined in two packages and on two different inputs

- `specs/kicad-lib.md`: `contentHash(kind, fileText)` is the PLAN §5.4 hash; verification uses it for status.
- `specs/parts.md`: writes `LibraryLock.items[].contentHash` and checks "every locked item file in `kicad/lib/` has
  the locked hash", but "do not depend on kicad-lib", so parts must hash on its own (kicad-core `canonicalHash`).
- `specs/kicad-core.md` acceptance 5 expects that KiCad-added tokens may need normalising "so kicad-lib can normalise
  them" - a step parts would not have.
- In the snapshot a symbol is a `(symbol …)` child of the composed `eisler.kicad_sym`; in the library it is a file
  with a `kicad_symbol_lib` header. A hash of "file text" differs between the two.
- `specs/verification.md` marks an item `outOfDate` (an error in `verification.status`) when "the locked hash
  differs from the library's current hash".

If the two implementations differ in any detail, every item is reported out of date and stage 5 never passes.

Proposed change: define the hash once, in kicad-core (still being built): `itemHash(node: List)` over the
`(symbol …)` / `(footprint …)` node with uuids dropped and the KiCad-added empty properties normalised; SHA-256 of
bytes for STEP. `specs/kicad-lib.md` `contentHash` and `specs/parts.md` lock code both call it. Same move for
`composeSymbolLibrary`, which both specs currently implement.

### M6. Board views are exported in a shifted coordinate frame; anchors and check markers will land in the wrong place

Verified on the demo board: `pcb export svg --mode-single --fit-page-to-board` gives
`viewBox="0 0 160.02 99.06"` (same for `--page-size-mode 2`), i.e. the origin moves to the board's top-left
(73.66, 40.64 in the file). Without it the SVG is `viewBox="0 0 297.0022 210.0072"` and path data is in file
coordinates (`M73.6600 40.6400`), 1 unit = 1 mm.

`specs/server.md` "Derived views" asks for the fit-to-board form. Contracts `Anchor` says "coordinates are KiCad
file coordinates in mm" and `ViewDescriptor` `svg-layers` carries only `unitsPerMm`. DRC issue anchors from
kicad-runner are in file coordinates, so every DRC marker and every feedback point on a board would be offset by the
board origin.

Proposed change (either):
- simplest: `specs/server.md` exports board layers without `--fit-page-to-board` (add `--exclude-drawing-sheet`);
  the viewer zooms to the board bounding box. `unitsPerMm` is then 1 and no contract change is needed. This also
  answers PLAN §11 "SVG user-unit scale": confirmed 1 unit = 1 mm.
- or: add `origin?: { x: number; y: number }` (mm) to `svg-layers` / `svg-pages` in contracts and have the viewer add
  it. Needs a way for the server to learn the offset, so the first option is cheaper.

`fp export svg` should be checked the same way by the viewers builder before footprint anchors rely on it.

### M7. Files that several packages read have no shared type; the budgets file has no shape and no check at all

These project files are written by one package and read by others that may not import it:

| File | Shape defined in | Read by |
|---|---|---|
| `concept/bom.json` (`ProjectBom`, `BomLine`) | `specs/parts.md` (package type) | web gate screen, report, verification, harness (`GatePackage.bom`) |
| `concept/budgets.json` | **nowhere** | web gate screen, report, critics |
| `spec/assumptions.json`, `questions.json`, `features.json` | prose in `specs/harness.md` | report, web, knowledge stage briefs (wave 1, being written now) |
| `concept/<feature>/components.json` | one phrase in `specs/parts.md` | harness, report, knowledge briefs |
| `release/<rev>/manifest.json` (`ReleaseManifest`) | `specs/kicad-runner.md` (package type) | report, web, parts (B1) |
| `reviews/<stageKey>/<iteration>/responses.json` | nowhere | web reviews screen, harness (M3) |

web depends on contracts and viewers only; report on contracts and store only. Each builder will invent a shape.
`budgets.json` is the only carrier of the owner's "area and thermal budget" and of the brief's cost target, and the
only check on it is that the file is non-empty.

Proposed change (integrator, before wave 2): add to contracts `ProjectBom`, `BomLine`, `ReleaseManifest`,
`SpecAssumption`, `IntakeQuestion`, `FeatureEntry`, `ConceptComponent`, `FindingResponse`, and
`Budgets { cost: { targetUnit?, estimatedUnit, currency, quantity }, area: { availableMm2, requiredMm2, basis },
thermal: { ambientC, analyses: string[] } }`. Extend `harness.gate-package` (or add `harness.budgets`): the file
validates, estimated cost equals the BOM total, `requiredMm2 <= availableMm2`, and every thermal analysis id exists
and passes.

### M8. Feedback on an artifact of a stage that already passed is not acted on until the whole run ends

PLAN §3.6 step 3: feedback whose owning stage has passed "stays `open`; the UI offers re-run from <stage>".
Contracts `RunController.startRun`: a revision run starts "once a run has completed. No-op when already running".
So a comment on the schematic made while the board is being routed sits unread for the rest of the run, and
`harness.feedback-resolved` does not see it (it is not routed to the current stage). The owner requirement is to
leave feedback from the UI; here the most likely moment to give it is the one that does nothing.

Proposed change: PLAN §3.6 and `specs/harness.md` "Feedback": while a run is active, route every item to the
*current* stage (steer or hold, as now) with the owning stage named in the message; `specs/app.md` already gives the
PCB stages `sch_*`. Keep "re-run from <stage>" only for runs that have completed. Record the owning stage in
`Feedback.routedTo` unchanged.

---

## Minor

### m1. Where report images come from is not specified
`specs/report.md`: the agent "places schematic and board images produced with the `render_*` tools" under
`report/assets/`. `specs/kicad-runner.md` does not say where `render_*` write, and `write_file` cannot write
`report/` or binary files. Proposed: `render_schematic` / `render_board` / `render_board_3d` take a project-relative
`out` limited to `report/assets/**` and `.eisler/renders/**`, default the latter; say so in both specs.

### m2. `/projects/:project/report/*` collides with the web route and is not needed
`specs/server.md` serves the report directory at `/projects/:project/report/*`; `specs/web.md` has the SPA screen at
`/projects/:slug/report`; `specs/report.md` opens the slideshow at `/projects/<slug>/report/`. A hard refresh is
ambiguous. The existing files route already serves it with working relative URLs:
`/api/projects/<slug>/files/report/index.html`. Proposed: drop the special route and use the files URL in the `html`
descriptor and the iframe. Related: with `authToken` set, `<img>`, `<iframe>` and `EventSource` cannot send an
`Authorization` header and relative report assets lose `?token=`; make the server set a cookie on the first
tokened request, or state that the token mode is API-only.

### m3. Places the design is more complicated than it needs to be
- `specs/parts.md` `parts.bom-match`: an injected `exportSchematicBom` plus a `.eisler/kicad/bom.csv` fallback "to
  avoid a dependency on kicad-runner". kicad-runner is wave 1; kicad-lib (same wave as parts) already depends on it.
  Depend on it and read `kicad.netlist().components[].fields.IPN`. The same call gives verification's
  `statusReport` its refs, replacing the "passed in as refs by the caller" wording in `specs/verification.md`.
- `kicad.parity` (PLAN §3.2 stage 7) repeats what `kicad.drc-placement` in the same stage already reports
  (`specs/kicad-runner.md`: "same run with `unconnected_items` dropped"). Drop `kicad.parity` or have the runner
  cache one DRC run per board hash for all three ids.
- `specs/verification.md`: `verification_submit` learns the author from a pending-request file that `brief()`
  writes under `<library>/.cache/`. Add `delegatedBy?: AgentIdentity` to contracts `ToolContext`, filled by the
  harness from the delegate's `AgentDoc`, and delete the file mechanism.
- `specs/server.md`: for a library STEP the server builds a scratch board and exports a GLB, which duplicates
  kicad-lib's `model_inspect` and needs `${KIPRJMOD}/lib/3d/` to resolve from the library. Inject
  `modelGlb?: (stepPath) => Promise<string>` into `ServerOptions` (app wires it to kicad-lib); without it, `download`.

### m4. `<library>/.cache/` is not git-ignored
`specs/verification.md` calls it git-ignored; `specs/store.md` `initWorkspace` writes a library `.gitignore` with
`db/` only, and `VersionStore.commit` defaults to all paths. Proposed: `initWorkspace` ignores `db/` and `.cache/`.

### m5. Small contract and naming mismatches
- contracts `AGENT_ROLES` has `report-critic` and knowledge writes its prompt, but `CriticKind` is only
  `blind | design-review` and `specs/harness.md` never uses the role. Say that the `report` stage's blind critic runs
  as `report-critic`, or remove the role.
- PLAN §3.4 / `specs/harness.md`: redirect re-enters concept "for the affected features". `GateItem` and
  `GateDecision` carry no feature. Add `feature?: string` to `GateItem`, or say redirect always re-runs all features.
- contracts `ChecksResponse` is "latest result per stage key and check id"; `specs/web.md` shows checks "per stage
  and iteration". `CheckResult` carries neither, and `iterationDir` flattens `concept:usb-pd` to `concept_usb-pd`,
  which cannot be reversed. Add `stageKey` and `iteration` to `CheckResult` and an `?iteration=all` form.
- `release/*/drill/` is manifest kind `drill` (a directory) with no view in `specs/server.md`; "anything else →
  download" cannot download a directory. Include the drill files in the `gerber` descriptor of the release.
- PLAN §7 prefix table vs specs: `lib_list` (kicad-lib), `bom_build`, `library_sync`, `library_changelog` (parts),
  `library_outstanding`, `status_report` (verification), `thermal_estimate` (sim), `view_image`, `run_checks`
  (harness) are outside the listed prefixes. No duplicates today; update the table so app's policy test has one list.
- `specs/knowledge.md` `stageBrief(stage, vars)` throws on a missing variable, but the variable set is "`{{slug}}`,
  `{{item}}`, `{{iteration}}` …". Fix the list in the spec so harness (wave 2) passes exactly those.
- PLAN §2.1 says SQLite storage "is `@earendil-works/chord/sqlite/node`"; the function the harness needs,
  `openNodeSqliteStorage`, is exported from `@earendil-works/pi-durable/storage/sqlite/node` (README "Storage"), as
  `specs/harness.md` has it. Correct the PLAN line.

### m6. Parallel builders and root files
viewers, web and server need new dependencies (react, react-dom, three, a gerber library, mermaid, a markdown
renderer, hono, a DOM test environment); none are in the package stubs or `node_modules` (only `vite` and `fflate`
are present). Several wave-2 builders running `npm install -w` at once all rewrite the root `package-lock.json` and
`node_modules`. The root `vitest.config.ts` includes only `packages/*/test/**/*.test.ts` and sets no DOM environment,
so `.test.tsx` component tests would be silently skipped. Proposed (integrator, before wave 2): install the agreed
frontend and server dependencies once, and add `*.test.tsx` plus a per-package environment to the vitest config.

### m7. Two pi durable behaviours the harness spec should name
- README "Hooks": an `onYield` task's `{ continue }` is taken "unless a user message or a reset was queued
  meanwhile". PLAN §3.6 holds feedback during `checking`/`reviewing`, but a steer admitted just as the generator
  answers still lands in that window, because the status changes in the gate task's first commit, not with the
  yield. Proposed: `submitFeedback` admits steers with `whenIdle: "reject"` inside a commit that also checks
  `pi.live.run.yield` is unset, and the gate resets `AgentDoc.status` at its start so a run that continues after
  `passed` is reviewed again.
- README "Compaction": generation compacts on its own, per harness settings and per conversation. The plan never
  mentions it. A routing generator with a DRC delta and a PNG per edit will reach it. Proposed: `specs/harness.md`
  states the compaction settings it uses and that the stage brief, open findings and `stage_status` are re-sent in
  every `continue` message so they survive a summary.

### m8. Demo inconsistencies in `specs/app.md`
"The status report shows all three library items `datasheet-verified`": the demo has a header, a resistor, an LED,
mounting holes and power symbols, each part with symbol, footprint and model. "A generic resistor IPN (reuse path)"
cannot be a reuse in a fresh demo workspace. Proposed: assert "every item used is `datasheet-verified`", and seed the
resistor record in the demo library before the run, or call it the generic-creation path.

---

## Checked and found correct

pi durable 1.7.0:
- `onYield` must return `kind: "tasks"` (`dist/harness/types.d.ts:1032-1038`); the README example omits it.
- `afterTools` can only return tasks, so a task (`BudgetGuardTask`) is the right shape for the budget stop.
- Hook tasks may park on signals; `notify: { taskId, key }` delivers `SubmissionSettled`; parking tools return
  `{ kind: "sleep", signals }`; task-owned conversations via `tx.createConversation` / `tx.scanConversations`.
- Signal results and "one wait per key"; an `onYield` continuation restarts the turn count (`maxTurns`).
- Extensions can be limited to one conversation with `configure({ extensions: { add } })`.
- `whenBusy: "steer"`; per-conversation `pi.usage`; `harness.usage(ctx)`.

KiCad 10.0.5:
- ERC JSON `pos` is 100x too small (0.4953 reported with `coordinate_units: mm`); DRC flags `--refill-zones
  --save-board --schematic-parity` exist.
- `pcb export stats --format json` has `min_track_width`, `min_track_clearance`, `min_drill_diameter`,
  `board_thickness`, width, height and area (values are strings with units), as `BoardStats` needs.
- `pcb export svg` has `--mode-single`, `--fit-page-to-board`, `--layers`; `pcb export glb` exists.
- `bin/kicad-cli` honours `EISLER_KICAD_CLI` and prefers a native `kicad-cli` of major version 10 or more, as
  `specs/deploy.md` assumes.

Wave order: no package imports a package from its own or a later wave (parts, kicad-lib, harness, sim, server,
viewers, report checked against PLAN §7), apart from the shared-type gap in M7.

Not verified by me: anything needing a real model provider, the arm64 KiCad question (R4), gerber rendering in the
browser (R7), and whether automatic compaction is on by default.

---

## Resolution

Planning architect, plan revision 2, 2026-11-27. Integrator ruling: every blocker and major and minors m1–m5, m7,
m8 accepted. The reviewer's fix was used unless noted. "contracts" = `packages/contracts/src`; specs are in
`docs/specs/`. Wave-1 code changes that follow from these are listed in `docs/notes/wave1-followups.md` (not
applied by the architect).

| Finding | Status | What changed and where |
|---|---|---|
| B1 release stage cannot pass | resolved | `parts.md`: new `recordRelease` / tool `parts_record_release({ revision })` writes `release/<rev>/bom/bom.json` and `released` usage keyed by the **release revision** (contracts `UsageEntry.release`); `parts.usage-recorded` checks that. `verification.md`: `writeStatusReport` / write tool `status_report_write({ revision })`; the check compares the file with a fresh report. `harness.md` RunTask: after the release stage's commit it stamps `ReleaseManifest.commit`, commits and tags `release-<revision>` (ruling 4: the harness stamps). `app.md` release row lists the tools and their order. PLAN §3.2, §4, §5.3. *Deviation from the proposal:* usage is keyed on the release revision rather than on a project commit, because the commit that contains the release does not exist when the check runs. |
| B2 power symbols | resolved | `parts.md`: `syncProjectLibrary(parts, project, { ipns, extraItems })`, `library_sync({ extraSymbols })`. `verification.md`: checklist by item class (`knowledge.checklist(kind, itemClasses)`), `StatusReport.otherItems`, acceptance 7. contracts `parts.ts`: `StatusReport.otherItems`. `kicad-sch.md` "Power": how a power symbol gets into a project and the error text when it is missing. PLAN §5.2 (mounting holes are `MEC-…` parts), §5.4, §5.6. Follow-up: knowledge item 1. |
| B3 parallel tool calls | resolved | `harness.md` "Tool adapter": `executionMode: "sequential"` for every write tool and delegate; acceptance 7 extended. contracts `tools.ts` documents the guarantee. PLAN §2.1, §3.1; `app.md` demo issues several writes in one turn. |
| M1 library changes not committed | resolved | `kicad-lib.md`: `createToolPackage({ kicad, recordChange })`, every write tool calls it when `changed`; acceptance 7. `app.md` composition step 2 wires `parts.recordChange`. `parts.md`: `recordChange` is "the" commit path. PLAN §5.1. |
| M2 cost/availability on paper | resolved | contracts `parts.ts`: `FetchEvidence`, `Offer` (requires `evidence` id and `quote`); `workspace.ts`: `LibraryPaths.evidence`. `parts.md`: `SupplierProvider` interface, `webFetchProvider`, `fetchEvidence`, `addOffer`/`verifyOffer`, tools `source_fetch`, `parts_add_offer`, `datasheet_add` (downloads and stores); `parts.selection` and `parts.bom` fail offers without valid evidence; acceptance 4. PLAN §5.3, R8, D3 (says plainly: no search tool, no API key). *Beyond the proposal:* evidence lives in the library (offers are on library records), and a quote must occur in the stored page. |
| M3 blind critic cannot see a deviation | resolved | PLAN §3.3 rule 4 and context table; `harness.md` ReviewGateTask (briefs from iteration 2 include the critic's own findings and the `FindingResponse` to each) and acceptance 2. contracts `review.ts`: `FindingResponse`. |
| M4 review package not required | resolved | Stable `reviews/<stageKey>/package.md` (+ `responses.json`), copied per iteration by the gate; new check `harness.review-package`. `harness.md` (write_file allow-list, checks, acceptance 8), PLAN §3.2, §3.3 rule 5, §4, §7. |
| M5 two hash definitions | resolved | One definition in kicad-core: `libraryItemHash` / `itemNodeHash`, plus `composeSymbolLibrary` / `symbolNodes` (`kicad-core.md` API; follow-ups kicad-core 1–3). `kicad-lib.md` `contentHash` and `parts.md` lock code call it; `verification.md` says so. Ruling 2 applied: root `version`, `generator`, `generator_version` ignored; kicad-lib writes items in KiCad's saved form (`kicad-lib.md`, acceptance 9). PLAN §5.4. |
| M6 board views in a shifted frame | resolved (first option) | `server.md`: board layers exported unfitted, `unitsPerMm: 1`, acceptance 3 asserts file coordinates. `viewers.md`: zoom to the `Edge.Cuts` bounding box. contracts `artifacts.ts` comment. Follow-up kicad-runner 3 (`drawingSheet` option). PLAN §2.2, §10, §11. Footprint/symbol export frame left for viewers to measure (their acceptance 4); until then those views get whole-artifact anchors only. |
| M7 shared file shapes | resolved | contracts new `project-files.ts`: `SpecAssumption`, `IntakeQuestion`, `FeatureEntry`, `ConceptComponent`, `ProjectBom`, `BomLine`, `Budgets`, `ReleaseManifest`, `ReleaseRole`; `review.ts`: `FindingResponse`. New check `harness.budgets` (`harness.md`); `harness.spec-shape` and `harness.gate-package` validate against the types. `parts.md`, `report.md`, `web.md` use them. PLAN §3.2. |
| M8 feedback on a passed stage | resolved | PLAN §3.6 and `harness.md` "Feedback": during a run every item goes to the current stage, owning stage recorded and named; re-run only when no run is active. contracts `run.ts` `startRun` comment. `web.md` feedback screen. Harness acceptance 6. |
| m1 report images | resolved | `report.md`; follow-up kicad-runner 4 (`out` on the `render_*` tools); contracts `ProjectPaths.renders`. |
| m2 report route collision, token | resolved | `server.md`: no special route, report served by the files route; "Token mode" sets a cookie. `report.md`, `web.md` use the files URL. PLAN §10. |
| m3 needless complexity | resolved | parts depends on kicad-runner and reads the netlist (`parts.md`; PLAN §7). `kicad.parity` dropped from stage 7 (PLAN §3.2). contracts `ToolContext.delegatedBy`; `verification.md` drops the pending-request file. `server.md`: injected `modelGlb`; `app.md` wires it. |
| m4 `.cache/` not ignored | resolved | Follow-up store 1; PLAN §5.1. |
| m5 contract and naming mismatches | resolved | `StageRequirement.blindRole` (report stage runs `report-critic`); `GateItem.feature`; `CheckResult.stageKey`/`iteration` and `?iteration=all` (`server.md`, `web.md`); drill files in the `gerber` descriptor (contracts, `server.md`); PLAN §7 lists every tool name by package; `knowledge.md` banner gives the exact brief variables (`stageBriefVariables`); PLAN §2.1 SQLite line corrected. |
| m6 parallel installs | handled by ruling 7 | PLAN §12.1: pinned dependency list per feature, vitest include for `.test.tsx`, per-file DOM environment; every spec states its dependencies and test environment. |
| m7 pi durable behaviours | resolved | Steer admitted inside a commit with `whenIdle: "reject"` and only without a pending yield; the gate resets the stage status at its start (`harness.md` "Feedback", ReviewGateTask; PLAN §3.6). Compaction settings and the continue-message header (`harness.md` "Compaction"; PLAN §3.3 rule 6). |
| m8 demo inconsistencies | resolved | `app.md`: the resistor is seeded so reuse is real; "every item used is `datasheet-verified`"; demo fetches from a local fixture server. |

Also applied from the rulings: Octopart removed everywhere (PLAN §5.5, §8, §9, §11, §12; `knowledge.md` K1 is the
house style; D2 closed); `CommitInfo.role`/`model` and `Anchor` point `uuid` in contracts; `eisler.config.json`
owned by app (`app.md`, PLAN §4); the four wave-1 specs carry a "Built" banner with the API differences dependants
would trip on.

Not fully resolved:
- **M2** makes invented prices impossible to pass, but it cannot make real prices *obtainable*: without a search
  tool or a distributor API key the agent needs a URL, and distributor sites may block plain fetches. Open decision
  D3.
- **M6** for symbol and footprint views: scale and frame are unmeasured; point anchors are off for them until
  viewers measures.
- Whether pi durable's automatic compaction is on by default was not checked; the harness sets it explicitly.
