# Review: kicad-pcb (wave 3) — independent critic

Verdict: **pass with fixes**. The package builds, its seven acceptance tests pass, and the working path
(create → outline → rules → sync → place → route/via → zone → fill → describe/render) behaved correctly on the
KiCad 10 demo design in my own runs. Nothing blocks dependants. Two findings are major; the rest are minor.

## What I ran

- `npx tsc -b packages/kicad-pcb` — clean. `npx vitest run packages/kicad-pcb` — 7 passed (28 s).
- Own scripts against the built `dist/`, on copies of the test fixture (demo schematic, 63 footprints, fab rules),
  in `packages/kicad-pcb/.tmp/critic/` (`a.mjs`, `a2.mjs`, `b.mjs`, `c.mjs`, `c2.mjs`, `d.mjs`, `e.mjs`), with
  `bin/kicad-cli` (DRC, upgrade) and `bin/kicad-python` (pcbnew) as oracles.

## Findings

### Major 1 — a conditional `extraRules` rule can loosen a fab minimum; `setRules` accepts it and `pcb.fab-rules` passes

`extraRuleProblems` (`src/rules.ts:46-65`) and `checkRuleFile` (`src/checks.ts:157-175`) only refuse overriding
constraints that have **no** condition. A conditional rule whose value is below the fab floor is written, replaces
the board-setup minimum for the nets it matches, and nothing notices.

Observed (`a2.mjs`): class `Sig` assigned to `Net-(D8-A)`, a 0.2 mm track 0.05 mm from the board edge.
- Without extra rules: DRC reports `copper_edge_clearance` ("board setup constraints edge clearance 0.3810 mm;
  actual 0.0500 mm").
- After `setRules({ …, extraRules: '(rule "loose-edge" (condition "A.NetClass == \'Sig\'") (constraint
  edge_clearance (min 0.01mm)))' })`: accepted (`changed: true`), the violation is gone from DRC, and
  `pcb.fab-rules` returns `pass` with no errors.

For `clearance` / `track_width` the `boardStats` comparison in `checkFabRules` happens to catch the result
(`a.mjs`: "smallest track clearance on the board is 0.05 mm"), but `edge_clearance`, `hole_clearance`,
`hole_to_hole`, `annular_width`, `via_diameter` and `hole_size` have no such backstop. The canary does not help:
its probe track is in the Default class. This lets the generator silence a deterministic fab check, which is what
the two-halves design was meant to prevent. The spec only asked for the unconditional case, so this is partly a
spec gap; the fix is to compare the `(min …)` of every overriding constraint in `extraRules` (and in the check)
against the corresponding fab floor regardless of condition.

Related, minor: with the same kind of rule conditional on `'Default'` and `track_width (min 0.01mm)`, `setRules`
does refuse, but only by accident (the canary track is in Default) and with a wrong diagnosis: "KiCad did not
apply project minimum min_track_width … so the .kicad_pro file was ignored" (`a.mjs`).

### Major 2 — a library footprint that changes after sync is never brought onto the board

`syncBoard` re-instantiates a footprint only when its library id changed (`src/sync.ts:174`). When the content of
`kicad/lib/eisler.pretty/<name>.kicad_mod` changes (a land-pattern fix after library verification, then
`library_sync`), `syncFromSchematic` reports `changed: false` with no warning, and no other tool in the package
updates a placed footprint.

Observed (`c2.mjs`): pad 1 of the resistor footprint enlarged in the project library → `syncFromSchematic`:
`changed false, warnings []`; `kicad.drc` then reports 21 × `lib_footprint_mismatch` (warning: "Footprint … does
not match copy in library 'eisler'"), one per placed instance, permanently. The board is fabricated with the old
pads and the only signal is a DRC warning that no tool can resolve. Not in the spec's sync list, but the library
workflow in REQUIREMENTS §3 (checked, status-tracked footprints) makes this path likely in use. Suggested: in
sync, compare the placed footprint with a fresh instantiation (same pose) and replace it with a warning, or at
least warn.

Note that a change limited to a text size in the library footprint produced no `lib_footprint_mismatch` at all
(`c.mjs`), so DRC is not a complete detector either.

### Minor 3 — `createBoard` to fewer layers leaves zones and vias on layers that no longer exist

Only tracks are checked (`src/editor.ts:138-142`). Observed (`d.mjs`): 4-layer board with a zone on `In1.Cu` and a
blind via `F.Cu–In1.Cu`; `createBoard({ copperLayers: 2 })` succeeds with no warning. The board then has
`copperLayers() = [F.Cu, B.Cu]`, a zone on `In1.Cu` and a via to `In1.Cu`; DRC reports one
`item_on_disabled_layer`; `fillZones` afterwards reports that zone as filled. Refuse (or warn) for zones and vias
as it does for tracks.

### Minor 4 — `pcb_remove { net, layer }` also removes through vias, and zones by default

`remove` matches a via when `layer` is one of its two end layers (`src/editor.ts:377-378`) and `kinds` defaults to
all three. Observed (`e.mjs`): `pcb_remove { net: "Net-(D8-A)", layer: "B.Cu" }` removed the three B.Cu segments
**and** the F.Cu–B.Cu via, leaving the F.Cu track dangling. Conversely a through via on a 4-layer board is not
matched by `layer: "In1.Cu"`. The tool description does not say either. Document it or restrict the `layer`
filter to tracks and zones.

### Minor 5 — default render omits back-side fab graphics

`defaultRenderLayers` is all copper + `F.Fab` + `Edge.Cuts` (`src/render.ts:39-41`). A footprint placed on the
back shows only its pads (seen in `e.mjs` render: C1 on the back has no body outline or reference). Adding
`B.Fab` when any footprint is on the back would keep the picture usable for two-sided placement.

### Minor 6 — an edit that is saved can be reported as an error when the "after" DRC fails

`feedbackEdit` runs the edit inside `withDrcFeedback` (`src/tools.ts:68-75`, `src/feedback.ts:151-156`); if the
second `kicad.drc` call throws, `guarded` returns `isError: true` with only the KiCad message although the board
was already written. Not reproduced (read from the code); harmless on retry because edits are idempotent, but the
text should say the edit is saved, as the render-failure path already does (`tools.ts:86`).

## Checked and found sound

- **Rotation and flip vs pcbnew** (`b.mjs`): five footprints, back and front, at 45°, 90°, −90°, 270°, compared
  item by item with a board flipped/rotated by `bin/kicad-python`. Identical except that pcbnew rewrites `fp_rect`
  as `fp_poly` at 45° (same geometry; KiCad loads ours, DRC raises no library mismatch, and `place` stays
  `changed: false` after `pcb upgrade --force`).
- **Idempotency**: `place`, `syncFromSchematic`, keyed `route` / `via` report `changed: false` on repeat, also
  after a KiCad re-save. Sync after place/flip changes nothing; a value edit in the schematic updates the value
  and keeps pose and side (`c.mjs`).
- **Parity**: no `schematic_parity` entries after sync, placement, flipping (`b.mjs`, tests).
- **Feedback** (`e.mjs`): DRC deltas name new violations with positions, per-net open-connection counts move as
  expected (125 → 124 after the routed net; 124 → 122 after the pour), capped types are reported as "199+" and
  excluded from the delta. Region and whole-board PNGs are legible: grid labels in board mm, pad numbers on pads,
  layers distinguishable by colour.
- **Refusals** are actionable: unknown net, pad of another net, sub-fab track/via/drill, unconditional overriding
  rule, unbalanced rule text, unknown constraint (canary), absolute `out` path.
- **Round trip**: the demo board parses and serialises byte-identical; a created board + outline changes only its
  `generator` line under `pcb upgrade --force` (tests).
- **Notes** (`docs/notes/kicad-pcb.md`) are sufficient for the next builder: API with examples, discovered format
  facts, the flip rule, delta semantics, limits, and requests to other owners. They should gain the two major
  items above under "known limits" until fixed.

## For the integrator

- Decide whether Major 1 is fixed here (compare conditional rule values with the fab floors) or the spec is
  amended; as built, `pcb.fab-rules` cannot be relied on to prove the fab minimums are in force once `extraRules`
  is used.
- Decide who owns "update footprint from library" (Major 2): sync in this package is the natural place.
- The test fixture uses stock footprints whose 0.12 mm silk trips the fab assertion 199+ times, so every DRC in
  the tests runs with one capped type; that is disclosed in the notes and did not hide anything I looked for.

## Resolution

By the kicad-pcb fixer. `npx tsc -b packages/kicad-pcb` clean; `npx vitest run packages/kicad-pcb` 7 passed
(33 s). Scripts for the reproductions and re-runs are in `packages/kicad-pcb/.tmp/fixer/`.

- **Major 1 — fixed.** Reproduced (`m1.mjs`: the conditional `edge_clearance (min 0.01mm)` rule was accepted, the
  violation vanished, `pcb.fab-rules` passed). `overridingRuleProblems` (`src/rules.ts`) now compares the
  `(min …)` of every overriding constraint with the fab value whether or not the rule has a condition, and is
  used by both `setRules` and `pcb.fab-rules` (new issue codes `rule-below-fab`, `rule-severity`). `hole_size`
  and `annular_width` are held to the plated-pad values unless the condition is visibly via-only, because a later
  rule outranks the fab block's pad rules. Two things found while reproducing and closed the same way: a rule
  with `(severity ignore)` or `(severity warning)` hides or downgrades the violations of what it matches (now
  refused on overriding constraints), and a rule without `(min …)` keeps the board minimum (accepted). The
  related minor is fixed with it: the `'Default'` / `track_width (min 0.01mm)` rule is refused naming
  `trace.outer-1oz.min-width` instead of blaming the `.kicad_pro`. After the fix: loose, ignore, warning and
  Default-track rules refused; a tighter rule (`min 1mm`) still accepted and applied. Not covered: constraint
  types outside the eight overriding ones (noted under known limits).
- **Major 2 — fixed.** Reproduced (`m2.mjs`: sync `changed: false`, 21 `lib_footprint_mismatch`). `syncBoard`
  now compares every placed footprint with a fresh instantiation at the same pose and replaces it with a
  warning; pose, side, lock, uuids and the reference text placement are kept. The comparison had to be tolerant:
  KiCad's board save rewrites footprints at odd angles (`fp_rect` → `fp_poly`, sixth-decimal noise) and the
  stored angle of an upright text depends on the turn / flip order. Verified: no false replacement on 62
  footprints in mixed poses before and after a KiCad save; pad change and text-size-only change both picked up;
  DRC mismatch warnings gone; second sync is a no-op. Limit: a library change to the reference text's position
  alone is not applied.
- **Minor 3 — fixed.** `createBoard` refuses, with counts, while tracks, vias, zones or keepouts use a copper
  layer that would disappear.
- **Minor 4 — fixed.** The `pcb_remove` description states what `layer` matches and how to keep vias and zones
  (`kinds: ["track"]`); the inconsistency is removed by matching a via on every layer of its span, so a through
  via is matched by `In1.Cu` as well.
- **Minor 5 — fixed.** `B.Fab` is in the default render layers when a footprint is on the back.
- **Minor 6 — fixed.** A throw from the DRC run after a saved edit yields a normal result with "DRC could not run
  after this edit (the edit itself is saved): …" and the changed file; checked with a simulated failure.

Rebutted: none. Still open: none of the findings; the two limits above are in the notes.
