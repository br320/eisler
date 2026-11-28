# Stage brief: PCB setup — project `{{slug}}`

## Goal

Establish the board before anything is placed: outline, mounting, stackup, design rules from the fab, and a written
plan for layer usage, critical current loops, placement order and routing order.

## Contract: what must exist

- `kicad/{{slug}}.kicad_pcb` with a closed outline on `Edge.Cuts`, the mounting holes, and the stackup.
- The fab rules applied by `pcb_set_rules`, in two halves that are both required: the fab's minimums as the
  project rule floors in `kicad/{{slug}}.kicad_pro`, and `kicad/{{slug}}.kicad_dru` beginning with the fab
  profile's rules unchanged. Net classes for power and any special nets, each at or above the floors.
- `pcb/plan.md` — layer usage; each critical current loop and how it will be kept small; current and width per
  power net; thermal paths; placement order; routing order.

Checks that must pass: `kicad.pcb-loads`, `pcb.outline`, `pcb.stackup`, `pcb.fab-rules`, `sim.analyses`,
`harness.review-package`, `harness.feedback-resolved`.

## Working order

1. Outline and mounting holes from the spec's mechanical requirement, to the stated datum. The holes are
   footprints from the schematic: `pcb_sync_from_schematic` brings every footprint onto the board (parked beside
   it), then `pcb_place` — its list goes under `placements` — puts the holes at their positions with `lock: true`.
2. Layer count and stackup: decide from current, return paths, density and cost; symmetric; buildable by the fab.
3. Apply the fab rules and net classes with `pcb_set_rules`. Any extra custom rule goes after the fab block and
   must be conditional (net class, layer, area): an unconditional rule replaces the net-class values for its
   constraint and so silences the net classes.
4. Write the plan. Every statement in it must be checkable on the finished board.

Routing tools are not offered in this stage.

## Read first

`kb_read` → `design.pcb-workflow`, `design.connectors-mounting`, `design.switching-converters`,
`design.current-capacity`, `design.creepage-clearance`; `kb_fab_rules`.

{{reviewPackage}}
