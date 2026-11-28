# Wave-1 follow-ups

Small changes the four built packages need after plan revision 2 (integrator rulings, contract changes, and what
wave 2–4 specs now rely on). Each item says what to change, where, and how to prove it. None changes the wave
order. Contracts are already updated and all four packages still compile against them unchanged
(`npx tsc -b packages/kicad-core packages/kicad-runner packages/store packages/knowledge` is clean), so nothing
here is a build break — these are behaviour and API additions.

Do them before wave 2 starts; items marked **(blocks wave 2)** are imported by a wave-2 package.

---

## kicad-core

1. **`canonicalHash({ dropUuids: true })` must also ignore the root `(version N)`** (ruling 2).
   `packages/kicad-core/src/hash.ts`: add `"version"` to `WRITER_TAGS` (root-only, like `generator`). Update the
   doc comment and `docs/notes/kicad-core.md` ("`(version N)` is kept" → dropped; remove the open question under
   "For the integrator"). Test: a footprint text hashed before and after replacing `(version 20260206)` with another
   number gives the same hash; a nested `(version …)` (not at the root) still counts.
2. **Add the single library content hash (blocks wave 2: kicad-lib, parts; later verification).** New exports from
   `src/hash.ts` (or a new `src/library.ts`), re-exported from the index:
   ```ts
   /** canonicalHash(node, { dropUuids: true }) for a `(symbol "NAME" …)` list or a `(footprint "NAME" …)` root. */
   export function itemNodeHash(node: List): string;
   /** "symbol": text must be a `kicad_symbol_lib` with exactly one top-level `(symbol …)` (else throw naming the count);
    *  returns itemNodeHash of that node. "footprint": itemNodeHash of the root. */
   export function libraryItemHash(kind: "symbol" | "footprint", fileText: string): string;
   ```
   Test: take the `R` symbol node out of `Device.kicad_sym`; `itemNodeHash(node)` equals `libraryItemHash("symbol",
   composeSymbolLibrary([node]))` and equals the hash of the same node found inside a two-symbol composed library
   via `symbolNodes`. A KiCad-saved footprint has the same `libraryItemHash` before and after
   `fp upgrade --force`.
3. **Add symbol-library composition (blocks wave 2: parts, kicad-lib).**
   ```ts
   export function symbolNodes(libraryText: string): List[];                // top-level (symbol …) children, file order
   export function composeSymbolLibrary(symbols: readonly List[]): string;  // (kicad_symbol_lib (version KICAD_FORMAT.symbolLib)
                                                                            //  (generator "eisler") (generator_version "10.0") …), sorted by name
   ```
   Throws on duplicate symbol names. Does not add `(embedded_fonts no)` at library level unless `sym upgrade
   --force` shows KiCad does (check, and match KiCad). Test: compose two stock symbols, `kicad-cli sym export svg`
   accepts the file, and `sym upgrade --force` changes only the `generator` line.
4. **Export the default net class.** `export function defaultNetClass(overrides?: Record<string, unknown>):
   Record<string, unknown>` returning the 17-field class `newProject` already writes (kicad-pcb must write complete
   classes; today callers reach into `newProject("x").net_settings.classes[0]`). One-line test.
5. Notes: record the three additions with one example each.

## kicad-runner

1. **Point anchors carry the item uuid** (approved contract request; contracts `Anchor` point now has `uuid?`).
   `src/reports.ts`: when a violation has a position, emit `{ kind: "point", x, y, sheet?, uuid }` with the first
   item's uuid. `checkData()` stays. Test: an ERC issue on the demo has `anchor.uuid` equal to
   `checkData(result).violations[i].items[0].uuid`.
2. **`ReleaseManifest` and `ReleaseRole` moved to contracts** (`@eisler/contracts` `project-files.ts`; fields are
   `readonly`, `warnings` included). `src/types.ts`: delete the local definitions and
   `export type { ReleaseManifest, ReleaseRole } from "@eisler/contracts"`. `src/release.ts` builds mutable local
   arrays and returns them as the contract type. No behaviour change.
3. **`boardSvg` without the drawing sheet in file coordinates (blocks wave 2: server).** Add
   `drawingSheet?: boolean` (default `false`) to the `boardSvg` options and pass `--exclude-drawing-sheet`
   whenever it is false — today that flag is only sent together with `--fit-page-to-board`. Test on the demo with
   `{ layers: ["Edge.Cuts"], fitToBoard: false }`: the SVG keeps the full-page `viewBox` (`0 0 297.0022 210.0072`),
   contains no title-block text, and its path data starts at the board's file coordinates (73.66, 40.64). If
   `--exclude-drawing-sheet` turns out to change the viewBox without `--fit-page-to-board`, report it in the notes
   and keep the sheet (the server needs file coordinates more than it needs a clean sheet).
4. **`render_schematic`, `render_board`, `render_board_3d` take `out`.** Optional project-relative output path,
   accepted only under `report/assets/` or `.eisler/renders/` (no `..`, no absolute path, must end in `.png`);
   default `.eisler/renders/<tool>-<short hash of arguments>.png` (`ProjectPaths.renders`). When the file is under
   `report/assets/` list it in `ToolResult.changed`. Because the tool can now write into the project, keep
   `effect: "read"` (it changes no design file; every role may render) and say so in the description. Test: a
   render into `report/assets/x.png` exists; `out: "kicad/x.png"` is refused.
5. **Check definitions set `stageKey`** on their `CheckResult` from `CheckContext.stageKey` (contracts
   `CheckResult.stageKey?`; the harness fills `iteration`). One line in `src/checks.ts`.
6. **`release_build` and `release()`**: no code change — `commit` stays `null` unless the caller passes one; the
   harness stamps it after the release stage's commit (PLAN §4). Update the tool description to say so, and the
   notes ("Decisions": the harness patches the manifest and tags). Note also in the release-layout section that
   `status-report.json` (verification) and `bom/bom.json` (parts) are added to the directory afterwards, are not in
   the manifest or the zip, and are removed by a rebuild.
7. Approved as built, no change: parity entries raised to `error`; nullable `BoardStats`; the extra `Netlist`
   component fields; `kicad.drc` refilling zones in `routing` and `release`. `kicad.parity` stays registered but
   no stage names it any more (PLAN §3.2).

## store

1. **Ignore `.cache/` in the library repository** (ruling 5; verification and kicad-lib render there).
   `src/workspace.ts`: `LIBRARY_GITIGNORE = ["db/", ".cache/", TEMP_FILE_GITIGNORE]`. Existing workspaces pick it
   up on the next `initWorkspace` (the `.gitignore` merge already exists). Test: a file under `library/.cache/`
   does not make `isDirty()` true and is not committed by a default `commit()`.
2. **The first library commit writes its changelog line** (ruling 5; PLAN §5.1 "one commit + one line").
   `initWorkspace`: when it creates the library repository, append to `library/changelog.jsonl` *before* the first
   commit: `{ "at": <now ISO>, "commit": null, "action": "create", "subject": "library", "summary": "library
   created", "by": { "role": "harness" } }` (contracts `LibraryChange`) and include the file in `library: create`.
   Idempotent: nothing is appended when the repository already has a commit. Test: after `initWorkspace` the file
   has exactly one line and `log({ path: "changelog.jsonl" })` has one commit; a second call adds nothing.
3. **New directories from contracts.** `libraryPaths` now has `evidence`; `projectPaths` has `renders`
   (`.eisler/renders`). `initWorkspace` creates `library/evidence/`; `initProject` creates `.eisler/renders/` and
   `reviews/`. (If `initWorkspace` iterates over `libraryPaths` values this may already happen — check.)
4. **`CommitInfo` now carries `role` and `model`** in contracts. `StoreCommitInfo` becomes an alias of
   `CommitInfo` (keep the export so nothing breaks); `log()` is unchanged.
5. **`eisler.config.json` is owned by `app`** (ruling 5). No code change; in `docs/notes/store.md` replace the
   open question with that statement.
6. **Manifest rule for the release additions**: add `release/*/status-report.json` → kind `other` with title
   "Library status report" (it currently falls through to `other` with the file name as title — a title is the
   only change), and make sure `reviews/*/package.md` (the stable copy, one level up from the iteration copies) is
   classified `review-package` and `reviews/*/responses.json` / `reviews/*/*/responses.json` as `review`
   (the existing `reviews/**/package.md` and `reviews/**.json` rules should already do this — add a test line).

## knowledge

1. **Checklists by item class (needed by verification, wave 3 — B2).** Add `exempt?: ItemClass[]` to
   `ChecklistItem` and a second parameter `checklist(kind, itemClasses?: ItemClass[])` that leaves out items whose
   `exempt` includes any given class. In `content/checklists/symbol.json` mark every `needsDatasheet: true` item
   `exempt: ["power-symbol"]`, and make sure the power-symbol subset has at least these `needsDatasheet: false`
   items: the pin is a single power pin of the right electrical type with the net name as pin name and value;
   reference prefix `#PWR` (or `#FLG`); the symbol passes lint. `kb_checklist` takes an optional `itemClass`.
   Test: `checklist("symbol", ["power-symbol"])` is non-empty and has no `needsDatasheet` item;
   `checklist("symbol")` is unchanged.
2. **Prompts and briefs for the revised flow** (`content/prompts/**`; text only, the brief test that every named
   tool/section id exists must be extended with the tool list in PLAN §7):
   - generator role prompt and every stage brief: keep one review package at `reviews/<stageKey>/package.md`
     citing decision ids (`D-…`); answer each blocking finding in `reviews/<stageKey>/responses.json`
     (`FindingResponse[]`: `critic`, `iteration`, `findingId`, `action: "fixed" | "deviation"`, `note`,
     `decisionId` for a deviation). Remove any mention of writing into an iteration directory.
   - both critic role prompts: "from the second iteration you are shown your own earlier blocking findings with
     the generator's response to each — confirm it is fixed, accept the deviation, or restate it with reasons; do
     not raise a settled point again".
   - `intake`: the file shapes are `SpecAssumption[]`, `IntakeQuestion[]` (≤ 3, each with `default` and
     `impact`), `FeatureEntry[]`.
   - `concept`: `components.json` is `ConceptComponent[]`; price, stock and datasheets are **never from memory** —
     `source_fetch` a page, then `parts_add_offer` with the evidence id and a quote from the page;
     `datasheet_add` with a URL; a page that cannot be fetched is reported, not worked around.
   - `concept-integration`: `budgets.json` is `Budgets` (cost vs target, area required vs available with its
     basis, thermal analyses); gate items may name a `feature`.
   - `schematic`: power symbols are library items without a part — `sym_create` with `power: true`,
     `library_verify`, then `library_sync` with `extraSymbols`.
   - `pcb-setup`: fab rules are applied by `pcb_set_rules` in two halves; any extra custom rule must be
     conditional (an unconditional one silences the net classes).
   - `release`: the order `release_build` → `parts_record_release` → `status_report_write`.
   - `report`: images go to `report/assets/` through the `out` parameter of the `render_*` tools.
   - `report-critic` role prompt: it is the blind critic of the `report` stage and finishes with `submit_review`.
   - tool names as PLAN §7 lists them (new: `source_fetch`, `parts_record_release`, `status_report_write`,
     `run_checks`, `view_image`; gone from stage 7: the `kicad.parity` check).
3. **Octopart leftovers.** `docs/notes/knowledge.md` line 4–5 ("`docs/specs/knowledge.md` K1 still describes the
   superseded Octopart digest") is no longer true — the spec is updated; delete the sentence and the matching
   "For the integrator" item. The `octopart-style-guide` entry in `sources/sources.json` (status `not-read`) may
   stay as a record of why it is not used.
4. Accepted as built, no change (ruling 6): symbol origin at the body centre; SMD origin at the body centre,
   through-hole at pad 1; descriptive KiCad-style footprint names; silkscreen 0.15 mm; IEC 60617 shapes with
   R/C/U/J/Q prefixes; the most-conservative AdvancedPCB profile across facilities with the one derived value
   marked `internal` and `stackups` empty.
