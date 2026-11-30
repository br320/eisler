# Silkscreen, assembly and fabrication documentation conventions

Summary: silkscreen exists for the person assembling, probing and debugging the board: every reference readable,
polarity and pin 1 unmistakable, connectors labelled by function. It is made clean at placement, before tracks
surround the parts, and kept clean through routing. Fabrication and assembly drawings carry what the fab and
assembler cannot infer from the data files.

Sources: Eisler internal practice (no external document read); minimum line width and text height come from the fab
profile (`kb_fab_rules`: `silk.min-line`, `silk.min-height`, `silk.standard`).

## Silkscreen

Placement finishes with the silkscreen clean: check `kicad.silkscreen` reports no silkscreen overlapping other
silkscreen, none over copper pads and none over the board edge, and the rules below hold on renders of both sides
(`pcb_move_ref_text` moves or turns a reference). Routing keeps it that way.

1. Text: the library style's size (1.0 mm high, 0.15 mm line; `kb_style_rules` footprint) where space allows,
   reduced on a crowded board only down to the fab profile minimum, never below it. One or two reading
   directions only (from the bottom and from the right).
2. Every reference designator is on the silkscreen beside its part and not under any part. On dense boards where
   that is impossible, omit references consistently and rely on the assembly drawing — and say so in the plan.
3. Polarity and pin 1 marks remain visible with the part mounted. Diodes and LEDs show the cathode; polarised
   capacitors show `+`.
4. No silkscreen on pads, on exposed copper or over vias that are not tented.
5. Connectors: label the function and each pin or at least pin 1 and the supply pins with voltage (`VIN 8–25 V`,
   `GND`). Label test points with net names.
6. Board identification on the silkscreen or copper: project name, revision, date or commit, and space for a
   serial label where the spec asks for one.

## Assembly data

7. Position file origin is the board datum; rotations follow the footprints' zero orientation (style rule
   `fp.zero-orientation`: pad 1 left for two-terminal parts, top-left otherwise).
8. Parts not to be fitted are marked DNP in the schematic, so the BOM and position files agree.
9. The assembly drawing shows both sides with outlines from `F.Fab`/`B.Fab`, references, polarity and DNP marking.

## Fabrication drawing

10. States: outline dimensions and tolerance, board thickness, layer count and stackup, copper weights, surface
    finish, solder mask and silkscreen colours, minimum track/space and hole size used, drill table, impedance
    requirements if any, and the fab specification the board was designed to (profile id and retrieval date).

## What a reviewer checks

- At placement and after routing: `kicad.silkscreen` passes, and renders of both sides are readable, with nothing
  on pads, polarity visible and connectors labelled.
- The fabrication drawing's numbers match the board file and the fab profile.
