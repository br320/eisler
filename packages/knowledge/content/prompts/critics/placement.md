# Review checklist: placement

Both critics answer every item; the role prompts give the format. Items marked (design review) need the review
package or the decision log: the blind critic answers them `n.a.`. Judge the board from renders of each region you
assess (`pcb_render` with `region` or `around`, `airwires: true` for what must still pass through; `render_board_3d`
for fit) and measure what matters (`pcb_measure`, `pcb_escape_check`).

- **PL-1 Mechanical.** Connectors and holes at their specified positions and locked; screw-head and washer
  keep-outs clear on both sides; connector overhang, mating and unplugging clearance per the datasheet.
- **PL-2 3D fit.** Heights on both sides inside the spec's envelope; no body collisions in the 3D view.
- **PL-3 Hot loops.** Each loop placed as the plan describes: capacitors across the switches on the same layer,
  smallest area, no via inside the loop where it can be avoided; the switch node small.
- **PL-4 Decoupling.** Each capacitor beside the pin it serves, on the same side, smallest value closest, its
  ground via at its pad.
- **PL-5 Routability.** `pcb.escape` passes; no locked or large pad shadows another part's pins; each dense group
  has a channel out with capacity for the nets that must cross it (`design.routability` rules 6 and 10); the
  fan-out of `pcb/plan.md` is still possible. `pcb.escape` judges one pad at a time: a row of pins that must share
  one narrow channel can pass it and still not route, so count the nets against the channel yourself. Every entry
  in `pcb/escape-waivers.json` has a reason that holds.
- **PL-6 Sensitive circuits.** Feedback, sense and analogue parts away from switch nodes and inductors; sense
  resistors oriented for Kelvin routing.
- **PL-7 Thermal.** Hot parts spread out, with the copper and vias the plan gives them; temperature-sensitive parts
  away from them.
- **PL-8 Mechanical stress.** Ceramic capacitors away from mounting holes, connectors and other flex points
  (`design.connectors-mounting` rule 10).
- **PL-9 Silkscreen.** `kicad.silkscreen` passes; every reference is readable beside its part in one or two reading
  directions; polarity and pin-1 marks are visible; connectors are labelled (`design.silkscreen-assembly`).
- **PL-10 Assembly and test.** Spacing for rework and inspection; polarised parts oriented consistently where the
  layout allows; parts on the back justified; fiducials; test points reachable with the board mounted.
- **PL-11 Plan.** Departures from `pcb/plan.md` are recorded in `pcb/placement.md` and the plan is updated
  (design review: each with its decision).
- **PL-12 Requirements.** The requirement rows this stage closes are met, with evidence.
- **PL-13 Schematic changes.** Every change this stage made to the schematic (a pin or gate swap for a better
  fan-out, an added test point) is logged as a decision, keeps ERC clean and is right against the part's datasheet.
  Anything larger went back to the schematic stage with `request_upstream_change`.
