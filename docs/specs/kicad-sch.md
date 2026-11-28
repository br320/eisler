# Spec: kicad-sch

Wave 3 · owns `packages/kicad-sch/` · package `@eisler/kicad-sch` · depends on `@eisler/contracts`,
`@eisler/kicad-core`, `@eisler/kicad-lib`, `@eisler/kicad-runner`, `@eisler/store`.

Third-party dependencies: none. Tests: vitest, node environment. kicad-core, kicad-runner and store are built —
code against their notes in `docs/notes/` (tree shape and formatter rules in `kicad-core.md`; `kicad.netlist()`
shape, ERC result shape and "unexcluded parity entries are errors" in `kicad-runner.md`).

**Revision 3 — the packages this one builds on exist; read their notes before coding.**
- `docs/notes/kicad-lib.md`: `readSymbolLibrary` / `symbolModel` give `SymbolModel.pins[].at` = the wire end in
  symbol coordinates (**Y up** — negate Y, then rotate/mirror, for the schematic); `pinSide`, `pinBodyEnd`,
  `symbolShapes` (body graphics, for the "wire crosses a body" test) and `SymbolModel.bodyBox` exist; power symbols
  are written with KiCad 10's `(power global)`; discretes hide pin names and numbers, so `PinRef` by name
  (`D1.K`) must use the library pin names even when hidden.
- `docs/notes/parts.md`: what `parts.library-sync` and `parts.bom-match` demand of a schematic — every placed part
  uses `lib_id "eisler:<Symbol>"`, a `Footprint` field `eisler:<Footprint>` and an `IPN` field; any other library
  nickname is reported as `unresolved-symbol`. parts reads the `.kicad_sch` files itself (`schematicUse`) and a
  `kicad.bom` CSV; it does not use this package.
- `docs/notes/kicad-runner.md`: after the wave-2 follow-up, `Netlist` components also carry `dnp`,
  `excludeFromBom`, `excludeFromBoard` and `power`; until it lands read those from the file.
- `docs/notes/server.md` / `viewers.md`: the UI names schematic pages `/` and `/<sheet>/` (KiCad's ERC
  `anchor.sheet` form). Use the same string wherever this package reports a sheet (`ArtifactRef.anchor.sheet`).
- `docs/notes/harness.md`: tools offered to critics must not open arbitrary project files on a model-given path;
  the read tools here take sheet names and refs only.
- Tool argument convention used by the built packages: a tool whose input *is* a spec object takes it directly;
  otherwise named fields. Errors come back as `isError: true` with a message that says what to do; tools do not
  throw. `changed` paths are project-relative.

## Purpose

Eisler's own tooling for KiCad 10 schematics (`.kicad_sch`): create a project's schematic files, place symbols,
wire them, label nets, add power symbols, no-connects and hierarchical sheets, and read a schematic back in a form
an agent can reason about. KiCad is the oracle: connectivity and ERC come from `kicad-cli` through kicad-runner, not
from a re-implementation of KiCad's netlister.

The tools must let a frontier model build a complete, readable, ERC-clean schematic — every component on the board
connected — without ever seeing an S-expression.

## Public API

```ts
import type { List } from "@eisler/kicad-core";
import type { SymbolModel } from "@eisler/kicad-lib";
import type { ToolPackage, ProjectPaths } from "@eisler/contracts";

export interface Point { x: number; y: number }                       // mm, schematic coordinates (Y down)
export type Rotation = 0 | 90 | 180 | 270;

export interface PlacedSymbol {
  ref: string; libId: string; value: string; footprint: string; unit: number; at: Point; rotation: Rotation; mirror?: "x" | "y";
  fields: Record<string, string>; dnp: boolean; inBom: boolean; onBoard: boolean; uuid: string; sheet: string;
  pins: { number: string; name: string; at: Point }[];                // absolute connection points
}
export interface SchematicDoc {                                        // one .kicad_sch file
  readonly path: string; readonly root: List; readonly uuid: string;
  symbols(): PlacedSymbol[];
  wires(): { from: Point; to: Point; uuid: string }[];
  labels(): { kind: "local" | "global" | "hierarchical"; text: string; at: Point; rotation: Rotation; uuid: string }[];
  junctions(): Point[]; noConnects(): Point[];
  sheets(): { name: string; file: string; at: Point; size: { w: number; h: number }; pins: { name: string; at: Point; type: string }[]; uuid: string }[];
}
export function openSchematic(path: string): Promise<SchematicDoc>;
export function openProjectSchematics(project: ProjectPaths): Promise<{ root: SchematicDoc; sheets: SchematicDoc[] }>;

export interface PartInfo { ipn: string; symbol: string; footprint: string; value: string; mpn?: string; manufacturer?: string; datasheet?: string; description?: string }
export interface SchematicDeps {
  kicad: import("@eisler/kicad-runner").KicadRunner;
  /** Looks a part up by internal part number (app wires this to the parts package). */
  resolvePart: (ipn: string) => Promise<PartInfo | undefined>;
}

/** Each editing function loads the file, applies the change, writes atomically, and is idempotent. */
export interface SchematicEditor {
  createProject(input: { title: string; company?: string; revision?: string; paper?: "A4" | "A3" }): Promise<Changed>;   // .kicad_pro (if absent), root .kicad_sch, lib tables untouched
  addSheet(input: { name: string; file?: string; parent?: string; at: Point; size?: { w: number; h: number } }): Promise<Changed>;
  addSymbol(input: { ref: string; ipn?: string; symbol?: string /* power symbols, mounting holes */; sheet?: string; at: Point; rotation?: Rotation; mirror?: "x" | "y"; unit?: number; value?: string; dnp?: boolean; fields?: Record<string, string> }): Promise<Changed & { pins: PlacedSymbol["pins"] }>;
  moveSymbol(input: { ref: string; unit?: number; at: Point; rotation?: Rotation; mirror?: "x" | "y" | "none"; dragWires?: boolean }): Promise<Changed>;
  setFields(input: { ref: string; fields: Record<string, string>; value?: string; dnp?: boolean }): Promise<Changed>;
  removeSymbol(input: { ref: string }): Promise<Changed>;
  addPower(input: { net: string /* "GND", "+5V" */; at: PinRef | Point; sheet?: string; rotation?: Rotation }): Promise<Changed>;
  connect(input: { from: PinRef | Point; to: PinRef | Point; via?: Point[]; sheet?: string }): Promise<Changed>;       // orthogonal wires, junctions added where needed
  label(input: { net: string; at: PinRef | Point; kind?: "local" | "global" | "hierarchical"; shape?: "input" | "output" | "bidirectional" | "passive"; stubMm?: number; sheet?: string }): Promise<Changed>;
  noConnect(input: { pin: PinRef }): Promise<Changed>;
  removeWire(input: { at: Point; sheet?: string } | { uuid: string }): Promise<Changed>;
  removeLabel(input: { net: string; at?: Point; sheet?: string }): Promise<Changed>;
  addText(input: { text: string; at: Point; sizeMm?: number; sheet?: string; key: string }): Promise<Changed>;
  annotate(input?: { sheet?: string }): Promise<Changed & { assigned: Record<string, string> }>;                      // only for refs ending in "?"
  setTitleBlock(input: { title?: string; revision?: string; date?: string; company?: string; comments?: string[]; sheet?: string }): Promise<Changed>;
}
export type PinRef = string;                                   // "U3.7" (ref.pinNumber) or "U3.VIN" (ref.pinName when unique)
export interface Changed { changed: boolean; files: string[]; warnings: string[] }
export function createSchematicEditor(project: ProjectPaths, deps: SchematicDeps): SchematicEditor;

/** Agent-readable description: components, nets (from KiCad's netlist), unconnected pins, per-sheet occupancy. */
export function describeSchematic(project: ProjectPaths, deps: SchematicDeps): Promise<SchematicSummary>;
export interface SchematicSummary {
  sheets: { name: string; file: string; symbolCount: number; bbox: { x1: number; y1: number; x2: number; y2: number } }[];
  components: { ref: string; value: string; ipn?: string; footprint: string; sheet: string; at: Point; dnp: boolean }[];
  nets: { name: string; nodes: string[] /* "U3.7" */ }[];
  unconnectedPins: string[]; singleNodeNets: string[]; missingIpn: string[];
}
export function createToolPackage(deps: SchematicDeps): ToolPackage;
```

## Verified format (KiCad 10.0.5 — PLAN §2.2; sample `$KICAD_APP/demos/pic_programmer/pic_programmer.kicad_sch`)

Top level, in file order: `version 20260306`, `generator`, `generator_version`, `uuid`, `paper`, `title_block`,
`lib_symbols`, then items (`junction`, `no_connect`, `wire`, `polyline`, `text`, `label`, `global_label`,
`hierarchical_label`, `symbol`, `sheet`), then `sheet_instances`, then (on files saved by 10.0 demos)
`embedded_fonts no` — **KiCad 10.0.5 drops `embedded_fonts` when it re-saves a schematic**, so do not write it.
The demo groups items by type in the order listed; confirm the exact canonical order with `sch upgrade --force`
on a file that has every item kind and write in that order.

```
(junction (at 81.28 80.01) (diameter 1.016) (color 0 0 0 0) (uuid "…"))
(no_connect (at 203.2 60.96) (uuid "…"))
(wire (pts (xy 87.63 43.18) (xy 87.63 46.99)) (stroke (width 0) (type solid)) (uuid "…"))
(label "DATA-RB7" (at 152.4 80.01 180) (effects (font (size 1.524 1.524)) (justify right bottom)) (uuid "…"))
(symbol
	(lib_id "pic_programmer:DB9") (at 31.75 91.44 180) (unit 1) (body_style 1)
	(exclude_from_sim no) (in_bom yes) (on_board yes) (in_pos_files yes) (dnp no)
	(uuid "…")
	(property "Reference" "J1" (at 31.75 105.41 0) (show_name no) (do_not_autoplace no) (effects (font (size 1.778 1.778))))
	(property "Value" "DB9-FEMAL" …) (property "Footprint" "lib:Name" … ) (property "Datasheet" "" … (hide yes) …) (property "Description" "" …)
	(pin "1" (uuid "…")) … one per pin
	(instances (project "pic_programmer" (path "/2e45d1d2-…root uuid…" (reference "J1") (unit 1)))))
(sheet (at 233.68 78.74) (size 39.37 30.48) (exclude_from_sim no) (in_bom yes) (on_board yes) (dnp no)
	(stroke (width 0) (type solid)) (fill (color 0 0 0 0)) (uuid "…")
	(property "Sheetname" "pic_sockets" …) (property "Sheetfile" "pic_sockets.kicad_sch" …)
	(pin "VPP-MCLR" input (at 233.68 88.9 180) (uuid "…") (effects (font (size 1.524 1.524)) (justify left)))
	(instances (project "pic_programmer" (path "/2e45d1d2-…" (page "2")))))
(sheet_instances (path "/" (page "1")))
```

- `lib_symbols` embeds a full copy of each used library symbol under the name `"<nickname>:<NAME>"`, with
  sub-symbols still named `NAME_<unit>_<style>` (no nickname). Eisler's nickname is `eisler`
  (`EISLER_LIB_NICKNAME`); copy the symbol from `kicad/lib/eisler.kicad_sym` (the project snapshot).
- A minimal schematic (header + empty `lib_symbols` + `sheet_instances`) loads and passes ERC.
- Not verified, verify first: the default `diameter` / stroke `type` KiCad 10 gives *new* junctions and wires (the
  values above are from an old design re-saved by 10.0); the `(mirror x|y)` token position inside a placed symbol; `global_label` and
  `hierarchical_label` exact form (`pic_sockets.kicad_sch` and `complex_hierarchy` have them); the instance `path`
  for symbols inside sub-sheets (`/<root-uuid>/<sheet-uuid>`) and for sheets used more than once; whether the grid
  is enforced (pins off the 1.27 mm grid connect only if endpoints coincide exactly).

## Behaviour that matters

- **Pin positions are the crux.** A placed pin's connection point = symbol origin + the library pin's `at`,
  transformed by the symbol's rotation and mirror, with the Y axis flipped (library Y up, schematic Y down). Get
  this right first and prove it with the oracle (acceptance 2). `addSymbol` returns the absolute pin positions so
  the agent never computes them.
- **Grid.** All placements, wire points and label positions are snapped to 1.27 mm (50 mil); a request off-grid is
  snapped and reported in `warnings`. Symbol origins default to the 2.54 mm grid.
- **`connect`** draws orthogonal wires between two endpoints (pin or point): a straight segment when aligned, an
  L or a Z through `via` points otherwise. It adds a `junction` where a new wire ends on the interior of an existing
  wire or where three or more wire ends meet, and refuses (error result, nothing written) when the path would cross
  a pin it is not meant to connect or run over a symbol body — returning the obstruction so the agent can choose a
  `via`. It never creates four-way junctions silently (KiCad lists `four_way_junction` as an ERC check).
- **`label`** attaches a net label at a pin (with a short wire stub, default 2.54 mm, pointing away from the body)
  or at a point on a wire. Labels are how distant nets join; global labels cross sheets; hierarchical labels pair
  with sheet pins (`addSheet` + `label kind: "hierarchical"` adds the matching sheet pin on the parent).
- **`addSymbol` with `ipn`** resolves the part (`PartRecord.symbol` / `footprint` are bare item names — add the
  `eisler:` nickname here), embeds the library symbol, and stamps `Value`, `Footprint`
  (`eisler:<name>`), `Datasheet`, `Description`, `IPN`, `MPN`, `Manufacturer` (`PART_FIELDS`). Field text is placed
  beside the body (reference above/right, value below/right), hidden for everything except Reference and Value.
  Multi-unit parts: one call per unit with the same `ref`.
- **Power**: `addPower` places a power symbol (`eisler:GND`, `eisler:+5V`, …) with reference `#PWR0n` and the net
  name as value, and wires it to the pin. `PWR_FLAG` is a power symbol like the others. Power symbols belong to no
  part: they are created in the library with `sym_create` (`power: true`), verified with `library_verify` (their
  checklist needs no datasheet), and brought into the project with `library_sync({ extraSymbols: ["GND", "+5V"] })`.
  When the symbol is not in `kicad/lib/eisler.kicad_sym` the tool fails with exactly that instruction: which
  symbol is missing and the two calls that provide it. The same holds for `addSymbol({ symbol })`.
- **One call at a time.** Every editor function is load-modify-save on a file; the harness runs write tools
  sequentially, so no locking is needed — but never hold a parsed document across calls.
- **Placed-symbol style rules.** Knowledge has rules with scope `placed-symbol` (the `IPN`, `MPN`, `Manufacturer`,
  `Datasheet` fields on instances); `describeSchematic` reports violations of the enforceable ones under
  `missingIpn` / `warnings`, skipping power and non-BOM symbols (`ruleAppliesTo`).
- **Idempotency.** Elements get `deterministicUuid(projectSlug, kind, key)`: symbols keyed by `ref` + unit, wires by
  their sorted endpoints, labels by net + position, sheets by name. Re-running any call finds the same element and
  reports `changed: false`. `removeSymbol` also removes wires/labels that end only on that symbol's pins when
  asked (`cascade`), otherwise leaves them and warns.
- **Whole-project consistency.** Every write keeps `instances` paths, `sheet_instances` page numbers and the
  project name (`project.slug`) consistent across files. Writes are atomic (`writeFileAtomic` from `@eisler/store`).
- **Read-back for agents** (`describeSchematic`): components and fields from the files; nets from
  `kicad.netlist()` (the oracle; components carry `uuid` of the first unit, `unitUuids`, `sheetPath`,
  `sheetUuidPath`, `footprintPath` and `fields` — see `docs/notes/kicad-runner.md`); `unconnectedPins` = pins in no net and without a no-connect; sheet occupancy so
  the agent can find free space. Tools that edit return a small region render when asked (`render: true`), using
  `kicad.schematicPdf` + `rasterize`.
- **Readability matters** (owner: professional and polished). The tool descriptions steer toward wires within a
  functional block and labels between blocks, signal flow left to right, power up and ground down; that guidance
  lives in the stage brief (knowledge) and critics judge it. The tools only make it easy.

## Tools (`createToolPackage`)

`sch_create_project`, `sch_add_sheet`, `sch_add_symbol`, `sch_move_symbol`, `sch_set_fields`, `sch_remove_symbol`,
`sch_add_power`, `sch_connect`, `sch_label`, `sch_no_connect`, `sch_remove_wire`, `sch_remove_label`,
`sch_add_text`, `sch_annotate`, `sch_set_title_block` (all `effect: "write"`), and `sch_describe`,
`sch_list_pins` (pins of one component with absolute positions and current net), `sch_find_space` (a free
rectangle of a requested size on a sheet), `sch_render` (sheet or region → PNG) (`effect: "read"`).
Parameters are pi-schema objects; each description states units (mm), the grid, and the `ref.pin` syntax.
ERC itself is the `kicad_erc` tool from kicad-runner.

## Contracts used

`EislerTool`, `ToolPackage`, `ToolResult`, `ProjectPaths`, `KICAD_FORMAT`, `EISLER_LIB_NICKNAME`, `PART_FIELDS`,
`Anchor`/`ArtifactRef` (in `changed`).

## Acceptance (projects under `packages/kicad-sch/.tmp/`; fixture symbols may be copied from the stock corpus
into a test `kicad/lib/eisler.kicad_sym` — test data only)

1. `openSchematic` on both demo sheets reports 105 symbols, 131 wires, 26 junctions, 10 labels on the root sheet
   (counts from the file), and `serialize` of the untouched document equals the input.
2. **Oracle test.** Build from nothing: project, a connector, two resistors, an LED, power symbols, wires and one
   label; run `kicad.netlist()` and assert the exact expected nets (every node), and `kicad.erc()` returns no
   errors. Repeat with every symbol rotated 90°/180°/270° and one mirrored — the netlist must be identical.
3. `sch upgrade --force` on the built schematic leaves it identical apart from the `generator` line.
4. Hierarchy: a child sheet with a hierarchical label and matching sheet pin nets through to the parent in the
   KiCad netlist; references inside the child annotate correctly.
5. Running the whole build script twice changes no file the second time.
6. `connect` across a component body is refused with the obstruction reported; `sch_find_space` returns a
   rectangle that overlaps nothing.
7. `describeSchematic` lists an intentionally floating pin under `unconnectedPins`, and a symbol without `IPN`
   under `missingIpn`.

## Out of scope

A netlister or ERC of our own; buses and bus entries; schematic-level simulation directives beyond passing a
`Sim.*` field through `fields`; auto-placement or auto-routing of wires beyond the orthogonal `connect`;
design-block and variant features; editing symbols (kicad-lib).
