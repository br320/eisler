# Review checklist: routing

Both critics answer every item; the role prompts give the format. Items marked (design review) need the review
package or the decision log: the blind critic answers them `n.a.`. Judge the copper from renders of each region
with the layers that matter (`pcb_render` with `region` and `layers`) and measure widths and gaps (`pcb_measure`,
`pcb_describe` with `net`). In a milestone review, judge what is routed and say what is still open.

- **RT-1 Power paths.** Width, layer and via count of each power net against its calculation and its net-class
  rule; neck-downs short and only at pads; vias in parallel across the current path, not in series along it.
- **RT-2 Returns.** An unbroken return plane under every hot loop and every fast signal; no slot cut by rows of
  via antipads; no signal crosses a plane split.
- **RT-3 Loops.** Each hot loop as small as its placement allows; the switch-node copper no larger than needed.
- **RT-4 Sense and feedback.** Kelvin sense lines run as a coupled pair from inside the pads; feedback is routed
  away from the switch node and the inductor; filters sit at the IC.
- **RT-5 Grounds.** Separate grounds are joined at the one point the plan names (a net tie or the pad the datasheet
  names).
- **RT-6 Controlled nets.** Differential pairs at their impedance over a continuous reference, matched, without
  stubs.
- **RT-7 Pours and vias.** Zones filled; no isolated copper islands; stitching vias along outer-layer pours;
  thermal vias under exposed pads per `design.thermal-vias`; thermal relief or solid connection chosen per current.
- **RT-8 Spacing.** High-voltage nets at their class clearance; copper back from the board edge.
- **RT-9 Silkscreen.** Still clean after routing; nothing printed over exposed copper.
- **RT-10 Analyses.** Drop and temperature analyses re-run on the routed board, with results inside the
  requirements.
- **RT-11 Exclusions.** Every DRC exclusion is justified by a logged decision. (design review)
- **RT-12 Requirements.** The requirement rows this stage closes are met, with evidence.
- **RT-13 Schematic changes.** Every change this stage made to the schematic (a pin or gate swap, an added test
  point, a DNP part) is logged as a decision, keeps ERC clean and is right against the part's datasheet (an MCU pin
  moved to a pin that can do the same function; a firmware pin map noted). Anything larger went back to the
  schematic stage with `request_upstream_change`.
