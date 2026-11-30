# Stage brief: placement — project `{{slug}}`

## Goal

Place every schematic component on the board so that the plan's current loops, thermal paths and mechanical
constraints are met, every pad can escape, and the silkscreen is clean: a board that can be routed without moving
parts again.

## Contract: what must exist

- Every schematic part placed inside the outline; schematic and board in parity.
- Every pad can escape by a track or a via (`pcb.escape`), and every dense group has a channel out for the nets
  that must leave it (`design.routability` rule 6).
- A clean, readable silkscreen (`kicad.silkscreen`; `design.silkscreen-assembly`): each reference beside its part
  in one or two reading directions, polarity and pin-1 marks visible, nothing on pads or over the board edge.
- `pcb/placement.md` — what was placed where and why, group by group; the escape result of each dense group; every
  departure from `pcb/plan.md`, with the plan updated to match.

Checks that must pass: `kicad.erc`, `kicad.drc-placement` (schematic parity included, unconnected items ignored),
`pcb.fab-rules`, `pcb.escape`, `kicad.silkscreen`, `verification.status` (footprints, models), `sim.analyses`,
`harness.review-package`, `harness.feedback-resolved`, `harness.progress-note`.

## Working order

Most critical first, least critical last:

1. Connectors and mounting hardware at their specified positions; lock them.
2. Power-stage components around their hot loops, as the plan describes.
3. Parts tied to connectors (protection, filters), then sensitive analogue parts.
4. Controllers with their decoupling capacitors at the pins.
5. Everything else; then test points and fiducials.

After each group: render it and look at it, then run `pcb_escape_check` on its parts (with a render to see blocked
pads) and clear every blocked pad before the next group (`design.routability` rule 10). If the parts do not fit or
cannot escape, revisit the plan and log the decision rather than squeezing clearances. Finish with the silkscreen
(`pcb_move_ref_text`) and a 3D view (`render_board_3d`) checked against the height envelope of both sides.

`pcb_place` takes `{ placements: [...] }`: place a whole group in one call. Rotation and side are kept when
omitted, and a locked footprint moves only when the call passes `lock`. Net names on the board are KiCad's escaped
form — a `/` inside a name is written `{slash}` — so use the names `pcb_describe` lists, not the schematic's
spelling. A footprint or model fault found here is fixed, verified again (`library_verify`) and synced
(`library_sync`) here.

## Milestones and upstream changes

- `request_review` once the power stage is placed, if you want its hot loops judged before the rest is placed
  around them.
- `request_upstream_change` may reopen `schematic` (a pin or gate swap that frees an escape, a test point, a part
  change) or `pcb-setup` (outline, layer count, stackup, net classes, the plan).

## Read first

`kb_read` → `review.placement` (the checklist the critics answer), `design.pcb-workflow`, `design.routability`,
`design.connectors-mounting`, `design.switching-converters`, `design.decoupling`, `design.thermal-vias`,
`design.silkscreen-assembly`.

{{reviewPackage}}
