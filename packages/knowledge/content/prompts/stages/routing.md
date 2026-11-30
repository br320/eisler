# Stage brief: routing — project `{{slug}}`

## Goal

Route the whole board to a manufacturable, reviewable state: every connection made, zones filled, DRC clean
against the fab rules, and the plan's intent for current loops, widths, vias and return paths realised.

## Contract: what must exist

- A fully routed `kicad/{{slug}}.kicad_pcb`: zero unconnected items, zones filled, schematic parity.
- Every power net at the width, layer and via count of its calculation (its net class rule enforces the width);
  the plan's hot loops, return planes, Kelvin sense pairs and fan-out realised; stitching vias along the pours and
  thermal vias where `design.thermal-vias` asks for them; the silkscreen still clean.
- Analyses attached to this stage run against the routed board (trace current and drop, thermal estimate).

Checks that must pass: `kicad.erc`, `kicad.drc` (full, with parity, zero unconnected), `pcb.fab-rules`,
`kicad.silkscreen`, `sim.analyses`, `harness.review-package`, `harness.feedback-resolved`, `harness.progress-note`.

## Working order

There is no autorouter. Route net by net with segments, vias and zones, most critical first:

1. Power and ground: planes and pours, the hot loops, high-current paths at their calculated widths and via counts.
2. Sense, feedback and other nets that must avoid the switch nodes.
3. Differential and timing-critical nets.
4. Everything else.
5. Stitching and thermal vias; fill zones; check the silkscreen once more.

Draw a group of routes in one call: `pcb_route` takes `routes: [...]`, and the DRC feedback of the call covers the
group. Give every route a `key`: routing again with the same key redraws that route instead of adding a second
one. Net names are the board's (KiCad's escaped form: a `/` inside a name is `{slash}`); `pcb_describe` lists
them. A pour connects nothing until `pcb_fill_zones` has run, so fill before judging connectivity through it. The
open-connection count the feedback reports is the measure of progress; `pcb_airwires` lists what is left. Look at a
render after each group.

Moving a part slightly to make a route possible is allowed: keep parity and record it in `pcb/placement.md`.

## Milestones and upstream changes

- `request_review` once power and the critical nets are routed: the copper that matters most is reviewed while
  the rest is still open.
- `request_upstream_change` may reopen `placement` — when pads cannot escape or a channel cannot hold its nets
  (evidence: `pcb_escape_check`, airwires, renders) — or `schematic`, for a pin or gate swap. Never re-map pins in
  this stage.

## Read first

`kb_read` → `review.routing` (the checklist the critics answer), `design.pcb-workflow`, `design.routability`,
`design.current-capacity`, `design.switching-converters`, `design.thermal-vias`, `design.creepage-clearance`,
`design.silkscreen-assembly`; `kb_fab_rules`.

{{reviewPackage}}

Also list in the package: the width, layer and via count used for each power net against its calculation, and
every DRC exclusion with its decision id.
