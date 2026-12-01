# kicad-pcb — notes

Package `@eisler/kicad-pcb` (`packages/kicad-pcb/`). Depends on `@eisler/contracts`, `kicad-core`, `kicad-lib`
(declared; nothing is imported from it yet — see "Decisions"), `kicad-runner`, `knowledge`, `store`. No third-party
dependencies. Status: spec implemented; all seven acceptance items pass against KiCad 10.0.5.

Build `npx tsc -b packages/kicad-pcb` · test `npx vitest run packages/kicad-pcb` (9 tests, ~42 s; the whole suite
is skipped when `kicadCorpus()` is undefined). Scratch goes to `packages/kicad-pcb/.tmp/`.

**Fab profile is JLCPCB (2026-11-30, owner).** No code changed here: the default `fabProfile()` is now
`jlcpcb-standard` (track/space 0.1, via 0.3 / 0.4, copper to edge 0.2, mask expansion 0, silk 0.15 / 1.0 mm). It
publishes no aspect ratio, so `minDrillForThickness` is undefined and the aspect-ratio checks are silent with it;
the test keeps that path covered with the AdvancedPCB profile. `pcb.stackup` now finds 2-, 4- and 6-layer
stackups (2-layer at every listed thickness; 4/6-layer at their listed thicknesses), so a 1.6 mm board reports no
`fab-stackups-unknown`.

**Harness v2 additions (2026-11-30)**, from `docs/reviews/first-run-process-review.md` R4 / R8 / R14: the
`pcb.escape` check and `pcb_escape_check` tool (pad escape analysis, see "Pad escape analysis"), batched
`pcb_route { routes }` / `pcb_via { vias }`, and smaller `pcb_render` images (see "Render sizes"). The
`kicad.silkscreen` check (R12) is in kicad-runner.

**There is no autorouter, auto-placer or path search in this package and none may be added.** The tools are
segment / via / zone level; what replaces a router's judgement is the feedback each edit returns.

## What exists

| File | Holds |
|---|---|
| `src/types.ts` | every public type (`BoardDoc`, `BoardEditor`, inputs, `Changed`, `BoardSummary`, …) |
| `src/geom.ts` | points, KiCad's rotation, boxes, polygon area / containment, segment distances, arc points |
| `src/board.ts` | `Board` (parsed tree + readers + insert / upsert / save), `openBoard`, footprint and zone readers |
| `src/template.ts` | layer table, stackup (default, normalise, read), `setup`, `applyBoardHeader` |
| `src/outline.ts` | `outlineNodes`: `Edge.Cuts` items for rect / rounded rect / polygon / circle + cutouts |
| `src/footprint.ts` | library footprint → board footprint, schematic link, pad nets, move / rotate / **flip** / lock |
| `src/sync.ts` | `syncBoard` (update PCB from schematic), sheet reader, `boardNetName` (the `{slash}` rule) |
| `src/rules.ts` | `buildRuleFiles`, net-class and `extraRules` refusals (`overridingRuleProblems`), `parseCustomRules`, the rule **canary** |
| `src/netclass.ts` | net classes and assignments as the project file holds them (`loadNetClasses`) |
| `src/editor.ts` | `createBoardEditor` — the fourteen editing calls plus the batches `routeMany`, `viaMany` |
| `src/connectivity.ts` | `netConnectivity`: copper islands and airwires per net |
| `src/describe.ts` | `describeBoard` |
| `src/feedback.ts` | `drcDelta`, `withDrcFeedback` (DRC before / after an edit, with a per-board result cache; one net or several) |
| `src/render.ts` | `renderBoard`: layers + region → palette PNG with grid, pad numbers, airwires, numbered boxes |
| `src/shapes.ts` | copper and hole outlines as signed-distance shapes; `readPadGeometry` (pad shape, angle, hole, layers) |
| `src/escape.ts` | `escapeReport`: the pad escape analysis behind `pcb.escape` / `pcb_escape_check`, waivers |
| `src/checks.ts` | `pcb.outline`, `pcb.stackup`, `pcb.fab-rules`, `pcb.escape` |
| `src/tools.ts` | `createToolPackage` — 20 tools |
| `test/fixture.ts` | the demo schematic as an Eisler project (`demoProject`), with a board (`boardProject`); `escapeProject` (two QFN-48 and an XT30, the run's U3/J1 case) |
| `test/kicad-pcb.test.ts` | the acceptance list |

## Public API, one example each

```ts
import * as pcb from "@eisler/kicad-pcb";
const deps: pcb.BoardDeps = { kicad: runner, fab: () => knowledge.fabProfile() };

const board = await pcb.openBoard(project.kicadBoard);     // a snapshot; open again after any edit or KiCad run
board.layers(); board.copperLayers();                      // [{ id: 0, name: "F.Cu", type: "signal" }, …]; ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]
board.outline();                                           // { closed, bbox, loops } — loops largest first, arcs as points
board.footprints();                                        // ref, value, libId, at, rotation, side, uuid, schematicPath, pads[], courtyard, locked
board.tracks(); board.vias(); board.zones(); board.nets(); // zones() entries also carry `keepout: boolean`

const editor = pcb.createBoardEditor(project, deps);       // every call: load → edit → atomic save; returns Changed
await editor.createBoard({ copperLayers: 4, thicknessMm: 1.6, title: "USB-PD source", revision: "A" });
await editor.setOutline({ shape: { kind: "rect", x: 100, y: 100, w: 36, h: 36, cornerRadius: 4 }, cutouts: [{ kind: "circle", center: { x: 102.75, y: 102.75 }, radius: 1.6 }] });
await editor.setRules({ netClasses: [{ name: "Power", trackWidthMm: 0.5, clearanceMm: 0.2, viaDiameterMm: 0.8, viaDrillMm: 0.4 }],
  assignments: [{ pattern: "VBUS*", netClass: "Power" }], extraRules: `(rule "hv" (condition "A.NetClass == 'HV'") (constraint clearance (min 1mm)))` });
await editor.syncFromSchematic({ parkAt: { x: 100, y: 150 } });   // + { added, removed, netChanges }
await editor.place([{ ref: "J1", at: { x: 104, y: 118 }, rotation: 90, side: "front", lock: true }]);   // + { placements }
await editor.route({ net: "VBUS", layer: "F.Cu", points: ["J1.2", { x: 110, y: 118 }, "U1.5"], key: "vbus-in" });  // + { segments, uuids, lengthMm }
await editor.routeMany([{ net: "VBUS", layer: "F.Cu", points: […], key: "a" }, { net: "GND", layer: "B.Cu", points: […], key: "b" }]);
                                                           // one load + save; + { routes: RouteOutcome[] } — { ok: true, segments, uuids, lengthMm, changed, warnings } | { ok: false, error }
await editor.via({ net: "GND", at: { x: 112, y: 120 }, key: "gnd-1" });                                  // + { uuid }
await editor.viaMany([{ net: "GND", at: { x: 112, y: 120 }, key: "gnd-1" }, …]);                        // + { vias: ViaOutcome[] }
await editor.zone({ net: "GND", layers: ["In1.Cu", "B.Cu"], outline: "board", name: "gnd" });            // + { uuid }
await editor.keepout({ name: "antenna", layers: ["F.Cu"], outline: [p1, p2, p3, p4], no: ["tracks", "copperpour"] });
await editor.fillZones();                                  // KiCad fills and saves
await editor.remove({ net: "VBUS", layer: "F.Cu", within: { x1: 100, y1: 110, x2: 115, y2: 125 }, kinds: ["track"] });  // + { removed }
await editor.text({ key: "rev", text: "REV A", at: { x: 104, y: 134 }, layer: "F.SilkS" });
await editor.dimension({ key: "width", from: { x: 100, y: 100 }, to: { x: 136, y: 100 }, offsetMm: -5 });
await editor.moveRefText({ ref: "U1", at: { x: 118, y: 112 }, rotation: 0, hide: false });

await pcb.describeBoard(project, deps);                    // BoardSummary: outline, layers, stackup, footprints, nets (+airwires), unplaced
pcb.netConnectivity(boardInstance);                        // per net: pads, groups (copper islands), airwires with end points — takes the internal Board
pcb.drcDelta(before, after);                               // { added, resolved, total } between two kicad.drc results
await pcb.withDrcFeedback(project, deps, { net: "VBUS" }, () => editor.route(…));   // { result, drc: DrcFeedback }
await pcb.renderBoard(project, deps, { region: { x1: 100, y1: 100, x2: 136, y2: 136 }, padLabels: "auto" });   // { file, region, layers, mmPerPixel, widthPx, heightPx, gridMm }
await pcb.renderBoard(project, deps, { sizePx: 2400, overlayBoxes: [{ box, label: "1" }] });             // long side 2400 px, a red numbered box
await pcb.escapeReport(project, deps, { refs: ["U3"] });  // { findings: EscapeFinding[], staleWaivers, waiverError?, checkedPads, offBoard, undecided, notes, rules, durationMs }
pcb.createChecks(deps);                                    // pcb.outline, pcb.stackup, pcb.fab-rules, pcb.escape
pcb.createToolPackage(deps);                               // the tools below
```

Editor calls **throw** on refused input (the message says what to do); the tools turn that into `isError: true`.
`Changed.files` are project-relative. Every call run twice reports `changed: false` the second time, also after
KiCad has re-saved the board in between (tested).

### Tools

Write (generator only): `pcb_create_board`, `pcb_set_outline`, `pcb_set_rules`, `pcb_sync_from_schematic`,
`pcb_place { placements: [...] }`, `pcb_route`, `pcb_via`, `pcb_zone`, `pcb_keepout`, `pcb_fill_zones`,
`pcb_remove`, `pcb_text`, `pcb_dimension`, `pcb_move_ref_text`.
Read (every role): `pcb_describe { net? | region? }`, `pcb_list_pads { ref }`, `pcb_airwires { net?, limit? }`,
`pcb_measure { a, b }` (each a point, `"U3.7"` or a track / via uuid), `pcb_render { layers?, region?, around?,
marginMm?, sizePx?, grid?, airwires?, padNumbers?, out? }`, `pcb_escape_check { refs?, render? }`.

- Arguments are the editor inputs, except `pcb_place`, whose list is under `placements` (a tool's arguments must be
  an object).
- **Batches.** `pcb_route { routes: [{ net, layer, points, widthMm?, key? }, …], check?, render? }` and
  `pcb_via { vias: [{ net, at, sizeMm?, drillMm?, layers?, key? }, …] }` (at most 100 each) apply the items in
  order with one board load and one save (`routeMany` / `viaMany`). A refused item is reported (`REFUSED — <why>`)
  and the others are still applied; nothing of a refused item is written because every check runs before the board
  is touched. The result has one line per item (`2. bottom "GND" on B.Cu: 3 segment(s), 4.1 mm`, `…, already so`
  when it changed nothing), then **one** DRC delta and one `Net "X" …` line per net of the batch (`data.drc
  .unconnectedByNet`). `isError` only when every item was refused. Giving `routes` together with a single route's
  fields is refused before anything is written. Each item stays keyed and idempotent exactly as a single call; the
  same batch twice ends `the board did not change`. The single-item forms are unchanged.
- `pcb_place`, `pcb_route`, `pcb_via`, `pcb_zone`, `pcb_fill_zones`, `pcb_remove` take `check` (default **true**)
  and `render` (default false); `pcb_keepout` takes them with `check` default false.
- With `check`, the text ends with e.g.
  `DRC after this edit: 1 new violation(s), 0 resolved, 12 remaining (clearance 1, unconnected_items 11). Open
  connections on the board: 12 → 11.` then one line per new violation with its position, then
  `Net "VBUS" still has 1 open connection(s) (was 2).` `data.drc` holds `{ status, added, resolved, total,
  unconnectedBefore, unconnectedAfter, unconnected? }`.
- With `render: true` the result carries a PNG (`images`) of the changed area plus 4 mm, grid and pad numbers on.
- `pcb_render` is `effect: "read"`: it writes only an image. `out` must be a project-relative `.png` under
  `report/assets/` (then listed in `changed`) or `.eisler/renders/`; default
  `.eisler/renders/pcb_render-<hash>.png`. No read tool takes any other path, so they are safe for critics.
- **Render sizes** (`renderBoard`, every render of this package): the whole board is 1600 px on its long side
  (`BOARD_RENDER_PX`); a region (`region`, `around`, an edit's `render: true`, the escape render) is 50 px per mm,
  at least 600 and at most 1600 px — fab reference text of 0.5 mm is then 25 px high. `sizePx` (300–4000) sets the
  long side explicitly (it replaced `widthPx`). Every render is a 256-colour palette PNG (`rasterize(…, { colors:
  256 })`, no dithering): a KiCad plot has few colours, so it looks the same at a third of the bytes.
- `pcb_escape_check { refs?, render? }` (read, every role): the `pcb.escape` report as text — one numbered line per
  hemmed-in pad with its message, position and waiver key, then waived pads, stale waivers and notes; `refs` checks
  only those footprints; `render: true` adds a PNG of the area around the findings (+3 mm, at least 12 mm) with each
  pad boxed in red and numbered as in the list. `data` is the `EscapeReport`.
- Cost on the dev host: a read tool ~10–40 ms; an edit with `check` one KiCad DRC, ~1 s (the "before" run is
  reused from the previous edit's "after" while board, project and rule files are unchanged — keyed on their
  SHA-256, held in memory); a render ~1–2 s (one KiCad plot + ImageMagick); the escape analysis 0.3–0.7 s on the
  run's 154-part board (most of it reading the 1.5 MB board file).

### Checks

| Id | Fails with (issue codes) |
|---|---|
| `pcb.outline` | `outline-missing`, `outline-open`, `outline-multiple` (a closed shape outside the largest one), `kicad-no-outline` (`boardStats` has no outline / area) |
| `pcb.stackup` | `copper-layers`, `stackup-missing`, `stackup-copper-count`, `stackup-asymmetric`, `stackup-thickness-missing`, `stackup-thickness` (±10 %), `stackup-not-offered`; `fab-stackups-unknown` is an **info** while the fab profile lists no stackups |
| `pcb.fab-rules` | `project-missing` / `-unreadable`, `project-minimum-missing` / `-below-fab` (names the fab rule), `net-classes-missing`, `net-class-incomplete` (17 fields), `net-class-below-fab`, `rule-file-missing`, `rule-file-fab-block`, `rule-file-syntax`, `rule-unconditional-override`, `rule-below-fab`, `rule-severity`, `mask-expansion`, `mask-web`, `drill-aspect-ratio`, `slot-width`, `board-below-fab` (from `boardStats`, `null` = pass), `rules-not-applied` (the canary) |
| `pcb.escape` | `pad-no-escape` (error per hemmed-in pad, point anchor at the pad with its `layer` (single-layer pads) and `uuid`; `excluded` when waived), `escape-waivers-invalid` (error: the waiver file is not an array of `{ key, reason }`; nothing is waived then); also `stale-waiver` (warning), `escape-undecided` and `escape-note` (info). Raw report `.eisler/kicad/pcb.escape.json` (the `EscapeReport`). |

A missing board gives `status: "error"` (code `could-not-run`), never a pass.

### Pad escape analysis (`pcb.escape`, `pcb_escape_check`, `escapeReport`)

Example message: `U1 pad 42 (net N42): no escape on F.Cu and no via site within 1 mm; nearest obstacle J1 pad 2
(net GND), 0.458 mm. Checked with a 0.2 mm track at 0.2 mm clearance and a 0.414/0.16 mm via. Give the pad a way
out: move or turn the parts that hem it in, or take the signal to another pin. [waiver key: pad-no-escape:U1.42]`

- **Which pads**: every copper pad with a net that has another copper pad on the board or a (non-keepout) zone,
  that no track, via or zone fill of its net touches yet, on a footprint with at least one pad centre inside the
  outline (parked parts are listed in `offBoard`, an overhanging connector is checked). Single-pad nets (KiCad's
  `unconnected-(…)` no-connect nets) need no escape.
- **Track**: the net-class track width necked to the pad's narrow side, never below the board minimum
  (`min_track_width`, at least the fab's). **Clearance**: the larger class clearance of the two nets, at least the
  board minimum; hole clearance and copper-to-edge from the project rules (fab values as floor). **Via**: the
  smallest legal through via: drill = max(min through-hole, fab via drill, aspect-ratio drill), diameter = max(min
  via diameter, drill + 2 × min annular ring) — 0.4 / 0.3 mm with the JLCPCB profile (no aspect ratio); it was
  0.414 / 0.16 mm on a 1.6 mm board with the AdvancedPCB profile.
- **Obstacles** per copper layer: other nets' pad copper (rounded rectangles at their angle; circles; ovals), tracks
  (capsules; arcs as chords), via copper on every layer they span; holes of other nets on every layer (hole
  clearance) and every hole for a via (hole-to-hole); the board edge and cutouts (edge clearance); keepouts that
  forbid tracks (for tracks) or vias (for vias). A through-hole pad's copper is on every layer, so it blocks every
  layer. Zones never block, filled or not: a fill gives way to a new track when KiCad refills.
- **Search**: samples on a 0.025 mm grid. A best-first walk grows the free sample farthest from the pad first, so in
  open space it heads straight out (a few hundred samples). The pad escapes when a free sample is
  `reach = clamp(2 × the footprint's pad pitch, 1, 2) mm` from its copper and outside the net's own pads, or when
  the track would touch already routed copper of its net. Own-net pads are free space (a GND pin can leave through
  the GND exposed pad); a sample whose track disc lies inside own-net copper is free whatever is near (a pad's own
  neighbours closer than the class clearance by design do not lock it in). Samples are judged with a tolerance of
  half a grid diagonal (0.0177 mm), so a real corridor is never missed; the analysis errs towards "escapes" by at
  most 0.035 mm of corridor width, never towards a false failure.
- **Vias**: when the walk fails on every layer of the pad, each sample it reached and every grid point inside the
  pad (centre first) is a candidate through via. A candidate is accepted only where it clears everything exactly
  (it is searched on a 1/8 grid inside its cell first): via-in-pad counts. From an accepted site the same walk must
  get out on at least one other copper layer. At most 24 sites, 0.2 mm apart, are tried per pad.
- **Blocker named** in the message: of the obstacles that bounded the walk, the one nearest the pad that belongs to
  another footprint (else the nearest of its own), with the copper gap.
- **Waivers**: `pcb/escape-waivers.json` (project root), `[{ "key": "pad-no-escape:U3.22", "reason": "…" }]`.
  Keys are built from reference and pad number, not coordinates. A waived finding is `excluded` (never fails) and its
  message ends `Waived: <reason>`; a waiver that matches no finding is a `stale-waiver` warning (except for pads a
  `refs` filter left out).

## Behaviour worth knowing

- **Net names on the board are KiCad's escaped names.** A `/` inside a label is `{slash}` on the board
  (`/VPP{slash}MCLR`, `unconnected-(U4-S{slash}S-Pad4)`), while the XML netlist prints a plain `/`. `syncBoard`
  re-escapes: a name starting with `/` keeps the longest known sheet path as its prefix and everything after it is
  escaped; any other name is escaped entirely. Tools take and show the board's form (`pcb_describe` lists them).
- **`syncFromSchematic`** matches a footprint to a component by `(path …)` = `footprintPath`; failing that it
  takes over a footprint with the same reference whose own symbol is gone (a symbol deleted and redrawn keeps its
  placement). A component whose footprint id changed gets the new footprint at the old pose, with a warning.
  **A library footprint that changed under the same id is brought onto the board too** (review Major 2): every
  placed footprint is compared with a fresh instantiation of its library item at the same pose and, when they
  differ, replaced by it with a warning per reference ("replaced by the library's version … check the routing at
  its pads"). Position, rotation, side, lock, the uuids, and the reference text's position / angle / visibility
  are kept; tracks are not touched. The comparison (`comparable` in `src/sync.ts`) ignores what differs without a
  library change: fields the schematic added, item order, the half turn of keep-upright texts, numbers beyond
  0.1 µm, and `fp_rect` vs `fp_poly` (see "Facts discovered"). A placed footprint whose library file is missing
  is left alone with a warning (a *new* or *exchanged* one still fails with "run library_sync").
  Footprints with a path that no component has are removed; footprints without a path (board-only) are kept.
  It refuses, naming the references, when a symbol has no footprint or one outside the `eisler` library, and
  when a footprint is missing from `kicad/lib/eisler.pretty/` ("run library_sync"). Symbol fields are copied as
  hidden properties; `dnp` / `exclude_from_bom` are set in `(attr …)` from the netlist flags. New footprints are
  parked in rows 150 mm wide, below the outline and below everything already on the board.
- **Board uuids are deterministic**: footprint = (project slug, `footprintPath`); its children = (slug, path,
  library uuid); routes = (slug, `key`, segment index) or, without a key, (slug, net, layer, width, end points);
  vias, zones, keepouts, texts, dimensions = (slug, key / name), a via without key = (slug, net, position, layers).
  A keyed route owns up to 256 segments; routing it again removes the ones the new polyline no longer has.
- **`place`** never needs the rotation or side repeated: omitted values are kept. `rotation` is the value KiCad
  stores for the footprint on the side it ends up on. A locked footprint moves only when the call passes `lock`.
  It reports, per footprint, the courtyard box, `insideOutline`, and warns about courtyard overlaps on the same
  side — also with `check: false`.
- **`route`** refuses: a net that is not on the board, a non-copper layer, a pad of another net, a pad without
  copper on the routed layer ("change layer with a via"), a width below the fab minimum. Non-45° segments are
  drawn with a warning. A pad number shared by several pads resolves to the one nearest the neighbouring point.
- **`via`** refuses drills / diameters / annular rings below the fab values, including
  `minDrillForThickness` (0.16 mm at 1.6 mm). `layers` other than F.Cu–B.Cu writes a `blind` or `buried` via with a
  warning that the fab profile's standard service does not cover it.
- **`zone`**: `outline: "board"` is the outline's bounding box (KiCad clips the fill to the edge). Redefining a
  zone drops its fill (warning); an unchanged definition keeps it, so `zone` after `fillZones` is a no-op.
- **`setRules`** always writes a `Default` class (KiCad's values) unless the caller lists one; other classes get
  `priority: 0` so they outrank it. Nothing is written when the input is refused or the canary fails.
- **`extraRules` cannot loosen a fab minimum** (review Major 1). For a rule with one of the eight overriding
  constraints (`OVERRIDING_CONSTRAINTS`) `setRules` refuses, and `pcb.fab-rules` fails on: no condition
  (`rule-unconditional-override`); a `(min …)` below the fab value, condition or not (`rule-below-fab`, naming
  the fab rule) or one that is not a plain length with unit `mm` / `mil` / `in` / `um`; a `(severity …)` other
  than `error` (`rule-severity`). Floors: `clearance` → `minClearance`, `track_width` → `minTrackWidth`,
  `via_diameter` → `minViaDiameter`, `edge_clearance` → `copperToEdge`, `hole_clearance` → `minHoleClearance`,
  `hole_to_hole` → `minHoleToHole`, `hole_size` → the largest of `minViaDrill`, `minDrillForThickness` and
  `minThroughHole`, `annular_width` → the larger of `minAnnularRing` and `minPadAnnularRing`. The pad values
  apply to the last two because a later rule outranks the fab block's plated-pad rules; they are left out only
  when the condition contains `A.Type == 'Via'` and no `||`. A constraint without `(min …)` (only `opt` / `max`)
  is accepted: KiCad keeps the board minimum then (measured).
- **`createBoard` on an existing board** replaces only version, generator, `general.thickness`, layers and the
  managed parts of `setup` (stackup, mask values) and keeps everything else, so it can change the layer count
  (refused, with counts, while tracks, vias, zones or keepouts use a copper layer that would disappear).
- **`remove` with `layer`** matches tracks and zones on that layer and every via whose span includes it (a
  through via matches any copper layer). Clearing one layer of a net therefore takes its vias and can leave the
  other layer's track dangling; `kinds: ["track"]` keeps vias and zones. The tool description says so.
- **Default render layers** are all copper, `F.Fab`, `Edge.Cuts`, plus `B.Fab` when a footprint is on the back
  (drawn as seen from the top, so its text reads mirrored).
- **A failing DRC run after a saved edit** is not an error result: the tool reports the edit, then "DRC could not
  run after this edit (the edit itself is saved): …", and still lists the changed file.
- **DRC delta semantics** (`drcDelta`): compared one by one on (list, type, item uuids, first item's position to
  0.01 mm). Two kinds are *not* compared one by one: `unconnected_items` (a ratsnest — KiCad pairs the open ends
  differently after any edit, so they are compared by count: `unconnectedBefore/After`), and any type that hit
  KiCad's 199 cap in either run (which 199 are reported is arbitrary; the text says the type cannot be compared).
  `total` is every unexcluded violation of the "after" run.
- **Airwires** (`netConnectivity`, `pcb_airwires`, `describeBoard`) are this package's estimate: pads as boxes,
  tracks as fat segments, vias as discs, zones by KiCad's `filled_polygon`s (an unfilled zone connects nothing).
  Per net a minimum spanning tree over the copper islands that hold a pad. DRC's `unconnected_items` is the
  authority; the two agreed in the tests (a routed net, a net joined by a pour).

## Facts discovered (KiCad 10.0.5; reference boards made with `bin/kicad-python` in `.tmp/oracle/`)

- **Layer table** of a new board (`pcbnew.NewBoard` + `SaveBoard`): `F.Cu 0`, inner layers `In1.Cu 4`, `In2.Cu 6`,
  `In3.Cu 8`, `In4.Cu 10` directly after `F.Cu`, then `B.Cu 2`, then the technical layers in the demo's order plus
  `User.1 39 … User.4 45`. Both this list and the demo's (without `User.N`) survive `pcb upgrade --force`.
- **Setup tokens**: solder mask expansion is `(pad_to_mask_clearance 0.0635)`, minimum web
  `(solder_mask_min_width 0.1016)` directly after it (absent when 0). A stackup written as in the spec's sample —
  `dielectric N` with `(type "core"|"prepreg")`, mask with `(color "Green") (thickness 0.01)` — is kept verbatim
  for 2, 4 and 6 layers. pcbnew's Python API cannot build a stackup (`GetStackupDescriptor()` is an opaque
  pointer), so the form was verified by `upgrade --force` only.
- **KiCad sorts on save.** Top-level order: footprints, drawings, tracks, zones. Verified for board graphics
  (and relied on by `setOutline`): shapes on one layer sort by **position, X first, then Y**, where a line / arc /
  rectangle counts as its start point, a circle as its centre and a **polygon as (0, 0)**. Seen in the demo and
  the reference boards but not relied on: drawings group by item type (shapes, texts, dimensions) and layer before
  position; footprints and tracks come out in another order than written (tracks grouped by net and layer). This
  package writes the outline in KiCad's order (so create + outline is byte-stable under `upgrade --force`);
  everything else is appended to its section and KiCad re-sorts it on its next save. All edits find items by
  uuid, so the order never matters to them.
- **Footprint on a board vs in the library**: no `version` / `generator` tokens; `(uuid)` and `(at x y [rot])`
  after `(layer)`; `(path)`, `(sheetname)`, `(sheetfile)` after the properties; pads get `(net "N")`,
  `(pinfunction "…")`, `(pintype "…")` before `(uuid)` (before `die_length` / margins / `zone_connect` /
  `teardrops` when present). `(locked yes)` comes directly after the footprint name. A hidden text has
  `(hide yes)` after `(layer)`. A footprint synced this way is byte-identical after KiCad's save. `(units …)` is
  not written; parity does not need it.
- **Angles**: a footprint's `(at x y rot)` omits a zero angle and is normalised to (−180°, 180°] (270 is written
  `-90`); pads omit zero and use [0°, 360°); properties and `fp_text` always write the angle. Child positions are
  footprint-local and unrotated; **pad and text angles are absolute** (they include the footprint's rotation).
  Board position = `at + R(local)`, with KiCad's `RotatePoint`: `x' = x·cos + y·sin`, `y' = y·cos − x·sin`
  (counter-clockwise on screen, Y down) — checked by a render at 45° (pad numbers land on the pads) and by
  routing to the pads of a part at 90° (DRC sees the connection).
  pcbnew itself writes rounding noise into local coordinates at non-right angles (`1.910001`); we keep them exact.
- **Flip rule** (`fp.Flip(pos, FLIP_DIRECTION_LEFT_RIGHT)`, compared item by item on three footprints at 0°, 90°,
  180°): layer `F.Cu` ↔ `B.Cu` and every `F.x` ↔ `B.x` (also inside pad `(layers …)`; `*.Cu` stays);
  orientation θ → 180° − θ; **every local Y negated, X kept** (pads, texts, `start` / `end` / `mid` / `center`,
  polygon points); pad angle → 180° − angle; text angle → (180° − angle) mod 180° for ordinary (keep-upright)
  texts and −angle for `(unlocked yes)` texts; `(justify mirror)` toggled on texts of side-specific layers; an
  `fp_arc` has its start and end swapped (so the arc keeps its sense); `fp_rect` corners are not normalised. The
  model, attributes and uuids are unchanged. Top/bottom flipping differs from left/right only by a 180° turn.
  The flip is its own inverse except that an upright text angle is folded into [0°, 180°).
  pcbnew moves a footprint's `(point …)` item to an absolute, wrong position when flipping (a KiCad bug); this
  package keeps it local (mirrored like everything else).
  Not derived, therefore **refused** rather than guessed: footprints with custom-shaped (`primitives`),
  chamfered or trapezoid pads, a drill `offset`, footprint zones, `fp_curve`, `fp_text_box`, footprint dimensions.
- **Outline forms**: `(gr_line (start) (end) (stroke (width 0.1) (type default)) (layer "Edge.Cuts") (uuid))`;
  `gr_arc` with `start` / `mid` / `end` (kept as written, no swapping at board level); `gr_circle (center) (end)`,
  `gr_rect`, `gr_poly (pts …)` carry `(fill no)` after the stroke. `boardStats.areaMm2` is the outer outline's
  area — **holes are not subtracted** (36 × 36 mm with r = 4 corners and four 3.2 mm holes: 1282.25 mm²).
- **Tracks and vias**: `(segment (start) (end) (width) (layer) (net "N") (uuid))`; a net-less track is saved with
  `(net "")`. `(via (at) (size) (drill) (layers "F.Cu" "B.Cu") (net) (uuid))`; other spans are
  `(via blind …)` (one outer layer) and `(via buried …)` (two inner layers).
- **Zones**: `(zone (net "GND") (layer "F.Cu") | (layers "F.Cu" "B.Cu") (uuid) (name "…") (hatch edge 0.5)
  [(priority n)] (connect_pads [yes|no] (clearance c)) (min_thickness t) (fill [yes] (thermal_gap g)
  (thermal_bridge_width w) (island_removal_mode 0)) (polygon (pts …)) [(filled_polygon (layer) (pts …)) …])`.
  `connect_pads` without a word = thermal relief, `yes` = solid. The `yes` in `(fill yes …)` appears once the
  zone is filled. A **keepout** has no `(net)` and adds, after `min_thickness`,
  `(keepout (tracks not_allowed|allowed) (vias …) (pads …) (copperpour …) (footprints …))
  (placement (enabled no) (sheetname ""))`.
- **Fills and thermal relief**: with thermal relief a pad's centre is in a *hole* of the `filled_polygon`; only
  the spokes cross the pad's boundary. Connectivity therefore tests "centre inside the fill, or a fill edge runs
  into the pad box".
- **Dimension** (v10): `(dimension (type aligned) (layer) (uuid) (pts (xy) (xy)) (height h) (format (prefix "")
  (suffix "") (units 2) (units_format 1) (precision 2)) (style (thickness) (arrow_length 1.27)
  (text_position_mode 0) (arrow_direction outward) (extension_height 0.58642) (extension_offset) (keep_text_aligned
  yes)) (gr_text "160.00 mm" (at x y angle) (layer) (uuid <the dimension's uuid>) (effects …)))`. `units` 0 = inch,
  2 = mm. The dimension line sits at `start + n·height` with `n = (−dy, dx)/length`; the text is centred a further
  `text height + pen width` along the same direction, at the line's angle kept upright. Written this way, KiCad's
  save leaves it byte-identical (tested horizontal and vertical).
- **Texts**: `(gr_text "…" (at x y angle) (layer) (uuid) (effects (font (size h w) (thickness t)) [(justify
  mirror)]))`; back-side text carries `(justify mirror)`.
- **Title block**: `(title_block (title) (date) (rev) (company) (comment 1 "…"))`.
- **Net-class assignment**: `.kicad_pro` `net_settings.netclass_patterns: [{ "netclass": "Wide", "pattern":
  "Net-(D8-A)" }]` takes effect in DRC (a 0.5 mm class clearance was applied to the matching net). DRC words it
  `Clearance violation ( clearance 0.5000 mm; actual 0.3000 mm)` without naming the class.
- **Custom rules and the board minimums** (`.tmp/fixer/m1.mjs`; a 0.2 mm track 0.05 mm from the edge, class
  `Sig`, board minimum 0.381 mm): a rule `(condition "A.NetClass == 'Sig'") (constraint edge_clearance (min
  0.01mm))` removes the violation — a *conditional* rule replaces the board-setup minimum as well; with `(opt
  0.5mm)` and no `min` the violation stays, reported as "rule '…' clearance 0.3810 mm" (the board minimum is
  kept); with `(min 0.5mm) (severity ignore)` it disappears and with `(severity warning)` it becomes a warning.
- **pcbnew rewrites a footprint at an odd angle when it saves the board** (`pcb drc --refill-zones --save-board`;
  `pcb upgrade --force` does not): at 45° every `fp_rect` becomes an `fp_poly` with the four corners, and local
  coordinates get noise in the sixth decimal (`2.370001`, `5.079999`). At right angles the footprint is kept
  byte for byte. Any comparison of a board footprint with its library item must allow for both.
- **`lib_footprint_mismatch`** (DRC warning, one per instance) is KiCad's own board-vs-library comparison. It saw
  an enlarged pad but not a changed text size, so it is not a complete detector; after `syncFromSchematic`
  replaced the footprints it was gone.
- **Rule canary texts**: a track below `min_track_width` reports `… board setup constraints …`; a silkscreen line
  below the fab width reports `Assertion failure (rule 'fab:jlcpcb-standard:silk.min-line')`. A `.kicad_dru`
  with an unknown constraint name loads **no rule at all**, silently — the canary catches it (tested).
- **The 199 cap hits immediately with stock footprints**: their 0.12 mm silkscreen fails the fab's 0.127 mm
  assertion more than 199 times on the demo, and which 199 KiCad lists changes with item order. Hence the rule
  that a capped type is not compared in a delta. Eisler's own library (0.15 mm silk) does not trip it.
- The SVG plot without fit-to-board has `width="297.0022mm" height="210.0072mm" viewBox="0 0 297.0022 210.0072"`
  and geometry in board mm; replacing those three attributes crops it to any region, also outside the page.
  ImageMagick renders the result (with added `<path>` / `<text>` overlay) in ~0.5 s at 1400 px.
- **Render sizes, measured on a copy of the run's board** (`drone-usb-pd-source`, 36 × 44 mm, 4 layers, 154
  parts, routed; scripts in `.tmp/scripts/render-measure.mjs`):

  | Render | Before (full-colour PNG) | After (palette PNG) |
  |---|---|---|
  | whole board, default | 1401 × 1591 px, 1,030,959 B (1,374,612 B base64) | 1409 × 1601 px, 336,863 B (449,152 B base64), −67 % |
  | whole board at 2400 px, as the run's agent asked | 2399 × 2725 px, 1,735,503 B (2,314,004 B base64) | 2113 × 2400 px, 515,688 B (687,584 B base64), −70 % |
  | region around U3 (11.8 mm) | — | 600 × 600 px, 66,348 B (88,464 B base64) |

  The run's largest `pcb_render` results were 1.5–1.7 MB PNGs (2000–2400 px wide), i.e. up to 2.3 MB of base64.
  ImageMagick's own SVG renderer lands within ~0.3 % of the asked pixel size (1596 for 1600); the DPI is passed with
  two decimals.
- **Pad geometry on the board**: a pad's `(at x y a)` angle already includes the footprint's rotation; its
  `(size w h)` is unrotated; `roundrect_rratio` × the smaller side is the corner radius; a circle pad's diameter is
  `size` x; `(drill oval w h)` is a slot along the longer side, turned with the pad; a non-plated hole whose pad is no
  larger than its drill has no copper. The stock `QFN-48-1EP_7x7mm_P0.5mm` pads are 0.25 × 0.875 mm roundrects
  (rratio 0.25) at 0.5 mm pitch, rows at ±3.4375 mm; its exposed pad is `"49"`, with four unnumbered paste-only
  pads. The stock `AMASS_XT30PW-M_1x02_P2.50mm_Horizontal` has 3.5 mm pads (1 roundrect, 2 circle) 5 mm apart
  and two unnumbered 1.4 mm plated pegs without a net.
- **The run's U3 / J1 case, measured** (copies of the run's board in `.tmp/`; `.tmp/scripts/make-placement.mjs`
  builds the variants, `escape-real.mjs` runs the analysis):
  - The current board (routing in progress) has 10 pads still to be connected; the check flags one, `C42 pad 1
    (net /usb-pd-port/VB)`, hemmed in on F.Cu by an SRC track 0.225 mm away (checked at the PWR class's 1.0 mm
    necked to the pad's 0.525 mm). Nothing at U3.
  - With every track, via and fill removed (what placement handed over, after the D-0204 pin re-map): 432 pads
    checked in 0.56 s, none blocked. With D-0204 undone (BB_EN back on U3.19, BB_ALERT_N on U3.20): none blocked.
  - **Why U3 is not flagged**: J1.2 is a 2.8 mm *round* pad. Only U3.22, directly under its lowest point (0.45 mm),
    is enclosed; U3.21 and U3.23 squeeze between a neighbour pin's corner and the circle with 0.02 and 0.06 mm to
    spare on each side at the Default class (0.2 mm track, 0.1778 mm clearance); U3.19 and U3.20 have room up and
    left of J1.2, and a path
    on B.Cu between C66 and J1 still holds at a 4 mm reach. U3.21–24 were never connected and U3.22 is the only
    truly enclosed one, so the check has nothing to report; giving U3.19–24 a net each (variant `allpinsws`) makes
    it report exactly `U3 pad 22 … nearest obstacle J1 pad 2 (net GND), 0.45 mm`. At the board minimum track
    (0.1397 mm) even U3.22 gets a hairline path around the circle (0.008 mm spare) — one reason the analysis uses
    the class width.
  - So D-0204's "no trace or via can leave them on any layer" was too broad for U3.19/20, and the routing failure
    there was congestion: the U3 top row (13–20) and the parts around C65/C66 compete for the one channel left of
    J1. A per-pad check does not see channel capacity (see "Unfinished").

## Decisions and why

- **The reader is the parsed tree, not a model.** `Board` keeps the `kicad-core` tree and reads through it; edits
  replace or insert nodes and everything untouched is written back verbatim (the demo board round-trips
  byte-identical). Nothing KiCad wrote is ever dropped because this package did not know it.
- **`kicad-lib` is not imported.** A library footprint is copied node for node onto the board, so its typed model
  (`FootprintModel`) was not needed; pads and courtyards are read from the board footprint itself, which is the
  only place that has nets and the rotated / flipped state. The dependency stays declared as the spec lists it.
- **Edits throw, tools report.** Editor methods throw `Error` with an actionable message; `createToolPackage`
  wraps every tool so a refusal is `isError: true` and never a throw.
- **Feedback lives at the tool level** (`check`, `render`), as the spec says, through `withDrcFeedback` /
  `renderBoard`, which are exported for other callers. The editor itself never starts KiCad except
  `syncFromSchematic` (netlist), `setRules` (canary) and `fillZones`.
- **Render by cropping KiCad's SVG**, not PDF → raster as the spec suggested: the SVG is already in board
  coordinates, so a region is a `viewBox`, and a grid, pad numbers and airwires are a few added elements. One plot
  serves any region.
- **Canary on a synthetic probe board**, not a copy of the real board: three items (a thin track, a thin silk
  line, an outline) beside copies of the two rule files in `.eisler/pcb-rule-canary/`. It is independent of the
  design's own violations and of the 199 cap, and takes ~1 s.
- **`extraRules` is parsed** with the S-expression reader before anything is written, so an unbalanced
  parenthesis is refused with a line number; what our parser cannot know (unknown constraint names) the canary
  catches.
- **A flip of an unverified feature is refused**, not approximated (see the flip rule).
- **Locked footprints are protected**: `place` refuses to move one unless the call passes `lock`. Connectors and
  mounting holes placed first stay where they are.
- **`remove` needs a filter**; with none it refuses instead of clearing the board.
- **Escape track = net-class width necked to the pad**, not the board minimum. KiCad's class width is the width
  routing uses by default (and `pcb_route` defaults to it); a board-minimum track finds hairline paths that nobody
  would route (all of U3.19–24 escape at 0.1397 mm). Necking to the pad's narrow side keeps a normally placed QFN's
  supply pins (class SUPPLY, 0.5 mm, on 0.3 mm pads) passing — that is how such a pin is routed. Vias stay at the
  smallest legal size, as the review asked.
- **A grid walk, not a corridor raycast.** A raycast misses the dog-leg exits real pads use (up 0.25 mm, then
  sideways over the neighbours); a best-first walk on a 0.025 mm grid finds them and costs a few hundred samples per
  pad in open space. The tolerance argument (half a grid diagonal, Lipschitz distance fields) makes it complete: it
  can only err towards "escapes".
- **Vias are accepted only where they clear exactly.** Track samples carry the tolerance; a via is one point, cheap
  to refine, and the U3.22 case was "escaping" through a via 0.007 mm too close to J1.2 and the neighbour pins
  before this was added.
- **Zones never block.** A fill is recomputed around every track and via on the next refill; only keepouts block.
- **Reach = clamp(2 × pitch, 1, 2) mm.** Twice the pitch clears a fine-pitch pin field; more than 2 mm (a 5 mm
  connector would ask for 10) lets far-away parts fail a pad that has plainly escaped.
- **One finding per pad, keyed by reference and pad number**, not coordinates, so a waiver survives small moves.

## Verified

- `npx tsc -b packages/kicad-pcb` — clean. Test files type-check too (`tsc --noEmit` over `src` + `test`).
- `npx vitest run packages/kicad-pcb` — 7 passed (33 s) after the review fixes; items 3 and 7 below gained the
  cases marked "review":
  1. demo board: 63 footprints, 370 segments, 6 vias, 1 zone, closed outline with the right box; text identical
     after parse + serialize; `save()` writes nothing.
  2. `createBoard` (2 and 4 layers) + `setOutline` (36 mm square, r = 4, four 3.2 mm holes): both calls are no-ops
     when repeated; `pcb upgrade --force` changes only the `generator` line; 5 loops, closed; `boardStats`
     36 × 36 mm, 1282.25 mm².
  3. `syncFromSchematic` on the demo schematic (two sheets, 63 components, 111 nets): 63 added, DRC with parity
     reports **no** `schematic_parity` entry and no `lib_footprint_issues`; the second run changes nothing; a
     symbol deleted from the schematic removes its footprint. Review: with R9 locked on the back at 45° and the
     board re-saved by KiCad, sync changes nothing; after pad 1 of the resistor footprint is enlarged in the
     library, sync replaces all 20 instances with a warning each, R9 keeps pose / side / lock and has the new
     pad, DRC has no `lib_footprint_mismatch`, and the next sync changes nothing.
  4. route + via + route of a two-pad net: the net's unconnected count is 0, no new violation, one fewer open
     connection; repeated calls are no-ops and a keyed route is replaced, not duplicated; a track 0.1 mm beside
     it (tool call with `render: true`) returns a `clearance` violation with its position and a PNG; a pad of
     another net is refused; `pcb_list_pads`, `pcb_measure`, `pcb_describe`, `pcb_airwires`, `pcb_render` answer;
     an absolute `out` is refused.
  5. zone on `GND` + `fillZones`: `filled_polygon` in the file, no new error, fewer open connections, the two GND
     pads on the board in one island; then, **after KiCad's re-save**, zone, keepout, two texts, two dimensions,
     moved reference text, via and route all report `changed: false`; a locked footprint is not moved; `remove`.
  6. three footprints flipped by this package equal the same board flipped by `bin/kicad-python`, item for item
     (apart from the `(point)` bug above); no new DRC error; parity still clean; flipping back restores the pose.
  7. track width below the fab minimum → refused naming `trace.outer-1oz.min-width`; via drill below the aspect
     ratio → refused naming `hole.aspect-ratio`; unconditional `clearance` rule → refused; unbalanced rule text →
     refused; a rule with an unknown constraint → refused by the canary; classes have 17 fields; with a 0.5 mm
     class (assigned by pattern) a 0.3 mm gap violates; `pcb.fab-rules`, `pcb.outline`, `pcb.stackup` pass;
     `pcb.fab-rules` fails on a hand-lowered `min_clearance` (naming `trace.outer-1oz.min-space`) and on a rule
     file KiCad cannot parse (`rules-not-applied`). Review: conditional rules with `edge_clearance (min 0.01mm)`,
     `hole_size (min 0.2mm)` and `clearance (min 8mil) (severity ignore)` are refused; `pcb.fab-rules` fails with
     `rule-below-fab` when the first is appended to the rule file by hand.
- By hand after the review (scripts in `.tmp/fixer/`): 62 demo footprints placed at 0°, 90°, −90°, 180°, 45°,
  30°, 60°, 135°, front and back, some flipped there and back or turned after flipping — sync reports
  `changed: false` with no warning both before and after a KiCad save (`m2c.mjs`); a text-size-only library
  change is picked up (`m2d.mjs`); `createBoard` to 2 layers is refused while a via or zone uses `In1.Cu`;
  `pcb_remove { layer, kinds: ["track"] }` keeps the via; a simulated crash of the second DRC run returns the
  edit as saved (`m6.mjs`); a render with a back-side resistor shows its body and reference.
- By hand (scripts in `.tmp/`, not kept as tests): a 4-layer board with a route on `In1.Cu`, a blind via and a
  solid two-layer zone is byte-stable under KiCad's save; a DIP-14 at 45° renders with the pad numbers exactly on
  the pads; the tool texts were read; three renders were looked at.
- Harness v2 (2026-11-30): `npx vitest run packages/kicad-pcb` — 9 passed (42 s). The two new tests:
  8. `escapeProject` (stock QFN-48 U1 with the XT30's 3.5 mm GND pad 0.45 mm above pins 42/43, QFN-48 U2 with room,
     4 layers): KiCad DRC loads it; `escapeReport` checks 99 pads in well under 2 s and names exactly U1.42 and
     U1.43, the message `U1 pad 42 (net N42): no escape on F.Cu and no via site within 1 mm; nearest obstacle J1
     pad 2 (net GND), 0.4… mm`; `pcb.escape` fails with point anchors on F.Cu and the raw report; waiving U1.42
     plus a stale key gives 1 error / 1 excluded / 1 warning; waiving both passes; a broken waiver file gives
     `escape-waivers-invalid`; `pcb_escape_check { refs: ["U1"], render: true }` numbers the two pads and returns a
     palette PNG (looked at: both pads boxed and numbered under J1 pad 2); U2 alone reports 0.
  9. a `pcb_route { routes }` batch of three (one refused for a pad of another net) draws two, has one DRC delta,
     marks the refused one; a `pcb_via { vias }` batch completes the net (`is fully connected`); the same route batch
     again changes nothing; mixed forms are refused; `pcb_render` is ~1600 px for the whole board, 50 px/mm for a
     30 mm region, 600 px for a 5 mm one, all palette PNGs.
- By hand (harness v2): the escape analysis on copies of the run's board (see "Facts discovered", "The run's U3 /
  J1 case"); the C42 finding's render looked at; a batch with a refused layer and a too-small via read
  (`.tmp/scripts/batch-text.mjs`); render sizes measured (`render-measure.mjs`).

## Unfinished / known limits

- **Escape analysis looks at one pad at a time.** Room for one track per pad does not mean room for all of them:
  the run's real U3 problem (a row of pins sharing one channel beside J1) is congestion, which this check does not
  measure. A channel-capacity or ratsnest-density figure per region (review R4's "second, rougher signal") is not
  built.
- **Escape analysis geometry**: custom `(rule …)` clearances and `track_width` minimums in the `.kicad_dru` are not
  evaluated (class and board values only — lenient when a rule is stricter); KiCad 10 per-layer padstacks are read
  as the pad's main shape; a custom-shaped pad counts as its anchor pad only, a trapezoid or chamfered pad as its
  full rectangle; arcs are chords; copper graphics (`fp_poly` / `gr_*` on copper layers) are not obstacles; only
  through vias are tried (no blind / buried, no micro-vias); via-in-pad counts as an escape with no remark about its
  cost. A same-net zone fill is not a target (a pad already touched by it is skipped as connected).
  `(remove_unused_layers yes)` is not read: a through-hole pad blocks every layer with its full copper (Eisler's
  library writes `no`). Trapezoid / chamfered pads and through-hole rings are the only places the model is larger
  than the copper, i.e. the only way to a false failure.

- **Outline**: only top-level `Edge.Cuts` items count (`gr_line`, `gr_arc`, `gr_circle`, `gr_rect`, `gr_poly`);
  `Edge.Cuts` graphics inside footprints are ignored by `outline()` and `pcb.outline`. `setOutline` replaces every
  top-level `Edge.Cuts` shape. Cutouts are only checked against the outline's bounding box when written;
  `pcb.outline` checks them against the polygon.
- **Stackup**: one dielectric per copper gap (KiCad's sublayers are not written); the default is 0.035 mm copper,
  0.2 mm outer prepregs, FR4 4.5 / 0.02 — a placeholder until the fab's stackups are known. `pcb.stackup` cannot
  match against the fab while `fabProfile().stackups` is empty.
- **Slots**: `pcb.fab-rules` checks oval pad drills against the minimum slot width; routed slots drawn on
  `Edge.Cuts` are not measured.
- **Connectivity estimate**: pads are bounding boxes (a rounded or rotated pad reads slightly large), arcs count
  as their chord, a zone joins only what its fill touches. It is guidance; DRC decides.
- **`pcb_measure`** gap between two pads / vias is computed from their boxes and centres — exact along an axis,
  slightly pessimistic on a diagonal.
- **Track arcs** are read (as chords) but never written; there are no teardrops, length tuning or differential
  pair helpers (out of scope).
- **Save order**: items other than the outline are appended to their section; the file is in KiCad's order only
  after KiCad saved it (any `fillZones`, or the `kicad.drc` check in routing / release). Diffs between an Eisler
  write and the next KiCad save are therefore large but content-neutral.
- **Sync, library refresh**: a library change that only moves, turns or hides the *reference text* is not
  brought onto the board (those three are kept from the board on purpose). A refreshed footprint's pads may no
  longer meet its tracks; sync only warns. A refresh of a back-side part whose new library version has pads the
  flip rule does not cover stops the sync with the flip refusal.
- **`extraRules` floors** cover the eight overriding constraints only. Other constraint types with a project
  minimum (`silk_clearance`, `text_height`, `text_thickness`, `physical_clearance`, …) were not measured and are
  not compared; `overrideFloor` in `src/rules.ts` is the table to extend. Whether a rule applies to vias only is
  read from the condition text, not evaluated.
- **Sync**: `(units …)` (gate names and pins) is not written, so gate swapping in the KiCad GUI has no data.
  Hierarchical sheets used more than once were not exercised (the demo has one instance). A sheet whose *name*
  contains an escaped slash would be escaped wrongly by `boardNetName`.
- **Pad number shared by several pads**: `route` snaps to the nearest one; every pad of the number must be on the
  net (always true after a sync).
- **Blind / buried vias** are written but nothing checks the layer pairs against a fab capability.
- The DRC result cache lives in memory per process; a second process pays one extra DRC run, never a wrong one.
- Tests need the Flatpak KiCad and its stock libraries (footprints for the fixture are copied from there into the
  test project — test data only) and skip otherwise.

## Ideas, not built

- Net names and track widths as optional labels in `pcb_render`; a per-layer legend.
- `pcb_route` returning the smallest clearance to foreign copper from our own geometry even with `check: false`.
- Writing every section in KiCad's save order (the rules are recorded above) so diffs stay small.
- A `pcb.placement` check (everything inside the outline, nothing parked) built on `describeBoard().unplaced`.
- `pcb_move` for a group of footprints with their tracks.
- Mixed batches: `pcb_route { routes, vias }` in one call (a layer change is route + via + route), one DRC run.
- `pcb_escape_check { explain: "U3.19" }` returning the path the walk found (drawn on the render) — useful to see
  how narrow an escape is.
- A congestion figure next to `pcb.escape`: pins to escape vs. track channels crossing a ring around each IC.

## Issues for other owners

- **kicad-runner**: `netlist()` net names are KiCad's *unescaped* form (`/VPP/MCLR`); the board and DRC use
  `/VPP{slash}MCLR`. Anything that matches netlist nets against board nets must go through the escaping rule
  (`boardNetName` in `packages/kicad-pcb/src/sync.ts`; not exported from the package index — say if it should
  be). The netlist also has no sheet *file* per component (`Sheetfile` is in the XML); this package reads the
  `(sheet …)` items of the schematic files instead.
- **kicad-sch**: `syncFromSchematic` needs every on-board symbol to carry a `Footprint` of the form
  `eisler:<name>` and refuses otherwise, naming the references.
- **parts** (`library_sync`): the footprints must be in `kicad/lib/eisler.pretty/` and `fp-lib-table` must list
  `eisler` before `pcb_sync_from_schematic`; this package does not write the lib table.
- **knowledge / harness prompts**: the placement and routing briefs should tell the generator that (1) net names
  are the board's (`{slash}`), (2) `pcb_place` takes `{ placements: [...] }`, (3) a keyed `pcb_route` is how a
  route is redrawn, (4) `pcb_fill_zones` must run before connectivity through a pour is judged, (5) DRC deltas do
  not list unconnected items one by one — the open-connection count is the measure.
- **kicad-lib**: flipping refuses footprints with custom-shaped, chamfered or trapezoid pads and drill offsets.
  The builders produce none today; if a `custom` kind ever does, the flip rule needs a new oracle run.
- **harness / app demo (seen 2026-11-30, harness v2 in progress)**: `packages/app/test/demo.test.ts` on this tree
  loops in routing (82 iterations before it was stopped): every iteration fails `harness.review-package` with
  `reviews/routing/responses.json must be a FindingResponse[] answering the 1 blocking finding(s) of iteration N`
  after the scripted blind finding "+5V track narrower than the board plan states". `pcb.escape` (6 pads, 14 ms)
  and `kicad.silkscreen` (read from the DRC run of `kicad.drc-placement` / `kicad.drc`, 0–1 ms) pass in every
  placement and routing iteration of that run.

## For the integrator

1. Root `tsconfig.json` needs `{ "path": "packages/kicad-pcb" }` in `references`.
2. Behaviour beyond the spec, added for the review: `syncFromSchematic` replaces a placed footprint whose library
   item changed (the spec's sync list does not mention it), and `extraRules` / `pcb.fab-rules` hold conditional
   rules to the fab values and refuse a lowered severity (the spec names only the unconditional case). Both
   could be written into the spec.
   API beyond the spec (all additive): `BoardZone.keepout`, `BoardPad.uuid`, `place` returns `placements`,
   `route` returns `uuids` and `lengthMm`, `via` / `zone` / `keepout` return `uuid`; exports `netConnectivity`,
   `withDrcFeedback`, `renderBoard`, `DRC_TYPE_CAP`. `pcb_place` wraps its list in `{ placements }`.
3. `drcDelta` deliberately leaves `unconnected_items` and 199-capped types out of `added` / `resolved` (see
   "DRC delta semantics"); the spec's sentence "new and resolved violations" is otherwise as written.
4. `outline: "board"` for a zone is the bounding box of the outline, not its exact shape.
5. No contract change was needed; `docs/contract-requests/kicad-pcb.md` does not exist. No dependency was added.
6. The default stackup numbers (0.035 mm copper, 0.2 mm prepreg) are this package's choice; once the fab's
   stackups are in the profile, `createBoard` should pick from them.
7. **Harness v2 wiring** (nothing in `packages/app` was touched):
   - `pcb.escape` comes from the same `createChecks(deps)` as the other three; add its id to the **placement**
     stage's checks (it is cheap, ~0.5 s, and also meaningful during routing: pads not yet touched by copper).
   - `pcb_escape_check` comes from the same `createToolPackage(deps)`; it is `effect: "read"` with no `roles`, so
     every role gets it — the generator while placing and both critics (`first-run-process-review.md` R4's
     checklist item "no locked connector pad shadows IC pins").
   - `write_file` must be allowed to write `pcb/escape-waivers.json` (today it only allows `pcb/*.md`; the same is
     true of kicad-sch's `kicad/layout-waivers.json`).
   - `pcb_render` lost `widthPx` (now `sizePx`, the long side); nothing outside this package used it. Prompts that
     mention render sizes should say: whole board for overview, `region` / `around` for detail.
   - Prompts for placement / routing: batch planned routes and vias (`pcb_route { routes: [...] }`,
     `pcb_via { vias: [...] }`); run `pcb_escape_check` after placing each IC and before handing placement over.
