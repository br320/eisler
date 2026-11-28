# Spec: kicad-runner

Wave 1 · owns `packages/kicad-runner/` · package `@eisler/kicad-runner` · depends on `@eisler/contracts` only.

> **Built (wave 1).** `docs/notes/kicad-runner.md` is the reference; the code and notes win over this spec. What
> dependants most need to know (all approved by the integrator):
> - Build **one** runner in app and use `createChecks(runner)` / `createToolPackage(runner)`; the exported
>   `checks` / `toolPackage` constants use a separate default runner.
> - `erc`/`drc` take `{ reportFile, relativeTo, signal, outDir }`; they return `status: "error"` (never throw) for a
>   failed spawn, a timeout, an unloadable file, or a parity comparison KiCad skipped. Issue anchors are
>   `{ kind: "point", x, y, sheet?, uuid? }` in mm, file coordinates (`uuid` after the revision-2 follow-up; the
>   index-aligned detail list stays available through `checkData(result)`).
> - **Unexcluded `schematic_parity` entries are errors** whatever the project's severities say.
> - `kicad.drc` **refills zones and saves the board** in stages `routing` and `release` (idempotent: a second
>   refill leaves the file byte-identical). `kicad.drc-placement`, `kicad.parity` and the `kicad_drc` tool never do.
> - `BoardStats`: `hasOutline`, and `widthMm`, `heightMm`, `areaMm2`, `minTrackWidthMm`, `minClearanceMm`,
>   `minDrillMm` are `number | null` (null = nothing to measure, never a number to compare with a limit).
> - `Netlist.components[]`: `uuid` (first unit), `unitUuids`, `sheetUuidPath`, `footprintPath` (= the board
>   footprint's `(path "…")`), `fields`.
> - `boardPdf` has `mirror` and `drawingSheet`; `sandboxRoot` and `scratchDir` runner options exist.
> - `ReleaseManifest` / `ReleaseRole` now live in contracts (`project-files.ts`). `release_build` writes
>   `commit: null`; the **harness** stamps the commit after the release stage's commit (PLAN §4).
> - Revision-2 follow-ups (`docs/notes/wave1-followups.md`): `boardSvg({ drawingSheet })` so file-coordinate
>   exports have no sheet frame; `render_*` tools take a project-relative `out` limited to `report/assets/**` and
>   `.eisler/renders/**` (default the latter).
> - Two files are added to a release directory by other packages after `release_build`:
>   `status-report.json` (verification) and `bom/bom.json` (parts). They are not in the manifest or the zip. A
>   rebuild replaces the directory and removes them; the release-stage checks then fail until those tools run again.

## Purpose

The only package that starts KiCad. It wraps `bin/kicad-cli` and `bin/kicad-python` (KiCad 10.0.5) behind typed
functions, turns ERC/DRC reports into contract `CheckResult`s, produces every export and render the rest of the
system needs, and assembles the manufacturing release. KiCad is the oracle: this package never edits design files
(the one exception is zone refill, which only KiCad's engine can do).

## Public API

```ts
import type { CheckDefinition, CheckResult, ToolPackage, ProjectPaths } from "@eisler/contracts";

export interface KicadRunnerOptions {
  repoRoot?: string;            // where bin/ lives; default: found by walking up from this package
  cli?: string;                 // default <repoRoot>/bin/kicad-cli
  python?: string;              // default <repoRoot>/bin/kicad-python
  timeoutMs?: number;           // default 120_000 per command
  concurrency?: number;         // default 1 — KiCad processes are serialised (Pi memory)
}
export interface CommandResult { args: string[]; exitCode: number; stdout: string; stderr: string; durationMs: number }
export class KicadError extends Error { readonly command: CommandResult }

export function createKicadRunner(options?: KicadRunnerOptions): KicadRunner;

export interface KicadRunner {
  version(): Promise<string>;                                   // "10.0.5"; throws if major < 10
  run(args: string[], options?: { cwd?: string; signal?: AbortSignal }): Promise<CommandResult>; // raw kicad-cli

  // checks → CheckResult (never throws for violations; status "error" when KiCad could not run or load the file)
  loadCheck(file: string): Promise<CheckResult>;                // sch or pcb; "does KiCad 10 load it"
  erc(schematic: string, options?: { outDir?: string }): Promise<CheckResult>;
  drc(board: string, options?: { parity?: boolean; ignoreUnconnected?: boolean; refillZones?: boolean; outDir?: string }): Promise<CheckResult>;

  // engine operations
  refillZones(board: string): Promise<void>;                    // pcb drc --refill-zones --save-board, result discarded
  upgrade(file: string, options?: { force?: boolean }): Promise<void>;  // sch | pcb | sym | fp by extension

  // data exports
  netlist(schematic: string): Promise<Netlist>;                 // via --format kicadxml, parsed
  spiceNetlist(schematic: string, outFile: string): Promise<void>;
  bom(schematic: string, outFile: string, options?: { fields?: string[]; labels?: string[]; groupBy?: string[] }): Promise<void>;
  boardStats(board: string): Promise<BoardStats>;               // pcb export stats --format json, parsed to numbers

  // renders (all return absolute output paths; output dirs are created first)
  schematicSvg(schematic: string, outDir: string): Promise<{ sheet: string; file: string }[]>;
  schematicPdf(schematic: string, outFile: string): Promise<string>;
  boardSvg(board: string, outFile: string, options: { layers: string[]; mirror?: boolean; fitToBoard?: boolean; blackAndWhite?: boolean }): Promise<string>;
  boardPdf(board: string, outFile: string, options: { layers: string[] }): Promise<string>;
  boardRender(board: string, outFile: string, options?: { side?: "top" | "bottom"; width?: number; height?: number; rotate?: string }): Promise<string>;
  boardGlb(board: string, outFile: string): Promise<string>;
  boardStep(board: string, outFile: string): Promise<{ file: string; warnings: string[] }>;
  symbolSvg(library: string, outDir: string, options?: { symbol?: string }): Promise<string[]>;
  footprintSvg(prettyDir: string, outDir: string, options?: { footprint?: string; layers?: string[] }): Promise<string[]>;
  rasterize(input: string, outFile: string, options?: { dpi?: number; page?: number }): Promise<string>; // .pdf or .svg → .png

  // release
  release(project: ProjectPaths, revision: string, options?: { commit?: string | null }): Promise<ReleaseManifest>;
}

export interface Netlist {
  components: { ref: string; value: string; footprint: string; libId: string; sheetPath: string; uuid: string; fields: Record<string, string> }[];
  nets: { name: string; nodes: { ref: string; pin: string; pinFunction?: string; pinType?: string }[] }[];
}
export interface BoardStats { widthMm: number; heightMm: number; areaMm2: number; minTrackWidthMm: number; minClearanceMm: number; minDrillMm: number; thicknessMm: number; raw: unknown }
export interface ReleaseManifest {
  schema: 1; project: string; revision: string; createdAt: string; kicadVersion: string;
  commit: string | null;                                   // project commit the caller says this was built from
  inputs: { path: string; sha256: string }[];              // every kicad/ file the outputs were generated from
  files: { path: string; role: "gerber" | "drill" | "position" | "bom" | "fab-drawing" | "assembly-drawing" | "schematic-pdf" | "step" | "netlist" | "render" | "job" | "archive"; layer?: string; sha256: string; bytes: number }[];
}

export const checks: CheckDefinition[];     // kicad.sch-loads, kicad.pcb-loads, kicad.erc, kicad.drc, kicad.drc-placement, kicad.parity, release.complete
export const toolPackage: ToolPackage;      // kicad_erc, kicad_drc, render_schematic, render_board, render_board_3d, release_build
export function kicadCorpus(): { app: string; symbols: string; footprints: string; models3d: string; templates: string } | undefined;
```

## Behaviour that matters

- **Path rule.** The Flatpak sandbox sees only `$HOME`. Every path given to KiCad must be absolute and under
  `$HOME`; when it is not, the runner throws `Error("path outside the KiCad sandbox: …")` *before* starting KiCad.
  Resolve symlinks first.
- **Never trust the exit code alone.** Verified: `fp export svg` printed "Failed to create file" and exited 0 when
  the output directory was missing; `pcb export step` exited 2 yet wrote a valid file (VRML-model warning). So:
  create output directories before calling; after every export assert the expected files exist and are non-empty;
  surface stderr/stdout warnings in the return value.
- **ERC/DRC reports.** Always call with `--format json --severity-all` and write the raw report under `outDir`
  (default `<project>/checks/…` is chosen by the caller). Do *not* pass `--exit-code-violations`; read the JSON.
  Mapping to `CheckResult`: one `CheckIssue` per violation; `code` = KiCad `type`; severity `error|warning` as
  reported, KiCad `exclusion` → `excluded: true`; `at` = the schematic or board path with an `Anchor`
  (`uuid` of the first item, plus `point`). **ERC `pos` values are in units of 100 mm — multiply by 100**; DRC `pos`
  values are already mm. `status` = `fail` when any unexcluded error exists, else `pass`; warnings do not fail.
  A missing file, a load failure or unparsable JSON → `status: "error"` with the stderr text.
- **DRC variants.** `kicad.drc` = `--schematic-parity`, all three lists (`violations`, `unconnected_items`,
  `schematic_parity`) count. `kicad.drc-placement` = same run with `unconnected_items` dropped (placement stage).
  `kicad.parity` = only `schematic_parity` entries. `refillZones: true` adds `--refill-zones --save-board` (it
  modifies the board; only the routing/release stages ask for it).
- **Check definitions** resolve files from `CheckContext.project` (`kicadSchematic`, `kicadBoard`), write the raw
  KiCad report to `<project>/.eisler/kicad/<checkId>.json` and return that project-relative path in
  `CheckResult.rawReport`. The harness copies it into `checks/<stageKey>/<iteration>/` beside the result.
- **Rasterising.** PDF → PNG with `pdftoppm` (verified present). SVG → PNG with `rsvg-convert` if present, else
  ImageMagick `convert`; if neither exists throw an error naming the package to install (`librsvg2-bin`). Agents
  need PNGs to look at schematics and boards; the server needs SVGs.
- **Concurrency.** A single in-process queue; KiCad start-up dominates (0.6–2.4 s per command on the dev host,
  slower on a Pi).
- **Release** (`release(project, revision)` → `release/<revision>/`), all from the board and schematic on disk:
  `gerbers/` (copper layers per stackup, mask, paste, silk, Edge.Cuts; X2, Protel extensions, `.gbrjob`), `drill/`
  (Excellon, PTH/NPTH separate, plus map PDF), `assembly/` (position CSV mm, both sides; assembly drawing PDF of
  `F.Fab`/`B.Fab` + `Edge.Cuts`), `drawings/` (fab drawing PDF: `Edge.Cuts` + `Dwgs.User`/`Cmts.User` with the
  drawing sheet; schematic PDF), `3d/` (STEP, GLB, top/bottom PNG renders), `bom/` (CSV grouped by `IPN` with
  `Refs, Qty, Value, Footprint, IPN, MPN, Manufacturer, DNP`), `netlist/` (IPC-D-356), `manifest.json`, and a zip of
  the lot (use a pure-JS zip library such as `fflate`; no native modules). Zones are refilled first. Running it twice for the same revision overwrites with identical content
  (apart from timestamps KiCad embeds — list which files differ in the notes).
- **`release.complete`** reads the newest manifest and fails when a role is missing, a file is empty, the gerber
  set lacks a copper layer the board's `(layers …)` declares (read the layer names with a regular expression — do not
  depend on a parser package), or any file in `inputs` no longer has the recorded hash (the design changed after
  the release was cut).

## Verified commands (KiCad 10.0.5, PLAN §2.2)

```
bin/kicad-cli sch erc --format json --severity-all -o erc.json x.kicad_sch
bin/kicad-cli pcb drc --format json --schematic-parity --severity-all [--refill-zones --save-board] -o drc.json x.kicad_pcb
bin/kicad-cli pcb export gerbers -o dir/ x.kicad_pcb          # -l layers, --board-plot-params, --no-protel-ext
bin/kicad-cli pcb export drill -o dir/ --excellon-separate-th --generate-map --map-format pdf x.kicad_pcb
bin/kicad-cli pcb export pos -o pos.csv --format csv --units mm x.kicad_pcb
bin/kicad-cli pcb export svg|pdf -o out --layers F.Cu,Edge.Cuts [--mode-single] [--fit-page-to-board] x.kicad_pcb
bin/kicad-cli pcb export step|glb -o out x.kicad_pcb ;  bin/kicad-cli pcb render -o out.png --side top x.kicad_pcb
bin/kicad-cli pcb export stats --format json -o stats.json x.kicad_pcb ;  pcb export ipcd356 -o x.d356
bin/kicad-cli sch export netlist --format kicadxml|spice -o out x.kicad_sch
bin/kicad-cli sch export bom --fields … --labels … --group-by … -o bom.csv x.kicad_sch
bin/kicad-cli sch export pdf -o out.pdf x.kicad_sch ; sch export svg -o dir/ x.kicad_sch
bin/kicad-cli sym export svg -o dir/ lib.kicad_sym ; fp export svg -o dir/ lib.pretty [--fp NAME]
bin/kicad-cli sch|pcb upgrade [--force] file ; sym upgrade [--force] -o out in ; fp upgrade [--force] -o outdir indir
```

`kicad-cli jobset run` exists but is not used (plain commands are easier to verify). `bin/kicad-python` is kept as
an escape hatch (`pcbnew.LoadBoard`, `ZONE_FILLER` verified) — expose `python(script, args)` only if a builder finds
a need the CLI cannot meet, and note it.

Test data: copy `$KICAD_APP/demos/pic_programmer/` into `packages/kicad-runner/.tmp/` (the original is read-only).
Known results on the untouched demo: ERC 44 warnings, all `footprint_link_issues`, 0 errors; DRC with parity 41
warnings `lib_footprint_issues`, 0 unconnected, 0 parity issues.

## Acceptance

1. `version()` returns `10.0.5`; a path under `/tmp` is rejected before KiCad starts.
2. `erc()` on the demo returns `status: "pass"` with 44 warnings; issue anchors, once scaled, fall inside the A4
   sheet (0–297 × 0–210 mm). After deleting one wire from a copy, ERC reports at least one error-level issue or a
   changed violation set (pick a deletion that yields `pin_not_connected`) and `status: "fail"`.
3. `drc({ parity: true })` on the demo passes; after deleting one `(segment …)` from a copy it fails with an
   `unconnected_items` entry, while `kicad.drc-placement` still passes.
4. `release()` on a copy of the demo writes every role in the manifest; `release.complete` passes, then fails after
   one gerber is deleted.
5. `rasterize` turns the schematic PDF page 1 and one footprint SVG into non-empty PNGs.
6. `netlist()` on the demo returns 60+ components and a `GND` net with nodes.

## Out of scope

Editing design files; parsing KiCad files (other packages); the HTTP layer; caching of renders (server does that);
running ngspice (sim).
