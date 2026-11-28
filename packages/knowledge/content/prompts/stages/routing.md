# Stage brief: routing — project `{{slug}}`

## Goal

Route the whole board to a manufacturable, reviewable state: every connection made, zones filled, DRC clean
against the fab rules, and the plan's intent for current loops, widths and return paths realised.

## Contract: what must exist

- A fully routed `kicad/{{slug}}.kicad_pcb`: zero unconnected items, zones filled, schematic parity.
- Analyses attached to this stage run against the routed board (trace current and drop, thermal estimate).

Checks that must pass: `kicad.erc`, `kicad.drc` (full, with parity, zero unconnected), `pcb.fab-rules`,
`sim.analyses`, `harness.review-package`, `harness.feedback-resolved`.

## Working order

There is no autorouter. Route net by net with segments, vias and zones, most critical first:

1. Power and ground: planes and pours, the hot loops, high-current paths at their calculated widths.
2. Sense, feedback and other nets that must avoid the switch nodes.
3. Differential and timing-critical nets.
4. Everything else.
5. Stitching and thermal vias; fill zones; silkscreen clean-up.

Net names are the board's (KiCad's escaped form: a `/` inside a name is `{slash}`); `pcb_describe` lists them.
Give every `pcb_route` a `key`: routing again with the same key redraws that route instead of adding a second one.
A pour connects nothing until `pcb_fill_zones` has run, so fill before judging connectivity through it. The DRC
feedback of an edit does not list unconnected items one by one; the open-connection count it reports is the
measure of progress.

Use the DRC and connectivity feedback each routing call returns; look at renders after each group. Moving a part to
make routing possible is allowed — keep parity and record it.

## Read first

`kb_read` → `design.pcb-workflow`, `design.current-capacity`, `design.switching-converters`,
`design.thermal-vias`, `design.creepage-clearance`, `design.silkscreen-assembly`; `kb_fab_rules`.

{{reviewPackage}}

Also list in the package: the width, layer and via count used for each power net against its calculation, and
every DRC exclusion with its decision id.
