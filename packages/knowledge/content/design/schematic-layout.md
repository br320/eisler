# Schematic layout and drafting

Summary: a schematic is a drawing for people. A reader should find the power path, follow each signal from
source to load, and see every support part at the pin it serves, without hunting through net labels. Connectivity
being correct (ERC clean) is necessary and not enough. The rules below are binding for the schematic stage; the
`sch.layout` check enforces the ones it can measure, and both critics judge the rest from rendered sheets with the
checklist at the end.

Sources: Eisler internal practice, written from established drafting practice (IEC 61082 tradition as summarised in
`iec.conventions`; widely cited guidance such as Olin Lathrop's schematic rules on electronics.stackexchange,
answer 28251) and from the reference schematics in `kb_schematic_references`, which show each rule done well and
badly. No standard was read; provenance `internal`.

## Rules

1. **One sheet per functional circuit block, and only for blocks with circuitry.** A mechanical-only feature (mounting
   holes, fiducials) goes on the sheet it belongs with, or a small "mechanical" corner of the root; it never gets an
   empty sheet. (`empty-sheet`, `sparse-sheet`)
2. **The root sheet of a hierarchical design is the block diagram.** Sheet symbols laid out in power and signal flow
   order (input left, output right), joined by wired sheet pins that carry the rails and the signals between
   blocks. A paragraph of text is not a block diagram. Signals between blocks travel on hierarchical labels, which
   make the sheet pins; global labels are for nets that truly are everywhere (a few rails, a reset). (`unconnected-blocks`,
   `sheet-pin-unwired`)
3. **Signal flow left to right, potential top to bottom.** Inputs and sources on the left, outputs and loads on the
   right; positive supplies at the top, ground at the bottom. The main power path of a converter is drawn as its
   topology: input connector and input capacitors, switches, inductor, output capacitors and output, in one line.
4. **Support parts sit at the pin they serve, wired to it.** Decoupling capacitors beside the supply pin, the
   bootstrap capacitor between BOOT and SW, the feedback divider at FB, compensation under COMP, soft-start at SS,
   gate resistors at the gate, pull-ups at the line they pull. A part joined to its IC only through local labels
   ("an island") is a fault. Use `sch_add_symbol` with `attach` to place a part against a pin. (`label-island`,
   `decoupling-far`)
5. **Wire what is near; label what is far.** Inside a block, connections are wires. Net labels connect things that
   are far apart on the sheet or on other sheets; two labels of the same local net a hand's width apart should be a
   wire. Name important nets with a label on the wire, without breaking it. (`label-shortcut`)
6. **Power symbols point the way the rail runs.** Supplies point up, ground and negative rails point down, on a
   short stub from the pin. Every ground symbol is the same ground symbol unless the grounds are separate nets.
   (`supply-not-up`, `ground-not-down`)
7. **No text over anything.** Reference, value, labels, pin names and notes never print over other text, wires,
   symbol bodies or pins. Long values are shortened (put the full description in a field, not the Value) or moved
   with `sch_move_field`; parallel capacitors in a row are spaced so their text fits. (`text-overlap`,
   `text-over-wire`, `text-over-symbol`)
8. **Wires are orthogonal and stay off parts.** Horizontal and vertical only; never across a symbol body or through
   a pin it does not connect; junctions are T's with a dot, never four-way; avoid crossings where a short re-route
   or a label reads better; no long parallel runs that hug each other. (`diagonal-wire`, `wire-over-symbol`,
   `four-way-junction`)
9. **Group and space.** Each functional group (input filter, power stage, controller with its support parts,
   sensing, interface) is a visible cluster with white space around it; groups are aligned to a common grid line
   where the flow allows. Parts sit on the 2.54 mm grid. Repeated structures (capacitor banks, channel copies) are
   drawn identically and evenly spaced.
10. **Use the page well.** The drawing fills the sheet at a readable scale: neither a small cluster in a corner of an
    A3 page nor crammed to the frame. Nothing outside the frame or over the title block. Choose A4 for a small
    block. (`sparse-sheet`, `outside-frame`, `over-title-block`)
11. **Multi-unit and large parts.** Split a large IC into functional units (power, ports, analog) and draw each where
    its circuit is; the power unit with its decoupling, each port unit beside the circuit it drives. Pins unused on
    purpose carry a no-connect marker.
12. **Notes and titles.** Each sheet's title block names its block (`title-mismatch`). A short note states what the
    sheet does and anything a reader must know (deviations from the datasheet circuit with their decision ids,
    pin straps). Notes sit in free space, not between parts.
13. **Connectors read from the outside.** Connectors sit at the sheet edge their signals enter from (inputs left,
    outputs right), with every pin wired or marked; protection parts (TVS, ESD) sit between the connector and the
    circuit they protect, in that order.

## Using the tools

- `sch_layout_check` (with `render: true`) runs the measurable rules and returns each sheet with the findings boxed
  in red and numbered. It is the `sch.layout` gate check; run it after each block, not only at the end.
- `sch_render` with a `region` at 150–200 dpi shows text and spacing; `gridMm` overlays a labelled millimetre grid
  so positions can be read off the image.
- `sch_add_symbol` with `attach` places a part against a pin and wires it; `sch_connect` routes around bodies;
  `sch_move_symbol` with `dragWires` re-routes the wires it drags; `sch_move_field` moves reference and value text.
- A finding that is right on purpose is waived in `kicad/layout-waivers.json`: `[{ "key": "<waiver key from the
  finding>", "reason": "why" }]`. Waivers are visible to the critics; use them rarely.
- `kb_schematic_references` lists real schematics, good and bad, by circuit; `kb_schematic_reference` shows one.
  Look at a good example of the same kind of circuit before laying out a block.

## Review checklist (critics answer each item per sheet, from renders)

Look at every sheet: the whole page, then regions at readable resolution (`sch_render` with `region`, or
`sch_layout_check` with `render: true`). Compare at least one sheet with a positive reference of the same kind of
circuit (`kb_schematic_references`). For each item, a failing sheet is a finding with the sheet, the parts or nets,
and the rule number. Severity: a sheet a reader cannot follow (label soup, no flow, root without connections) is
`major`; isolated text collisions or a misplaced part are `minor`.

- **SL-1 Sheet structure:** each sheet is one functional block with circuitry; the root is a connected block
  diagram in flow order (rules 1, 2).
- **SL-2 Flow:** the main path of each sheet reads left to right, supplies up, ground down (rules 3, 6, 13).
- **SL-3 Support parts at their pins:** decoupling, bootstrap, feedback, compensation, soft-start, gate and pull
  parts are drawn beside and wired to the pin they serve; no islands joined by labels (rule 4).
- **SL-4 Wires and labels:** local connections are wires, labels only for distance; no wire through parts, no
  four-way junctions, crossings rare (rules 5, 8).
- **SL-5 Text:** every reference, value, label and note is readable and clear of everything else (rule 7).
- **SL-6 Grouping and page use:** functional groups are visible clusters, repeated structures regular, the page
  filled at a readable scale, nothing over the frame or title block (rules 9, 10).
- **SL-7 Large parts and notes:** multi-unit parts split by function and placed with their circuits; sheet notes
  and title blocks say what the sheet is (rules 11, 12).
