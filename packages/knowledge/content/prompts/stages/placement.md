# Stage brief: placement — project `{{slug}}`

## Goal

Place every schematic component on the board so that the plan's current loops, thermal paths and mechanical
constraints are met and the board can be routed.

## Contract: what must exist

- Every schematic part placed inside the outline; schematic and board in parity.
- `pcb/placement.md` — what was placed where and why, group by group, and every departure from `pcb/plan.md`.
- Every footprint and 3D model used is at or above the minimum release status.

Checks that must pass: `kicad.erc`, `kicad.drc-placement` (schematic parity included, unconnected items ignored),
`pcb.fab-rules`, `verification.status` (footprints, models), `sim.analyses`, `harness.review-package`,
`harness.feedback-resolved`.

## Working order

Most critical first, least critical last:

1. Connectors and mounting hardware at their specified positions; lock them.
2. Power-stage components around their hot loops, as the plan describes.
3. Parts tied to connectors (protection, filters), then sensitive analogue parts.
4. Controllers with their decoupling capacitors at the pins.
5. Everything else; then test points and fiducials.

`pcb_place` takes `{ placements: [...] }`; rotation and side are kept when omitted, and a locked footprint moves
only when the call passes `lock`. Net names on the board are KiCad's escaped form — a `/` inside a name is written
`{slash}` — so use the names `pcb_describe` lists, not the schematic's spelling.

Look at a render after each group. Check courtyard and clearance feedback as you place. If the parts do not fit,
revisit the plan (and log the decision) rather than squeezing clearances.

## Read first

`kb_read` → `design.pcb-workflow`, `design.connectors-mounting`, `design.switching-converters`,
`design.decoupling`, `design.thermal-vias`; `kb_style_rules` for `footprint` when creating footprints.

{{reviewPackage}}
