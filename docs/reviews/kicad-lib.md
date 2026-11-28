# Review: kicad-lib (wave 2, independent critic)

Verdict: **pass with fixes**. The package builds, its 10 tests pass, and the core claims hold up under
independent exercise against KiCad 10.0.5. Four things should be fixed before wave 3 leans on it (M1–M4).

## What I ran

- `npx tsc -b packages/kicad-lib` — clean. `npx vitest run packages/kicad-lib` — 10 passed (11.6 s).
- Scratch scripts under `packages/kicad-lib/.tmp/review/` (git-ignored; import `dist/`):
  - `fp.mjs` — 31 footprint specs (0201/0402 chips, polarised chips, TSSOP-20, MSOP+EP, DFN+EP with split
    paste, LQFP-48, rectangular QFN-38, SOT-23/-5/-223, 1xN / Nx1 / 2xN headers, plated and unplated holes,
    custom with oval THT + NPTH + rotated pads, bad inputs). Each: build, lint, `fp upgrade --force`, diff, hash.
  - `sym.mjs`, `sym2.mjs` — 40 symbol specs (large box, multi-unit, hidden pins, BGA-style numbers, style
    overrides, quoting, every discrete graphic, power symbols, bad inputs) through `sym upgrade --force`, plus a
    sweep of box layouts.
  - `read.mjs` — `readSymbolLibrary` on every stock symbol library (22 784 symbols); `readFootprint` +
    `footprintFacts` + `lintFootprint` on every 7th stock footprint (2 207 files).
  - `step.mjs` — `buildPackageModel` bounding boxes per kind; `writeStep` with clockwise, concave,
    self-intersecting, inverted-Z inputs; KiCad `pcb export step` and `pcb render` of a concave prism + 24-gon.
  - `tools.mjs` — all seven tools with a failing `recordChange`, updates, bad arguments, missing items;
    `library.lint` on a corrupt snapshot.
  - `lint.mjs` — 17 single mutations of a built SOIC-8 and 4 of a built symbol; `pinPadAgreement`; stock symbols.
  - `render.mjs` — looked at renders of a box IC symbol, NMOS, QFN-24, SOT-23.

## What held up (verified, not just read)

- Every valid footprint I built is lint-clean, loads in KiCad, and `fp upgrade --force` changes only the
  `generator` lines; `libraryItemHash` is unchanged. Same for every valid symbol with `sym upgrade --force`.
- Readers: 0 exceptions over 22 784 stock symbols and 2 207 stock footprints; pad counts equal `(pad ` counts on
  all 2 207; all 12 electrical types and `extends` resolve. Symbols without pins are only graphics/logos.
- STEP: KiCad exports and renders a concave L-prism given clockwise and a 24-gon (face count 8 + 26 + board 6 =
  40, no warnings, colours kept). Bad solids are refused with clear messages.
- Lint: each of 17 footprint mutations (no courtyard, no fab, no pin-1 dot, no fab reference, wrong model name,
  `.wrl`, off-grid pad, overlapping pads, moved pad 1, silk text size, shrunk courtyard, reference layer, …) is
  reported under the expected rule id. Symbol mutations likewise.
- Tools: second identical call reports `unchanged` and does not call `recordChange`; update is reported as
  `update`; path traversal is refused; missing items give actionable messages; a corrupt snapshot fails
  `library.lint` with `lib.unreadable` per file.

## Findings

### Major

**M1. A write whose commit fails (or is interrupted) is never committed on retry.**
`tools.ts:81-89` (`recordWrite`) calls `deps.recordChange` only when `written.changed`. Observed: with a
`recordChange` that throws, `sym_create` returns `isError` and the file is on disk; the identical retry returns
"unchanged (the file already had this content; nothing committed)" and `recordChange` is never called. The same
happens after a crash between `writeFileAtomic` and the commit, which is exactly the pi durable replay case
(REQUIREMENTS §4 "safe to run twice"; spec "no library file is ever left uncommitted"). The spec sentence "It is
not called when nothing changed" causes this, so the fix needs the integrator's nod: `parts.recordChange` already
returns `null` for clean paths (`docs/notes/parts.md` "Crash between write and commit"), so calling it on every
successful write tool call — or whenever the path is dirty — closes the gap without double commits. Acceptance 7's
"exactly once" still holds with a fake that mimics the clean-path behaviour. Unguarded by any test.

**M2. `buildSymbol` (box) produces symbols that fail its own lint for ordinary pin sets.**
`symbol-build.ts:116-117`: the body grows upward for top-pin names and downward for bottom-pin names
independently, so unequal name lengths move the body centre off the origin. Observed (`sym2.mjs`):
top `VBUS_IN` + bottom `GND` with 1 or 3 left pins → `sym.origin` error (offset 2.54); `VCC_IO_1V8`/`GND` → 3.81;
a top pin `VDDIO` with no bottom pin → 3.81; two bottom pins `PGND`,`AGND` with no top pin → 2.54. `sym.origin`
is an error, so `library.lint` fails and the agent's only remedies are renaming pins or moving them to another
side. Spec: "The builders must produce items that pass their own lint". Fix is to size top and bottom name room
symmetrically (or shift the row block). `style.pinPitchMm: 5.08` with three left pins has the same symptom
(offset 2.54).

**M3. Pins with an unrecognised `side` are dropped silently.**
`symbol-build.ts:110` filters pins per side name; anything else vanishes. Observed: `sym_create` with
`side: "north"` on its only pin creates and commits a symbol with `pinCount: 0` and reports "Lint: clean".
`electrical` is validated ("unknown electrical type"), `side` and `shape` are not. A pin lost between datasheet
and symbol is the worst error this package can make; `buildSymbol` is also a public API other packages call
without the tool schema in front of it. Throw on an unknown side, and consider a lint error for a BOM symbol
with no pins.

**M4. Diode-family and polarised-capacitor graphics place pins by spec order and ignore the names.**
`symbol-graphics.ts:75-85`: the first pin is put at the cathode bar. Observed: a spec with pins
`[{1, "A"}, {2, "K"}]` yields a symbol whose pin named `A` sits at the cathode bar, lint-clean, stable in KiCad.
Pin names and numbers are hidden on discretes, so neither the render nor the facts table (number, name, type,
side) shows the reversal, and a verifier comparing the pin table with the datasheet passes it. Parts whose
datasheet pin 1 is the anode are common (SOT-23 diodes, many LEDs). Transistors are matched by name
(`G/D/S`, `B/C/E`); diodes and `capacitor-polarized` should be matched the same way (`K`/`C` vs `A`, `+` vs `-`)
and refused when the names do not say which is which. The house rule `sym.two-terminal-orientation` itself says
"cathode (pin 1, named K)", and nothing checks it.

### Minor

**m1. Pad-grid rounding distorts land patterns and the facts a verifier reads** (builder's integrator item 1 —
I confirm it and recommend the 0.001 mm rule value). Observed: TSSOP-20 at 0.65 mm pitch comes out with rows at
±0.33, ±0.98 … (centre gap 0.66, the rest 0.65); SOIC span 4.95 → `rowSpanX 4.96`; 0603 pad pitch 1.65 → `pitch
1.66`; SOT-23-5 pad 1.325 → 1.33. The verifier will see a datasheet mismatch on every 1.27 / 0.65 mm part.

**m2. Discrete graphics accept exactly their nominal pin count.** `nmos` with five pins (S,S,S,G,D — any SO-8 /
PowerPAK FET) and `crystal` with four pins (two GND pads) are refused ("graphic "nmos" needs 3 pin(s)"). The
workaround (three symbol pins, footprint pads sharing numbers → `lib.footprint.pad-number-duplicate` warning)
works but is not in the notes or the tool description; the first project will hit it with its power FETs.

**m3. Unactionable errors for malformed arguments.** Observed through the tools: `sym_create` without `units` →
"Cannot read properties of undefined (reading 'length')"; `fp_create` without `options` → "… (reading
'description')"; unknown footprint `kind` → "… (reading 'name')". Kind-specific missing fields are reported well
("needs span > 0, got undefined"); these three are not.

**m4. Leaded 3D models take their lead extent from the pads, not the package.** `buildPackageModel` for SOIC-8
(span 4.95, pad 1.95) gives an X extent of 6.52 mm where the package is 6.0 mm; LQFP-48 gives 9.6 mm vs 9.0 mm.
`FootprintSpec` has no lead-span field, so this cannot be exact, but `modelFacts.sizeX/sizeY` will not match a
datasheet's overall width and the notes should say so for the verifier.

**m5. A footprint with an empty `descr` lints clean** (mutation test). Symbols have `name.property.description`;
footprints have no equivalent, though `FootprintOptions.description` is required when building.

**m6. Notes gaps.** Add: the M1 behaviour (until fixed), the exact-pin-count limit (m2), the lead-extent
approximation (m4), and that `buildSymbol` does not validate `side`/`shape` (until M3 is fixed). Otherwise the
notes are accurate and sufficient; every claim I spot-checked in them matched what I observed.

## Not checked

- `recordChange` against the real `parts` implementation (used a fake); the M1 fix should be tested with it.
- Whether the harness validates tool arguments against the JSON schema before `execute` (affects how often M3 /
  m3 are reachable through the tools; `buildSymbol` / `buildFootprint` as library calls are affected regardless).
- Geometric validity of STEP solids beyond "OpenCascade loads, re-exports and renders them".

## Resolution (fixer, 2026-11-28)

Every major finding was reproduced first with `packages/kicad-lib/.tmp/fix/repro.mjs` (same symptoms as
reported), then fixed in `packages/kicad-lib/`. After the fixes: `npx tsc -b packages/kicad-lib` clean;
`npx vitest run packages/kicad-lib` 12 passed (the 10 original tests plus two new ones; acceptance 7 extended).
The changed symbol layouts were re-checked against KiCad (`.tmp/fix/stable.mjs`: 4 boxes, 3 polarised discretes —
`sym upgrade --force` changes only the generator line, lint clean).

| Finding | Status | What was done |
|---|---|---|
| M1 commit lost on retry | **fixed** (needs the integrator's nod, notes item 7) | `tools.ts` `recordWrite` now calls `deps.recordChange` on every successful write-tool call and relies on it returning `null` for clean paths. A retry after a thrown or interrupted commit reports "unchanged on disk, but an earlier call had left it uncommitted; now committed as …" and sets `changed`. Test: a `recordChange` that throws, then the identical retry commits once, a third call records nothing. The test fake now mimics `parts.recordChange` (null when clean), so acceptance 7's "exactly once" still holds. Open detail: the action for an unchanged-but-uncommitted file is `update`; whether it was a first create cannot be known without a new dependency. Not tested against the real `parts.recordChange`. |
| M2 box fails `sym.origin` | **fixed** | `symbol-build.ts` `boxLayout` moves the unit along Y by whole grid steps until the body centre is within half a grid step of the origin (`centringShift`). All six reported cases (incl. `pinPitchMm` 5.08 with four left pins — with three it was already clean here) now lint clean; layouts already within tolerance are byte-identical to before. Test added. |
| M3 pins with unknown side dropped | **fixed** | `buildSymbol` validates `electrical`, `shape` and `side` of every pin and `boxLayout` refuses a pin without a valid side. New lint error `lib.symbol.no-pins` for an in-BOM symbol without pins (references `H`, `MH`, `FID` exempt, so a pinless mounting-hole symbol still passes). Tests added. |
| M4 diode / polarised capacitor by spec order | **fixed** | `symbol-graphics.ts` `polarPins`: diode family placed by name (`K`/`C`/`CATHODE`/`KATHODE` left, `A`/`ANODE` right), `capacitor-polarized` by `+`/`P`/`POS`/`POSITIVE` (top) and `-`/`N`/`NEG`/`NEGATIVE`; refused with an actionable message when the names do not identify exactly one of each. New lint error `lib.symbol.polarity-orientation` for a two-pin `D` / `C` symbol whose named pins are the wrong way round. `sym_create` description updated. Behaviour change: a diode spec with unnamed pins is now refused. Tests added. |
| m1 pad-grid rounding | **still open** (integrator / knowledge owner) | The value is `fp.pad-grid` in `packages/knowledge`, outside this feature's directories; the builders read it from there. Notes items 1 and 8 carry the measured cases and the 0.001 mm recommendation. |
| m2 exact pin count for discretes | **documented, not changed** | The limit and the workaround (one symbol pin per function, repeated pad numbers on a `custom` footprint, or a `box`) are in the notes and in the `sym_create` `graphic` description. Stacked pins were not added (a feature, not a fix). |
| m3 TypeErrors for malformed arguments | **fixed** | `buildSymbol` names missing `units` / `pins` / `reference` / `description` and an unknown `graphic`; `buildFootprint` names an unknown `kind`, missing `options` / `options.description`, and turns a missing field object of a kind into a message naming the footprint and kind. Test added through the tools. |
| m4 lead extent of leaded models | **documented, not changed** | Notes ("3D models are simple on purpose", "Issues for other owners: verification") state that `modelFacts` X/Y size of a leaded part is the land-pattern extent. An exact value needs a lead-span field in `FootprintSpec` (spec change). |
| m5 empty `descr` lints clean | **fixed** | New structural lint error `lib.footprint.description`. Test added. |
| m6 notes gaps | **fixed** | Notes updated for M1 (new behaviour), the pin-count limit, the lead-extent approximation, pin validation, the new lint rules and the centring shift. |

Nothing was rebutted. Not done: lint for a two-pin diode whose pins are *unnamed* (the builder refuses to create
one; a hand-edited file would pass), and the "Not checked" items of the review remain unchecked.

