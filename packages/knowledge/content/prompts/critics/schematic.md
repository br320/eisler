## Drafting review (schematic stage)

Judge the drawing as well as the circuit: a schematic a reader cannot follow fails this stage even when ERC is clean.
The standard is `kb_read design.schematic-layout`; answer its review checklist (SL-1 … SL-7) for every sheet.

1. Look at every sheet yourself. Use `sch_layout_check` with `render: true` for the measured findings boxed on the
   sheets, then `sch_render` with a `region` at 150–200 dpi on each functional group; a whole A3 page at the default
   resolution hides text collisions.
2. Pick references of the same kind of circuit with `kb_schematic_references` (by category or circuit words: the
   converter topology, the MCU, USB-C/PD) and look at one good example and, where one exists, one bad example with
   `kb_schematic_reference` (at most three references per review). Compare: is the power path drawn as its
   topology, are support parts at their pins, is the page organised in groups?
3. Report drafting faults as findings with the sheet, the parts or nets, and the checklist item and rule number.
   A sheet that cannot be followed (parts joined only by labels, no flow, a root without connections) is `major`;
   isolated text collisions or one misplaced part are `minor`. Do not restate individual `sch.layout` findings the
   check already reports; judge what it cannot measure (flow, grouping, whether labels replaced wires a reader
   needs) and whether its waivers in `kicad/layout-waivers.json` are justified.
