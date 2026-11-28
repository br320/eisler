# Spec: kicad-lib

Wave 2 · owns `packages/kicad-lib/` · package `@eisler/kicad-lib` · depends on `@eisler/contracts`,
`@eisler/kicad-core`, `@eisler/kicad-runner`, `@eisler/knowledge`, `@eisler/store`.

Third-party dependencies: none. Tests: vitest, node environment. Wave-1 packages are built — code against
`docs/notes/{kicad-core,kicad-runner,knowledge,store}.md` (they win over the older wave-1 specs).

## Purpose

Reading, creating and checking the three kinds of library item — schematic symbols (`.kicad_sym`), footprints
(`.kicad_mod`) and 3D models (STEP) — for KiCad 10. It gives agents tools to author items **from scratch** out of
datasheet data, gives other packages typed models of symbols and footprints (pin positions, pad geometry), extracts
the facts a verifier compares against a datasheet, and lints items against the library house style — the
documented, authoritative style in `@eisler/knowledge` (REQUIREMENTS §3; rules and rationale in
`docs/notes/knowledge.md` "Library house style").

There is deliberately no import from the KiCad or vendor libraries (REQUIREMENTS §3). The stock libraries are test
data only.

## Public API

```ts
import type { List } from "@eisler/kicad-core";
import type { CheckDefinition, ToolPackage, LibraryPaths } from "@eisler/contracts";

// ── symbols ──────────────────────────────────────────────────────────
export type PinElectrical = "input" | "output" | "bidirectional" | "tri_state" | "passive" | "free" | "unspecified"
  | "power_in" | "power_out" | "open_collector" | "open_emitter" | "no_connect";
export type PinShape = "line" | "inverted" | "clock" | "inverted_clock" | "input_low" | "clock_low" | "output_low" | "edge_clock_high" | "non_logic";
export interface SymbolPin { number: string; name: string; electrical: PinElectrical; shape: PinShape; unit: number; // 0 = all units
  at: { x: number; y: number }; angle: 0 | 90 | 180 | 270; length: number; hidden: boolean }
export interface SymbolModel {
  name: string; extends?: string; unitCount: number;
  properties: Record<string, string>;                 // Reference, Value, Footprint, Datasheet, Description, ki_keywords, ki_fp_filters, …
  pins: SymbolPin[];                                   // resolved through `extends`
  flags: { inBom: boolean; onBoard: boolean; excludeFromSim: boolean; power: boolean };
  bodyBox: { x1: number; y1: number; x2: number; y2: number };
  node: List;                                          // the (symbol "NAME" …) list
}
export function readSymbolLibrary(text: string): { version: number; symbols: SymbolModel[] };
export function readSymbolFile(path: string): Promise<SymbolModel>;              // single-symbol file as kept in the library repo
// composeSymbolLibrary / symbolNodes come from @eisler/kicad-core (one implementation, also used by parts); re-export them.
/** Pin connection point in symbol coordinates (Y up), i.e. `at` — the end a wire attaches to. */
export function pinEndpoint(pin: SymbolPin): { x: number; y: number };

export interface SymbolSpec {
  name: string; reference: string;                      // "U", "R", "J" …
  value?: string; description: string; keywords?: string; datasheet?: string; footprint?: string; footprintFilters?: string[];
  units: { name?: string; pins: { number: string; name: string; electrical: PinElectrical; shape?: PinShape; side: "left" | "right" | "top" | "bottom"; group?: string; hidden?: boolean }[] }[];
  style?: { pinLengthMm?: number; pinPitchMm?: number; bodyWidthMm?: number };   // defaults come from knowledge style rules
  graphic?: "box" | "resistor" | "capacitor" | "capacitor-polarized" | "inductor" | "diode" | "led" | "zener" | "schottky" | "tvs" | "nmos" | "pmos" | "npn" | "pnp" | "crystal" | "fuse" | "ferrite" | "test-point" | "mounting-hole";
  power?: boolean;                                      // power symbol (#PWR): GND, +5V …
}
export function buildSymbol(spec: SymbolSpec): List;                              // deterministic; no uuids in library symbols
export function writeSymbol(library: LibraryPaths, spec: SymbolSpec): Promise<{ path: string; changed: boolean }>;

// ── footprints ───────────────────────────────────────────────────────
export interface Box { x1: number; y1: number; x2: number; y2: number }            // mm
export interface Vec3 { x: number; y: number; z: number }
export interface Box3 { min: Vec3; max: Vec3 }
export interface Pad { number: string; type: "smd" | "thru_hole" | "np_thru_hole" | "connect"; shape: "rect" | "roundrect" | "oval" | "circle" | "custom";
  at: { x: number; y: number }; angle: number; size: { x: number; y: number }; drill?: { x: number; y?: number; oval?: boolean };
  layers: string[]; roundrectRatio?: number; pasteMarginRatio?: number; maskMargin?: number }
export interface FootprintModel {
  name: string; attr: "smd" | "through_hole" | "unspecified"; description: string; tags: string;
  properties: Record<string, string>; pads: Pad[];
  courtyard?: Box; bodyBox?: Box /* F.Fab */; silkBox?: Box; padBox: Box;
  models: { path: string; offset: Vec3; scale: Vec3; rotate: Vec3 }[];
  node: List;
}
export function readFootprint(text: string): FootprintModel;
export function readFootprintFile(path: string): Promise<FootprintModel>;

export type FootprintSpec =
  | { kind: "chip"; name: string; bodyMm: { l: number; w: number; h: number }; terminalMm: { length: number }; pad: { x: number; y: number; pitch: number }; polarized?: boolean }
  | { kind: "gullwing-dual" | "noleads-dual"; name: string; pins: number; pitch: number; body: { l: number; w: number; h: number }; span: number; pad: { x: number; y: number }; thermalPad?: { x: number; y: number; pasteGrid?: [number, number] } }
  | { kind: "quad"; name: string; pinsPerSide: [number, number]; pitch: number; body: { l: number; w: number; h: number }; span: [number, number]; pad: { x: number; y: number }; leadless: boolean; thermalPad?: { x: number; y: number; pasteGrid?: [number, number] } }
  | { kind: "sot"; name: string; pads: { number: string; x: number; y: number; w: number; h: number }[]; body: { l: number; w: number; h: number } }
  | { kind: "header-tht"; name: string; rows: number; cols: number; pitch: number; drill: number; pad: number; body: { l: number; w: number; h: number } }
  | { kind: "mounting-hole"; name: string; drill: number; pad?: number; plated: boolean; keepout?: number }
  | { kind: "custom"; name: string; attr: FootprintModel["attr"]; pads: Pad[]; body: Box & { h: number }; pin1?: { x: number; y: number } };
export interface FootprintOptions { description: string; tags?: string; datasheet?: string; model3d?: string; courtyardMarginMm?: number }
export function buildFootprint(spec: FootprintSpec, options: FootprintOptions): List;   // pads + F.Fab body + F.CrtYd + F.SilkS + Reference/Value + model ref
export function writeFootprint(library: LibraryPaths, spec: FootprintSpec, options: FootprintOptions): Promise<{ path: string; changed: boolean }>;

// ── 3D models ────────────────────────────────────────────────────────
export interface Solid { name: string; color: [number, number, number]; profile: { x: number; y: number }[]; zMin: number; zMax: number }  // polygon extruded along Z, mm
export function writeStep(solids: readonly Solid[], options: { productName: string }): string;    // STEP AP214 text, planar faces only
export function buildPackageModel(spec: FootprintSpec): Solid[];                                  // body + leads / terminals from the same dimensions
export function writeModel(library: LibraryPaths, name: string, solids: readonly Solid[]): Promise<{ path: string; changed: boolean }>;
export function stepBoundingBox(text: string): Box3;                                              // from CARTESIAN_POINTs; enough for dimension checks

// ── facts and lint ───────────────────────────────────────────────────
export interface ItemFacts { kind: "symbol" | "footprint" | "model3d"; name: string; contentHash: string; table: Record<string, string | number>[]; summary: Record<string, string | number> }
export function symbolFacts(symbol: SymbolModel): ItemFacts;        // one row per pin: number, name, electrical, unit, side
export function footprintFacts(fp: FootprintModel): ItemFacts;      // one row per pad + summary (pitch, row span, body, courtyard, pad count)
export function modelFacts(stepText: string, name: string): ItemFacts;
/** PLAN §5.4. Symbols and footprints: `libraryItemHash` from kicad-core (do not re-implement). Models: SHA-256 of the bytes. */
export function contentHash(kind: "symbol" | "footprint" | "model3d", file: string | Uint8Array): string;
export function pinPadAgreement(symbol: SymbolModel, footprint: FootprintModel): { missingPads: string[]; unusedPads: string[] };
export interface LintIssue { ruleId: string; severity: "error" | "warning" | "not-checked"; message: string }
export function lintSymbol(symbol: SymbolModel): LintIssue[];
export function lintFootprint(fp: FootprintModel): LintIssue[];

export interface LibToolDeps {
  kicad: import("@eisler/kicad-runner").KicadRunner;
  /** Writes the changelog line and commits the given library paths (app wires this to `parts.recordChange`). */
  recordChange: (change: Omit<import("@eisler/contracts").LibraryChange, "at" | "commit">, paths: readonly string[]) => Promise<string | null>;
}
export const checks: CheckDefinition[];                            // library.lint
export function createToolPackage(deps: LibToolDeps): ToolPackage; // see Tools
```

## Verified format (KiCad 10.0.5; details in PLAN §2.2)

Library symbol as stored (from `$KICAD_SYM/Device.kicad_sym`, symbol `R`):

```
(kicad_symbol_lib
	(version 20251024)
	(generator "kicad_symbol_editor")
	(generator_version "10.0")
	(symbol "R"
		(pin_numbers (hide yes))            ← each of these is on its own lines in the file
		(pin_names (offset 0))
		(exclude_from_sim no) (in_bom yes) (on_board yes) (in_pos_files yes) (duplicate_pin_numbers_are_jumpers no)
		(property "Reference" "R" (at 2.032 0 90) (show_name no) (do_not_autoplace no) (effects (font (size 1.27 1.27))))
		(property "Value" "R" …) (property "Footprint" "" … (hide yes) …) (property "Datasheet" "" …) (property "Description" "Resistor" …)
		(property "ki_keywords" "R res resistor" …) (property "ki_fp_filters" "R_*" …)
		(symbol "R_0_1" (rectangle (start -1.016 -2.54) (end 1.016 2.54) (stroke (width 0.254) (type default)) (fill (type none))))
		(symbol "R_1_1"
			(pin passive line (at 0 3.81 270) (length 1.27)
				(name "" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27)))))
			(pin passive line (at 0 -3.81 90) (length 1.27) (name "" …) (number "2" …)))
		(embedded_fonts no)))
```

- Sub-symbol names are `<NAME>_<unit>_<bodyStyle>`; unit 0 = common to all units. Pin `(at x y angle)` is the
  **connection end**; the pin extends `length` in the direction of `angle` towards the body (angle 270 at `0 3.81`
  means the pin runs downward from the top). Symbol coordinates have Y up.
- `(extends "PARENT")` symbols carry only properties; resolve pins from the parent (`Regulator_Linear.kicad_sym` has
  many).
- `sym upgrade --force` re-saves a library unchanged apart from `(generator …)`: use it as the canonical-form oracle.
- Electrical types seen in the stock libraries include `input, output, bidirectional, passive, power_in, power_out,
  open_collector, no_connect, unspecified` (list above is the full KiCad set; confirm `tri_state`, `free`,
  `open_emitter` spelling against a stock file before relying on them).

Footprint as stored (`$KICAD_FP/Resistor_SMD.pretty/R_0603_1608Metric.kicad_mod`):

```
(footprint "R_0603_1608Metric"
	(version 20260206)
	(generator "kicad-footprint-generator")
	(layer "F.Cu")
	(descr "…") (tags "resistor")
	(property "Reference" "REF**" (at 0 -1.43 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
	(property "Value" "R_0603_1608Metric" (at 0 1.43 0) (layer "F.Fab") (effects …))
	(attr smd)
	(duplicate_pad_numbers_are_jumpers no)
	(fp_line (start -0.237258 -0.5225) (end 0.237258 -0.5225) (stroke (width 0.12) (type solid)) (layer "F.SilkS"))
	(fp_rect (start -1.48 -0.73) (end 1.48 0.73) (stroke (width 0.05) (type solid)) (fill no) (layer "F.CrtYd"))
	(fp_rect (start -0.8 -0.4125) (end 0.8 0.4125) (stroke (width 0.1) (type solid)) (fill no) (layer "F.Fab"))
	(pad "1" smd roundrect (at -0.825 0) (size 0.8 0.95) (layers "F.Cu" "F.Mask" "F.Paste") (roundrect_rratio 0.25))
	(pad "2" smd roundrect (at 0.825 0) (size 0.8 0.95) (layers "F.Cu" "F.Mask" "F.Paste") (roundrect_rratio 0.25))
	(embedded_fonts no)
	(model "${KICAD10_3DMODEL_DIR}/Resistor_SMD.3dshapes/R_0603_1608Metric.step" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0))))
```

- Through-hole pads: `(pad "1" thru_hole roundrect (at 0 0) (size 2.4 2.4) (drill 1.2) (layers "*.Cu" "*.Mask")
  (remove_unused_layers no) (roundrect_rratio 0.104167))`.
- `fp upgrade --force` on a generator-written stock footprint (measured by the kicad-core builder on 21 footprints):
  replaces `generator`, adds `generator_version`; adds a `(uuid …)` to every property, graphic, pad and zone; adds
  hidden empty `Datasheet` and `Description` properties after the last property when absent
  (`(property "Datasheet" "" (at 0 0 0) (layer "F.Fab") (hide yes) (uuid …) (effects (font (size 1.27 1.27))))`);
  and **reorders top-level children into KiCad's own order** (properties first, then mask/paste margins, `attr`,
  graphics sorted by KiCad, pads). A KiCad-saved footprint is then byte-stable on every later save.
  **Eisler writes footprints directly in that saved form** — KiCad's child order, deterministic uuids,
  `Datasheet`/`Description` present — so KiCad's first save changes nothing but the `generator` tokens and the
  content hash (`libraryItemHash`: uuids and root `version`/`generator`/`generator_version` ignored) is the same
  before and after. Learn the order from KiCad: build, run `kicad.upgrade(file, { force: true })` on a copy,
  diff, and fix the writer until the diff is only the `generator` lines. Same for symbols (`sym upgrade`).
- Footprint Y axis points down (KiCad board coordinates); pin 1 conventionally top-left.
- Eisler footprints reference their model as `${KIPRJMOD}/lib/3d/<Name>.step` (PLAN §5.6).

## Behaviour that matters

- **Builders are deterministic and idempotent**: the same spec gives byte-identical output; `write*` reports
  `changed: false` when the file already has that content and otherwise writes atomically. Library files live at
  the paths in `LibraryPaths`. This package does not commit, set status or write part records (parts,
  verification).
- **The builders implement the house style; lint enforces it.** Every value a builder chooses comes from the
  style rules in knowledge (read them with `styleRules({ appliesTo })`; do not hard-code a number that a rule
  defines). The style today: pin grid 2.54 mm, default pin length 2.54 mm, symbol text 1.27 mm, symbol graphics
  0.254 mm, **symbol origin at the body centre**; silkscreen **0.15 mm** (not the stock 0.12 mm, which is below
  the fab minimum), fab 0.10 mm, courtyard 0.05 mm on a 0.01 mm grid with 0.25 mm clearance; silkscreen text
  1.0 mm / 0.15 mm, fab text 0.5–1.0 mm; **SMD origin at the body centre, through-hole origin at pad 1**;
  zero orientation (pad 1 left for two-terminal parts, top-left for multi-pin, cathode/positive = pad 1);
  **pin-1 marking** — a 0.5 mm filled silkscreen dot outside the body beside pad 1 and a chamfered corner on the
  F.Fab outline; F.Fab carries the body outline, a centred `${REFERENCE}` text and the Value; Reference on
  F.SilkS; silkscreen outline 0.11 mm outside the body and 0.2 mm clear of pads; descriptive KiCad-style
  footprint names, model name = footprint name. The builders must produce items that pass their own lint with
  zero issues (acceptance 8).
- **Land patterns** are computed from datasheet dimensions supplied in the spec; the tool does not look anything up.
  Each builder documents the formula it uses (pad size from the given `pad`, positions from `pitch`/`span`). No IPC
  density calculator in this version — the agent supplies the manufacturer's recommended land pattern, and the
  verifier checks it against the datasheet.
- **Symbols**: `graphic: "box"` lays pins out by `side`, on the pin grid, grouped with one empty grid position
  between groups, body sized to fit names; IEC-style graphics for the discrete kinds (rectangular resistor as in the
  stock `R` above). Multi-unit parts produce `NAME_<n>_1` sub-symbols. Power symbols set `(power)` and reference
  `#PWR`.
- **STEP writer**: planar-faced solids only (an extruded simple polygon → `MANIFOLD_SOLID_BREP` with
  `ADVANCED_FACE`/`PLANE`), one product per file with colours. Cylinders are approximated by 24-sided prisms. Model
  origin = footprint origin, Z = 0 at the board surface, units mm, +Z up, no rotation needed in the footprint's
  `(model …)`. This is the highest-risk item in the package (PLAN R5): build it against the acceptance test first;
  if KiCad will not load the output after a reasonable effort, fall back to a single envelope box per part and
  record that.
- **Lint** applies `styleRules({ scope: "library-item", enforceable: true })` for the item's kind, skipping a rule
  when `ruleAppliesTo(rule, itemClasses)` is false (item classes — `power-symbol`, `non-bom-symbol`,
  `mechanical-footprint` — are recognised as `content/style/properties.json` `$classes` defines). Each rule's
  `check.property` names a value from the vocabulary in `properties.json`; this package computes those properties
  from `SymbolModel` / `FootprintModel`. A property it cannot compute yields a `not-checked` issue (reported, never
  counted as a pass, and listed in the notes); `multiple-of` uses a 1e-6 mm tolerance; a `pattern` rule fails on a
  missing value. On top of the style rules it applies structural rules that need no style: unique pin
  numbers per unit, every pin on the grid, no zero-length pins, `Reference`/`Value`/`Footprint`/`Datasheet`/
  `Description` present, footprint has courtyard + fab outline + reference on silk, pads do not overlap, pad
  numbers unique unless intentionally duplicated, model path set. `library.lint` (the check) lints every item in the
  project's `kicad/lib/` snapshot and fails on errors.
- **Facts** are plain tables so a verifier (and the UI) can compare them with a datasheet without parsing files.

## Tools (`toolPackage`)

| Tool | Effect | Summary |
|---|---|---|
| `sym_create` | write | `SymbolSpec` → `library/symbols/<name>.kicad_sym`; returns facts, lint issues and a PNG render |
| `sym_inspect` | read | facts + lint + render of a library or project-snapshot symbol |
| `fp_create` | write | `FootprintSpec` + options → `.kicad_mod`; returns facts, lint, render |
| `fp_inspect` | read | facts + lint + render (optionally selected layers) |
| `model_create` | write | from a `FootprintSpec` (`buildPackageModel`) or explicit `Solid[]` → `models/<name>.step`; returns bounding box |
| `model_inspect` | read | bounding box and, when a footprint is named, a 3D render of footprint + model on a blank board |
| `lib_list` | read | names of symbols / footprints / models in the library |

Renders use `kicad-runner` (`symbolSvg`, `footprintSvg`, `rasterize`) and go to `<library>/.cache/renders/`
(git-ignored). Creating an item that already exists with different content overwrites it (status resets are
handled by verification).

**Every write tool commits what it wrote**: when `changed` is true it calls
`deps.recordChange({ action: "create" | "update", subject: "<kind>:<name>", summary, by: ctx.caller, project }, [path])`
after the file is on disk, so no library file is ever left uncommitted and the changelog shows the item's creation
(PLAN §5.1). It is not called when nothing changed. Write tools run one at a time (the harness guarantees it).

## Acceptance

1. `readSymbolLibrary` on `Device.kicad_sym` and `Regulator_Linear.kicad_sym`: every symbol has pins (through
   `extends` where used) and `R` has two passive pins at (0, 3.81) and (0, −3.81).
2. `buildSymbol` for a 2-unit, 16-pin box part and for a resistor: the composed library loads in
   `kicad-cli sym export svg`, and `sym upgrade --force` output equals ours apart from the `generator` line.
3. `buildFootprint` for one `chip`, one `gullwing-dual` (SOIC-8 dimensions from its stock description's datasheet
   are fine as test numbers) and one `quad` with thermal pad: `fp export svg` succeeds and `fp upgrade --force`
   output differs from ours only in the `generator` lines. For the chip, pads land within 0.01 mm of the stock `R_0603_1608Metric` when
   given its pad dimensions.
4. `readFootprint` on 20 sampled stock footprints yields pad counts equal to a `grep -c '(pad '` of the file.
5. A model from `writeStep`, referenced by a test footprint on a minimal board, is included by
   `kicad-cli pcb export step` (output contains the product name) and `stepBoundingBox` matches the spec.
6. `lintSymbol` flags an off-grid pin and a duplicate pin number; `pinPadAgreement` reports a missing pad.
7. Every write tool run twice reports `changed: false` the second time, and a fake `recordChange` is called exactly
   once (on the first call) with the written path.
8. Items built by `buildSymbol` / `buildFootprint` for acceptance 2 and 3 have **zero lint issues** under the house
   style, including pin-1 marking, fab reference text, courtyard grid and silkscreen width; a power symbol
   (`GND`, zero-length pin, reference `#PWR`) passes lint through the `power-symbol` exemptions.
9. `contentHash("footprint", …)` and `contentHash("symbol", …)` are unchanged by `kicad.upgrade(…, { force: true })`
   on every item built in these tests, and equal `libraryItemHash` from kicad-core.

## Out of scope

Part records, part numbers, datasheets, release status, verification records (parts, verification); placing
symbols or footprints into designs (kicad-sch, kicad-pcb); IPC-7351 density calculation; importing any existing
library part; non-planar STEP geometry.
