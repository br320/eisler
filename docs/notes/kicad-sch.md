# kicad-sch — notes

Package `@eisler/kicad-sch` (`packages/kicad-sch/`). Depends on `@eisler/contracts`, `kicad-core`, `kicad-lib`,
`kicad-runner`, `store`; no third-party dependencies, nothing installed. Status: spec implemented; all seven
acceptance items pass against KiCad 10.0.5. The wave-3 review (`docs/reviews/kicad-sch.md`) is worked in; its
"Resolution" section lists what changed.

Build `npx tsc -b packages/kicad-sch` · test `npx vitest run packages/kicad-sch` (12 tests, ~12 s; all of them
need KiCad and the stock corpus and are skipped when `kicadCorpus()` is undefined). Scratch projects go to
`packages/kicad-sch/.tmp/<name>/projects/demo/`.

## What exists

| File | Holds |
|---|---|
| `src/geometry.ts` | `Point`, `Rotation`, grid snapping, `placeVector` (library → schematic transform), segment / box helpers |
| `src/nodes.ts` | builders for every S-expression this package writes (wire, junction, label kinds, symbol, sheet, sheet pin, title block, new file) |
| `src/doc.ts` | `Schematic` (one file: readers, KiCad save order), `openSchematic`, `placePins`, `placeBody`, `placeShapes` |
| `src/context.ts` | `ProjectSchematics` — every sheet of a project loaded for one call: sheet lookup, pin resolution, library snapshot, save; `embedSymbol` |
| `src/wiring.ts` | orthogonal routing, obstruction checks, junction rules (`drawPath`, `settleJunction`, `pruneJunctions`), `ObstructionError`; net-name guard (`netNamesAt`, `checkNetNames`) and `checkStubEnd` |
| `src/editor.ts` | `createSchematicEditor` — the fifteen editing functions |
| `src/describe.ts` | `describeSchematic`, `listPins`, `findSpace`, `openProjectSchematics` |
| `src/tools.ts` | `createToolPackage` — 21 tools |
| `src/layout.ts` | `layoutReport`: the drafting check (text extents measured on KiCad's SVG plot, islands, flow, page use) |
| `src/checks.ts` | `createChecks(deps)` → the `sch.layout` gate check |
| `src/route.ts` | `findRoute`: grid search for an orthogonal wire path around obstacles |
| `src/render.ts` | `renderSheet`: whole sheet or region to PNG, optionally with an overlay (numbered red boxes, mm grid) |
| `test/fixture.ts` | scratch project with a library snapshot composed from stock symbols (test data only), fake `resolvePart` |
| `test/kicad-sch.test.ts` | the acceptance list, one test of the edit / remove paths, and three for the review guards (shorts / silent connections, interrupted `addSheet`, tool anchors) |

## Public API, one example each

```ts
import { createSchematicEditor, createToolPackage, describeSchematic, findSpace, listPins, openProjectSchematics,
  openSchematic, ObstructionError, GRID_MM } from "@eisler/kicad-sch";

const deps = { kicad: createKicadRunner(), resolvePart: async (ipn) => partInfoOrUndefined };   // SchematicDeps
const sch = createSchematicEditor(project, deps);            // project: ProjectPaths

await sch.createProject({ title: "USB-PD source", company: "Eisler", revision: "A", paper: "A3" });
const placed = await sch.addSymbol({ ref: "R1", ipn: "RES-0603-1K00", at: { x: 76.2, y: 73.66 }, rotation: 90 });
placed.pins;                                                 // [{ number: "1", name: "", at: { x: 72.39, y: 73.66 } }, …] absolute
await sch.addSymbol({ ref: "H1", symbol: "MountingHole", at: { x: 25.4, y: 25.4 } });           // no part: library symbol by name
await sch.addSymbol({ ref: "U1", ipn: "IC-LM358", at: { x: 101.6, y: 127 }, unit: 2 });         // one call per unit, same ref
await sch.connect({ from: "J1.1", to: "R1.1" });             // pins or points; via: [{x,y}] forces the route
await sch.connect({ from: "J1.3", to: { x: 66.04, y: 78.74 }, sheet: "/" });
await sch.addPower({ net: "GND", at: "D1.K" });              // one grid step off the pin, wired; #PWR01 …
await sch.addPower({ net: "PWR_FLAG", at: { x: 60.96, y: 78.74 } });   // at a point: joins the wire under it
await sch.label({ net: "SIG", at: "J1.2" });                 // local label on a 2.54 mm stub
await sch.label({ net: "VBUS", at: "U3.VIN", kind: "global", shape: "input", stubMm: 5.08 });
await sch.addSheet({ name: "led", at: { x: 127, y: 60.96 }, size: { w: 30.48, h: 20.32 } });    // + kicad/led.kicad_sch
await sch.label({ net: "DRIVE", at: "R3.1", kind: "hierarchical", shape: "input" });            // also adds sheet pin "DRIVE" on the parent
await sch.label({ net: "SIG", at: "led.DRIVE" });            // "<sheet name>.<pin>" addresses the sheet pin on the parent
await sch.noConnect({ pin: "U1.1" });
await sch.moveSymbol({ ref: "R2", at: { x: 50.8, y: 81.28 }, rotation: 0, mirror: "none", dragWires: true });
await sch.setFields({ ref: "R2", value: "2k2", dnp: true, fields: { "Sim.Device": "R" } });
await sch.removeSymbol({ ref: "R1", cascade: true });
await sch.removeWire({ at: { x: 58.42, y: 66.04 } });        // or { uuid }
await sch.removeLabel({ net: "SIG", sheet: "/" });           // at / sheet optional; neither = whole project
await sch.addText({ text: "LED indicator", at: { x: 50.8, y: 60.96 }, key: "block-title" });
const { assigned } = await sch.annotate();                   // { "R? at (76.2, 50.8) on /led/": "R3" }
await sch.setTitleBlock({ sheet: "led", title: "LED driver", date: "2026-11-28", comments: ["c1"] });
// every call → { changed, files: ["kicad/demo.kicad_sch"], warnings: [], focus?: { sheet: "/led/", file, at? } };
// focus = where the change is, as written (snapped, pin resolved). A refusal throws (ObstructionError
// carries .obstruction = { kind: "pin"|"body"|"sheet"|"wire-end"|"wire"|"four-way", what, at?, box? }).

const summary = await describeSchematic(project, deps);      // sheets, components, nets, unconnectedPins, singleNodeNets, missingIpn, warnings
await listPins(project, deps, "J1");                         // [{ pin: "J1.1", number, name, type, sheet, at, net?, netPins, noConnect }]
await findSpace(project, { sheet: "/", w: 40, h: 30 });      // { x1, y1, x2, y2 } | undefined
const { root, sheets } = await openProjectSchematics(project);
const doc = await openSchematic("/abs/x.kicad_sch");         // doc.symbols() / wires() / labels() / junctions() / noConnects() / sheets()
createToolPackage(deps);                                     // { name: "kicad-sch", tools: [19] }
```

### Conventions an agent or caller needs

- **Coordinates**: mm, sheet origin top-left, Y down. Points given by the caller snap to 1.27 mm and the snap is
  reported in `warnings`; pin positions are never snapped.
- **Sheet names**: `/` is the root; a sub-sheet is addressed by its sheet name (`led`) or path (`/led/`). Everything
  this package *reports* (`PlacedSymbol.sheet`, `SchematicSummary.sheets[].name`, tool anchors) uses the path form
  `/` or `/<name>/`, the same string KiCad's ERC puts in `anchor.sheet`.
- **PinRef**: text before the first dot is the reference, the rest the pin: number first, then exact pin name, then
  case-insensitive name; a name shared by pins with different numbers is refused. Hidden pin names work (`D1.K`).
  When no symbol has that reference, `<sheet name>.<pin name>` resolves to a hierarchical sheet pin.
- **Rotation** is counter-clockwise in degrees; `mirror: "x"` flips top/bottom, `"y"` left/right, applied after the
  rotation (KiCad's file semantics). Read-back reports KiCad's canonical form (below), which can differ from what
  was passed while being the same placement.
- **Tools**: write tools take the editor input object plus optional `render: true` (PNG of a 120 × 90 mm region
  around the change, or the whole sheet when the call has no position). Errors are `isError: true` results; an
  obstruction also returns `data.obstruction`. `changed` paths are project-relative. The file of the sheet the
  change is on carries a point anchor taken from the editor's `focus`: `anchor.sheet` is KiCad's path
  (`/Power Stage/inner/`), x / y the written position (snapped; for a pin-addressed call the label / power symbol /
  wire start). Other files written by the same call (a new child file, the parent that got a sheet pin) carry none. `sch_render` takes `{ sheet?, region?: { x, y, width, height }, dpi? }` and writes
  `.eisler/renders/sch_render-<hash>.png`. No tool takes a file path.

## Behaviour, decided here

- **Idempotency.** Uuids are `deterministicUuid(project.slug, kind, key…)`: root file `sch.root`; sub-sheet file
  `sch.file` + file name; sheet symbol `sch.sheet` + name; symbol `sch.symbol` + ref + unit (a `?` ref: ref + sheet +
  position); symbol pins `sch.pin` + symbol uuid + number; power symbol `sch.power` + sheet + net + position; wire
  `sch.wire` + sheet + sorted end points; junction / no-connect / label by sheet + position (+ kind + net); text
  `sch.text` + key; sheet pin `sch.sheet-pin` + sheet + name. Existing items are found by content first (ref + unit,
  label text + position, covered wire stretch), so files made by KiCad are edited in place too. The whole
  acceptance build run twice writes nothing the second time.
- **`addSymbol` on an existing ref + unit is an upsert**: placement and part fields are rewritten; `dnp` and fields
  the call does not mention are kept. A ref already placed on another sheet, or used by a different symbol, is
  refused. Body overlap with another symbol (compared by uuid, so never with itself) is a warning.
- **What a placed or moved pin touches is reported** (`addSymbol`, `moveSymbol`; warnings, not refusals): a pin
  exactly on another pin or sheet pin (KiCad connects them), a pin on a wire end (connected), a pin on the middle
  of a wire (*not* connected by KiCad — see Facts; `sch_connect` from that pin to an end of the wire splits the wire
  and joins them). Only pins that arrive somewhere are checked, so repeating a placement after wiring it says
  nothing; with `dragWires` the wires that travel with the symbol are not counted. A position off the page is a
  warning too (`addSymbol`, `moveSymbol`, `addSheet`, `addText`).
- **Net-name guard** (`checkNetNames`, run by `addPower`, `label`, `connect` after the change, on the wires joined
  to the touched point on that sheet): two different project-wide names on one net — power symbols with a
  power-input pin, global labels — are refused as a short (KiCad's ERC only *warns* `multiple_net_names`, and the
  netlist silently merges the nets project-wide). Any other second name (local / hierarchical label with another
  text) is a warning. `PWR_FLAG` (power-output pin) names nothing and is ignored.
- **Stubs end in free space** (`checkStubEnd`): the stub `label` / `addPower` draw from a pin is refused when its
  far end would land on another pin, a sheet pin or a wire (it would join nets nobody asked to join). A stub that
  already exists is accepted, which keeps reruns no-ops. `stubMm: 0` puts a label on the pin itself.
- **Clutter warnings**: `addPower` and `label` warn when the new power symbol (body and value text) or label text
  is drawn over another power symbol or label, or a power symbol over a foreign pin. Extents are estimates
  (1.2 mm per character); text of ordinary parts (Reference / Value) is not checked.
- **`setFields` edits the placed symbol in place**: field text is replaced where it stands, a new field is added
  hidden at the origin, `dnp` is set. `lib_id`, flags, field positions and instance data are untouched, so it is
  safe on symbols KiCad placed from any library. `moveSymbol` rebuilds the node (fields are laid out again around
  the new placement, so positions adjusted by hand in KiCad are lost there) but keeps the symbol's own `lib_id`,
  `in_bom` and `on_board`. `addSymbol` always writes `eisler:<name>` and the library's flags.
- **Removing what is not there is not an error**: `removeSymbol` on an unknown ref and `removeWire({ uuid })` on an
  unknown uuid return `changed: false` with a warning (a rerun after a crash must not fail). `removeLabel` also
  removes the stub `label` drew (a single wire from the label point to a pin that leads nowhere else); any other
  wire left with a free end at the label point is reported.
- **Interrupted `addSheet`**: `save()` writes new files before the files that refer to them. Every edit call loads
  with `restoreMissing`: a sheet symbol whose file is missing gets an empty file again (with a warning), so the
  same `addSheet` call — or any other edit — repairs the project. Read calls (`describeSchematic`, `listPins`,
  `findSpace`, render) fail on a missing file with that instruction. A child file without its sheet symbol (the
  other order) is adopted by the rerun.
- **`createProject` again** changes only what is given: without `paper` the schematic keeps its paper.
- **Fields**: Reference and Value are visible, everything else hidden at the symbol origin. Symbols with no pin
  leaving to the right get both to the right of the body; symbols with pins only left / right get Reference above
  and Value below, centred; otherwise both go off the right corners. Power symbols show only Value, on the side
  away from the pin. Text is kept horizontal and left-justified in every rotation and mirror (the stored angle and
  justification are compensated for the symbol transform; checked by rendering all eight orientations).
- **`connect` routing**: aligned ends → one segment. Otherwise two pins that both leave horizontally (or both
  vertically) get a Z through the snapped midpoint; a pin and a point get an L that leaves the pin along its own
  direction; two points go horizontal first. `via` points are joined the same way in order.
- **Refusals** (nothing is written): the new wire would run over a pin that is not one of its two ends; over a
  body graphic of any symbol (each graphic's own box, so a wire may pass between an LED's arrows and its pin); over
  a sheet symbol; over another wire's end (which would join nets silently); a corner on top of another wire; a
  fourth wire end at a point (`four-way`); a second label with another name on the same point; a no-connect on a
  pin that has a wire. Only *new* wire is checked: stretches an existing wire already covers are skipped, which is
  what keeps a repeated call a no-op after later edits put a pin on that wire.
- **Junctions** follow KiCad's editor: a wire ending on the middle of another splits that wire in two and adds a
  junction; a junction is added where three wire ends, or two wire ends and a pin, meet. Two wires that merely
  cross are left unconnected. `removeWire` / `moveSymbol` / `removeSymbol` drop junctions that no longer qualify.
  Collinear wires are not merged.
- **`addPower`**: on a pin the symbol goes 2.54 mm out along the pin with a wire; upright unless the pin leaves
  against the symbol's direction (a GND on a pin that points up), then it is turned 180° with a warning. At a point
  it is placed there. References are `<library Reference prefix><nn>` (`#PWR01`, `#FLG01`), next free number in the
  project. A library symbol that is not `(power …)` is refused.
- **Missing symbol**: `addSymbol` / `addPower` fail with the instruction the spec asks for (symbol name,
  `sym_create` + `library_verify`, then `library_sync({ extraSymbols: ["<name>"] })`).
- **Hierarchy**: sheet names are unique in a project; one file per sheet (reusing a file for two sheets is
  refused). `addSheet` again with the same name moves / resizes the symbol and carries its pins along.
  Wires and labels on those pins are *not* carried; the call names the pins that lost their connection. A
  hierarchical label adds its sheet pin at the first free 2.54 mm slot: `output` on the right edge, every other
  shape on the left; removing the last such label removes the pin. Pages are numbered in creation order.
- **`removeSymbol`** removes all units and their no-connect markers. `cascade: true` also removes wires that end on
  its pins and lead nowhere else, with labels left on nothing; wires that go on to other things are kept and
  reported. Without `cascade` the wires stay and a warning says so.
- **`annotate`** numbers refs ending in `?` per sheet in hierarchy order, by x then y, with the lowest free number
  of the prefix. Units of a multi-unit part cannot share a `?` ref: `addSymbol` refuses a `?` ref for a multi-unit
  symbol and asks for a numbered one.
- **`describeSchematic`**: components and fields from the files; nets from `kicad.netlist()`.
  `unconnectedPins` = pins of non-power symbols that are in no net (KiCad's `unconnected-(…)` nets count as none)
  and have no no-connect marker / are not of type `no_connect`. `singleNodeNets` = named nets with one pin.
  `missingIpn` = in-BOM, non-power parts without `IPN`. `warnings` (added to the spec's type) = symbols not from
  the `eisler:` library, on-board parts whose Footprint is not `eisler:<name>`, unannotated refs. Symbols still
  called `R?` are listed one component each (KiCad's netlist merges their pins as `R?.<pin>`; the warning says so).
  `sheets[].bbox` and `findSpace` results are rounded to 0.1 µm (no float noise).

## Facts discovered (KiCad 10.0.5)

- **Symbol transform.** Placed pin = origin + M(R(x, −y)) for library pin (x, y): flip Y, rotate
  counter-clockwise on screen (90°: (x, y) → (y, −x)), then `(mirror x)` negates Y / `(mirror y)` negates X in
  schematic space. Verified against ERC's `pin_not_connected` positions for all 8 rotation × mirror combinations
  and by the netlist test.
- **Canonical orientation.** KiCad saves a mirrored symbol only as `mirror x` at 0 / 90 / 270 or `mirror y` at 0
  and rewrites the rest on save (`(at … 90) (mirror y)` came back as `(at … 270) (mirror x)`). Equivalents:
  mirror y at r ≡ mirror x at r + 180; mirror x at 180 ≡ mirror y at 0. `canonicalOrientation` writes that form.
- **Item order.** Top-level items are saved grouped by kind and sorted by uuid within a kind: `text`, `text_box`,
  `junction`, `no_connect`, `bus_entry`, {`wire`, `bus`, `polyline` interleaved — one kind to KiCad}, `image`,
  `table`, `label`, `global_label`, `hierarchical_label`, `rule_area`, `netclass_flag`, `symbol`, `sheet`, then
  `sheet_instances`. (The spec's order, junction first and text after wires, is not what 10.0 writes.) Where
  `rectangle` / `circle` / `arc` sort was not observed; this package never writes them. `lib_symbols` is sorted by
  name. A document is put in this order only when it is saved with a change.
- **Pins on a placed unit**: KiCad lists the pins of *every* unit on each placed unit and appends missing ones in
  an order of its own, but keeps the order it finds — so all pin numbers are written, in library order.
- **Accepted and left unchanged by `sch upgrade --force`** (so these are valid "new item" forms): wire
  `(stroke (width 0) (type default))`; `(junction (at x y) (diameter 0) (color 0 0 0 0) (uuid …))`; label
  `(effects (font (size 1.27 1.27)) (justify left bottom))`; global label `(global_label "N" (shape s) (at x y a)
  (effects … (justify left)) (uuid …) (property "Intersheetrefs" "${INTERSHEET_REFS}" (at x y 0) (hide yes)
  (show_name no) (do_not_autoplace no) (effects …)))`; hierarchical label as in the demo; `(text "T"
  (exclude_from_sim no) (at x y 0) (effects …) (uuid …))`; sheet with `(stroke (width 0.1524) (type solid))
  (fill (color 0 0 0 0))`; `(mirror x)` directly after `(at …)`; a placed property with `(hide yes)` between `(at …)`
  and `(show_name no)`. Label angle 0 / 90 / 180 / 270 = text runs right / up / left / down from the anchor, with
  `justify right` for 180 and 270.
- **Sub-sheets**: the child file has no `sheet_instances` (only the root has it). A symbol in a child carries
  `(instances (project "<name>" (path "/<root uuid>/<sheet symbol uuid>" (reference …) (unit n))))`; the sheet
  symbol carries `(instances (project "<name>" (path "/<root uuid>" (page "2"))))`. `sch export pdf` writes pages
  in page-number order (page 2 = the sheet with `(page "2")`).
- **`sch upgrade --force` on a schematic with no `<same name>.kicad_pro` beside it blanks every instance's project
  name** (`(project "")`). Copy the whole project directory before upgrading a copy.
- **Derived library symbols** (`extends`) must be embedded flattened the way `LIB_SYMBOL::Flatten` does it — the
  parent's content and properties (so `ki_locked` survives), the child's properties laid over them (an empty
  mandatory field / keywords / filter inherits), sub-symbols renamed to the child. Embedding only the child's
  properties gave ERC `lib_symbol_mismatch`; with the full flatten ERC is quiet (tested with stock `LM358`).
- An embedded symbol is `(symbol "eisler:NAME" …)` with sub-symbols still `NAME_1_1`; `kicad-lib`'s `symbolModel`
  matches sub-symbols by the parent's name, so it must be given a copy named `NAME` (done in
  `Schematic.libraryModel`).
- A GND power pin alone is "not driven": ERC raises `power_pin_not_driven` (error) until a `PWR_FLAG` is on the
  net. A design needs a `PWR_FLAG` symbol in the library for every rail no power-output pin drives.
- Net names in the netlist: a local label on the root gives `/SIG`; an unnamed net `Net-(D1-A)` /
  `Net-(R3-Pad2)` (no sheet prefix, also inside a sub-sheet); power symbols give the bare name (`GND`) and are not
  components.
- **A wire connects to a pin only at a wire end.** A pin lying on the middle of a wire looks connected and is not:
  two resistors with pin 1 on the interior of one wire netlist as `unconnected-(R1-Pad1)` / `unconnected-(R2-Pad1)`
  and ERC reports `wire_dangling`. Two pins on the same point are connected without any wire. (Splitting the wire
  at the pin — what `connect` from the pin along the wire does — makes the connection.)
- **Two power symbols with different names on one net**: ERC gives only the warning `multiple_net_names`; the
  netlist keeps one name and merges every pin of the other net in the whole project into it.
- A wire end on nothing is ERC error `wire_dangling` (plus warning `unconnected_wire_endpoint`); the label that
  used to sit on a stub was what kept it quiet.
- Not checked: whether KiCad connects pins off the 1.27 mm grid (everything here is on it; pin positions are used
  exactly as computed, so a wire always ends precisely on the pin).

## Differences from the spec

- `Changed` has an optional `focus` (sheet path, file, written position) — the tools build `ArtifactRef.anchor`
  from it.
- Symbol origins snap to the 1.27 mm grid like everything else, not to 2.54 mm: stock-style parts with pins at
  odd multiples of 1.27 mm (R, C: ±3.81) need a 1.27 origin to put their pins on the 2.54 grid. The tool text
  recommends the 2.54 mm grid for origins.
- `removeSymbol` / `removeWire({ uuid })` on something that does not exist return `changed: false` + warning
  instead of failing.
- `SchematicSummary` has `warnings`; `findSpace` and `listPins` are exported functions (the tools use them);
  `removeSymbol` takes `cascade`; `setFields.fields` is optional; `moveSymbol.mirror` accepts `"none"`.
- `Changed.files` are project-relative. Refusals throw from the editor (the tools turn them into `isError`).
- `PlacedSymbol.fields` holds every property, Reference / Value / Footprint included.
- Placed-symbol style rules are applied here as fixed checks (IPN present, `eisler:` nickname, footprint
  nickname): `@eisler/knowledge` is not a dependency of this package, so its `ruleAppliesTo` is not called.
- Region renders crop with `pdftoppm -x -y -W -H` directly (the runner's `rasterize` has no crop); the plot itself
  still goes through `kicad.schematicPdf`.
- `createProject` writes `newProject(slug)` when no `.kicad_pro` exists and never touches the library tables.

## Drafting: layout check and drafting tools (added 2026-11-29)

The written standard is `kb:design.schematic-layout` (knowledge package); the critics answer its checklist.

- **`sch.layout` check** (`createChecks(deps)`, registered in the app, on the schematic stage). Fails on any
  unwaived error. Codes and severities: `text-overlap`, `text-over-wire`, `text-over-symbol`, `label-island`,
  `diagonal-wire`, `wire-over-symbol`, `ground-not-down` / `supply-not-up` (error when upside down, warning when
  sideways), `empty-sheet`, `unconnected-blocks`, `outside-frame`, `over-title-block` are errors; `label-shortcut`,
  `decoupling-far`, `four-way-junction`, `sparse-sheet`, `sheet-pin-unwired`, `title-missing`, `title-mismatch`
  are warnings. Report JSON: `.eisler/kicad/sch.layout.json`.
- **Waivers**: `kicad/layout-waivers.json`, `[{ "key", "reason" }]`; the key is printed with every finding
  (`<code>:<sheet path>:<subject>`, built from refs and texts, not coordinates, so it survives small moves). A
  waiver that matches nothing is reported as `stale-waiver`.
- **`sch_layout_check`** (read tool, also for critics): the same report as text, numbered per sheet; with `render`
  each sheet with findings comes back with the findings boxed in red and numbered.
- **`sch_render`** takes `gridMm` to overlay a labelled millimetre grid.
- **`sch_add_symbol` `attach`** `{ to, pin?, distance?, direction? }` instead of `at`: the part's pin goes
  `distance` (default 5.08 mm) out from the target pin along that pin's direction, the rotation is chosen so the
  part extends in `direction` ("out" = continue the target pin, or up/down/left/right), and the wire is drawn.
  Example: `addSymbol({ ref: "C20", ipn, attach: { to: "U1.COMP", direction: "down" } })`.
- **`sch_connect`** falls back to `findRoute` when the direct route is obstructed and no `via` was given (warning
  names the corners). Dijkstra on the 1.27 mm grid over (point, direction): bodies (+0.6 mm), sheet symbols,
  foreign pins and wire ends blocked; running along a wire or turning on one blocked; crossings cost 3, bends 4;
  search box = ends ± 50.8 mm. The result still goes through `checkPath`.
- **`sch_move_symbol` `dragWires`** re-routes a dragged wire that would turn diagonal (falls back to the diagonal
  plus a warning when no route exists).
- **`sch_move_field`** (`moveField`): `side` places Reference + Value together left/right/above/below the body;
  `field` + `at` (+ `justify`, `vertical`, `hide`) places one field. Moved fields get `do_not_autoplace yes`.
  `moveSymbol` and an `addSymbol` upsert now keep field positions (shifted) when rotation and mirror are unchanged;
  a change of orientation lays the fields out again.

### Facts discovered (KiCad 10.0.5, drafting)

- `sch export svg` writes every stroked text as `<g class="stroked-text"><desc>TEXT</desc><path d="M x y L x y"/>…</g>`
  in mm (viewBox = paper size), so text extents can be measured exactly. `--exclude-drawing-sheet` drops frame and
  title-block text. Some texts are plotted twice (identical desc and paths); de-duplicate.
- Multi-unit references print with the unit letter (`U3A`); overbar pin names (`~{RST}`) need normalising before
  matching against the file.
- Graphic overlays for review images: `(rectangle (start) (end) (stroke (width) (type solid) (color r g b a)) (fill
  (type none)) (uuid))`, `(polyline (pts …) (stroke …))` and `(text … (effects (font (size) (color …))))` appended
  to a copy of the sheet file plot fine with `kicad-cli sch export pdf`; the copy needs the `.kicad_pro` and every
  `.kicad_sch` of the project beside it.
- On the USB-PD project (2026-11-29) the check found ~170 findings: 49 label islands, ~75 text collisions, 5
  upside-down supply symbols, a root without connections. Spot checks against the renders found them real.

## Unfinished / known limits

- A sheet file used by more than one sheet symbol can be read (`openProjectSchematics` lists it once per use) but
  not edited correctly: instance paths are written for one use only. `addSheet` refuses to create that situation.
- `addSheet` with a `file` that already exists on disk adopts it as is; symbols already in it keep whatever
  instance paths they had.
- Field positions are computed on placement; `sch_move_field` adjusts them. The editors' own clutter warnings
  still estimate text; the measured check is `sch_layout_check`.
- The layout check's island rule covers parts with 2–4 pins joined only by *local* labels; parts joined by global
  or hierarchical labels are counted in the sheet stats but not flagged. `decoupling-far` needs the capacitor's
  value to parse (`100n`, `4u7`, `1µF`) and an IC (≥ 5 pins) power pin on the rail on the same sheet.
- `findRoute` does not avoid text, and does not know about labels sitting on its path.
- The net-name guard and the touch warnings work per sheet on drawn geometry (wires, labels, power pins). They do
  not follow nets through labels or sheet pins: two rails shorted by giving both the same local label on different
  wires is not caught here (KiCad's `multiple_net_names` warning is the only signal).
- Nothing removes a sheet symbol (`sch_remove_sheet` does not exist); not asked for by the spec.
- A point argument is validated by the editor (`{ x, y }` finite numbers) and `mirror` must be `x` / `y`; other
  argument shapes rely on the harness validating against the tool schema.
- `findSpace` treats text as boxes of `length × height` and the title block as 110 × 35 mm at the frame corner
  (measured on the A4 default drawing sheet); it does not know custom drawing sheets.
- `addSheet` on an existing sheet moves its pins but not the wires / labels on them (reported, not fixed).
- `moveSymbol({ dragWires })` moves wire ends, junctions, labels and no-connects that sat on the pins; it does not
  re-route, so a wire can come out diagonal (reported).
- Buses, bus entries, graphic shapes, images and net-class flags are preserved and ordered but cannot be created.
- No check that a hierarchical label's shape matches its sheet pin when the pin already existed with another
  shape — the pin is retyped to the label's shape.

## Ideas, not built

- Field autoplacement that avoids wires and neighbours (today: `sch_move_field side`, judged by the check).
- `sch_add_symbol` returning the free space around the part; `sch_find_space` near a given point.
- Merging collinear wires after removals.

## For the integrator

- No contract request. Nothing installed. Root `tsconfig.json` needs the `packages/kicad-sch` reference if it is
  not there yet.
- App wiring: `createToolPackage({ kicad, resolvePart })` where `resolvePart(ipn)` maps a parts record to
  `{ ipn, symbol, footprint, value, mpn?, manufacturer?, datasheet?, description? }` (bare library names; this
  package adds the `eisler:` nickname).
- A mounting hole placed with `symbol:` is reported under `missingIpn` (and gets a footprint warning) when its
  library symbol is in-BOM / on-board: this package cannot know whether holes are parts. Decide in the stage brief
  (make the hole symbol `in_bom no`, or give holes an IPN).
- The schematic stage brief should say: create `PWR_FLAG` (`sym_create` with `power: true`, pin `power_out`,
  `reference: "#FLG"`) and place it on GND and on each supply rail that no power-output pin drives — otherwise ERC
  cannot come out clean.

## Issues for other owners

- **kicad-lib**: `symbolModel` on an embedded `lib_symbols` entry (`"eisler:R"`) finds no pins because sub-symbols
  are named without the nickname; callers must strip it first (see above). A note or an option there would save
  the next reader the discovery.
- **specs/kicad-sch.md** "Verified format" lists the item order as junction, no_connect, wire, polyline, text,
  label…; KiCad 10.0 writes `text` first (see Facts).
