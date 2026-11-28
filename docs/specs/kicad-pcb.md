# Spec: kicad-pcb

Wave 3 · owns `packages/kicad-pcb/` · package `@eisler/kicad-pcb` · depends on `@eisler/contracts`,
`@eisler/kicad-core`, `@eisler/kicad-lib`, `@eisler/kicad-runner`, `@eisler/knowledge`, `@eisler/store`.

Third-party dependencies: none. Tests: vitest, node environment. kicad-core, kicad-runner, knowledge and store
are built — code against their notes in `docs/notes/`. The ones that change how this package must work:
`BoardStats` fields are nullable; `Netlist` components have `footprintPath`; unexcluded parity entries are errors;
fab rules come in two halves and custom rules replace rather than floor; KiCad ignores broken rule and project
files silently; DRC caps each violation type at 199; a net class must be written complete. The fab profile
(`knowledge.fabProfile()`) is the most conservative AdvancedPCB Standard value across facilities; its `stackups`
list is empty.

**Revision 3 — the packages this one builds on exist; read their notes before coding.**
- `docs/notes/kicad-lib.md`: `readFootprint` / `footprintModel` (pads **include unnumbered paste-only windows**:
  `number: ""`, layers `F.Paste` — never give those a net), `footprintGraphics`, `footprintTexts`, `padBox`,
  `footprintClasses` (mechanical footprints), `modelReference(name)` = `${KIPRJMOD}/lib/3d/<name>.step`; library
  footprints are already in KiCad's saved form with deterministic uuids — when placing one on a board derive the
  board uuids from (project, ref, library uuid) so two instances differ. Footprint Y is down, pad 1 top-left;
  SMD origin = body centre, through-hole origin = pad 1 (house style), which is what position files will report.
- `docs/notes/knowledge.md` "Fab rules in KiCad" and "Issues for other owners": the smallest via drill is
  `max(profile.kicad.minViaDrill, minDrillForThickness(profile, thickness))` (0.16 mm on a 1.6 mm board); the
  overriding constraint types to refuse unconditionally in `extraRules` also include `hole_clearance` and
  `hole_to_hole`; report "≥ 199" when a violation type hits KiCad's cap.
- `docs/notes/kicad-runner.md`: `boardSvg(…, { fitToBoard: false, drawingSheet: false })` is file-coordinate
  output; after the wave-2 follow-up `drillMarks: false` leaves the hole circles out — use it for `pcb_render`
  of non-copper layers. Render outputs go under `project.renders` (`.eisler/renders/`).
- `docs/notes/harness.md`: tools offered to critics must not open arbitrary project files on a model-given path.
- Tool conventions as built elsewhere: errors are `isError: true` results with an actionable message, never
  throws; `changed` paths are project-relative.

## Purpose

Eisler's own tooling for KiCad 10 boards (`.kicad_pcb`): set up the board (layers, stackup, outline, rules), bring
the schematic's parts and nets onto it, place footprints, route tracks and vias, pour zones, add fabrication
annotations, and describe the board back to an agent. KiCad is the oracle for DRC, parity, zone filling and every
export, through kicad-runner.

This package is where the model-capability assessment happens: **there is no autorouter and none may be added**.
The tools are low-level (segment, via, zone) but give excellent feedback — every edit can return the DRC delta and a
picture — so a frontier model can place and route by reasoning.

## Public API

```ts
import type { CheckDefinition, ToolPackage, ProjectPaths } from "@eisler/contracts";
import type { FabProfile } from "@eisler/knowledge";

export interface Pt { x: number; y: number }                               // mm, board coordinates (Y down)
export type Side = "front" | "back";
export interface BoardFootprint { ref: string; value: string; libId: string; at: Pt; rotation: number; side: Side; uuid: string; schematicPath: string;
  pads: { number: string; net: string; at: Pt /* absolute */; size: Pt; layers: string[]; drill?: number }[];
  courtyard?: { x1: number; y1: number; x2: number; y2: number }; locked: boolean }
export interface BoardDoc {
  readonly path: string;
  layers(): { id: number; name: string; type: string }[]; copperLayers(): string[];
  outline(): { closed: boolean; bbox?: { x1: number; y1: number; x2: number; y2: number }; loops: Pt[][] };
  footprints(): BoardFootprint[];
  tracks(): { net: string; layer: string; width: number; from: Pt; to: Pt; uuid: string }[];
  vias(): { net: string; at: Pt; size: number; drill: number; layers: [string, string]; uuid: string }[];
  zones(): { net: string; layers: string[]; name?: string; priority: number; outline: Pt[]; filled: boolean; uuid: string }[];
  nets(): string[];
}
export function openBoard(path: string): Promise<BoardDoc>;

export interface BoardDeps { kicad: import("@eisler/kicad-runner").KicadRunner; fab: () => FabProfile }
export interface BoardEditor {
  // setup
  createBoard(input: { copperLayers: 2 | 4 | 6; thicknessMm: number; stackup?: StackupLayer[]; title?: string; revision?: string }): Promise<Changed>;
  setOutline(input: { shape: { kind: "rect"; x: number; y: number; w: number; h: number; cornerRadius?: number } | { kind: "polygon"; points: Pt[] } | { kind: "circle"; center: Pt; radius: number }; cutouts?: ({ kind: "circle"; center: Pt; radius: number } | { kind: "polygon"; points: Pt[] })[] }): Promise<Changed>;
  setRules(input: { netClasses: NetClass[]; assignments?: { pattern: string; netClass: string }[]; extraRules?: string /* .kicad_dru text appended after the fab rules */ }): Promise<Changed>;
  // schematic → board
  syncFromSchematic(input?: { parkAt?: Pt }): Promise<Changed & { added: string[]; removed: string[]; netChanges: number }>;
  // placement
  place(input: { ref: string; at: Pt; rotation?: number; side?: Side; lock?: boolean }[]): Promise<Changed>;
  // routing
  route(input: { net: string; layer: string; widthMm?: number; points: (Pt | PadRef)[]; key?: string }): Promise<Changed & { segments: number }>;
  via(input: { net: string; at: Pt; sizeMm?: number; drillMm?: number; layers?: [string, string]; key?: string }): Promise<Changed>;
  zone(input: { net: string; layers: string[]; outline: Pt[] | "board"; name: string; priority?: number; clearanceMm?: number; minThicknessMm?: number; thermalRelief?: boolean }): Promise<Changed>;
  keepout(input: { name: string; layers: string[]; outline: Pt[]; no: ("tracks" | "vias" | "copperpour" | "footprints")[] }): Promise<Changed>;
  fillZones(): Promise<Changed>;
  remove(input: { uuids?: string[]; net?: string; layer?: string; within?: { x1: number; y1: number; x2: number; y2: number }; kinds?: ("track" | "via" | "zone")[] }): Promise<Changed & { removed: number }>;
  // annotation
  text(input: { key: string; text: string; at: Pt; layer: string; sizeMm?: number; rotation?: number }): Promise<Changed>;
  dimension(input: { key: string; from: Pt; to: Pt; offsetMm: number; layer?: string }): Promise<Changed>;
  moveRefText(input: { ref: string; at: Pt; rotation?: number; hide?: boolean }): Promise<Changed>;
}
export type PadRef = string;                                    // "U3.7"
export interface StackupLayer { name: string; type: "copper" | "core" | "prepreg" | "mask" | "silk" | "paste"; thicknessMm?: number; material?: string; epsilonR?: number; lossTangent?: number }
export interface NetClass { name: string; trackWidthMm: number; clearanceMm: number; viaDiameterMm: number; viaDrillMm: number; diffPairWidthMm?: number; diffPairGapMm?: number }
export interface Changed { changed: boolean; files: string[]; warnings: string[] }
export function createBoardEditor(project: ProjectPaths, deps: BoardDeps): BoardEditor;

export function describeBoard(project: ProjectPaths, deps: BoardDeps): Promise<BoardSummary>;
export interface BoardSummary {
  outline: { widthMm: number; heightMm: number; areaMm2: number; closed: boolean };
  layers: string[]; stackup: StackupLayer[];
  footprints: { ref: string; at: Pt; rotation: number; side: Side; placed: boolean /* inside the outline */; bbox: object }[];
  nets: { name: string; netClass: string; pads: string[]; routedLengthMm: number; viaCount: number; airwires: { from: string; to: string; lengthMm: number }[] }[];
  unplaced: string[]; unroutedConnections: number;
}
/** New and resolved DRC violations between two `kicad.drc` results, keyed by type + items + rounded position. */
export function drcDelta(before: import("@eisler/contracts").CheckResult, after: import("@eisler/contracts").CheckResult): { added: import("@eisler/contracts").CheckIssue[]; resolved: number; total: number };

export function createChecks(deps: BoardDeps): CheckDefinition[];     // pcb.outline, pcb.stackup, pcb.fab-rules
export function createToolPackage(deps: BoardDeps): ToolPackage;
```

## Verified format (KiCad 10.0.5 — PLAN §2.2; sample `$KICAD_APP/demos/pic_programmer/pic_programmer.kicad_pcb`)

```
(kicad_pcb (version 20260206) (generator "pcbnew") (generator_version "10.0")
	(general (thickness 1.6) (legacy_teardrops no))
	(paper "A4") (title_block (title "…"))
	(layers (0 "F.Cu" signal) (2 "B.Cu" signal) (9 "F.Adhes" user "F.Adhesive") … (25 "Edge.Cuts" user) (27 "Margin" user)
	        (31 "F.CrtYd" user "F.Courtyard") (29 "B.CrtYd" user "B.Courtyard") (35 "F.Fab" user) (33 "B.Fab" user))
	(setup
		(stackup
			(layer "F.SilkS" (type "Top Silk Screen") (color "White"))
			(layer "F.Paste" (type "Top Solder Paste"))
			(layer "F.Mask" (type "Top Solder Mask") (color "Green") (thickness 0.01))
			(layer "F.Cu" (type "copper") (thickness 0.035))
			(layer "dielectric 1" (type "core") (thickness 1.51) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))
			(layer "B.Cu" (type "copper") (thickness 0.035)) … mirror of the top …
			(copper_finish "None") (dielectric_constraints no))
		(pad_to_mask_clearance 0) (allow_soldermask_bridges_in_footprints no)
		(tenting (front yes) (back yes)) (covering …) (plugging …) (capping no) (filling no)
		(pcbplotparams …))
	(footprint "Lib:Name" (layer "F.Cu") (uuid "…") (at 110.49 78.867 180) (descr "…") (tags "…")
		(property "Reference" "C1" (at 12.5 -4.37 180) (layer "F.SilkS") (uuid "…") (effects (font (size 1 1) (thickness 0.15))))
		(property "Value" "100µF" … (layer "F.Fab") …) (property "Datasheet" "" … (hide yes) …) (property "Description" "" …)
		(path "/00000000-0000-0000-0000-0000442a5056") (sheetname "/") (sheetfile "pic_programmer.kicad_sch")
		(units (unit (name "A") (pins "1" "2")))
		(attr through_hole) (duplicate_pad_numbers_are_jumpers no)
		(fp_line …) …
		(pad "1" thru_hole roundrect (at 0 0 180) (size 2.4 2.4) (drill 1.2) (layers "*.Cu" "*.Mask") (remove_unused_layers no)
			(roundrect_rratio 0.104167) (net "VCC") (pintype "passive") (uuid "…"))
		(embedded_fonts no)
		(model "…step" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0))))
	(gr_line (start 73.66 40.64) (end 173.99 40.64) (stroke (width 0.1) (type solid)) (layer "Edge.Cuts") (uuid "…"))
	(gr_text "+8/12V" (at 81.5 55.5 0) (layer "F.Cu") (uuid "…") (effects (font (size 2.032 1.524) (thickness 0.3048))))
	(segment (start 110.49 124.155) (end 110.49 119.38) (width 0.8) (layer "F.Cu") (net "VCC") (uuid "…"))
	(via (at 189.865 110.49) (size 1.6) (drill 0.6) (layers "F.Cu" "B.Cu") (capping no) (covering (front no) (back no)) (plugging …) … (net "…") (uuid "…"))
	(zone (net "GND") (layer "B.Cu") (uuid "…") (hatch edge 0.508) (connect_pads (clearance 0.508)) (min_thickness 0.3)
		(fill yes (thermal_gap 0.508) (thermal_bridge_width 0.635) (island_removal_mode 0))
		(polygon (pts (xy 223.52 138.43) …)) (filled_polygon (layer "B.Cu") (pts …)) …)
	(embedded_fonts no))
```

- **Nets are names.** No net table, no net numbers: `(net "GND")` on pads, segments, vias and zones. An
  unconnected pad simply has no `(net …)`.
- Copper layer ids: `F.Cu` 0, `B.Cu` 2, inner `In1.Cu` 4, `In2.Cu` 6, … (confirm the inner names and numbers by
  letting KiCad save a 4-layer board; the demo is 2-layer).
- On a placed footprint, child positions are footprint-local, but **text and pad angles include the footprint
  rotation** (footprint at 180° has `(pad "1" … (at 0 0 180))` and property `(at 12.5 -4.37 180)`).
- `(path "/<symbol uuid>")` (prefixed by sheet uuids for sub-sheets), `(sheetname)`, `(sheetfile)` link a footprint
  to its schematic symbol; this is what schematic parity checks. `kicad.netlist()` gives each component's `uuid`
  and `sheetPath`.
- A minimal board (header, `general`, `paper`, three layers) loads; KiCad adds the rest on save. Write the full
  canonical layer list and `setup` yourself so a KiCad re-save is a no-op (acceptance 2).
- Zone fills (`filled_polygon`) are produced only by KiCad: `kicad.refillZones(board)` (`pcb drc --refill-zones
  --save-board`). Never compute fills; after `fillZones` re-read the file. The `kicad.drc` check also refills and
  saves the board in the `routing` and `release` stages (refill is idempotent: a second one leaves the file
  byte-identical), so the board file can change under a check — always re-read it at the start of each call.
- A dimension as saved by a 9.0-format demo (`interf_u`): `(dimension (type aligned) (layer "Cmts.User") (uuid …)
  (pts (xy …) (xy …)) (height -5.334) (format (prefix "") (suffix "") (units 2) (units_format 1) (precision 4))
  (style (thickness …) (arrow_length 1.27) (text_position_mode 0) (arrow_direction outward) (extension_height …)
  (extension_offset 0) (keep_text_aligned yes)) (gr_text "99.0600 mm" (at …) (layer …) (uuid …) (effects …)))` —
  confirm the v10 form by upgrading that demo.
- **Not verified — derive from the oracle before coding:** flipping a footprint to the back side (which
  coordinates mirror, layer renames `F.*`→`B.*`, `(justify mirror)` on texts, pad layer lists). Produce reference
  data with `bin/kicad-python` (`footprint.Flip(...)`, save, diff) or from the demo's one back-side part (`JP1`),
  and record the rule. Also unverified: rounded-rectangle outlines (`gr_arc` form with `start`/`mid`/`end`),
  keepout zone syntax (`(keepout (tracks not_allowed) …)`), net-class assignment patterns in `.kicad_pro`
  (`net_settings.netclass_patterns`).

`.kicad_pro` (JSON): rule minimums live in `board.design_settings.rules` (`min_clearance`, `min_track_width`,
`min_via_diameter`, `min_via_annular_width`, `min_through_hole_diameter`, `min_hole_to_hole`,
`min_copper_edge_clearance`, `min_hole_clearance`, `min_silk_clearance`, `min_text_height`, `min_text_thickness`,
`solder_mask_to_copper_clearance` — all seen in the demo); net classes in `net_settings.classes[]`
(`name, clearance, track_width, via_diameter, via_drill, diff_pair_width, diff_pair_gap, …`, `meta.version` 5).
Custom rules go in `<slug>.kicad_dru` (`(version 1)` then `(rule …)` forms; see `specs/knowledge.md`).

## Behaviour that matters

- **Setup first** (`pcb-setup` stage): `createBoard` writes layers and stackup, and the board-setup values the fab
  profile defines that live in the `.kicad_pcb` (`setup`: solder-mask expansion → `pad_to_mask_clearance`, minimum
  mask web → `solder_mask_min_width`; confirm both token names by letting KiCad save a board with them set);
  `setOutline` writes closed `Edge.Cuts` geometry (replacing any previous outline — keyed, idempotent).
- **`setRules` applies the fab profile in two halves, and both are required** (measured by the knowledge builder —
  `docs/notes/knowledge.md` "Fab rules in KiCad"):
  1. floors: `patchProject(project, knowledge.projectRulePatch(fab))` → `.kicad_pro`
     `board.design_settings.rules`. These are true minimums; net classes can only tighten them.
  2. `<slug>.kicad_dru` = `knowledge.renderDesignRules(fab)` (three conditional rules the project file cannot
     express: plated-pad hole size, plated-pad annular ring, silkscreen line width) + `extraRules`.
  A custom rule **replaces** net-class and board-setup values for its constraint, so `extraRules` must be
  conditional (net class, layer, area): `setRules` rejects any rule in `extraRules` that has no `(condition …)`
  and a `clearance`, `track_width`, `via_diameter`, `hole_size`, `annular_width` or `edge_clearance` constraint,
  explaining that it would silence the net classes.
  Net classes: write the **whole** `net_settings.classes` array and every class with all its fields (KiCad does not
  complete a partial class — a class without `clearance` disables the clearance check; start from
  `newProject().net_settings.classes[0]`, see `docs/notes/kicad-core.md`). A requested class value below the fab
  floor is refused, naming the fab rule (`knowledge.fabRuleFor` / `projectRuleOrigins`); via drill is also checked
  against `knowledge.minDrillForThickness(fab, thickness)`.
  **KiCad ignores a malformed `.kicad_dru` or `.kicad_pro` silently** (exit 0, no message). After writing, verify
  the effect: run DRC on a scratch copy of the board with a probe that must violate one fab custom rule and one
  floor, and require the fab rule name (`knowledge.designRuleName`) / "board setup constraints" to appear; fail
  the call otherwise.
  Mounting holes are ordinary footprints (created in the library, present in the schematic) placed with `place`.
- **`syncFromSchematic`** is Eisler's "update PCB from schematic": from `kicad.netlist()`, add a footprint for
  every component not yet on the board (copied from `kicad/lib/eisler.pretty/`, given uuid, `(path "…")` =
  the component's `footprintPath` exactly (KiCad links a multi-unit part by its first unit; parity compares this
  string), sheet, reference, value — skipping components the netlist marks `excludeFromBoard` or `power` (flags
  added to `Netlist` by the wave-2 follow-up) —, parked in a row starting at `parkAt`, outside the outline), update every pad's net, update values and
  fields, and remove footprints whose symbol is gone (tracks are kept; dangling ones show up in DRC). It never moves
  a footprint that is already on the board. Idempotent.
- **`place`** sets position, rotation and side for one or many refs; side changes apply the verified flip rule.
  Returns for each: courtyard box and whether it lies inside the outline.
- **`route`** adds straight segments through the given points on one layer. Endpoints given as `PadRef` snap to
  the pad centre and must belong to `net` (else error). Width defaults to the net's class width. It does not find a
  path: the agent supplies the corners. 45° and 90° corners are accepted; other angles are accepted with a warning.
  `key` makes a route replaceable: routing again with the same key replaces those segments.
- **Feedback on every edit.** Tools accept `check: true` (default for `route`, `via`, `zone`, `place`) → run
  `kicad.drc(board, { parity: false, relativeTo: project.root })` before and after and return `drcDelta` (new
  violations with positions, how many resolved, remaining unconnected count for the net). Key the delta on the
  items' uuids from `checkData(result).violations` (also on the point anchor's `uuid`), not on message text. Two
  facts to respect: KiCad reports **at most 199 violations per type**, so say "199+" rather than a count when a
  type is capped; and these calls never refill zones (only the `kicad.drc` *check* does, in `routing`/`release`) and, with `render: true`, a PNG crop around the change
  (`kicad.boardPdf` on the relevant layers → `rasterize`). This costs a KiCad call or two (~1–3 s on the dev host)
  and is what replaces an autorouter's judgement; batch tools (`pcb_place` with many refs) run it once.
- **`describeBoard`** computes airwires itself (minimum spanning tree over each net's unconnected pad groups, using
  track/via connectivity by endpoint coincidence on the same layer) only as *guidance* for what to route next,
  ordered by net class so power nets come first; the authoritative unconnected list is DRC's `unconnected_items`.
- **Idempotency.** Deterministic uuids keyed by ref (footprints), `key` (routes, vias, zones, texts, dimensions) or
  geometry hash when no key is given; every editor call run twice reports `changed: false`. Writes are atomic (`writeFileAtomic` from `@eisler/store`).
- **Units and axes** are stated in every tool description: mm, origin top-left, Y down, rotation in degrees
  counter-clockwise as KiCad stores it.

## Checks

| Id | Passes when |
|---|---|
| `pcb.outline` | `Edge.Cuts` forms exactly one closed outer loop (endpoints coincide within 1 µm), cutouts are closed and inside it, and `kicad.boardStats` reports `hasOutline: true` with a non-null positive `areaMm2` |
| `pcb.stackup` | copper layer count matches the `layers` table; stackup is symmetric; thicknesses sum to `general.thickness` ± 10 %; when the fab profile lists stackups, the board matches one (otherwise an `info` issue says the profile has none — see knowledge K2) |
| `pcb.fab-rules` | every `.kicad_pro` rule minimum ≥ the value in `knowledge.projectRulePatch(fab)` and every net class is complete and ≥ the floors; the `.kicad_dru` begins with `knowledge.renderDesignRules(fab)` unchanged and no unconditional overriding rule follows it; board-setup mask values ≥ the profile's; `kicad.boardStats` minimum track, clearance and drill ≥ fab minimums where the stat is not `null` (`null` = nothing to measure = pass); slot widths and the thickness-dependent minimum drill (`minDrillForThickness`), which KiCad cannot express, are checked from the file. The canary described under `setRules` is repeated here so a silently ignored rule file fails the check. Every value in the profile is `verified` or `internal`, so all of these are errors. |

## Tools (`createToolPackage`)

Write: `pcb_create_board`, `pcb_set_outline`, `pcb_set_rules`, `pcb_sync_from_schematic`, `pcb_place`,
`pcb_route`, `pcb_via`, `pcb_zone`, `pcb_keepout`, `pcb_fill_zones`, `pcb_remove`, `pcb_text`, `pcb_dimension`,
`pcb_move_ref_text`. Read: `pcb_describe` (whole board or one net / one region), `pcb_list_pads` (a component's pads
with absolute positions and nets), `pcb_airwires` (what is left to route, power first), `pcb_measure` (distance /
clearance between two items), `pcb_render` (layers + optional region → PNG; 3D render via kicad-runner's tool).
Full DRC is `kicad_drc` from kicad-runner.

## Contracts used

`EislerTool`, `ToolPackage`, `CheckDefinition`, `CheckResult`, `CheckIssue`, `ProjectPaths`, `KICAD_FORMAT`,
`EISLER_LIB_NICKNAME`.

## Acceptance (projects under `packages/kicad-pcb/.tmp/`; fixture footprints may be copied from the stock corpus
into a test `kicad/lib/eisler.pretty/` — test data only; the schematic for the sync tests can be a copy of the demo
or one built by hand in the fixture, so this package does not depend on kicad-sch)

1. `openBoard` on the demo: 63 footprints, 370 segments, 6 vias, 1 zone, closed outline; untouched round trip is
   byte-identical.
2. From nothing: `createBoard` (2 and 4 layers) + `setOutline` (30.5 mm-pattern square with rounded corners and
   four holes is a fine test shape) → `pcb upgrade --force` leaves the file identical apart from `generator`;
   `pcb.outline` passes; `kicad.boardStats` reports the expected width, height and area.
3. `syncFromSchematic` against a small schematic: parity (`kicad.drc({ parity: true })`) reports no
   `schematic_parity` issues; running it again changes nothing; deleting a symbol removes its footprint.
4. Route one two-pad net with `route` + `via` + `route`: DRC `unconnected_items` for that net goes to zero and
   `drcDelta` reports no new violations; a deliberately too-close track yields a `clearance` violation in the
   delta; routing with a pad of another net is refused.
5. `zone` on `GND` + `fillZones`: the saved board contains `filled_polygon` and DRC passes.
6. A footprint placed on the back side matches the oracle-derived flip rule (compare with a board flipped by
   `bin/kicad-python`), and DRC/parity still pass.
7. `setRules` with a track width below the fab minimum is refused naming the fab rule; an unconditional
   `clearance` rule in `extraRules` is refused; a class written by `setRules` has all 17 fields; with a 0.5 mm
   net-class clearance and the fab files in place a 0.3 mm gap still violates (the fab rules did not loosen DRC);
   `pcb.fab-rules` passes on a compliant board, fails when a `.kicad_pro` minimum is lowered by hand, and fails
   when the `.kicad_dru` is given a syntax error (KiCad itself stays silent).

## Out of scope

**Any autorouter, auto-placer, push-and-shove or path search.** Zone fill computation; our own DRC; length tuning
and differential-pair routing helpers; teardrops; panelisation; impedance calculation (a `sim` calculation script);
editing footprints (kicad-lib); exports (kicad-runner).
