# Wave-2 follow-ups

Small changes the built packages need after plan revision 3 (integrator rulings, additive contract changes, and
cross-package issues from the notes that are cheap and matter for waves 3–4). Contracts are already updated and
the root `npx tsc -b` is clean against them with no feature code changed, so nothing here is a build break. Each
item says what to change, where, and how to prove it. Packages with follow-ups: **knowledge, kicad-runner, store,
parts, server, harness, viewers, sim, report, kicad-lib** (kicad-core: none).

Order that matters: kicad-runner 1 before server 1; contracts are done; everything else is independent.

---

## knowledge

1. **`fp.pad-grid` → 0.001 mm.** `content/style/footprints.json`: set the rule's check value from 0.01 to 0.001
   (kicad-lib rounds pad positions and sizes to this grid and reads it from here; at 0.01 mm a 1.27 mm pitch came
   out as 1.27 / 1.28 and a 4.95 mm span as 4.96). Update the statement text and the house-style table in the
   notes. Test: the rule loads with 0.001.
2. **`fp.pad-numbers` wording.** Statement becomes: copper sub-pads of one terminal share its number; paste-only
   windows (pads on `F.Paste`/`B.Paste` without copper) are unnumbered, as KiCad 10 writes them. If the rule has a
   machine check, make sure its property ignores pads without copper (coordinate with the property vocabulary in
   `properties.json`; kicad-lib already excludes paste windows).
3. **Power-symbol recognition.** `content/style/properties.json` `$classes`: a power symbol has the `(power …)`
   token — KiCad 10 writes `(power global)`; say "a `(power)` list, with or without an argument".
4. **`iec.resistor` aspect.** Change "about 3:1" to what the grid allows and kicad-lib builds: a rectangle 2.54 mm
   × 5.08 mm (2:1) with corners on the 1.27 mm grid. Keep the check (`rectangle`).
5. **Briefs and prompts** (`content/prompts/**`; extend the test that every named tool exists with the names
   below):
   - concept / schematic: `datasheet_read` and `datasheet_page` take `document` — the library document path shown
     by `parts_get` — not an IPN or MPN. Add `source_text` (re-read a stored page by evidence id) next to
     `source_fetch` wherever tools are listed.
   - concept: an offer's `quote` must contain the unit price exactly as on the page (and the stock when a stock is
     given), and the page must name the MPN; a page that shows only a reel price cannot back a per-piece offer.
     A BOM line whose stock is unknown is allowed but **must be listed as a gate item** (kind `risk`) so the
     owner decides.
   - library authoring (wherever `sym_create` is described): diode-family symbols need pins named `K` and `A`;
     polarised capacitors `+` and `-`; discrete graphics take exactly their nominal pin count (use `box` or one
     pin per function for multi-pad packages); `sym_create` takes the spec object itself, `fp_create`
     `{ spec, options }`, `model_create` `{ footprint }` or `{ name, solids }`.
   - intake: log every assumption with `log_decision` using the **assumption id as `key`** (that is how
     `harness.spec-shape` matches them). `write_file` is the tool for `spec/**`, `concept/**`,
     `gate/package.json`, `pcb/*.md`, the review package and `responses.json`.
   - report: the picture names the report package picks up — `report/assets/sch.png` (KiCad writes `sch-1.png`,
     `sch-2.png` …), `placement.png`, `board-top.png` (any `board*.png`), `board-3d.png` — and the order: render
     pictures, `report_skeleton`, add narrative slides with `report_upsert_slide`, `report_render`, fix what it
     reports; `report_skeleton { discardUnreadable: true }` recovers a damaged `report.json`.
   - `report-critic` prompt: `report.valid` verifies only generated slides and `value` blocks that carry a
     `source`; numbers in narrative text, tables and unsourced values are the critic's to check against the cited
     file.
   - release: unchanged order (`release_build` → `parts_record_release` → `status_report_write`).
6. Notes: record items 1–4 in "Library house style"; remove the two integrator questions they answer.

## kicad-runner

1. **`boardSvg` without drill marks** (server and viewers need hole-free layers; today every layer SVG, even an
   empty `F.Paste`, carries a filled circle per drill). Add `drillMarks?: boolean` to the `boardSvg` options;
   `false` passes `--drill-shape-opt 0`; default `true` (current behaviour). Check with `pcb export svg --help`
   that 0 = no shape on 10.0.5. Test on the demo: `{ layers: ["F.Paste"], drillMarks: false }` contains no circle
   at a known drill position and is much smaller than the default export; `F.Cu` with `drillMarks: true` is
   unchanged. Add the same option to `boardPdf` only if it is one line.
2. **Flags on `Netlist` components.** `NetlistComponent` gains `dnp: boolean`, `excludeFromBom: boolean`,
   `excludeFromBoard: boolean`, `power: boolean`. Source: the `kicadxml` `<comp>` children
   `<property name="dnp"/>`, `<property name="exclude_from_bom"/>`, `<property name="exclude_from_board"/>`
   (presence = true; confirm the exact property names on a schematic with one DNP part and one excluded part —
   build it by editing a copy of the demo), and `power` = reference starts with `#` or the `libsource`/symbol is a
   power symbol. If KiCad omits power symbols from the netlist entirely, say so in the notes and drop `power`.
   Test: the edited demo copy reports the flags. Used by kicad-sch, kicad-pcb (`syncFromSchematic`) and later by
   parts.
3. `kicad.bom`: add `excludeDnp?: boolean` → `--exclude-dnp` (parts asked; one line).
4. Notes: the contracts comment on `CheckResult.stageKey` now says the check sets it — delete the matching
   "Issues for other owners" item.

## store

1. **Remove stale crash temp files when a repository is opened.** `openVersionStore(root).init()` (and therefore
   `initWorkspace` / `initProject`) deletes files matching the exact temp-file shape
   (`.<name>.<pid>.<12 hex>.tmp`) under the repository root whose `<pid>` is not a running process
   (`process.kill(pid, 0)` throws `ESRCH`) **and** whose mtime is older than 60 s; skip `.git`. Log nothing,
   return the count from an internal helper so a test can assert it. Reason: a SIGKILL during an atomic write
   leaves such a file (seen under `reviews/<stage>/NN/`); repositories created before the `.*.tmp` ignore line
   would commit it. Test: a planted stale temp file is gone after `init()`; one with the test's own pid stays.
2. Notes: move the "crash temp files are never cleaned up" limit to "done".

## parts

1. **Generic part numbers for 0 Ω jumpers and sub-1 pF capacitors.** `src/ipn.ts`:
   - resistance 0 → value code `0R00` and **no tolerance segment**: `RES-0603-0R00` (a jumper has a maximum
     resistance, not a tolerance; `tolerancePct` is ignored and may be omitted for 0 Ω; `parseGenericIpn` inverts
     it; `genericRecordFields` sets `resistance: 0`).
   - capacitance below 1 pF: `0P50` style (three significant digits with `P` as the decimal point: `0P50`,
     `0P10`); values below 0.1 pF are rejected. For sub-1 pF parts the tolerance is absolute in the market
     (±0.05 pF …): accept the percentage as given and note this limit in the notes rather than inventing a second
     scheme.
   Tests: 0 Ω 0402 → `RES-0402-0R00`; 0.5 pF 5 % 50 V C0G 0402 → `CAP-0402-0P50-J-50V-C0G`; both round-trip.
   Check knowledge's `iec.value-code` pattern accepts both (raise an issue for knowledge if not).
2. **Use the runner's flags when they exist** (kicad-runner 2, 3): optional — `schematicComponents` may switch from
   the CSV to `kicad.netlist()` + flags, or just pass `excludeDnp`. Do it only if it removes code; the built
   behaviour stands either way.
3. `StoredEvidence` now equals contracts `FetchEvidence` (which gained `seen`); make it an alias and keep the
   export.
4. Stock rule (ruling): unknown stock stays a **warning** in `parts.bom`. Make the issue message say "list this
   line as a gate item" so `run_checks` output steers the generator, and include the line's IPN in
   `CheckIssue.at`.

## server

1. **Pass the drill option** once kicad-runner 1 exists: in `src/views.ts` `boardLayersView`, copper layers keep
   `drillMarks: true`, every other layer passes `drillMarks: false`. The cache key must include the option
   (otherwise old entries with holes are served): bump the layers-variant name or add a version to `view.json`.
2. **`host` may be a list.** `ServerOptions.host?: string | string[]`; one listener per address sharing the app and
   the event buffers; `EislerServer.url` stays the first, add `urls: string[]`; `close()` closes all. A failed
   bind of one address rejects `startServer` naming it. Keep the warning for a non-loopback address without a
   token. Test: two loopback addresses (`127.0.0.1`, `127.0.0.2` on Linux) both answer `/api/health`.
3. **`stageOf`.** `ServerOptions.stageOf?: (project: string, path: string) => string | undefined`, passed to
   `buildManifest` so artifact entries carry `stage` (web groups by it).
4. **New descriptor fields from contracts:**
   - `model`: set `previewUrl` when a PNG render exists beside the model (`release/<rev>/3d/<slug>-top.png`).
   - `analysis`: set `filesUrl` to `<urlBase>/files/analysis/<id>`.
   - `svg-pages` / `svg-layers` for **symbols and footprints**: when the frame can be determined, send
     `unitsPerMm: 1` and `frame: SvgFrame`. Simplest reliable way (viewers measured that the viewBox is fitted to
     the item): render a second copy of the item with a tiny marker graphic at the file origin on a scratch layer
     and locate it — or accept an injected `itemFrame?: (path) => Promise<SvgFrame | undefined>` in `ServerOptions`
     that app implements with kicad-lib geometry. Pick the injected function (keeps the server free of KiCad file
     knowledge); without it the descriptors stay as today (whole-artifact anchors only).
5. **Gate feedback.** `GET …/gate`: nothing to do if the harness fills `GatePackage.feedback` (harness 3); until
   then, add open feedback items to the returned package here. Do one or the other, not both.
6. `GET …/analyses`: pass `AnalysisSummary.loadError` through (it is part of the type now; check nothing strips it).
7. Notes and spec text: default bind is `127.0.0.1` (already corrected in `docs/specs/server.md`).

## harness

1. **`accepted` stage status.** After `resolveEscalation(accept-as-is)` set the stage's status to `"accepted"`
   (contracts `StageStatus`) instead of `"passed"`. Everywhere the code asks "has this stage passed" (resume after
   stop, revision runs, run completion) treat `accepted` like `passed`. The metrics line keeps
   `outcome: "escalated"`. Test: the existing accept-as-is test expects `accepted` and the run still completes.
2. **`stopped` metrics outcome.** A stopped attempt's `metrics/stages.jsonl` line gets `outcome: "stopped"`
   (contracts) instead of `"pending"`. `listStageMetrics` returns it unchanged.
3. **Feedback at the gate.** `getGate` returns the package with `feedback` = the project's feedback items that are
   `open` (posted while `awaiting-gate`, or still open from earlier). Nothing is written into `gate/package.json`.
4. **`Feedback.deliveredTo`.** Set it to the current stage key when an item is delivered (steer or gate
   `continue`); `harness.feedback-resolved` then counts only items whose `deliveredTo` is the stage being checked
   (same result today, robust if stages ever overlap).
5. **`CheckContext.iteration`.** Pass the gate iteration in the context (absent for `run_checks` outside a gate
   round — pass the current iteration there too if known). `harness.review-package` uses it instead of inferring
   from the newest `reviews/<stage>/NN/` directory; keep the inference as the fallback when it is absent.
6. **`EislerTool.dataSchema`.** When a tool declares it, the adapter passes it as `structuredOutputSchema` and
   returns `data` as `structuredOutput` (in addition to `details.data`, which stays for every tool). No tool
   declares one yet.
7. Notes: update "Decisions" (accept-as-is, tool data), "Known limits" (gate feedback) and delete the four
   contract requests that are now granted (`docs/contract-requests/harness.md` can say "all granted in rev 3").

## viewers

1. **Use the contract fields, drop the local adapters:** `ModelViewer` reads `previewUrl` from the contract
   `model` descriptor (delete the local `ModelDescriptor` widening and the "downloadUrl ends in .png" heuristic);
   `AnalysisViewer` builds file URLs from the descriptor's `filesUrl` (`<filesUrl>/runs/<runId>/<path>`) when the
   host supplies no `fileUrl` loader; SVG viewers apply `frame` (`SvgFrame`): file = (svg − origin) / unitsPerMm,
   Y negated when `yUp`, for emitted anchors, markers and focus. Tests: an anchor on a fixture with a frame and
   `yUp` comes out in file coordinates; a marker given in file coordinates is drawn at the right SVG position.
2. **Stage statuses.** Wherever a `StageStatus` or metrics outcome is labelled or coloured (record views), handle
   `accepted` ("accepted by owner", neutral-positive) and `stopped`.
3. **Drill-free layers** need no code here; once server 1 lands, regenerate the board-layer fixtures so the
   gallery matches what the server sends, and note the change.
4. `docs/contract-requests/viewers.md`: mark all three granted (rev 3).

## sim

1. **Load errors.** `list(project)` must not throw or drop an analysis whose `definition.json` or newest
   `result.json` is unreadable: return an `AnalysisSummary` with `loadError` (contracts), `definition` filled with
   what can be recovered (at least `{ id }` from the directory name, other required fields as empty placeholders),
   `stale: true`, `runCount` as counted. `sim.analyses` reports such an analysis as an error issue naming the
   file. Test: a directory with a truncated `definition.json` appears in `list` with `loadError` and fails the
   check with that message.
2. Confirmed as built (ruling): `AnalysisRun.log` is the file name `log.txt`; `analysis_rerun` does not keep its
   run as evidence (PLAN decision D9 records the question for the owner); `ltpsa`; per-quantity series. Delete
   the two matching "For the integrator" questions.
3. The TI AN-2020 citation for the copper-area correlation: add the PDF under `packages/knowledge/sources/` (raise
   it for knowledge if this package cannot) or soften the wording in `notes` to "empirical correlation; source not
   on file" until it is — a report must not cite a document nobody stored.

## report

1. **Stage statuses and outcomes.** The "Reviews" and "How it went" sections handle `accepted` (say "accepted by
   the owner after escalation", with the human decision as provenance) and metrics lines with `outcome:
   "stopped"` (cost counted in totals, listed as stopped attempts, not as stage results; today such lines are
   `pending`).
2. **Analysis load errors.** A summary with `loadError` becomes a "Proof" slide that says the analysis could not
   be read and why, and a `validateReport` problem — never a silent omission.
3. **Gate feedback.** If `gate/decision.json` round > 1 or feedback was given at the gate, the brief/gate slide
   lists it (read `feedback/*.json`; no new dependency).
4. The served-link form is now fixed in `docs/specs/web.md` (`/projects/<slug>/artifacts/<path>?anchor=<JSON>`,
   `library:<path>` for library files) — no change expected; delete the integrator question.

## kicad-lib

1. **Pad grid.** After knowledge 1, nothing in code should change (the builders read the grid) — re-run the tests
   and replace the notes' examples (4.95 → 4.96 etc.) with the new results; confirm `footprintFacts.summary` now
   reports datasheet values exactly for the SOIC-8 and 0603 fixtures.
2. **Changelog action for an interrupted first write.** Confirmed as built: `recordChange` on every write-tool
   call, action `update` when the file existed before the call. No change; delete integrator items 3 and 7.
3. **A model render for the server.** Export `renderModelGlb(input: { library: LibraryPaths; name: string; kicad:
   KicadRunner; outDir: string }): Promise<string>` — the footprint named `name` + its model on `previewBoard`,
   `kicad.boardGlb`, returning the GLB path — and `itemFrame(kind, fileText): SvgFrame | undefined` (the offset of
   the file origin from the top-left of the item's drawn bounding box, `yUp: true` for symbols), both built from
   code that already exists (`previewBoard`, the model/graphics readers). app passes them to the server
   (`modelGlb`, `itemFrame`). If the bounding box KiCad fits the export to cannot be reproduced exactly from the
   model (text extents), return `undefined` and say so in the notes — an absent frame is safe, a wrong one is not.
4. **Polarity naming in tool text.** `sym_create`'s description must state the `K`/`A`, `+`/`-` and pin-count
   rules (the refusal messages already do), so the model gets it right first time.
