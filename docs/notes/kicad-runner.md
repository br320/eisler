# kicad-runner — notes

Package `@eisler/kicad-runner` (`packages/kicad-runner/`). The only package that starts KiCad. Status: spec
implemented; all six acceptance items pass against KiCad 10.0.5 (see "Verified"). Review findings of wave 1 are
resolved (see `docs/reviews/kicad-runner.md`, "Resolution", and "Changes after review" below). The revision-2
follow-ups of `docs/notes/wave1-followups.md` are applied (see "Changes after plan revision 2"), and so are the
revision-3 follow-ups of `docs/notes/wave2-followups.md` (see "Changes after plan revision 3"). Harness v2
(2026-11-30, review R12 / R14): the `kicad.silkscreen` check with a content-keyed DRC memo shared by the DRC
checks, and `rasterize(…, { colors })` for palette PNGs (see "Changes for harness v2").

## What exists

| File | Holds |
|---|---|
| `src/runner.ts` | `createKicadRunner()` — every typed KiCad call, the sandbox rule, the queue, output verification |
| `src/process.ts` | `runProcess` (spawn, timeout, abort), `JobQueue`, `CommandResult`, `KicadError` |
| `src/paths.ts` | repo-root discovery, symlink-resolving sandbox check |
| `src/reports.ts` | ERC/DRC JSON → `CheckResult`; `ViolationDetail`, `checkData()`, `filterViolations()` |
| `src/netlist.ts` | `kicadxml` → `Netlist` (small built-in XML reader, no dependency) |
| `src/rasterize.ts` | PDF/SVG → PNG, `pdfPageCount` |
| `src/release.ts` | `buildRelease`, manifest helpers (`copperLayers`, `gerberLayer`, `hashInputs`, `newestManifest`) |
| `src/checks.ts` | `checks`, `createChecks(runner?)`, the `release.complete` logic |
| `src/tools.ts` | `toolPackage`, `createToolPackage(runner?)` |
| `src/corpus.ts` | `kicadCorpus()` |
| `test/runner.test.ts` | the acceptance list, the review regressions and the revision-2/3 follow-ups, on copies of the stock `pic_programmer` demo (~75 s) |

Third-party dependency added: `fflate@0.8.2` (pure JS zip), installed with
`npm install -w packages/kicad-runner fflate@0.8.2 --save-exact`.

## Public API, one example each

```ts
import { createKicadRunner, checks, toolPackage, createChecks, createToolPackage, kicadCorpus, checkData, KicadError } from "@eisler/kicad-runner";

const kicad = createKicadRunner();                 // options: repoRoot, cli, python, timeoutMs, concurrency, sandboxRoot, scratchDir
await kicad.version();                              // "10.0.5"; throws KicadError when major < 10
await kicad.run(["pcb", "export", "ipcd356", "-o", out, board]);   // raw CommandResult; exit code NOT judged

const erc = await kicad.erc(sch, { reportFile: "/abs/erc.json", relativeTo: project.root });   // CheckResult
const drc = await kicad.drc(pcb, { parity: true, ignoreUnconnected: false, refillZones: false, outDir: dir });
checkData(drc)?.violations;                         // ViolationDetail[] — every item with uuid and x/y in mm
await kicad.loadCheck(pcb);                         // checkId kicad.pcb-loads / kicad.sch-loads

await kicad.refillZones(pcb);                       // modifies the board
await kicad.upgrade(file, { force: true });         // .kicad_sch | .kicad_pcb | .kicad_sym | .kicad_mod | *.pretty dir, in place

const netlist = await kicad.netlist(sch);           // { components[], nets[] }; component: ref, value, footprint, libId, sheetPath,
                                                    //   sheetUuidPath, uuid (first unit), unitUuids[], footprintPath,
                                                    //   dnp, excludeFromBom, excludeFromBoard, fields — see "netlist flags"
await kicad.spiceNetlist(sch, "/abs/x.cir");
await kicad.bom(sch, "/abs/bom.csv", { fields: ["Reference", "Value", "IPN", "${DNP}"], labels: ["Ref", "Value", "IPN", "DNP"], groupBy: [] });
await kicad.bom(sch, "/abs/populated.csv", { fields: ["Reference"], excludeDnp: true });   // --exclude-dnp: DNP parts left out
const stats = await kicad.boardStats(pcb);          // { hasOutline, widthMm, heightMm, areaMm2, minTrackWidthMm, minClearanceMm, minDrillMm, thicknessMm, raw }
                                                    //   every field except hasOutline/thicknessMm/raw can be null — see "boardStats nulls"

await kicad.schematicSvg(sch, outDir);              // [{ sheet: "/", file }, { sheet: "pic_sockets", file }]
await kicad.schematicPdf(sch, "/abs/sch.pdf");
await kicad.boardSvg(pcb, "/abs/b.svg", { layers: ["F.Cu", "Edge.Cuts"], fitToBoard: true, mirror: false, blackAndWhite: false });
await kicad.boardSvg(pcb, "/abs/edge.svg", { layers: ["Edge.Cuts"] });   // full-page viewBox, no sheet frame: SVG units = board file mm
                                                    //   drawingSheet: true plots the frame and title block (default false)
await kicad.boardSvg(pcb, "/abs/paste.svg", { layers: ["F.Paste"], drillMarks: false });   // no pad/via holes — see "Drill marks"
await kicad.boardPdf(pcb, "/abs/b.pdf", { layers: ["F.Fab", "Edge.Cuts"], mirror: false, drawingSheet: true });
await kicad.boardRender(pcb, "/abs/top.png", { side: "top", width: 1600, height: 900, rotate: "-45,0,45" });
await kicad.boardGlb(pcb, "/abs/b.glb");
const step = await kicad.boardStep(pcb, "/abs/b.step");   // { file, warnings: ["Cannot use VRML models …"] }
await kicad.symbolSvg(symLibOrDir, outDir, { symbol: "R" });         // ["…/R_unit1.svg"]
await kicad.footprintSvg(prettyDir, outDir, { footprint: "TO-92", layers: ["F.Cu", "F.SilkS"] });
await kicad.rasterize("/abs/sch.pdf", "/abs/p1.png", { dpi: 150, page: 1 });   // also .svg
await kicad.rasterize("/abs/b.svg", "/abs/b.png", { dpi: 846.5, colors: 256 }); // palette PNG, about a third of the bytes (ImageMagick)

const manifest = await kicad.release(project, "A");   // ProjectPaths → release/A/; contracts ReleaseManifest, commit: null
                                                    //   ({ commit } is still accepted; the harness stamps it instead, see Decisions)

checks;        // CheckDefinition[]: kicad.sch-loads, kicad.pcb-loads, kicad.erc, kicad.drc, kicad.drc-placement, kicad.parity, kicad.silkscreen, release.complete
toolPackage;   // kicad_erc, kicad_drc, render_schematic, render_board, render_board_3d, release_build
               //   e.g. render_board { layers: ["F.Cu"], out: "report/assets/top-copper.png" } — see "Render tools"
createChecks(kicad); createToolPackage(kicad);      // same, bound to a runner you configured (app composition, tests)
kicadCorpus(); // { app, symbols, footprints, models3d, templates } or undefined
```

`ReleaseManifest` and `ReleaseRole` are the `@eisler/contracts` types (`project-files.ts`, all fields `readonly`),
re-exported from this package for convenience.

`checks` and `toolPackage` use one shared default runner, created on first use (so importing the package does
not need `bin/` to exist). The app should prefer `createChecks(runner)` / `createToolPackage(runner)` with its own
runner so that everything shares one queue.

### CheckResult shape for ERC/DRC

- One `CheckIssue` per violation: `code` = KiCad `type`, `message` = description + item descriptions,
  `at.path` = the schematic/board path (relative to `relativeTo` when given, else absolute),
  `at.anchor` = `{ kind: "point", x, y, sheet?, uuid? }` in mm (ERC `sheet` is KiCad's human path, `/` or
  `/pic_sockets/`; `uuid` is the first item's uuid, equal to `checkData(result).violations[i].items[0].uuid`, absent
  only if KiCad gave the item none); falls back to `{ kind: "uuid" }` or `{ kind: "artifact" }` when a violation has
  no position.
- `data` is `KicadCheckData`: `{ kicadVersion, report, violations: ViolationDetail[] }`, **index-aligned with
  `issues`**. Each `ViolationDetail` has `list` (`erc | violations | unconnected_items | schematic_parity`), every
  item's `uuid` and position. Use this (via `checkData()`) for DRC deltas keyed on uuids.
- `status`: `fail` iff an unexcluded error exists; `error` when KiCad could not start, timed out, could not load
  the file, wrote no readable report, or could not run a requested parity comparison (one issue, code
  `kicad-could-not-run`, with KiCad's output). Checks never throw for violations, a failed spawn or a timeout.
  They *do* throw for a path outside the sandbox (spec: reject before KiCad starts) and for an aborted `signal`.
- **Parity entries are errors.** Every unexcluded `schematic_parity` violation is raised to severity `error`
  (issue and `ViolationDetail`), with KiCad's own severity kept in `ViolationDetail.reportedSeverity` and named in
  the issue message. So `kicad.parity`, `kicad.drc`, `kicad.drc-placement`, `drc({ parity: true })` and the
  `kicad_drc` tool all fail when board and schematic differ. To accept a difference, exclude it in KiCad.
- **Silkscreen items are errors in `kicad.silkscreen` only** (see below); in every other result they keep KiCad's
  severity (warning in an Eisler project), so `kicad.drc` still passes with them.

### `kicad.silkscreen` (harness v2, 2026-11-30)

- Fails on every unexcluded `silk_overlap` (silk over silk), `silk_over_copper` (KiCad: "Silkscreen clipped by
  solder mask", i.e. silk over a pad opening), `silk_edge_clearance`, `text_height` and `text_thickness` item
  (`SILKSCREEN_TYPES` in `src/checks.ts`). Each is raised to `error` with `reportedSeverity` kept; the message starts
  with the references named in KiCad's item texts (`J1: Silkscreen clipped by board edge — Segment on Edge.Cuts;
  Segment of J1 on F.Silkscreen (KiCad severity: warning)`), board-level texts have none. Point anchors as for DRC.
  Summary: `246 silkscreen problem(s) (silk_edge_clearance ×5, silk_over_copper ×106, silk_overlap ×135); most
  involved: J1 ×10, L1 ×9, J2 ×8, … Move or hide reference texts (pcb_move_ref_text) …`.
- **Reuses a DRC run.** `createChecks(runner)` keeps a small memo (4 entries) of the DRC results of `kicad.drc`,
  `kicad.drc-placement`, `kicad.parity` and its own, keyed by the SHA-256 of board + `.kicad_pro` + `.kicad_dru`
  content. A run that refills zones (`kicad.drc` in routing / release) saves the board, so its result is filed under
  the content after the run; a run still in progress is found by the content before it, so the checks may also run
  in parallel. Without a matching run it runs DRC itself (`parity: false`, unconnected items left out) into
  `.eisler/kicad/kicad.silkscreen.json`; with one, `rawReport` points at that check's report. Content-keyed, so it
  cannot return a result of other files; the schematic is not in the key because the silkscreen items do not
  depend on it. A `status: "error"` DRC result is never kept, and `kicad.silkscreen` says `error` when DRC could
  not run.
- Check definitions write the raw report to `<project>/.eisler/kicad/<checkId>.json` and set
  `rawReport: ".eisler/kicad/<checkId>.json"`. The agent tools write `tool-erc.json` / `tool-drc.json` there.
- Every check definition (all seven) sets `CheckResult.stageKey` from `CheckContext.stageKey`; the harness fills
  `iteration`. Results from `runner.erc()` / `drc()` / `loadCheck()` called directly have no `stageKey`.

### Render tools (`render_schematic`, `render_board`, `render_board_3d`)

- Each takes an optional `out`: a project-relative `.png` path under `report/assets/` or `.eisler/renders/`
  (the prefixes come from `ProjectPaths.report` + `/assets` and `ProjectPaths.renders`). An absolute path, a `..`
  segment, another directory or another extension is refused with `isError: true` and text starting
  `out must be a project-relative .png path …` before KiCad starts.
- Default: `.eisler/renders/<tool>-<10 hex of sha256 over the resolved arguments>.png`, so the same call overwrites
  the same file and different arguments never collide. The arguments hashed are the ones after defaults
  (`render_board`: layers, mirror, dpi; `render_schematic`: page, dpi; `render_board_3d`: side, rotate); `out` is not
  part of the hash.
- `render_schematic` without `page` writes one file per page and puts `-<page>` before `.png`
  (`out: "report/assets/sch.png"` → `sch-1.png`, `sch-2.png`); with `page` it writes exactly `out`.
- Files under `report/assets/` are listed in `ToolResult.changed`; files under `.eisler/renders/` are not.
- Intermediate files (the schematic PDF, the board SVG) always go to `.eisler/renders/<tool>-<hash>.pdf|svg`.
- `effect` stays `"read"`: the tools write an image, never a design file, so every role may render. The
  descriptions say so. (Before revision 2 the files went to `.eisler/kicad/renders/` under fixed names.)

### Release layout (`release/<revision>/`)

```
gerbers/   <kicad project name>-<layer>.g*  + <name>-job.gbrjob     role gerber (with `layer`) / job
drill/     <name>-PTH.drl, -NPTH.drl, -PTH-drl_map.pdf, -NPTH-drl_map.pdf                     role drill
assembly/  <slug>-pos.csv (mm, both sides)                          role position
           <slug>-assembly-top.pdf (F.Fab+Edge.Cuts), -bottom.pdf (B.Fab+Edge.Cuts, mirrored)  role assembly-drawing
drawings/  <slug>-fab.pdf (Edge.Cuts+Dwgs.User+Cmts.User with drawing sheet)                   role fab-drawing
           <slug>-schematic.pdf                                     role schematic-pdf
3d/        <slug>.step (role step), <slug>.glb, <slug>-top.png, <slug>-bottom.png             role render
bom/       <slug>-bom.csv   Refs,Qty,Value,Footprint,IPN,MPN,Manufacturer,DNP                  role bom
netlist/   <slug>.d356                                              role netlist
<slug>-<revision>.zip   everything above, not the manifest          role archive
manifest.json           ReleaseManifest; `files[].path` and `inputs[].path` are project-relative
```

Two files are added to the directory afterwards by other packages: `status-report.json` (verification) and
`bom/bom.json` (parts, `parts_record_release`). They are not in the manifest and not in the zip, so
`release.complete` does not look at them — and a rebuild (`release_build` / `release()` for the same revision)
replaces the whole directory and removes them; those tools must then run again.

`release.complete` issue codes: `no-release`, `unreadable-manifest`, `missing-role`, `missing-file`, `empty-file`,
`file-changed`, `missing-copper-layer`, `input-missing`, `input-changed`. "Newest" manifest = greatest `createdAt`
among readable manifests; a `manifest.json` that is not valid JSON or lacks `createdAt`/`revision`/`files`/`inputs`
fails the check with `unreadable-manifest` (whichever revision it belongs to).

`manifest.warnings` (optional `readonly string[]`, part of the contract type) lists problems KiCad reported
for a file it still wrote — today the STEP export (`"STEP export: Cannot use VRML models…"`: those bodies are absent
from the STEP). `release_build` repeats them in its text.

### boardStats nulls

- `hasOutline: false` and `widthMm`/`heightMm`/`areaMm2` = `null` when `Edge.Cuts` has no closed outline (KiCad
  reports `"has_outline": false, "width": null`). This is data, not an exception: `pcb.outline` can ask for it.
- `minTrackWidthMm`, `minClearanceMm`, `minDrillMm` = `null` when there is nothing to measure. KiCad prints
  `"2147.4836 mm"` (INT_MAX nm) in that case; any value >= 2147.48 mm is treated as that placeholder. A board with
  no tracks yet (every stage before routing) gives `null` for track width and clearance — "no minimum", never a
  number to compare with a fab limit.

### netlist → board footprint link

A board footprint's `(path "…")` equals `component.footprintPath` = `sheetUuidPath + uuid`, verified against the demo
board for a root-sheet multi-unit part (`U2`, `/…442a4d59`) and a sub-sheet part (`C6`,
`/…4804a5e2/…442aa12b`). `uuid` is the first unit's uuid (KiCad links the footprint to that one); `unitUuids` has
all placed units in KiCad's order. `sheetUuidPath` is `/` on the root sheet, `/<sheet symbol uuid>/…/` below.

### netlist flags

Each component has `dnp`, `excludeFromBom`, `excludeFromBoard` (always present, `false` when unset). They mirror the
symbol's `(dnp yes)`, `(in_bom no)`, `(on_board no)`. A part with `excludeFromBoard` **is still in the netlist**,
with its footprint name and its nodes in `nets` — a consumer that builds the board must skip it itself. There is no
`power` flag: KiCad leaves power symbols (`#PWR…`, `#FLG…`) out of the netlist entirely, so no component is one.

### Drill marks

`boardSvg` / `boardPdf` take `drillMarks?: boolean`, default `true` (KiCad's default, unchanged output). KiCad
draws a filled circle for every pad and via drill on **every** plotted layer, even one with nothing else on it.
`drillMarks: false` passes `--drill-shape-opt 0` and removes them: use it for per-layer SVGs that are stacked or
measured. Copper then shows pads as solid shapes, without the hole.

## Decisions and why

- **Outputs prove success, not exit codes.** Every single-file export deletes the target first, runs KiCad, then
  requires a non-empty file. Multi-file exports (`schematicSvg`, `symbolSvg`, `footprintSvg`) take the file list from
  the paths KiCad prints (`Plotted to '…'`) and require each to exist — so stale files from earlier runs in the same
  directory are never returned. STEP and GLB accept a non-zero exit code when the file was written.
- **Anchor is a point that carries the first item's uuid.** The contract request was approved (point anchors have
  `uuid?`), so tools can act on the item without reading `data`. Every item of a violation (KiCad reports up to
  two) is still only in `data.violations[i].items`.
- **`reportFile` / `relativeTo` / `signal` options** on `erc`/`drc` are additions to the spec's signature: checks need
  an exact report name (`<checkId>.json`), project-relative issue paths, and the context's abort signal.
- **`sandboxRoot` option** (default `$HOME`, `null` disables): the rule is a property of the Flatpak build; a native
  KiCad on a Raspberry Pi with a workspace outside `$HOME` would otherwise be unusable.
- **`boardPdf` got `mirror` and `drawingSheet`** (needed by the release's bottom assembly drawing and fab drawing).
- **`boardSvg` drops the drawing sheet unless `drawingSheet: true`**, with or without `fitToBoard` (before revision 2
  the full-page plot always had the frame). The server needs SVGs in file coordinates without a title block.
- **`kicad.drc` refills zones in stages `routing` and `release`** (`context.stageKey`), per the spec's "only the
  routing/release stages ask for it". This means that check can modify the board file. Refill is idempotent
  (below), and `release()` refills too, so `release.complete` stays green after `kicad.drc` in the release stage
  (tested). `kicad.drc-placement`, `kicad.parity` and the `kicad_drc` tool never refill.
- **`kicad.drc-placement` and `kicad.parity` each run DRC themselves**: ~1.2 s each on the demo (1.4–7 s on the
  run's 1.5 MB board). Only `kicad.silkscreen` reads a stored run, and only one keyed on the *content* of the files
  DRC reads (harness v2: the run's placement gate would otherwise run DRC twice for one board). The earlier worry —
  a cache keyed on file state returns stale results — does not apply to a content hash.
- **Silkscreen is a check of its own, not a severity change.** Raising the silk rules to `error` in the project
  file would make every edit's DRC delta and `kicad.drc` in routing fail on them too; a separate check lets the
  integrator put it at the placement exit (review R12) and decide per stage.
- **Palette PNGs on request** (`rasterize(…, { colors })`): measured on the run's board, a 256-colour PNG without
  dithering is a third of the size of KiCad's antialiased full-colour plot and looks the same (compared side by
  side at 1:1). Only `pcb_render` (kicad-pcb) asks for it; `render_board` and `render_schematic` are unchanged.
- **BOM grouping is `IPN, Value, Footprint, ${DNP}`**, not `IPN` alone: with `IPN` alone every part without an IPN
  collapses into one line (the demo has none). For a design where every part has an IPN the result is the same.
- **Release is built in `release/.<revision>.building/` and renamed into place** once every file and the manifest
  exist; the old `release/<revision>/` is removed only then. A second run cannot leave files from the first, a failed
  rebuild keeps the previous release, and a failed new revision leaves no directory behind. Directories starting with
  `.` under `release/` are ignored by `release.complete`. The zip uses a fixed entry time, so it is byte-identical
  whenever its contents are.
- **Parity entries are raised to errors in the runner**, not left to project severities: KiCad's default for every
  parity rule is `warning`, so with "warnings do not fail" the parity gate could never fail. This deviates from the
  spec sentence "severity as reported" for that one list; `reportedSeverity` keeps the original. The alternative
  (project template sets the five parity rules to `error`) would depend on every project file staying that way.
- **The zip does not contain `manifest.json`** (the manifest records the zip's hash, so it cannot be inside it).
- **Gerber `layer` comes from the X2 `TF.FileFunction` attribute** in each file, not the file name: KiCad names
  gerbers after the *user* layer name (`pic_programmer-top_layer.gtl`), which is free text.
- **`release_build` records `commit: null`; the harness stamps it.** The commit that holds the release's inputs does
  not exist until the release stage is committed, so the harness patches `manifest.json` and tags after that commit
  (PLAN §4). `release()` still accepts `{ commit }` and writes it verbatim, but nothing in the system passes one.
  Patching the manifest does not disturb `release.complete`: the manifest is not hashed and is not in the zip.
- **`loadCheck`** uses `sch erc` (schematic) and `pcb export stats` (board) into scratch — the cheapest commands
  that fail with exit 3 on a file KiCad cannot parse.
- **`python` option is accepted but unused**: nothing needed `bin/kicad-python`; zone fill works through the CLI.
  No `python()` method is exposed.
- Scratch files go to `<repoRoot>/.tmp/kicad-runner/run-*` (git-ignored by the root `.tmp/` rule) and are removed
  after each call.

## Facts discovered (KiCad 10.0.5)

- ERC JSON says `"coordinate_units": "mm"` but positions are in units of 100 mm; the runner multiplies by 100.
  DRC positions are true mm. If a later KiCad fixes this, the ERC acceptance test (anchors inside the A4 sheet)
  fails — that is the alarm.
- ERC JSON: `sheets[] { path, uuid_path, violations[] }`; DRC JSON: top-level `violations`, `unconnected_items`,
  `schematic_parity`. Violation: `{ type, severity, description, items[] { description, pos {x,y}, uuid } }`. The
  runner treats `excluded: true` or severity `exclusion` as excluded. **ERC exclusions verified by the reviewer**:
  an entry in `.kicad_pro` → `erc.erc_exclusions` yields the violation with `"excluded": true`, an extra
  `"comment"` key and severity still `"warning"` (never the string `"exclusion"`); counts came out
  `{ warning: 43, excluded: 1 }`. A DRC exclusion has not been observed.
- **Schematic parity defaults to `warning`** for all five rules (`missing_footprint`, `extra_footprint`,
  `net_conflict`, `duplicate_footprints`, `footprint_symbol_mismatch`; see the demo `.kicad_pro`). Changing one
  symbol reference `R1` → `R?` gives `missing_footprint` + `extra_footprint`.
- **`pcb drc --schematic-parity` with no readable schematic netlist exits 0** with an empty `schematic_parity` list
  and prints `Failed to fetch schematic netlist for parity tests.` / `Schematic parity tests require a fully
  annotated schematic.` on stderr (seen with the `.kicad_sch` missing). The runner turns that into
  `status: "error"` whenever parity was requested. An existing but unparsable schematic exits 255 instead.
- `kicadxml` netlist flags: a `<comp>` gets value-less children `<property name="dnp"/>`,
  `<property name="exclude_from_bom"/>`, `<property name="exclude_from_board"/>` (presence = set; verified by
  editing `(dnp no)` → `(dnp yes)`, `(in_bom yes)` → `(in_bom no)`, `(on_board yes)` → `(on_board no)` on `R1`–`R3`
  of the demo). The same element name carries `Sheetname`, `Sheetfile` and `ki_fp_filters` with a `value`. An
  `on_board no` part stays in `<components>` and in its nets. **Power symbols are not in the netlist at all**: the
  demo schematic has 47 `#PWR` instances and the export has 63 components, none with a `#` reference.
- `sch export bom --exclude-dnp` drops DNP parts. A part with `(in_bom no)` is dropped from the BOM with or without
  it.
- `pcb export svg|pdf --drill-shape-opt N`: 0 = no shape, 1 = small, 2 = actual (default), as `--help` says and as
  measured on the demo: `F.Paste` alone is 13.1 kB with 245 `<circle>` and 0.7 kB with none at 0; `F.Cu` goes from
  349 to 98 `<circle>` (the 98 are round pads). Passing 2 explicitly gives the default output.
- `kicadxml` netlist: `<comp>` has `<sheetpath names="/pic_sockets/" tstamps="/<sheet uuid>/"/>` and
  `<tstamps>` with one uuid per placed unit separated by spaces (4 for the demo's `U2`).
- Without `--exit-code-violations`, ERC/DRC exit 0 whatever they find. A missing or unparsable file exits 3 with
  `Failed to load schematic` / `Failed to load board: …` and writes no report.
- `sch erc` on a copy of a schematic needs the `.kicad_pro` with the same base name beside it, or the severities
  differ (PLAN §2.2).
- Deleting the first `(wire …)` of the demo schematic gives exactly one `pin_not_connected` error.
- `--refill-zones --save-board` rewrites the demo board once (hash changes), then is stable: a second refill
  leaves the file byte-identical.
- Gerber names use the user layer name from `(layers …)`: `<name>-top_layer.gtl`, `-bottom_layer.gbl`,
  `-F_Mask.gts`, `-F_Paste.gtp`, `-F_Silkscreen.gto`, `-Edge_Cuts.gm1`, `<name>-job.gbrjob`. X2 function strings:
  `Copper,L1,Top` / `Copper,Ln,Bot` / `Copper,Lk,Inr`, `Soldermask,Top`, `Paste,Top`, `Legend,Top`, `Profile,NP`.
- Drill: `<name>-PTH.drl`, `<name>-NPTH.drl`, `<name>-PTH-drl_map.pdf`, `<name>-NPTH-drl_map.pdf`.
- `sym export svg` writes `<Symbol>_unit<N>.svg` (one per unit); `fp export svg` writes `<Footprint>.svg`;
  `sch export svg` writes `<root>.svg` and `<root>-<sheetname>.svg`.
- `pcb export stats --format json`: numbers are strings with units (`"160.0200 mm"`, `"15851.581 mm²"`) under
  `board`; also `pads`, `vias`, `components`, `drill_holes`. Minimums with nothing to measure are
  `"2147.4836 mm"`; without a closed outline `has_outline` is false and `width`/`height`/`area` are JSON `null`.
- `sch export bom`: generated columns are `${QUANTITY}`, `${DNP}`, `${ITEM_NUMBER}`; unknown fields export as empty.
- `sym upgrade [--force] file` and `fp upgrade [--force] dir.pretty` work in place without `-o`. `fp upgrade` on a
  single `.kicad_mod` fails (exit 4, "Output path must be specified…"), so the runner upgrades it inside a scratch
  `.pretty` and copies it back. All upgrades are stable on the second run.
- `pcb render` uses `-h` for both help and height; use `--width` / `--height`.
- `pcb export pdf|svg --mode-single` overlays the listed layers in one page/file.
- `pcb export svg --exclude-drawing-sheet` without `--fit-page-to-board` keeps the page as the viewBox
  (`0.0000 0.0000 297.0022 210.0072` for the A4 demo — note the four decimals) and path data in board file
  millimetres (the demo outline starts at `M73.6600 40.6400`). Size drops from 79 kB to 13 kB for `Edge.Cuts`
  alone. Board graphics never produce `<text>` elements (text is stroked paths); the 33 `<text>` elements of the
  full plot all belong to the title block. An `Edge.Cuts`-only plot still contains small `<circle>` drill marks
  unless `drillMarks: false`.
- Killing `bin/kicad-cli` (SIGTERM on timeout/abort) leaves no KiCad process behind under Flatpak.
- Templates corpus: `/var/lib/flatpak/runtime/org.kicad.KiCad.Library.Templates/<arch>/stable/active/files/template`
  (drawing sheets `*.kicad_wks` and project templates). `share/kicad/schemas` has no ERC/DRC JSON schema.
- Host tools: `pdftoppm`/`pdfinfo` present; `rsvg-convert` is **not** installed. ImageMagick 6 `convert` renders
  KiCad SVGs acceptably with its built-in renderer (board at 300 dpi in 0.2 s; an A4 schematic SVG in ~1.7 s).
  `rasterize` prefers `rsvg-convert` when present. `render_schematic` goes PDF → `pdftoppm` instead (better text).
- `convert … +dither -colors 256 PNG8:out.png` writes an indexed PNG (colour type 3); on the run's board plot
  (1407 × 1599 px) 1,034,807 → 336,056 bytes, ~0.5 s extra. 64 colours saves little more (272 kB) and starts to
  merge layer colours. ImageMagick's own SVG renderer misses the requested pixel size by up to ~0.3 % (1596 for
  1600 at 154.36 dpi).
- **Silkscreen DRC items (KiCad 10.0.5)**: types `silk_overlap` ("Silkscreen clearance"), `silk_over_copper`
  ("Silkscreen clipped by solder mask"), `silk_edge_clearance` ("Silkscreen clipped by board edge"); item texts
  name the owner as `Reference field of TP4`, `Segment of J1 on F.Silkscreen`, `Arc of Q3 on F.Silkscreen`,
  `PCB text 'XYZ' on F.Silkscreen` (board text, no reference). Their severity is project data: an Eisler project
  (KiCad's default) has them as warnings, the stock `pic_programmer` demo has `silk_overlap` and
  `silk_over_copper` as **errors** and `silk_edge_clearance` as ignored. On a copy of the run's board (routing in
  progress) DRC reports 135 `silk_overlap`, 106 `silk_over_copper`, 5 `silk_edge_clearance`, 1 `via_dangling`
  (all warnings) and 16 unconnected items; `kicad.drc-placement` takes 1.4–5.7 s there (the first run of a
  session is the slow one).

### Files that differ between two releases of the same revision

Measured on the demo. Identical: `assembly/*-pos.csv`, `bom/*.csv`, `netlist/*.d356`. Different every run
(embedded creation timestamps or non-deterministic output): all gerbers and the `.gbrjob`, both `.drl` files and
both drill-map PDFs, all PDFs (assembly, fab, schematic), `.step`, `.glb`, both render PNGs, and therefore the zip
and `manifest.json`.

## Verified

- `npx tsc -b packages/kicad-runner` — clean.
- `npx vitest run packages/kicad-runner` — 11 tests pass (~75 s; the revision-3 ones are listed under "Changes
  after plan revision 3"): version + sandbox rejection; ERC 44 warnings /
  anchors in A4, each carrying the first item's uuid, `stageKey` set / deleted wire → `pin_not_connected` fail; DRC 41 warnings pass / deleted segment →
  `unconnected_items` fail while `kicad.drc-placement` passes; changed reference → `kicad.parity` and
  `kicad.drc-placement` fail, schematic removed → both `error`; load errors, a missing `kicad-cli` and a 100 ms
  timeout → `error`; netlist (≥60 components, GND, `footprintPath` of `U2` and `C6` found in the board) and board
  stats (demo numbers; outline-less empty board → nulls); schematic PDF page and footprint SVG → PNG; `boardSvg`
  of `Edge.Cuts` without the sheet (full-page viewBox, no `<text>`, first path at 73.66, 40.64) and with it;
  `render_board` into `report/assets/x.png` (exists, listed in `changed`), default name under `.eisler/renders/`,
  and four refused `out` values (`kicad/x.png`, a `..` path, an absolute path, `.svg`); release with
  every role and the STEP warning, `release.complete` pass → fail after deleting a gerber → pass after rebuild →
  failed rebuilds of `A` and `B` leave exactly `release/A` intact → truncated manifest → `unreadable-manifest` →
  `input-changed` after editing the board.
- By hand after the review: `boardStats` on the trackless `microwave` demo → the three minimums `null`, outline
  292.1 × 120.65 mm; an aborted `signal` still throws.
- Harness v2 (2026-11-30): `npx vitest run packages/kicad-runner` — 12 passed (73 s). New: on a demo copy with
  the silk rules set back to KiCad's default (warning), `kicad.silkscreen` passes (the demo's 41 warnings are
  library lookups); after a 5 mm silkscreen text is added across the parts, `kicad.drc-placement` still passes and
  `kicad.silkscreen` fails with only `silk_overlap` / `silk_over_copper`, all errors with `reportedSeverity:
  "warning"`, messages starting with references, a summary naming the most involved ones — and a counting runner
  shows it read the placement check's DRC run (`rawReport` = `.eisler/kicad/kicad.drc-placement.json`, 2 DRC runs
  for 3 check runs). By hand on a copy of the run's board (`.tmp/scripts/silk.mjs`): placement DRC then
  silkscreen = 1 DRC run, 246 findings in 4 ms; silkscreen alone runs its own DRC (6.8 s).
- By hand after revision 2 (not kept as tests): `render_schematic { out: "report/assets/sch.png" }` → `sch-1.png`,
  `sch-2.png`, both in `changed`; `render_schematic { page: 2 }` → `.eisler/renders/render_schematic-<hash>.png`;
  `render_board_3d { out: ".eisler/renders/top.png" }`; `render_board_3d { out: "/etc/x.png" }` refused.
- By hand (not kept as tests): all six tools on the demo, the rendered PNGs looked at; 150 ms timeout →
  `KicadError`, no stray process; three parallel calls are serialised; `upgrade` for all five file kinds.

## Unfinished / known limits

- DRC exclusions (`excluded: true`) are mapped the same way as the verified ERC ones but were never observed in a
  DRC report.
- The 120 s per-command timeout is fixed per runner (`timeoutMs`); a timed-out check is `status: "error"`, exports
  and `release()` still throw `KicadError`.
- `netlist()` reports components by reference: several instances of one hierarchical sheet appear as separate
  components, each with its own `sheetUuidPath` (not exercised — the demo has a single instance).
- ERC issues on sub-sheets point at the root schematic path with `anchor.sheet` = KiCad's sheet path; mapping a
  sheet path to its `.kicad_sch` file needs a parser (kicad-sch can do it).
- `schematicSvg` sheet names are derived from file names (`<root>-<name>.svg`); nested sheets get KiCad's joined
  name, not a path.
- `run()` checks only absolute-path arguments; a relative path with `cwd` is not checked.
- Multi-file export listing relies on KiCad quoting absolute paths in its output; a path containing `'` breaks it
  (the call then fails loudly with "wrote no .svg file").
- `release()` plots fixed layer sets; boards using `User.N` layers for fab notes are not picked up.
- Release has no drill report, no gerber-format drill, no per-variant output, no PDF with component values list.
- `render_board` rasterises with ImageMagick when `rsvg-convert` is missing; install `librsvg2-bin` for sharper text.
- Tests need the Flatpak KiCad corpus and skip (whole suite) when `kicadCorpus()` is undefined.

## Changes after review (wave 1)

API changes dependants must know (all in `src/types.ts` / `src/netlist.ts`):

- `BoardStats`: new `hasOutline`; `widthMm`, `heightMm`, `areaMm2`, `minTrackWidthMm`, `minClearanceMm`,
  `minDrillMm` are now `number | null` (was `number`). Strict TypeScript forces callers to handle `null`.
- `Netlist.components[]` (type `NetlistComponent`, exported): `uuid` is now a single uuid (first unit) instead of
  the space-joined list; new `unitUuids`, `sheetUuidPath`, `footprintPath`.
- `ViolationDetail.reportedSeverity` (optional); unexcluded parity violations have severity `error`.
- `ReleaseManifest.warnings` (optional); `releaseManifests(project)` in `src/release.ts` (not re-exported).
- `erc`/`drc`/`loadCheck` return `status: "error"` for a failed spawn, a timeout and a parity comparison KiCad
  skipped.

## Changes after plan revision 2

From `docs/notes/wave1-followups.md`, section "kicad-runner". What dependants see:

- Point anchors of ERC/DRC issues carry `uuid` (first item).
- `ReleaseManifest` / `ReleaseRole` are the contracts types (readonly); the local definitions are gone. A caller
  that mutated a returned manifest no longer compiles.
- `boardSvg` has `drawingSheet?: boolean` (default `false`) and now always passes `--exclude-drawing-sheet` unless it
  is true. **Behaviour change:** `boardSvg` without `fitToBoard` used to include the frame and title block.
- Render tools take `out` and their default files moved from `.eisler/kicad/renders/<fixed name>` to
  `.eisler/renders/<tool>-<hash>.png` (`ProjectPaths.renders`).
- Check definitions set `CheckResult.stageKey`.
- `release_build`: description only (commit stamped by the harness; a rebuild removes files added afterwards).

## Changes after plan revision 3

From `docs/notes/wave2-followups.md`, section "kicad-runner". All additive except that `NetlistComponent` has three
new required fields (code that *builds* one, e.g. a test fixture, must add them).

- `boardSvg` and `boardPdf`: `drillMarks?: boolean`, default `true` = output as before; `false` →
  `--drill-shape-opt 0`. The `render_board` tool is unchanged (drill marks on).
- `NetlistComponent`: `dnp`, `excludeFromBom`, `excludeFromBoard` (booleans). **`power` was not added**: KiCad omits
  power symbols from the netlist, as the follow-up allowed for.
- `bom`: `excludeDnp?: boolean` → `--exclude-dnp`. The release BOM is unchanged (it keeps DNP parts, with the `DNP`
  column).
- Tests added: an edited demo copy (`R1` DNP, `R2` not in BOM, `R3` not on board) reports exactly those flags, `R4`
  none, no `#` reference in the netlist; the BOM contains `R1` without `excludeDnp` and not with it; `F.Paste` with
  `drillMarks: false` has no `<circle>` and is under a fifth of the default size, which has the circle at a known
  drill (110.49, 78.867); `F.Cu` with `drillMarks: true` equals the default export apart from the `<title>` (file
  name and time).

## Changes for harness v2

What dependants see (all additive):

- New check `kicad.silkscreen` in `checks` / `createChecks(runner)` (see "`kicad.silkscreen`"); `SILKSCREEN_TYPES`
  is exported from `src/checks.ts` (not from the package index).
- `createChecks(runner)` now holds a DRC memo shared by `kicad.drc`, `kicad.drc-placement`, `kicad.parity` and
  `kicad.silkscreen` of that one array. Results of the first three are unchanged; each still runs DRC itself.
- `rasterize(input, out, { dpi?, page?, colors? })` (`RasterizeOptions`, exported): `colors` (2–256) writes a palette
  PNG without dithering through ImageMagick; without ImageMagick (an `rsvg-convert`-only host) the PNG stays full
  colour. The DPI may have decimals.
- An issue message of a raised violation reads `… (KiCad severity: warning)`; for parity it is still `… (board does
  not match the schematic; KiCad severity: warning)`.

## Ideas (not built)

- Let `kicad.drc-placement` and `kicad.parity` read the DRC memo too (`kicad.silkscreen` does): their key would need
  the schematic files as well, because the parity list depends on them.
- Put a manifest copy (without the archive entry) inside the zip.
- `render_board` region crop; the kicad-pcb spec has its own `pcb_render` for that.

## Issues for other owners

- **integrator**: two deviations from the spec text need your sign-off (both made to close review findings):
  (1) unexcluded `schematic_parity` entries are raised to `error`, so parity fails on KiCad's default severities —
  the alternative is to leave severities alone and make the project template set the parity rules to `error`;
  (2) `BoardStats` dimensions and minimums are `number | null` plus `hasOutline`, and `Netlist` components gained
  `sheetUuidPath`, `unitUuids`, `footprintPath` with `uuid` now the first unit only. **Both approved as built**
  (follow-ups item 7); `kicad.parity` stays registered although no stage names it any more (PLAN §3.2).
- **kicad-sch / kicad-pcb / parts**: `Netlist` has no `power` flag because power symbols never appear in it; a part
  with `excludeFromBoard` does appear, with nets — `syncFromSchematic` must skip it.
- **kicad-pcb**: use `component.footprintPath` for `(path "…")` in `syncFromSchematic`/parity; in `pcb.fab-rules`
  treat a `null` minimum as "nothing to measure" (pass), and in `pcb.outline` use `hasOutline` / `areaMm2 !== null`.

- **integrator / deploy**: the Raspberry Pi needs `poppler-utils` (`pdftoppm`, `pdfinfo`) and either
  `librsvg2-bin` or ImageMagick; with a native KiCad 10 outside `$HOME`, pass `sandboxRoot` to `createKicadRunner`.
- **app**: build one runner and pass it to `createChecks(runner)` / `createToolPackage(runner)`; the exported
  constants use a separate default runner (separate queue).
- **integrator (harness v2)**: add `kicad.silkscreen` to the **placement** stage's checks (review R12: silkscreen at
  placement), after `kicad.drc-placement` so it reads that DRC run; whether routing and release also gate on it
  is a workflow decision (`stages.ts` lists it there after `kicad.drc`, which is the right order for the memo;
  tracks are under mask, so routing itself rarely adds silk items — an untented via under silk does). It comes
  from the same `createChecks(runner)` array — one array per app, or the DRC memo is not shared between the
  checks (`compose.ts` builds one). Prompts: silkscreen is fixed with `pcb_move_ref_text` (move / hide reference
  texts) and by moving parts.
- **parts** (`parts.bom-match` via app): `kicad.bom(sch, out, { fields: ["Reference","Value","Footprint","IPN","MPN","Manufacturer","${DNP}"], labels: [...] })`
  — the DNP column must be written `${DNP}`; a plain `DNP` field exports empty.
