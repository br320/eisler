# Stage brief: schematic — project `{{slug}}`

## Goal

Capture the complete circuit of the approved concept in KiCad: every component that will be on the board, fully
connected, ERC clean, matching the BOM, and drawn so an engineer can follow and check it.

## Contract: what must exist

- `kicad/{{slug}}.kicad_pro` and `kicad/{{slug}}.kicad_sch`. The root sheet is the block diagram: sheet symbols in
  flow order joined by wired sheet pins (made by hierarchical labels). One sheet per functional circuit block;
  none for a feature marked `circuit: false` in `spec/features.json` (its board items go on the sheet they belong
  with). Every sheet follows `design.schematic-layout`.
- Every component carries `IPN`, `MPN`, `Manufacturer`, `Datasheet` and its footprint, from the verified items in
  the snapshot `kicad/lib/` (in sync with the library).
- Analyses attached to this stage are run and current (for example operating point or loop stability).

Checks that must pass: `kicad.sch-loads`, `kicad.erc`, `sch.layout`, `parts.bom-match`, `parts.library-sync`,
`library.lint`, `verification.status`, `sim.analyses`, `harness.review-package`, `harness.feedback-resolved`,
`harness.progress-note`.

## Library

The library stage made and verified the items of every BOM part, the board features and the power symbols;
`kicad/lib/lock.json` lists them. Create, verify (`library_verify`) and sync an item here only for a part the BOM
lacks; another value of a passive is a new part record (`parts_create`) reusing the verified symbol and footprint.
Every `library_sync` names the snapshot's items without a part in `extraSymbols` / `extraFootprints` until they
are placed: an extra item neither named nor placed is removed. A faulty item is fixed and verified again here;
`request_upstream_change` to `library` when the library's approach is wrong across many items.

## Drawing

1. Wire the power tree first, then each block's core circuit from its datasheet application circuit, then the
   interfaces between blocks, then protection, test points and board features.
2. Before a block, look at a good reference of the same circuit (`kb_schematic_references`) and plan where its
   groups go. Draw the main IC and the power path, then each support part against its pin with `sch_add_symbol`
   `attach`, wired; labels only for distant or off-sheet nets.
3. `PWR_FLAG` (`sch_add_power` with `net: "PWR_FLAG"`) goes on ground and on every rail that no power-output pin
   drives (a rail that enters through a connector); without it ERC reports "power pin not driven". Board features
   are placed with `sch_add_symbol` using `symbol` instead of `ipn`.
4. Name every net that matters; connect or explicitly mark every pin; give every supply pin its decoupling. Run
   ERC as you go; fix causes, do not suppress.

## The visual loop (mandatory)

After each sheet: `sch_render` it and look at the render (`view_image` its PNG unless the image came back with the
call), run `sch_layout_check` with `render: true`, fix what you see and what it marks (`sch_move_field`,
`sch_move_symbol` with `dragWires`, `sch_connect`), and repeat until the sheet is clean. Before you finish, render
every sheet once more, look at each, and answer the checklist of `design.schematic-layout` (SL-1 … SL-7) for it in
the package.

## Milestones and upstream changes

- `request_review` once the circuit is complete and ERC is clean while drafting findings remain, so the circuit is
  reviewed before the drawing is polished.
- `request_upstream_change` may reopen `library`.

## Read first

`kb_read` → `review.schematic` (the checklist the critics answer), `design.schematic-layout`, `iec.conventions`,
`design.naming`, `design.decoupling`; `kb_style_rules` for `naming`.

{{reviewPackage}}

Also list in the package: every pin left unconnected on purpose and why, and every departure from a datasheet
application circuit.
