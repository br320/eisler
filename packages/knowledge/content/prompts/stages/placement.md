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

## Library items that cannot reach the minimum by verifying again

- An item a part uses is verified against that part's datasheet. A **board feature** (mounting hole, test pad,
  fiducial, tooling hole: no part record, no manufacturer datasheet) is verified against the knowledge-base rule
  it was built from instead: name the rule in the item's description (for example "`design.connectors-mounting`
  rule 2"); the verifier cites it by section and rule, plus any stored fastener drawing. Pin-1 marking, pad
  numbering and thermal pad do not apply to it.
- When a verification fails because the **datasheet cannot settle a checklist item** (it assigns no pin 1 or
  polarity, it gives no land pattern), verifying again will not change the result. Fix every real error the
  verifier found, then stop calling `library_verify` for that item and write in the review package what the owner
  must decide and why. Only the owner can accept the item for this design (web UI, Checks page); an `exclusion`
  you log does not. `verification.status` then reports it as a warning. The acceptance binds to the item's content:
  editing the item afterwards undoes it.

## Read first

`kb_read` → `design.pcb-workflow`, `design.connectors-mounting`, `design.switching-converters`,
`design.decoupling`, `design.thermal-vias`; `kb_style_rules` for `footprint` when creating footprints.

{{reviewPackage}}
