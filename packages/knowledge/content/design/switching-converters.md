# Switching converter layout: the power loops

Summary: a switching converter's layout is decided by its *hot loop* — the path carrying discontinuous current,
whose area sets the switching-edge ringing and radiated noise. Identify the hot loop for the topology, make it the
smallest structure on the board, keep the switch node small, and keep the feedback path away from both. The plan
for these loops is written in `pcb/plan.md` before placement and is what critics review the board against.

Sources: Eisler internal practice (general power-electronics knowledge; no external document read). The
controller's datasheet layout section and its evaluation-board layout are the authority for a specific part and
must be cited by page.

## Where the hot loop is

| Topology | Hot loop (discontinuous current) | Continuous-current side |
|---|---|---|
| Buck | input capacitor → high-side switch → low-side switch/diode → back to the input capacitor | inductor → output capacitor |
| Boost | output capacitor → rectifier (or high-side switch) → low-side switch → back to the output capacitor | input capacitor → inductor |
| Four-switch buck-boost | **both**: the input-side loop (as a buck) and the output-side loop (as a boost) | the inductor between the two switch nodes |
| Flyback / inverting | primary: input capacitor → winding → switch; secondary: winding → rectifier → output capacitor | — |

## Rules

1. Place the hot-loop capacitor(s) first, directly across the switches' power pins, on the same layer as the
   switches, with no vias inside the loop where it can be avoided. Add a small (0402/0603, 100 nF class) ceramic
   closest to the pins in parallel with the bulk ceramics.
2. Return path: an unbroken ground plane on the adjacent layer under the whole power stage. No splits or routed
   traces under the hot loop or the inductor's switch-node side.
3. Switch node: as small as carries the current and the heat — it is the noise source. No copper pour extension
   "for cooling" on the switch node; cool through the ground and input/output nodes instead.
4. Bootstrap capacitor and gate-drive traces: short and next to the IC; gate loops (driver → gate → source return)
   are small and routed as pairs for external FETs.
5. Feedback: sense at the output capacitor (or the load for remote sense), route the divider's tap away from the
   switch node and inductor, and place the divider next to the controller's FB pin so the high-impedance node is
   short. Compensation parts sit at the IC with their ground on the quiet (analogue) ground pin.
6. Current sense: Kelvin-route sense resistors as a tightly coupled pair from inside the pads; filter at the IC.
7. Grounding: one ground plane. Connect analogue ground to power ground where the datasheet says (usually at the
   exposed pad). Do not create slots.
8. Thermal: the datasheet's θ assumes its copper area; state the copper area you provide and estimate temperature
   rise with an analysis (see `design.thermal-vias`). Inductor and FETs do not sit next to electrolytic capacitors.
9. Input and output connectors' currents flow *past* their capacitors: source → capacitor pads → load.

## What `pcb/plan.md` must record for each converter

- The topology, its hot loop(s) by reference designator, and the target loop geometry (layer, side, order of parts).
- Which layer is the return plane under the stage, and what is kept out from under it.
- The switch-node extent, the feedback route and the sense points.
- Current per power net and the trace/pour width chosen for it, with the calculation (`design.current-capacity`).
