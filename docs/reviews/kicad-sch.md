# Review: kicad-sch (wave 3, independent critic)

Verdict: **pass with fixes**. The package builds, its 9 tests pass, and the core claims hold under independent
exercise against KiCad 10.0.5 with house-style symbols built by `@eisler/kicad-lib` (not the stock fixtures the
tests use). Nothing blocks dependants. Four things should be fixed before the schematic stage leans on it (M1-M4):
each one produces a wrong netlist, a wrong anchor or an unrecoverable project without telling the agent.

## What I ran

- `npx tsc -b packages/kicad-sch` - clean. `npx vitest run packages/kicad-sch` - 9 passed (10.5 s).
- Scratch scripts under `packages/kicad-sch/.tmp/review/` (git-ignored, import `dist/`). `common.mjs` builds a
  project whose `kicad/lib/eisler.kicad_sym` comes from `buildSymbol` (resistor, capacitor, LED, 8-pin box IC with
  two pins named GND and a `no_connect` pin, 3-pin connector, 3-unit op-amp, GND / +5V / VBUS / PWR_FLAG power
  symbols, mounting hole).
  - `a.mjs` - place everything, power, labels, no-connect, multi-unit part; netlist, ERC, `describeSchematic`,
    `findSpace`, `sch upgrade --force` identity; region render looked at.
  - `b.mjs` - two power nets on one pin, pins dropped on wires / pins, label stub onto a neighbour pin, removal
    twice, `R?` / `U?` annotation, nested sheets (`/Power Stage/inner/`) through the tools with the returned
    `changed` anchors, upgrade identity of three files, a simulated crash between the parent and child write.
  - `c.mjs` - pins on a wire interior, mid-wire label, label then remove, text with quotes / newline / backslash,
    odd net names, 15 bad tool calls, T / four-way / crossing wires, drag twice, remove wire twice.
  - `d.mjs` - a small design run twice (idempotency), render looked at.
  - `e.mjs` - the stock `pic_programmer` demo copied into a project and edited with `setFields` / `moveSymbol`.
  - `f.mjs`, `g.mjs` - per-sheet render mapping, text key reuse, hierarchical label retype, sheet resize / move.

## What held up (verified, not just read)

- Pin positions: every pin position returned by `addSymbol` for house symbols at rotation 0 / 90 / 180 and
  mirror y netted where expected in KiCad's netlist; multi-unit part (units A/B/C under one ref) nets per unit.
- House power symbols (`(power global)`, references `#PWR` / `#FLG`) work: `#PWR01…`, nets `GND`, `+5V`.
- `sch upgrade --force` leaves every file I built identical apart from the generator line (root, two-level
  hierarchy, global / hierarchical labels, no-connects, junctions, text containing `"`, `\n`, `\`).
- Hierarchy two levels deep: `sheetPath` `/Power Stage/inner/`, hierarchical label → sheet pin → parent → root
  label nets through; pages render to the right sheet.
- Junction rules: T adds one junction and splits the wire, a fourth end is refused, a plain crossing gets none.
- Refusals carry the obstruction; missing symbol / missing part / non-power symbol / unknown sheet / unknown ref
  all return actionable `isError` results; nothing was written on any refusal.
- Repeating `connect`, `label`, `addPower`, `noConnect`, `moveSymbol({dragWires})`, `removeWire({at})`,
  `removeLabel`, `annotate` reports `changed: false` and leaves the files byte-identical.

## Findings

### Major

**M1. `addPower` puts a second power net on a pin that already has one and reports success - a silent short.**
`addPower({ net: "GND", at: "R1.2" })` then `addPower({ net: "+5V", at: "R1.2" })` both return `changed: true`; the
second one's only warning is "+5V was drawn upside down". Both symbols sit on the same point; KiCad's netlist has
`+5V: R1.2` and no GND net at all, and a GND symbol on another sheet (`R10.2`) was merged into `+5V`
(`"+5V":"R1.2 R10.2"`). ERC reports it only as a *warning* (`multiple_net_names`), so the `kicad.erc` check stays
green. `label` refuses exactly this case ("two names on one point would short the nets"); `addPower` has no
equivalent check for a power symbol / label of another name on the target point or the wire it joins.
`src/editor.ts:563-604` (placement at 579-597, no check before `sheet.doc.add`).

**M2. Placing or moving things creates, or appears to create, connections without a word.** `connect` is careful
about pins it passes; the other entry points are not:
- Pin on pin: `addSymbol` R3 with pin 1 on R2's pin 2 → `Net-(R2-Pad2): R2.2 R3.1`, `warnings: []`. With the
  house resistor (pins at ±5.08) two parts placed 10.16 mm apart on the 2.54 grid do this.
- Label stub onto a neighbour: `label({ net: "X", at: "R4.2" })` with R5.1 2.54 mm away → `/X: R4.2 R5.1`,
  `warnings: []`. `checkPath` exempts the path's own ends from the pin test (`src/wiring.ts:75`, `87-89`) and the
  stub's far end is an end. Same for `addPower` on a pin.
- Pin on the middle of a wire: `addSymbol` / `moveSymbol` with a pin on a wire's interior returns no warning. The
  drawing shows the pin touching the wire, but KiCad 10 does **not** connect it (two resistors with pin 1 on the
  same wire's interior → `unconnected-(R1-Pad1)`, `unconnected-(R2-Pad1)`; ERC `wire_dangling`). This fact is not in
  the notes ("Facts discovered") and is worth recording: a wire connects to a pin only at a wire end.
`src/editor.ts:443-460` (addSymbol), `464-505` (moveSymbol), `635-636` (label stub). A warning naming the pins /
wire touched (or the same refusal `connect` gives) would do.

**M3. A crash between the parent write and the child write of `addSheet` leaves a project no tool can open.**
`save()` writes sheets in list order, root first (`src/context.ts:182-192`); the new child file is last. Simulated by
deleting the child file after `addSheet`: the rerun of the *same* `addSheet` call, `addText`, and `sch_describe` all
fail with `Sheet "late" on / points to late.kicad_sch, which does not exist.` (`src/context.ts:223`), because
`loadProject` runs before any editor logic. There is no tool that removes a sheet symbol, so the agent cannot
recover. This breaks REQUIREMENTS §4 "every tool that edits design files is safe to run twice (pi durable reruns a
phase after a crash)". Writing newly created files first, or letting `addSheet` recreate a missing file for a sheet
symbol it owns, fixes it.

**M4. `ArtifactRef.anchor` from the write tools is wrong off the root sheet.** Spec rev 3: sheets are reported as
`/` or `/<sheet>/`, "the same string wherever this package reports a sheet (`ArtifactRef.anchor.sheet`)". Observed
through `createToolPackage`:
- `sch_add_symbol { sheet: "inner", … }` → `anchor.sheet: "inner"` (the argument is passed through; KiCad's path
  is `/Power Stage/inner/`). `src/tools.ts:95-98`, `137-142`.
- `sch_move_symbol { ref: "R10" }` with R10 on `/Power Stage/inner/` → `anchor.sheet: "/"` (`src/tools.ts:212`
  passes no sheet).
- `sch_add_sheet` → the same anchor (parent coordinates, parent sheet) is attached to the new child file too, and
  the coordinates are the unsnapped request (200 rather than the written 199.39) (`src/tools.ts:175`).
- Any call addressed by pin (`sch_connect`, `sch_label`, `sch_add_power` with `"R1.2"`) has no anchor at all, though
  the resolved point and sheet are known inside the editor.
The viewers navigate by this string, so feedback / "show me the change" lands on the wrong page.

### Minor

**m1. `createProject` without `paper` resets an A3 schematic to A4.** `createProject({ title, paper: "A3" })` then
`createProject({ title })` → `changed: true`, `(paper "A4")`. The tool description says a repeat "only updates"
what is given. `src/editor.ts:354`, `364`. Related: nothing checks that a placement is on the page -
`sch_add_symbol` at (500, 500) on A4 succeeds with only the grid warning.

**m2. `addSheet` on an existing sheet (move / resize) leaves wires and labels on its pins behind, silently.**
R2 wired to sheet pin `one.S`: net `/one/S: R1.1 R2.2`; after `addSheet({ name: "one", at: <moved> })` →
`warnings: []`, net `/one/S: R1.1`, R2.2 unconnected, ERC `label_dangling` in the resize variant. `moveSymbol`
warns in the same situation; this does not. `src/editor.ts:398-408`. The "no room for another pin" error
(`editor.ts:274`) sends the agent down exactly this path.

**m3. Power symbols and label text collide with neighbours by default and nothing warns.** Looked at the render
of the 8-pin IC: `addPower("+5V", "U1.VOUT")` on a right-side pin draws the symbol 2.54 mm from the body with its
value text on top of the `FB` label of the next pin; `GND` on the two adjacent bottom pins (2.54 mm apart) overlaps
symbols and prints "GNDGND". `overlapWarnings` covers only symbol bodies of `addSymbol` / `moveSymbol`. For the
"professional and polished" bar the agent needs at least a warning (text / power-symbol overlap) or a longer
default stub on side pins. `src/editor.ts:570`, `234-239`.

**m4. Removal calls are not idempotent in the "same result" sense.** A second `removeSymbol({ ref })` throws
`No symbol with reference "R3"…` (tool: `isError: true`); `removeWire({ uuid })` likewise. State is unchanged, but
a rerun after a crash turns a success into an error result. `src/context.ts:95-100`, `src/editor.ts:527`, `686`.

**m5. `removeLabel` on a pin label leaves its stub wire**, which KiCad reports as an ERC *error* (`wire_dangling`),
with no warning in the result. `src/editor.ts:691-707`.

**m6. Unannotated references.** (a) `describeSchematic` de-duplicates by ref, so two `R?` appear as one component
and their pins merge into `R?.1`, `R?.2`; only one "not annotated" warning (`src/describe.ts:164-169`). (b)
`addSymbol({ ref: "U?", unit: 1 })` + `unit: 2` is accepted without warning and `annotate` makes them `U1` and `U2`
- two half-placed parts (ERC `missing_power_pin`). The notes state the limit; the tool neither refuses nor warns
and the `sch_add_symbol` description does not mention it (`src/editor.ts:436-438`, `727-737`). (c) Re-running
`addSymbol({ ref: "R?" })` after annotation is a no-op but warns "The body of R? overlaps the body of R3" - the
symbol is compared with itself (`src/editor.ts:234-239`).

**m7. Editing a symbol that is not from the `eisler` library rewrites its `lib_id`.** On a copy of the
`pic_programmer` demo, `setFields({ ref: "R1", fields: { Note: "x" } })` changed `(lib_id "pic_programmer:R")` to
`(lib_id "eisler:R")` (not embedded in that file), reset field positions / sizes / visibility and the instance
project name; netlist differs, ERC issues 44 → 47, `warnings: []`. `buildSymbolNode` always writes
`libId(model.name)` and takes `in_bom` / `on_board` from the library model rather than the instance
(`src/editor.ts:177-182`). The notes' claim that "files made by KiCad are edited in place too" holds for wires and
labels, not for symbols; either refuse non-`eisler` symbols with a message or keep the instance's own values. The
same rebuild discards any field position the owner adjusted in KiCad.

**m8. Small things.** Missing `at` gives `Cannot read properties of undefined (reading 'x')`; `mirror: "z"` is
written as `mirror y` (`canonicalOrientation`, `src/editor.ts:166-170`) - both only matter if the harness does not
validate arguments against the schema. `findSpace` / `sheets[].bbox` return float noise
(`15.239999999999998`, `135.26000000000002`) (`src/describe.ts:101-104`). Symbol origins snap to 1.27 mm, not the
spec's 2.54 mm default (`src/editor.ts:434`); not listed under "Differences from the spec". A mounting hole placed
with `symbol:` shows up under `missingIpn` and a footprint warning in `describeSchematic`; whoever owns the stage
brief should decide whether holes are parts.

## Notes file

Good enough to use and extend the package: API with examples, conventions, decisions, discovered KiCad facts and
limits are all there and matched what I observed. Add: a pin on a wire's interior is not connected by KiCad (M2);
the 2.54 → 1.27 origin grid difference; that symbol edits rebuild the node from the library model (m7); that
sheet moves do not carry wires (m2).

## Tests

No more tests needed beyond one per fix above; the one important unguarded behaviour is M1 (a refusal test for a
second power net / label of another name on the same point).

## Resolution

Fixer pass, 2026-11-28. Every major finding was reproduced first with the critic's scripts
(`packages/kicad-sch/.tmp/review/b.mjs`, `c.mjs`, `e.mjs`, `g.mjs`), fixed in `packages/kicad-sch/`, and the scripts
rerun. `npx tsc -b packages/kicad-sch` clean; `npx vitest run packages/kicad-sch` 12 passed (9 before + 3 new).

| Finding | Status | What was done |
|---|---|---|
| M1 second power net on a pin | fixed | `checkNetNames` (`src/wiring.ts`) runs after `addPower`, `label` and `connect`: two different power-symbol / global-label names on the wires joined to the touched point are refused (nothing written); another local / hierarchical name is a warning. `+5V` on a pin that has `GND` is now `Refused: this would short the nets "GND" … and "+5V" …`; a wire between a `+5V` and a `GND` symbol is refused the same way. Test added. |
| M2a pin on pin | fixed | `addSymbol` / `moveSymbol` warn `Pin R3.1 sits exactly on pin R2.2 …: KiCad connects them without a wire`; also for a pin landing on a wire end. Warning, not refusal (the review allowed either; stacking a pin on a prepared wire end is a legitimate move). |
| M2b label / power stub onto a neighbour | fixed | `checkStubEnd`: a new stub whose far end lands on another pin, sheet pin or wire is refused with the obstruction (`kind: "pin"`, `what: "R5.1"`). An existing stub is accepted, so reruns stay no-ops. |
| M2c pin on a wire interior | fixed | Warning from `addSymbol` / `moveSymbol` that the pin looks connected and is not, with the way to join it (`sch_connect` from the pin to an end of that wire — verified: the wire is split, a junction added, the pin is on the net). Fact recorded in the notes. |
| M3 crash between parent and child write | fixed | Both suggested fixes: `save()` writes new files first, and every edit call recreates a missing sheet file empty (warning in the result), so the same `addSheet` call or any other edit repairs the project. Read calls fail with that instruction. Test covers both orders of the interrupted write. |
| M4 anchors | fixed | The editor returns `focus` (sheet path as KiCad names it, that sheet's file, the written position); the tools build the anchor from it and attach it only to that file. `sch_add_symbol {sheet:"inner"}` → `/Power Stage/inner/`; `sch_move_symbol` → the symbol's own sheet; `sch_add_sheet` → snapped position, parent file only; pin-addressed `sch_connect` / `sch_label` / `sch_add_power` / `sch_no_connect` now carry an anchor. Region renders use the same sheet and point. Test added. |
| m1 paper reset; on-page check | fixed | `createProject` without `paper` keeps the paper. Off-page positions give a warning in `addSymbol`, `moveSymbol`, `addSheet`, `addText` (warning rather than refusal: adopted files may use other paper sizes). |
| m2 sheet move drops wires | fixed (warning) | `addSheet` on an existing sheet names the pins whose wires / labels were left behind. The wires are not dragged. |
| m3 power / label text collisions | fixed (warning) | `addPower` and `label` warn when the new power symbol or label is drawn over another power symbol or label, or a power symbol over a foreign pin; both cases from the review (`GND` on adjacent bottom pins, `FB` label over `+5V`) are reported. Extents are estimates; Reference / Value text of parts is not checked — still open as a limit. Default stub length unchanged. |
| m4 removal twice | fixed | `removeSymbol` on an unknown ref and `removeWire({uuid})` on an unknown uuid return `changed: false` with a "nothing to remove" warning. |
| m5 removeLabel leaves the stub | fixed | The stub `label` drew (single wire from the label point to a pin, leading nowhere else) is removed with the label; any other wire left with a free end there is reported. |
| m6a two `R?` in describe | fixed | Each unannotated symbol is listed as its own component; one warning per placeholder says how many and that their pins are reported together (KiCad's netlist cannot tell them apart). |
| m6b multi-unit `U?` | fixed | Refused with the instruction to use a numbered ref; in the tool description. |
| m6c self-overlap warning | fixed | Body overlap compares by uuid. |
| m7 non-eisler symbols rewritten | fixed | `setFields` edits the node in place (text only; new fields hidden at the origin; `dnp`), so `lib_id`, flags, field positions and instance data stay — on the demo: netlist identical, ERC 44 → 44, one property added. `moveSymbol` keeps the symbol's own `lib_id` / `in_bom` / `on_board`; it still lays the fields out again around the new placement (documented). |
| m8 missing `at`, `mirror: "z"` | fixed | `Symbol position must be a point { x, y } in mm, got undefined.`; `mirror must be "x" … or "y"`. |
| m8 float noise | fixed | `findSpace` and `sheets[].bbox` are rounded. |
| m8 origin grid 1.27 vs 2.54 | rebutted (documented) | Not changed: stock-style two-pin parts have pins at ±3.81 mm, so an origin on the 2.54 grid would put their pins *off* the 2.54 grid; snapping origins to 1.27 is what lets pins land on 2.54. Now listed under "Differences from the spec"; the tool text still recommends 2.54 for origins. |
| m8 mounting hole under `missingIpn` | still open (integrator) | Whether holes are parts is a stage-brief decision; noted under "For the integrator". |
| Notes additions | fixed | Pin on a wire interior, symbol-edit behaviour, sheet moves, origin grid, plus the new guards. |

Side effect to know about: the acceptance fixture placed `PWR_FLAG` where its text printed over the `SIG` label
(visible in the render); the new clutter warning caught it, and the fixture now hangs the flag below the wire.

