# Review: kicad-runner (wave 1)

Verdict: **pass with fixes**. The package builds, its 7 tests pass, and every public call I exercised against
KiCad 10.0.5 behaves as the notes say on well-formed projects. The findings below are cases where a check passes
when it should not, or where data handed to dependants is wrong or incomplete.

## What I ran

- `npx tsc -b packages/kicad-runner` — clean.
- `npx vitest run packages/kicad-runner` — 7/7 pass, 62 s.
- Scratch scripts against `dist/` in `packages/kicad-runner/.tmp/critic/` (removed afterwards), using copies of the
  stock demos `pic_programmer` (2 layers, hierarchical), `openair-max` (4 layers, 37 zones), `microwave` (no tracks),
  `sonde xilinx` (space in path), plus a hand-written minimal board. `bin/kicad-cli` was called directly to confirm
  each observation.

Things that held up: sandbox rejection including a symlink into `/tmp`; paths with spaces; ERC/DRC `error` status
for a corrupt schematic or board; a real ERC exclusion (see "Notes file" below); bogus layer / footprint / symbol
names fail loudly; 4-layer release maps `In1.Cu`/`In2.Cu` correctly from X2 attributes although the gerbers are
named `-PWR.g1` / `-GND.g2`, and `release.complete` passes on it; zip is valid (`unzip -t`); a timed-out command
leaves no KiCad process.

## Findings

### Major 1 — `kicad.parity` (and the parity part of `kicad.drc`) passes when the board does not match the schematic

Observed: in a copy of the demo I changed one symbol's reference from `R1` to `R?`. KiCad reports two
`schematic_parity` entries, `missing_footprint` and `extra_footprint`, both with severity **warning**. The check
returned `pass — 0 errors, 2 warnings`.

Cause: KiCad's default severities for every parity rule are `warning` (`missing_footprint`, `extra_footprint`,
`net_conflict`, `duplicate_footprints`, `footprint_symbol_mismatch` — see the demo's `.kicad_pro`, lines 79-103),
and `violationsResult` fails only on errors (`src/reports.ts:110`). The implementation follows the spec sentence
"warnings do not fail", but the result is that the parity gate can never fail on a project with default
severities. No spec says the project template raises these severities.

Needs a decision by the integrator: either `kicad.parity` / `kicad.drc` treat every unexcluded
`schematic_parity` entry as failing, or kicad-pcb's project template must set those rule severities to `error`
(and that must be written down). Where: `src/checks.ts:133-140`, `src/reports.ts:107-119`.

### Major 2 — parity is silently skipped when KiCad cannot fetch the schematic netlist

Observed: with the schematic renamed away, `kicad.parity` returned `pass — 0 errors, 0 warnings, 0 excluded` and
`kicad.drc-placement` returned `pass`. KiCad printed
`Failed to fetch schematic netlist for parity tests.` / `Schematic parity tests require a fully annotated schematic.`,
exited 0 and wrote an empty `schematic_parity` list. The runner ignores that output (`src/runner.ts:152-163`).

(A schematic that exists but cannot be parsed is handled: exit 255 → `status: "error"`.)

This is a silent fallback hiding a check that did not run. When `--schematic-parity` was requested and the output
contains "Failed to fetch schematic netlist", the result should be `status: "error"`. `drc()` could also refuse up
front when no `.kicad_sch` with the board's base name exists.

### Major 3 — `netlist()` does not give dependants what they need to link footprints to symbols

kicad-pcb's spec relies on `kicad.netlist()` for "each component's `uuid` and `sheetPath`" to write
`(path "/<sheet uuids>/<symbol uuid>")`.

- Multi-unit parts: `uuid` is all unit uuids joined by spaces. Observed on the demo: `U2` (74HC125) has
  `uuid = "…442a4d59 …442a4d61 …442a4d6b …442a4cc8"`; the board's footprint path is `/…442a4d59` (the first one).
  `src/netlist.ts:74` copies `<tstamps>` verbatim.
- Sub-sheet parts: `sheetPath` is only the human path (`/pic_sockets/`, from `sheetpath@names`,
  `src/netlist.ts:73`). The uuid path (`sheetpath@tstamps`, `/00000000-0000-0000-0000-00004804a5e2/`) is dropped,
  so the footprint `path` for any component on a sub-sheet cannot be built from the result.

Neither is mentioned in the notes. Suggest: `uuid` = first unit uuid, add `unitUuids: string[]` and
`sheetUuidPath: string` (additive to the spec's `Netlist`).

### Major 4 — `erc()` / `drc()` / `loadCheck()` throw when KiCad cannot be started or times out

Spec: "status `error` when KiCad could not run". Observed:

- `createKicadRunner({ cli: "/home/nonexistent-kicad-cli" }).erc(sch)` rejects with
  `KicadError: could not start … ENOENT`.
- `createKicadRunner({ timeoutMs: 200 }).drc(pcb)` rejects with `KicadError: … timed out after 200 ms`.

`reportCheck` and `loadCheck` do not catch the rejection from `cli()` (`src/runner.ts:152`, `:186`), so the check
definitions throw too. With the fixed 120 s per-command timeout and a large board on a Raspberry Pi this is a
realistic path; the harness gets an exception instead of a `CheckResult`. (Throwing for an aborted signal and for
a sandbox violation is reasonable and documented; a timeout or failed spawn is not covered by the notes.)

### Major 5 — `boardStats()` returns KiCad's "no value" sentinel as a measurement, and throws on a board with no outline

- Board with no tracks (`microwave` demo): `minTrackWidthMm`, `minClearanceMm`, `minDrillMm` are all `2147.4836`
  (KiCad prints `"2147.4836 mm"`, INT_MAX nm, when there is nothing to measure). `src/runner.ts:242-244` passes it
  through as a number. kicad-pcb's `pcb.fab-rules` compares these against fab minimums and will be handed the
  sentinel at every stage before routing.
- Board with no closed outline (minimal board; `has_outline: false`, `width: null`): `boardStats` throws
  `board statistics: "width" is not a number (null)` (`src/runner.ts:239`). kicad-pcb's `pcb.outline` check is
  specified to ask `boardStats` whether the outline has positive area, which is exactly the case that throws.

Suggest: map the sentinel to `null`/`undefined` (type change, note it), and report "no outline" as data
(`hasOutline: false`) rather than an exception. At minimum document both in the notes.

### Minor 6 — a failed rebuild destroys the previous release of the same revision

Observed: built release `A` (26 files), then made the schematic unparsable and called `release(project, "A")`
again. It failed at the schematic PDF; `release/A/` then held only `assembly/ drawings/ drill/ gerbers/` and no
manifest — the earlier good release is gone. `rmSync(out)` runs before anything is generated
(`src/release.ts:135`). Building into `release/.<revision>.tmp` and renaming on success would avoid this.

Related: a failed build of a new revision leaves a manifest-less `release/B/` directory behind;
`release.complete` then reports on the older `A` ("release A is complete") with no hint that `B` exists
half-built (`src/release.ts:101-112`).

### Minor 7 — STEP warnings are dropped by `release()`

`boardStep` returns `warnings`, and `release()` discards them (`src/release.ts:176`). On the demo the STEP export
exits 2 with "Cannot use VRML models" — the released STEP lacks those component bodies and neither the manifest
nor the `release_build` tool text says so.

### Minor 8 — `release.complete` throws on an unreadable manifest

`newestManifest` calls `JSON.parse` without a guard (`src/release.ts:108`); a truncated `manifest.json` makes the
check throw instead of returning a failing result. Read from code, not reproduced.

## Notes file

Good: accurate on everything I cross-checked, with real discovered facts. Gaps to add:

- The parity behaviour in findings 1 and 2 (default severities; "Failed to fetch schematic netlist" with exit 0).
- The `netlist()` limits in finding 3 and the `boardStats` sentinel / no-outline behaviour in finding 5.
- That checks throw on timeout / spawn failure (finding 4) if that is kept.
- Exclusions are now verified for ERC and the "not verified" caveat can be narrowed: with an entry in
  `.kicad_pro` → `erc.erc_exclusions`, the report lists the violation with `"excluded": true`, an extra
  `"comment"` key, and severity still `"warning"` (never the string `"exclusion"`); the runner returned
  `counts: { warning: 43, excluded: 1 }` and `excluded: true` on the issue. I did not manage to construct a
  matching DRC exclusion by hand, so the DRC side remains unobserved.

## Resolution

Fixer pass, wave 1. Every major finding was reproduced against the built package before the change and re-run after
it; each has a regression in `packages/kicad-runner/test/runner.test.ts`. Build clean, 8/8 tests pass (60 s).

| # | Finding | Result |
|---|---|---|
| Major 1 | parity passes when board and schematic differ | **fixed** — every unexcluded `schematic_parity` entry is raised to severity `error` in `parseDrcReport` (`src/reports.ts`), KiCad's severity kept in `ViolationDetail.reportedSeverity` and named in the issue message. `R1` → `R?`: `kicad.parity` and `kicad.drc-placement` now `fail` with `missing_footprint` + `extra_footprint`. This picks the first of the two options the review left to the integrator (the gate must not depend on each project's severity settings); flagged for sign-off in the notes. |
| Major 2 | parity silently skipped without a schematic netlist | **fixed** — when parity was requested and KiCad prints `Failed to fetch schematic netlist`, `drc()` returns `status: "error"` with KiCad's text (`parityNotRun`, `src/runner.ts`). Schematic removed: `kicad.parity` and `kicad.drc-placement` → `error`; `drc()` without parity still passes. |
| Major 3 | `netlist()` cannot link footprints to symbols | **fixed** — `uuid` is the first unit's uuid; added `unitUuids`, `sheetUuidPath` and `footprintPath` (`src/netlist.ts`). Test asserts the demo board contains `(path "<footprintPath>")` for `U2` (4 units) and sub-sheet `C6`. |
| Major 4 | `erc`/`drc`/`loadCheck` throw on timeout or failed spawn | **fixed** — both now return `status: "error"` (`cliForCheck`, `src/runner.ts`). An aborted `signal` and a path outside the sandbox still throw, as documented. |
| Major 5 | `boardStats()` sentinel and no-outline throw | **fixed** — minimums are `null` when KiCad prints its INT_MAX placeholder; a board without a closed outline returns `hasOutline: false` with `null` width/height/area. Type change (`number | null`, new `hasOutline`) recorded in the notes for kicad-pcb. |
| Minor 6 | failed rebuild destroys the previous release; half-built new revision | **fixed** — the release is generated in `release/.<revision>.building/` and renamed into place on success; the staging directory is removed on failure. Test: failed rebuilds of `A` and of new `B` leave exactly `release/A`, still complete. |
| Minor 7 | STEP warnings dropped | **fixed** — recorded in the new optional `manifest.warnings` and repeated in the `release_build` text. |
| Minor 8 | `release.complete` throws on an unreadable manifest | **fixed** — reproduced with a truncated manifest; now a failing result with issue `unreadable-manifest`. |
| Minor 9 | notes gaps | **fixed** — notes cover parity severities and the skipped-parity output, the netlist link, `boardStats` nulls, timeout behaviour, and the verified ERC exclusion shape. |

Still open: DRC exclusions remain unobserved in a real report (unchanged from the review). The spec's type listing in
`docs/specs/kicad-runner.md` does not yet show the `BoardStats` / `Netlist` / `ReleaseManifest` additions — the
integrator owns that file.
