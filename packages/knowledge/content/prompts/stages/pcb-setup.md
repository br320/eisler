# Stage brief: PCB setup — project `{{slug}}`

## Goal

Establish the board before anything is placed: outline, mounting, stackup, the fab's rules, net classes that carry
the current calculations as design rules, and a written plan for layers, critical loops, fan-out and routing that
the finished board will be checked against.

## Contract: what must exist

- `kicad/{{slug}}.kicad_pcb` with a closed outline on `Edge.Cuts`, the mounting holes at their positions, and the
  stackup.
- The fab rules applied by `pcb_set_rules`, in two halves that are both required: the fab's minimums as the
  project rule floors in `kicad/{{slug}}.kicad_pro`, and `kicad/{{slug}}.kicad_dru` beginning with the fab
  profile's rules unchanged.
- Net classes, each at or above the floors: a class per current class with its calculated track width and via
  size, and a clearance per voltage domain (`design.creepage-clearance`). A class's track width is only the default
  for new tracks — DRC does not enforce it — so each power class also gets a conditional minimum in `extraRules`:
  `(rule "<class> min width" (condition "A.NetClass == '<class>' && !A.intersectsCourtyard('*')")
  (constraint track_width (min <calculated width>mm)))`. The courtyard term exempts the neck-down into a pad; a
  segment that touches a courtyard is exempt over its whole length, so end the wide track at the courtyard edge.
- `pcb/plan.md` — layer usage; each critical current loop and how it will be kept small; current, width and via
  count per power net with the analysis that sets them; thermal paths; for each IC its fan-out and escape (escape
  direction and layer per pin row, via type and sites, the channels it needs); the via strategy (sizes, via-in-pad
  or beside the pad, tented or filled, with the fab rules that allow it); placement order; routing order.

Checks that must pass: `kicad.pcb-loads`, `pcb.outline`, `pcb.stackup`, `pcb.fab-rules`, `sim.analyses`,
`harness.review-package`, `harness.feedback-resolved`, `harness.progress-note`.

## Working order

1. Outline and mounting holes from the spec's mechanical requirements, to the stated datum. The holes are
   footprints from the schematic: `pcb_sync_from_schematic` brings every footprint onto the board (parked beside
   it), then `pcb_place` — its list goes under `placements` — puts the holes at their positions with `lock: true`.
2. Layer count and stackup from current, return paths, the escape needs of the densest part, and cost; symmetric;
   buildable by the fab (`kb_fab_rules`).
3. Rules and net classes with `pcb_set_rules`. Any extra custom rule goes after the fab block and must be
   conditional (net class, layer, area): an unconditional rule replaces the net-class values for its constraint
   and so silences the net classes.
4. Write the plan; check each fan-out against the footprints' pitch and the fab's track, space and via minimums
   (`design.routability` rules 1–5). Every statement in the plan must be checkable on the finished board.

Routing tools are not offered in this stage.

## Upstream changes

`request_upstream_change` may reopen `schematic`: for example a pin swap that frees an escape, or a part whose
package cannot be escaped on any stackup the budget allows.

## Read first

`kb_read` → `review.pcb-setup` (the checklist the critics answer), `design.pcb-workflow`, `design.routability`,
`design.connectors-mounting`, `design.switching-converters`, `design.current-capacity`,
`design.creepage-clearance`; `kb_fab_rules`.

{{reviewPackage}}
