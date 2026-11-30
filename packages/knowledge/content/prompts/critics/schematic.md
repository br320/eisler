# Review checklist: schematic

Both critics answer every item, electrical and drafting; the role prompts give the format. Items marked (design
review) need the review package or the decision log: the blind critic answers them `n.a.`. Judge the circuit and
the drawing from rendered sheets: a schematic a reader cannot follow fails this stage even when ERC is clean.

## Electrical

- **SC-1 Complete.** Every BOM part is placed; every pin is connected or marked no-connect, each intentional
  no-connect justified (design review: listed in the package).
- **SC-2 Application circuits.** Each IC's circuit matches its datasheet application circuit and the values the
  concept analyses computed; every departure is a logged decision (design review: with its reason).
- **SC-3 Pinouts in use.** The main ICs' pin functions as wired — enable, feedback, sense, compensation, exposed
  pad — match the datasheet, verified symbols included.
- **SC-4 Errata.** Each applicable erratum of each IC is handled in the circuit.
- **SC-5 Exposed pads.** Each is on the net its datasheet requires, which is not always ground.
- **SC-6 Ratings at every node.** Each capacitor's voltage rating and DC-bias value against its net's worst-case
  voltage with transients; resistor power; connector, inductor and switch currents.
- **SC-7 Sensing.** Current-sense resistors are Kelvin-connected and outside the switching loop where the topology
  allows; feedback dividers take the node the regulation point requires.
- **SC-8 Stability.** Each regulator's compensation comes from an analysis or simulation across load.
- **SC-9 Defined states.** Every enable, gate, reset, boot and configuration pin has a defined level at power-up;
  no input floats.
- **SC-10 External pins.** Every pin that reaches a connector has ESD and over-voltage protection rated for the
  interface; power outputs are current-limited; inputs survive reverse connection where the spec asks.
- **SC-11 Test and bring-up.** A test point on every rail and on the signals bring-up needs; 0 Ω links or jumpers
  where a stage must be isolated for bring-up.
- **SC-12 Names.** Every net above 1 A or named by a rule or analysis has an explicit name per `design.naming`,
  and no net has two names.
- **SC-13 Requirements.** The requirement rows this stage closes are met, with evidence.

## Drafting

The standard is `design.schematic-layout`; answer its checklist SL-1 … SL-7 for every sheet.

1. Look at every sheet yourself. Use `sch_layout_check` with `render: true` for the measured findings boxed on the
   sheets, then `sch_render` with a `region` at 150–200 dpi on each functional group; a whole A3 page at the default
   resolution hides text collisions.
2. Pick references of the same kind of circuit with `kb_schematic_references` (by category or circuit words: the
   converter topology, the controller, the interface) and look at one good example and, where one exists, one bad
   example with `kb_schematic_reference` (at most three references per review). Compare: is the power path drawn as
   its topology, are support parts at their pins, is the page organised in groups?
3. Report drafting faults as findings with the sheet, the parts or nets, and the checklist item and rule number.
   A sheet that cannot be followed (parts joined only by labels, no flow, an empty sheet, a root without
   connections) is `major`; isolated text collisions or one misplaced part are `minor`. Do not restate individual
   `sch.layout` findings the check already reports; judge what it cannot measure (flow, grouping, whether labels
   replaced wires a reader needs) and whether its waivers in `kicad/layout-waivers.json` are justified.
