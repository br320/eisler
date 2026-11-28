# kicad-lib — notes

Package `@eisler/kicad-lib` (`packages/kicad-lib/`). Depends on `@eisler/contracts`, `kicad-core`, `kicad-runner`,
`knowledge`, `store`; no third-party dependencies. Status: spec implemented, all nine acceptance items pass against
KiCad 10.0.5; the wave-2 follow-ups (`docs/notes/wave2-followups.md`, "kicad-lib") are applied — see
"Wave-2 follow-ups" below for what changed.

Build `npx tsc -b packages/kicad-lib` · test `npx vitest run packages/kicad-lib` (13 tests, ~14 s; the 7 that need
KiCad and the stock corpus are skipped when `kicadCorpus()` is undefined). Scratch goes to `packages/kicad-lib/.tmp/`.

Open points for the integrator are at the bottom (one: `itemFrame` returns no frame). The independent review and
what was done about each finding are in `docs/reviews/kicad-lib.md` ("Resolution").

## Wave-2 follow-ups (applied)

1. **Pad grid 0.001 mm.** No code change: the builders read `fp.pad-grid` from knowledge, which is now 0.001.
   Datasheet values come back exactly: SOIC-8 (span 4.95, pitch 1.27) → pads at x ±2.475, y ±0.635 / ±1.905,
   `footprintFacts.summary` `rowSpanX 4.95`, `pitch 1.27`; 0603 (pitch 1.65) → pads at ±0.825, `rowSpanX 1.65`,
   `pitch 1.65`. Both are asserted in the test "lays out the land patterns the specs describe". A value finer than
   the grid is still rounded (halves away from zero): TSSOP-20 with span 5.725 has pads at ±2.8625 → ±2.863,
   `rowSpanX 5.726`.
2. **Changelog action.** Confirmed as built by the integrator: `recordChange` on every write-tool call, action
   `update` when the file existed before the call. No change.
3. **New exports `renderModelGlb` and `itemFrame`** (`src/render.ts`). `renderModelGlb` works and is tested against
   KiCad. **`itemFrame` always returns `undefined`**: KiCad's export bounding box depends on text extents this
   package cannot compute — see "Facts discovered".
4. **`sym_create`'s description states the pin rules** (K / A, + / -, pin counts per graphic), as the `graphic`
   parameter description and the refusal messages already did.

## What exists

| File | Holds |
|---|---|
| `src/types.ts` | every public data type (`SymbolModel`, `SymbolSpec`, `FootprintModel`, `FootprintSpec`, `Pad`, `Solid`, `ItemFacts`, `LintIssue`, …) |
| `src/style.ts` | `houseStyle()` — every dimension the builders use, read from the knowledge style rules; `pinLengthFor` |
| `src/symbol-read.ts` | `readSymbolLibrary`, `readSymbolFile`, `symbolModel`, `symbolShapes`, `pinEndpoint`, `pinBodyEnd`, `pinSide` |
| `src/symbol-build.ts` | `buildSymbol`, `writeSymbol`, `symbolPath`, box layout, KiCad's save order, `naturalCompare` |
| `src/symbol-graphics.ts` | the discrete graphics (resistor … mounting-hole) and power symbols |
| `src/footprint-read.ts` | `readFootprint`, `readFootprintFile`, `footprintModel`, `footprintGraphics`, `footprintTexts`, `padBox` |
| `src/footprint-build.ts` | `footprintPlan` (land pattern per kind), `renderFootprint` (house style), `buildFootprint`, `writeFootprint` |
| `src/step.ts` | `writeStep`, `stepBoundingBox`, `rectProfile`, `circleProfile` |
| `src/model.ts` | `buildPackageModel`, `writeModel`, `modelPath` |
| `src/preview.ts` | `previewBoard` — a one-footprint scratch board for 3D renders |
| `src/render.ts` | `renderModelGlb` (footprint + model → GLB), `itemFrame`, `writePreviewScene` (internal: the scratch project `model_inspect` and `renderModelGlb` share) |
| `src/facts.ts` | `symbolFacts`, `footprintFacts`, `modelFacts`, `contentHash`, `pinPadAgreement` |
| `src/lint.ts` | `lintSymbol`, `lintFootprint`, item classes, the property computations |
| `src/checks.ts` | `checks` (`library.lint`), `SNAPSHOT` names |
| `src/tools.ts` | `createToolPackage` — the seven tools |
| `src/write.ts` | `writeIfChanged`, `assertItemName` |
| `test/kicad-lib.test.ts` | the acceptance list |

## Public API, one example each

```ts
import * as lib from "@eisler/kicad-lib";

// symbols
const { version, symbols } = lib.readSymbolLibrary(text);        // SymbolModel[]; pins/graphics resolved through extends
const sym = await lib.readSymbolFile("/abs/library/symbols/R.kicad_sym");
lib.symbolModel(node, byName?);                                  // from a (symbol …) list you already have
sym.pins[0];                                                     // { number, name, electrical, shape, unit, at, angle, length, hidden }
lib.pinEndpoint(pin);                                            // = pin.at, the wire end (symbol coordinates, Y up)
lib.pinBodyEnd(pin); lib.pinSide(pin);                           // end at the body; "left" | "right" | "top" | "bottom"
lib.symbolShapes(sym);                                           // body graphics: kind, unit, strokeWidth, points
const node = lib.buildSymbol({ name: "R", reference: "R", description: "Resistor", graphic: "resistor",
  units: [{ pins: [{ number: "1", name: "", electrical: "passive", side: "top" }, { number: "2", name: "", electrical: "passive", side: "bottom" }] }] });
lib.composeSymbolLibrary([node]);                                // re-exported from kicad-core, with symbolNodes
await lib.writeSymbol(library, spec);                            // { path, changed, existed } → symbols/<name>.kicad_sym

// footprints
const fp = lib.readFootprint(text);                              // FootprintModel: pads, boxes per layer, models, attr + attributes
await lib.readFootprintFile(path);
lib.footprintGraphics(fp); lib.footprintTexts(fp);               // typed graphics / fields + fp_text
lib.padBox(pad);                                                 // axis-aligned copper box
const fpNode = lib.buildFootprint(
  { kind: "gullwing-dual", name: "SOIC-8_3.9x4.9mm_P1.27mm", pins: 8, pitch: 1.27, body: { l: 4.9, w: 3.9, h: 1.75 }, span: 4.95, pad: { x: 1.95, y: 0.6 } },
  { description: "SOIC, 8 pin" });
await lib.writeFootprint(library, spec, options);                // → footprints/eisler.pretty/<name>.kicad_mod
lib.footprintPlan(spec); lib.renderFootprint(plan, options);     // the two halves of buildFootprint, if you need a new kind
lib.modelReference("X");                                         // "${KIPRJMOD}/lib/3d/X.step"

// 3D models
const solids = lib.buildPackageModel(spec);                      // Solid[] from the same FootprintSpec
const step = lib.writeStep(solids, { productName: "X" });        // STEP AP214 text, deterministic
await lib.writeModel(library, "X", solids);                      // → models/X.step
lib.stepBoundingBox(step);                                       // { min: {x,y,z}, max: {x,y,z} }
lib.rectProfile(-1, -1, 1, 1); lib.circleProfile(0, 0, 1.0);     // profiles; a circle is a 24-gon
lib.previewBoard(fpNode, { modelPath: lib.modelReference("X") }); // .kicad_pcb text: the footprint at (100,100) on a small board
await lib.renderModelGlb({ library, name: "X", kicad: runner, outDir: join(library.root, ".cache", "glb", "X") });
                                                                 // → "<outDir>/X.glb": library footprint X + models/X.step on previewBoard
lib.itemFrame("footprint", fileText);                            // SvgFrame | undefined — always undefined today (see below)

// facts, hash, lint
lib.symbolFacts(sym); lib.footprintFacts(fp); lib.modelFacts(step, "X");   // { kind, name, contentHash, table, summary }
lib.contentHash("footprint", fileTextOrBytes);                   // = kicad-core libraryItemHash; "model3d" = SHA-256 of the bytes
lib.pinPadAgreement(sym, fp);                                    // { missingPads, unusedPads }
lib.lintSymbol(sym); lib.lintFootprint(fp);                      // LintIssue[]; [] = conforms
lib.symbolClasses(sym); lib.footprintClasses(fp);                // ["power-symbol"], ["mechanical-footprint"], …
lib.uncomputedProperties();                                      // check properties lint has rules for but cannot compute: [] today
lib.houseStyle();                                                // the numbers the builders use, from knowledge

// harness
lib.checks;                                                      // [library.lint]
lib.createToolPackage({ kicad: runner, recordChange: parts.recordChange });   // sym_create, sym_inspect, fp_create, fp_inspect, model_create, model_inspect, lib_list
```

### Coordinates and spec conventions (read before writing a spec)

- Symbols: Y up. Footprints: Y down, pad 1 top-left. 3D models: X right, **Y up** (footprint Y negated), Z = 0 at the
  board surface. `buildPackageModel` does the Y flip; explicit `Solid`s must already be in the model frame.
- `chip`: `bodyMm.l` along X, `bodyMm.w` along Y; pads `1` (left) and `2` at x = ∓`pad.pitch`/2 (`pitch` = pad centre
  to pad centre), each `pad.x` × `pad.y`.
- `gullwing-dual` / `noleads-dual`: **`body.w` along X (across the pin rows), `body.l` along Y**; `span` = pad centre
  to pad centre across the body; `pad.x` across, `pad.y` along the row. Pins `1…n/2` down the left, the rest up the
  right. `thermalPad` gets number `pins + 1`. The two kinds have the same land pattern and differ in the 3D model.
- `quad`: `pinsPerSide` = [pins on each of left/right, pins on each of top/bottom]; `span` = [x, y] centre to centre;
  `pad` is a left/right pad (top/bottom pads are the same turned 90°); numbering counter-clockwise from the top of
  the left side; `thermalPad` gets the next number.
- `sot`: pads exactly as listed; `body.w` along X, `body.l` along Y.
- `header-tht`: `cols` along X, `rows` along Y, pad 1 at the origin; numbering runs across the shorter direction
  first (2 × N: 1-2 across, then the next pair). `pad` = pad diameter; `body.h` = overall height above the board.
- `mounting-hole`: unplated → pad `""` `np_thru_hole`; plated → pad `1`, diameter `pad` (default 2 × drill).
  `keepout` = courtyard **diameter**. Attributes `exclude_from_pos_files exclude_from_bom`, no type, no model.
- `custom`: pads and body box as given; a pin-1 mark is drawn when `pin1` is given or more than two numbered pads
  exist. A custom footprint is *not* guaranteed lint-clean (e.g. an off-centre body fails `fp.smd-origin`).
- Symbol `graphic`: unpolarised two-terminal graphics take the spec's **first pin at the top** (resistor,
  capacitor, inductor, crystal, fuse, ferrite). **Polarised parts are placed by pin name, never by spec order**
  (names and numbers are hidden on discretes, so a reversal would be invisible): diode / led / zener / schottky /
  tvs need exactly one pin named `K` (also `C`, `CATHODE`, `KATHODE`; drawn left, at the bar) and one named `A`
  (`ANODE`; right); `capacitor-polarized` needs one named `+` (`P`, `POS`, `POSITIVE`; top) and one named `-`
  (`N`, `NEG`, `NEGATIVE`). Names are compared case-insensitively; anything else is refused with a message. The
  pin *numbers* are whatever the datasheet says (pin 1 may be the anode). Transistors match pins by the first
  letter of the name (G/D/S, B/C/E), falling back to spec order control, top, bottom; D/C is at the top for both
  polarities. `side` is ignored for discrete graphics (but must be a valid side when given). `test-point` has one
  pin; `mounting-hole` zero or one.
- **Discrete graphics take exactly their nominal pin count** (2; transistors 3). A package with several
  terminals of one function — an SO-8 / PowerPAK FET (S,S,S,G,D,D,D,D), a crystal with two GND pads — is
  refused (`graphic "nmos" needs 3 pin(s)`). Give one symbol pin per function and repeat that number on the
  footprint pads (a `custom` footprint; lint then raises only the `lib.footprint.pad-number-duplicate` warning,
  which is the intended confirmation prompt), or draw the part as a `box`.
- `buildSymbol` validates every pin before drawing: `electrical`, `shape` and `side` must be known values, and a
  box pin without a valid `side` is an error — a pin is never dropped. Missing `units` / `pins` / `description` /
  `reference` and an unknown `graphic` are reported by name. `buildFootprint` likewise names an unknown `kind`,
  missing `options` and a missing field object of the kind.
- Power symbols (`power: true`): `units: [{ pins: [] }]` is enough (pin `1`, `power_in`, name = Value = symbol
  name); give one pin to change number or type (`power_out` for `PWR_FLAG`, with `reference: "#FLG"`). Names
  matching `GND|VSS|VEE|EARTH` or starting with `-` are drawn pointing down, others as an upward bar.

### `renderModelGlb` and `itemFrame` (for the server, wired by app)

- `renderModelGlb(input: { library: LibraryPaths; name: string; kicad: KicadRunner; outDir: string }): Promise<string>`
  reads `footprints/eisler.pretty/<name>.kicad_mod` and `models/<name>.step`, writes a scratch project into
  `outDir` (`preview.kicad_pcb`, `lib/3d/<name>.step`; KiCad adds `preview.kicad_prl`), runs `kicad.boardGlb` and
  returns `<outDir>/<name>.glb`. The model is always rendered on **the footprint of the same name** (`name.model`).
  It rejects, naming the file, when the footprint or the model is missing or the footprint has no `(model …)`
  (mechanical footprints). `outDir` must be a directory KiCad can see (not `/tmp`) and should be one per model:
  the board file name is fixed. Nothing is cached here — app's `modelGlb(stepPath)` takes `name` from the STEP
  file's base name and caches by the STEP hash. Overwriting an existing `outDir` is fine (same call twice gives
  the same files).
- `itemFrame(kind: "symbol" | "footprint", fileText: string): SvgFrame | undefined` is exported with the agreed
  signature so app can pass it to the server now, and **returns `undefined` for every item**. The server then
  sends no `frame` and symbol / footprint views keep whole-artifact anchors, as today. Reason and a way forward:
  "Facts discovered" (export view box) and "Ideas, not built".

### Tools

| Tool | Arguments | Notes |
|---|---|---|
| `sym_create` | a `SymbolSpec` (the spec itself is the argument object) | write; the tool description states the polarity-naming and pin-count rules |
| `sym_inspect` | `{ name, source? }` | `source`: `"library"` (default) or `"project"` (the `kicad/lib/` snapshot) |
| `fp_create` | `{ spec: FootprintSpec, options: FootprintOptions }` | write |
| `fp_inspect` | `{ name, source?, layers? }` | |
| `model_create` | `{ footprint: FootprintSpec }` or `{ name, solids: Solid[] }` | write; exactly one of the two |
| `model_inspect` | `{ name, source?, footprint? }` | with `footprint`: top + angled 3D render on a scratch board |
| `lib_list` | `{ source? }` | |

- Results: `text` (outcome line, facts table, lint list, render paths), `data: { path, facts, lint }`
  (`model_*`: `{ path, facts, boundingBox }`), `images` (PNG), and for a write that changed something
  `changed: [{ path: "library:symbols/X.kicad_sym" }]`.
- **`recordChange` is called with absolute paths** (what `write*` returns) on **every successful write-tool
  call**, after the file is on disk: `{ action: "create" | "update", subject: "symbol:X" | "footprint:X" |
  "model3d:X", summary, by: ctx.caller, project: ctx.project.slug }`. It must return `null` and do nothing for
  clean paths, as `parts.recordChange` does — that is what makes a repeated call record nothing. This departs
  from the spec sentence "not called when nothing changed" on purpose (review M1): a call whose commit threw, or
  that was interrupted between the write and the commit (pi durable replay), leaves the file on disk; the retry
  finds identical content and would otherwise never commit it. Outcomes in the tool text: `created, committed as
  …` / `updated, committed as …` / `unchanged (… nothing recorded)` (recordChange returned null) / `unchanged on
  disk, but an earlier call had left it uncommitted; now committed as …` (with `changed: [...]` set). For the
  last case the action is `update` (the file existed before the call); whether the interrupted call was the
  item's creation cannot be known from here, so a crash during a first create is logged as `update` with the
  summary "Commit <kind> <name> left uncommitted by an earlier call". (Both points confirmed by the integrator
  in the wave-2 follow-ups.)
- Renders go to `<library>/.cache/renders/{symbols,footprints,footprints-<layers>,model-<name>}/`. A failed render
  does not fail the tool: the text says `Render failed (…)` and the item stays written.
- Any error (bad name, bad spec, missing item, KiCad failure) comes back as `isError: true` with the message; the
  tools do not throw. Names are validated against `name.symbol` / `name.footprint`, which is also what stops a
  `../` path.

### `library.lint`

Reads the project snapshot as `parts.syncProjectLibrary` writes it: `kicad/lib/eisler.kicad_sym`,
`kicad/lib/eisler.pretty/*.kicad_mod`, `kicad/lib/3d/*.step` (names exported as `SNAPSHOT`). Per item it reports
every `LintIssue` (`code` = rule id, `at.path` = the project-relative file) and adds: `lib.unreadable` (error),
`lib.footprint.model-missing` (error: the footprint's model is not in `3d/`), `name.model` (warning: a model no
footprint is named after), `lib.empty-snapshot` (info, nothing to lint → pass). `fail` iff an error exists.
A `not-checked` lint issue becomes a **warning** whose message starts `[not checked]` — visible, never a silent pass.

## Lint: what is computed

All 43 `library-item` rules with a check are computed (`uncomputedProperties()` is `[]`; a test asserts it). Rules
are picked by the namespace of `check.property`: `symbol.*` / `name.symbol` → `lintSymbol`; `footprint.*` /
`name.footprint` → `lintFootprint`; `model.*` / `name.model` → evaluated by `lintFootprint` **on the footprint's model
reference** (there is no separate model lint: file name ends `.step`, identity transform, base name = footprint
name). A rule for the item's kind whose property is in no known namespace yields `not-checked`.

Structural rules (ids `lib.*`):

| Id | Severity | Meaning |
|---|---|---|
| `lib.symbol.required-property` | error | one of Reference / Value / Footprint / Datasheet / Description is absent, or Reference / Value is empty |
| `lib.symbol.pin-number-across-units` | error | a pin number is used in two units (the style rule counts duplicates per unit only) |
| `lib.symbol.no-pins` | error | an in-BOM symbol without pins, unless its reference is `H`, `MH` or `FID` (mounting hole, fiducial) |
| `lib.symbol.polarity-orientation` | error | a two-pin `D` symbol whose pin named K/C is not left of the pin named A, or a two-pin `C` symbol whose pin named + is not above the pin named - (only when the names identify both pins; `sym.two-terminal-orientation` has no machine check of its own) |
| `lib.symbol.extends-unresolved` | not-checked | the `extends` parent is not in the same library; nothing else is checked |
| `lib.footprint.description` | error | empty `descr` |
| `lib.footprint.no-pads` | error | no copper pad (mechanical footprints exempt) |
| `lib.footprint.pads-overlap` | error | copper pads of different numbers overlap on a shared copper layer (bounding boxes) |
| `lib.footprint.pad-number-duplicate` | warning | several copper pads share a number — right only for one terminal |
| `lib.footprint.model-path` | error | no `(model …)` (mechanical footprints exempt) |

Unique pin numbers per unit, pins on the grid, zero-length pins, courtyard / fab outline present and Reference on
silk are covered by the style rules themselves (`sym.pin-number-unique`, `sym.pin-grid`, `sym.pin-length`,
`fp.courtyard-closed`, `fp.fab-outline`, `fp.reference-layer`), so they are not repeated as `lib.*` rules.

Interpretations made where the vocabulary leaves room (change here if the owner of the rules disagrees):

- **Hidden fields are not measured** for text height / thickness: they are never drawn, and KiCad's own hidden
  `Datasheet` / `Description` fields are 1.27 mm, which would fail `fp.fab-text-max` on every KiCad-saved footprint.
  (The builders write them at 1.0 / 0.15 mm anyway.)
- A text without `(thickness …)` is taken as height / 8. **Assumption, not verified against KiCad's source.**
- Courtyard clearance is measured from the courtyard line to pad bounding boxes (round pads and round outlines as
  discs) and to the F.Fab graphics' points; something outside the courtyard's bounding box gives a negative value.
  Silk-to-pad clearance uses pad bounding boxes and subtracts half the stroke width.
- Closed outlines: every rectangle, circle and polygon counts as one; lines and arcs count per loop joined end to
  end (0.001 mm).
- `footprint.pad1.direction` with no pad `1` / `A1` gives `no-pad-1`, which fails the rule with that word in the
  message.
- "More than two pads" for the orientation-mark rules counts pads with copper or a hole (paste windows excluded).

## Decisions and why

- **Builders read their numbers from knowledge** (`houseStyle()`): pin grid, pin lengths, text size, strokes, silk /
  fab / courtyard widths, clearances, grids, text sizes. Four values exist only in rule prose and are constants in
  `style.ts`, each tied to its rule id and failing loudly if the rule disappears: silk outline offset 0.11 mm
  (`fp.silk-outline`), pin-1 dot 0.5 mm (`fp.pin1-silk`), chamfer 1.0 mm / 25 % (`fp.pin1-fab`).
  Constants that are not style: SMD pad corner radius (25 % of the short side, max 0.25 mm — KiCad library
  practice), thermal paste coverage 64 % (inside the 50–80 % of `fp.thermal-pad-paste`).
- **Items are written in KiCad's saved form**, so `sym upgrade --force` / `fp upgrade --force` change only the
  `generator` lines (tested for 5 symbols and 5 footprints; checked by hand for 14 footprints and 22 symbols) and
  `contentHash` is unchanged. Footprint uuids are deterministic: `deterministicUuid("eisler.footprint", name,
  <item text>, <occurrence>)`, so editing one pad does not renumber the others. Library symbols carry no uuids.
- **Footprint geometry.** F.Fab: nominal body, pin-1 corner chamfered as an `fp_poly` (or a rectangle plus a line
  25 % in from the pad-1 end for `polarized` chips). F.CrtYd: one `fp_rect` around body and pads + 0.25 mm, snapped
  outward to 0.01 mm (a circle for mounting holes). F.SilkS: the body outline 0.11 mm outside F.Fab as `fp_line`s,
  cut back to 0.2 mm + half a line width from every pad, pieces under 0.2 mm dropped; the pin-1 dot is a filled
  `fp_circle` with stroke 0, placed straight up / left / down / right of pad 1 — the nearest position 0.2 mm clear
  of every pad and outside the silk outline (QFN: left of pad 1; SOIC: above pad 1). `polarized` chips get a bar
  beyond pad 1 instead. Reference 0.25 mm above the courtyard (or the dot), Value below, `${REFERENCE}` centred on
  F.Fab at 0.5–1.0 mm (a tenth of a millimetre steps, thickness 15 %), turned 90° when the body is taller than wide.
- **Symbol box layout.** Pins by side in spec order, one empty slot where `group` changes; body half-width a
  multiple of 2.54 mm sized for the longest left + right names (0.9 × text size per character); top / bottom edges
  one pitch beyond the outer pins, more when top / bottom names need room. The unit (body and pins) is then moved
  along Y by whole grid steps until the body centre is within 1.27 mm of the origin, so unequal top / bottom name
  lengths, a top row without a bottom row, or `pinPitchMm` 5.08 cannot fail `sym.origin` (review M2; layouts that
  were already within 1.27 mm are unchanged). An even slot count leaves the body centre 1.27 mm off the origin,
  which `sym.origin` allows. Consequence: the first left pin is not always at the same Y for the same row count. Single-unit parts: rectangle in `NAME_0_1`, pins in
  `NAME_1_1`; multi-unit: rectangle + pins per `NAME_<n>_1`. Fields: Reference top-left above, Value bottom-left
  below (box); right of the body (discretes); hidden Footprint / Datasheet / Description; `ki_keywords` /
  `ki_fp_filters` only when given. Discretes hide pin names and numbers.
- **Resistor is 2.54 × 5.08 mm (2:1), not "about 3:1"** as `iec.resistor` words it: the corners must be on the
  1.27 mm grid, pin ends on the 2.54 mm grid and pins 2.54 mm long, which leaves 2:1 or 4:1. The check
  (`rectangle`) passes.
- **3D models are simple on purpose** (planar faces only): chip = body between two end terminals; leaded = body
  + per pad a foot and a leg (two boxes, not a bent lead); leadless = body from 0.05 mm with flat terminals and
  exposed pad below; header = 2.54 mm housing + square posts from −3 mm to `body.h`. **The leads of a leaded model
  end at the outer pad edge, not at the package's lead tips** (`FootprintSpec` has no lead-span field): SOIC-8
  with span 4.95 / pad 1.95 gives an X extent of 6.51 mm where the package is 6.0 mm; LQFP-48 9.6 vs 9.0 mm. So
  `modelFacts` `sizeX` / `sizeY` of a leaded part are the land-pattern extent and will exceed the datasheet's
  overall width; compare body size and height (Z extent) with the datasheet, not the lead span. The body's pin-1 corner is
  chamfered like F.Fab (that is the model's pin-1 feature; it does not change the bounding box). Colours are fixed
  (dark body, metal leads; a chip named `C_…` is tan).
- **`writeStep` is deterministic**: fixed `FILE_NAME` timestamp, no host name. One product per file, all solids as
  `MANIFOLD_SOLID_BREP`s in one `ADVANCED_BREP_SHAPE_REPRESENTATION`, one `STYLED_ITEM` colour per solid.
- **`stepBoundingBox` uses the points of `VERTEX_POINT`s** (all 3D `CARTESIAN_POINT`s only when a file has no
  vertices): exact for planar solids; for a foreign model with curved faces it is the box of the vertices and can be
  smaller than the true envelope.
- **`write*` return `{ path, changed, existed }`** (`existed` is an addition: the tools need it to say `create` or
  `update`). Writes are `store.writeFileAtomic`; byte-identical content is not rewritten.
- **Additions to the spec's types**: `FootprintModel.attributes` (all `(attr …)` tokens — needed for the
  mechanical class), `SymbolModel.parentNode` (the resolved `extends` parent), `FootprintOptions.model3d: ""` to
  write no model, exports `symbolModel`, `footprintModel`, `footprintPlan`, `renderFootprint`, `previewBoard`,
  `symbolShapes`, `footprintGraphics`, `footprintTexts`, `padBox`, `pinBodyEnd`, `pinSide`, `naturalCompare`,
  `houseStyle`, `symbolClasses`, `footprintClasses`, `uncomputedProperties`, `SNAPSHOT`, path helpers.
- `SymbolModel.pins` / `bodyBox` cover body style 1 only (De Morgan alternates would duplicate every pin number).
- `readSymbolFile` accepts a file with several symbols when exactly one is not a parent of another (a derived symbol
  with its parent); the builders never write `extends`.

## Facts discovered (KiCad 10.0.5)

- **Power symbols are `(power global)`** in KiCad 10 (the spec and `properties.json` say `(power)`); a bare
  `(power)` child is still read as the power flag here. Stock `GND` keeps `in_bom yes`, `on_board yes`.
- **Symbol save order** (`sym upgrade --force`): inside a `NAME_<u>_1` sub-symbol, graphics first, then pins.
  Graphics are sorted by start point then end point — X ascending, **Y descending** (KiCad compares in its internal
  Y-down frame) — then by shape type; a polyline's start / end are its first / last points, a circle's are centre and
  centre + radius. Pins are sorted by number in natural order (`A12` < `AA10` < `B3`; `9` < `10`). **Arcs are saved
  clockwise in file (Y-up) coordinates**: KiCad swaps start and end otherwise. Rectangle start / end are kept as
  written. A symbol without `ki_keywords` / `ki_fp_filters` is saved without them (KiCad adds neither).
- **Footprint save order** (`fp upgrade --force`): properties, `attr`, `duplicate_pad_numbers_are_jumpers`,
  graphics, `fp_text`, pads, `embedded_fonts`, `model`. Graphics are sorted by layer id (F.SilkS 5, F.CrtYd 31,
  F.Fab 35), then shape type (line, rectangle, circle, polygon), then start and end point (X, then Y ascending).
  Pads are sorted by number in natural order, unnumbered first, then by position. `(tags …)` may be absent.
  A filled `fp_circle` with `(stroke (width 0) …)` and an unfilled `fp_poly` are kept as written; so are
  `(size 1 1) (thickness 0.15)` on hidden fields, a rotated `fp_text` (`(at x y 90)`), `(drill oval a b)`,
  `solder_mask_margin` before `solder_paste_margin_ratio`, and an `(attr …)` with flags but no type.
- **KiCad clears the number of a pad that has no copper layer.** A paste-only pad written as `(pad "25" smd rect …
  (layers "F.Paste"))` comes back as `(pad "" …)`. So thermal-pad paste windows are written unnumbered
  (`fp.pad-numbers` now says the same).
- `pcb export glb` of the preview board (`kicad.boardGlb`, which passes `--subst-models`) includes the `writeStep`
  model: the SOIC-8 GLB is 62 kB with two meshes (board, model).
- **STEP**: KiCad's `pcb export step` (OpenCascade) loads the AP214 text of `writeStep` at the first attempt, keeps
  the model's product name (`PRODUCT('<name>',…)`) and the per-solid colours, and exits 0 without warnings. Risk R5
  is retired; the envelope-box fallback was not needed.
- **Export view box (`sym export svg`, `fp export svg`) is fitted to a box that includes text extents.** 1 SVG unit
  = 1 mm, but the origin offset depends on the field texts (and for symbols the pin texts) as KiCad's stroke font
  sizes them. Measured on our own items: footprint `R_0603_1608Metric` → `viewBox 0 0 14.9098 4.6482` with the file
  origin at SVG (7.4533, 2.3283) — the width is the Value text (17 characters at 1 mm), the pads span 2.45 mm;
  symbol `R` (2.54 × 5.08 body, pins to ±5.08) → `viewBox 0 0 6.5278 13.1064`, file origin at SVG (1.9462, 6.5532),
  right edge 4.58 mm from the origin (set by the field texts starting at x = 2.54), top edge 1.4732 mm beyond the
  pin end; the two units of `DUAL16` have the same body and different widths (25.30 / 31.39) because their pin
  names differ. Reproducing the box needs KiCad's glyph widths and its text bounding-box rules, which this package
  does not have, so `itemFrame` returns `undefined`.
- A minimal board with only F.Cu / B.Cu / Edge.Cuts in `(layers …)` still renders a footprint's silkscreen, fab and
  model (`pcb render`, `pcb export step`).
- `Device.kicad_sym` and `Regulator_Linear.kicad_sym`: every symbol has pins once `extends` is resolved.
- Stock footprints linted as a sanity check: `SOIC-8`, `QFN-24` fail only `fp.silk-line-width` (0.12 mm) and
  `fp.pad-grid`; `R_0603` also `fp.silk-pad-clearance` and `fp.fab-text-min` — the house style differs from the
  stock library exactly where knowledge says it does. (Measured when `fp.pad-grid` was 0.01 mm; not repeated at
  0.001 mm, where the stock pad positions may pass that rule.)

## Verified

- `npx tsc -b packages/kicad-lib` — clean.
- `npx vitest run packages/kicad-lib` — 10 passed: (1) Device + Regulator_Linear read, R pins at (0, ±3.81);
  (2, 9) five symbols incl. a 2-unit 16-pin box, a resistor and GND export SVG, `sym upgrade --force` differs only
  in the generator line, hashes equal `libraryItemHash` before and after; (3, 9) chip, SOIC-8, QFN-24 with split
  paste, 2 × 4 header, mounting hole: `fp export svg` works, `fp upgrade --force` differs only in the generator
  lines, hashes unchanged, chip pads within 0.01 mm of stock `R_0603_1608Metric`; (4) 20 stock footprints, pad
  counts equal; (5) `pcb export step` of a preview board contains `PRODUCT('SOIC-8_3.9x4.9mm_P1.27mm'` and the
  model's solids, bounding box matches; (6) off-grid pin, duplicate number, thin silkscreen, missing pin-1 dot and a
  missing pad are reported; (7) `sym_create`, `fp_create`, `model_create` twice → second `unchanged`, fake
  `recordChange` called once each with the written path, file bytes identical; `library.lint` pass / fail on a
  snapshot; (8) zero lint issues for every built item incl. the power symbol.
- After the review (tests 11 and 12 of the 12): box symbols with unequal / one-sided top and bottom pins and a
  5.08 mm pitch lint clean; unknown `side` / `shape` / `electrical` throw; a pinless BOM symbol, a diode with
  swapped K/A names and a footprint with empty `descr` are flagged; diodes and polarised capacitors are placed by
  name whatever the pin order, and refused without names; a write whose `recordChange` threw is committed by the
  identical retry, and a third call records nothing; malformed tool arguments return messages naming the field.
  By hand: the changed layouts (4 boxes, diode with pin 1 = A, tvs, polarised capacitor) are stable under
  `sym upgrade --force` and lint clean (`packages/kicad-lib/.tmp/fix/stable.mjs`).
- Wave-2 follow-ups: 13 tests pass with `fp.pad-grid` = 0.001. New assertions: SOIC-8 `rowSpanX 4.95`, `rowSpanY
  3.81`, `pitch 1.27`, row positions −1.905 / −0.635 / 0.635 / 1.905; 0603 `rowSpanX 1.65`, `pitch 1.65`. New test
  (needs KiCad): `renderModelGlb` rejects while the model is missing, then returns `<outDir>/<name>.glb`, a `glTF`
  file with at least two meshes; `itemFrame` returns `undefined`. All built items still lint clean and are stable
  under `fp upgrade --force` at the finer grid (the existing acceptance tests 3, 8, 9).
- By hand (not kept as tests): `fp upgrade` stability and clean lint for LQFP-48, DFN-8 with exposed pad, 1 × 3
  header, rectangular QFN-20, SOT-23, SOT-23-6, polarised chip, plated mounting hole; `sym upgrade` stability and
  clean lint for all 18 discrete graphics, `+5V` and a symbol with 4-character pin numbers; renders of the SOIC
  footprint, the 3D preview, the box symbol and eight discrete symbols looked at.

## Unfinished / known limits

- No IPC density calculation (out of scope): the spec must carry the recommended land pattern.
- Leads are stepped boxes, not bent gull wings; no J-leads, no BGA balls, no cylinders other than 24-gons.
- No BGA / grid-array footprint kind; use `custom`.
- Discrete graphics take exactly their nominal pin count (see "Coordinates and spec conventions" for the
  multi-pad workaround); stacked pins for repeated terminals are not generated.
- `lib.symbol.polarity-orientation` only fires when the pin names identify both terminals; a hand-made two-pin
  diode with unnamed pins is not caught by lint (the builder refuses to make one).
- The M1 retry was tested with a fake `recordChange` that mimics `parts.recordChange` (null for clean paths), not
  with the real one.
- MOSFET symbols have no body diode; `tvs` is drawn unidirectional (zener-like bar with angled ends); `pmos` /
  `pnp` keep D / C at the top. Symbol text items, De Morgan styles, alternate pin functions and `extends` are read
  but never written.
- The `${REFERENCE}` text stays centred even when a 0.5 mm text is larger than a tiny body (the rule says "beside").
  Reference / Value text is placed by rule, not collision-checked against neighbouring silkscreen.
- The silkscreen outline is drawn for the body rectangle only; a connector's mating-direction arrow
  (`fp.zero-orientation-connectors`) is not drawn.
- `lintFootprint` measures pads as bounding boxes (round pads as discs where it matters); custom-shaped pads are
  read as `shape: "custom"` with their anchor size.
- `library.lint` reads the snapshot only. Nothing lints the library repository as a whole (call `lintSymbol` /
  `lintFootprint` per item; `sym_inspect` / `fp_inspect` do).
- `model_inspect` renders need a footprint that references a model; the scratch board copies the model next to it.
- `itemFrame` gives no frame for any item (text extents; see "Facts discovered"), so symbol and footprint views
  have no mm-exact anchors yet. `renderModelGlb` only renders a model on the library footprint of the same name;
  a model without such a footprint is an error, not a bare-model GLB.
- Tests under `test/` are run by vitest but are not part of the `tsc -b` project (`include: ["src"]`), like the
  other packages.

## Ideas, not built

- A `bga` kind and a `two-row header` numbering option; bent-lead models built from side-profile extrusions.
- A library-wide lint check (`library.lint-all`) for the library repository.
- Collision check of the Reference text against pads and the pin-1 dot.
- A real `SvgFrame` without glyph metrics: derive it from the exported SVG instead of the file. The export draws
  known geometry at known file coordinates (a symbol's body rectangle is a `<rect x y …>`, a footprint's first pad
  a path whose bounding box is the pad box), so `origin = svg position − file position` of one such element is
  exact (the numbers under "Facts discovered" were obtained this way). That needs a different signature
  (`(kind, fileText, svgText)`) or the server's marker render; both are the integrator's call.

## Issues for other owners

- **knowledge** — raised earlier and taken up as wave-2 follow-ups knowledge 1–4: `fp.pad-grid` is 0.001 mm,
  `fp.pad-numbers` says paste windows are unnumbered and `$classes` accepts `(power global)` (all three seen in
  the content on 2026-11-28); `iec.resistor`'s "about 3:1" → 2:1 is knowledge 4 (not checked here).
- **parts** — `recordChange` receives absolute paths from this package (parts already resolves them). One symbol per
  `symbols/<Name>.kicad_sym` with the symbol named like the file: guaranteed by `writeSymbol`.
- **parts / app** — `recordChange` is now called on every successful write-tool call and relies on returning
  `null` for clean paths (see "Tools"). A `recordChange` that commits unconditionally would log a change per
  repeated call.
- **verification** — `modelFacts` size of a leaded part is the land-pattern extent, not the package's lead span
  (see "3D models are simple on purpose").
- **verification** — use `symbolFacts` / `footprintFacts` / `modelFacts` (`table` + `summary`), `pinPadAgreement`,
  `contentHash`, and `symbolClasses` / `footprintClasses` for `checklist(kind, classes)`. `footprintFacts.summary`
  reports pad positions on the 0.001 mm grid, so datasheet values to the micrometre compare exactly (`rowSpanX
  4.95` for a 4.95 mm span); only a half-micrometre value differs (2.8625 → 2.863).
- **app** — `modelGlb(stepPath)`: call `renderModelGlb({ library, name: basename(stepPath, ".step"), kicad,
  outDir })` with one `outDir` per model under the library's `.cache/`, and cache by the STEP hash. `itemFrame`
  can be passed to the server as `(path) => itemFrame(kind, text)`; it returns `undefined` for now.
- **kicad-sch / kicad-pcb** — `SymbolModel.pins[].at` is the wire end in symbol coordinates (Y up; negate Y and
  rotate for the schematic). `FootprintModel.pads` include paste-only windows (`number: ""`, layers `F.Paste`).

## For the integrator

Settled by the wave-2 follow-ups and removed from this list: pad grid (now 0.001 mm), paste-window numbering
(rule text changed), tool argument shapes (as in "Tools"), `recordChange` on every write-tool call with action
`update` for an unchanged-but-uncommitted file.

1. **`itemFrame` returns `undefined` for every symbol and footprint.** The follow-up allowed this when the box
   KiCad fits the export to cannot be reproduced exactly; it cannot, because the box includes text extents (see
   "Facts discovered"). Symbol and footprint views therefore still have no `SvgFrame`. To get one, choose between
   the server's marker render and deriving the frame from the exported SVG ("Ideas, not built"); either changes
   the `itemFrame` signature or moves the work to the server.
2. **`not-checked` lint issues are warnings in `library.lint`** (`CheckIssue` has no such severity). None occur
   today.
3. `lintFootprint` also applies the three `model3d` rules to the footprint's model reference, and treats a missing
   model as an error for non-mechanical footprints; say so if a footprint may legitimately have no model.
4. No contract change was needed; `docs/contract-requests/kicad-lib.md` does not exist.
5. Lint rules added after the review: `lib.symbol.no-pins`, `lib.symbol.polarity-orientation`,
   `lib.footprint.description` (all errors). Diode-family and `capacitor-polarized` graphics refuse pins that
   are not named K/A or +/-; `sym_create`'s description now says so, and any stage prompt or example that builds a
   diode with unnamed pins must name them.

## Wave-4 integration (change made by the app builder, 2026-11-28)

- `SymbolSpec.inBom?: boolean` (default true; in `sym_create`'s schema). `false` writes `(in_bom no)`: the symbol
  of something that is not a purchasable part — a mounting hole, a fiducial. Such a symbol is of class
  `non-bom-symbol`, needs no IPN in the schematic, and KiCad leaves it out of the BOM. Used by the app demo's
  `MountingHole` symbol (graphic `mounting-hole`, no pins, `footprint` and `datasheet` properties set); it lints
  clean and is stable like the other built items (the 13 tests still pass).
- app must pass `recordChange` as a closure (`(change, paths) => parts.recordChange(change, paths)`); the bare
  method loses `this` ("Cannot read private member #writes").
