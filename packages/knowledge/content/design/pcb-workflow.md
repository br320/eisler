# PCB working order and the layout plan

Summary: a board is built in a fixed order of decisions — outline and stackup, then fixed mechanical parts, then
placement from most to least critical, then routing from the most critical nets (power) down — and the reasoning
is recorded in `pcb/plan.md` before the work it governs. Critics review the board against that plan. There is no
autorouter: routing is done net by net with segment, via and zone tools, checking DRC feedback as you go.

Sources: REQUIREMENTS §2 (the owner's design flow) and PLAN §3.2; the rest is Eisler internal practice.

## Order

1. **Outline and stackup first.** Board shape and mounting from the spec; layer count from routing density, current
   and return-path needs; a symmetric stackup the fab can build (`kb_fab_rules`); design rules from the fab profile.
2. **Fixed parts.** Mounting holes and connectors at their specified positions, locked (`design.connectors-mounting`).
3. **The plan.** Write `pcb/plan.md`: layer usage (which layer is ground reference, where power is distributed),
   each critical current loop and how it will be kept small (`design.switching-converters`), power-net currents and
   widths (`design.current-capacity`), thermal paths (`design.thermal-vias`), placement order and routing order.
4. **Placement, most critical first.** Power-stage loops, then parts tied to connectors, then sensitive analogue,
   then controllers with their decoupling (`design.decoupling`), then the rest. Record the result and any departure
   from the plan in `pcb/placement.md`.
5. **Routing, most critical first.** Power and ground (pours and planes, hot loops), then switch-node-adjacent and
   sense/feedback nets, then differential and timing-critical nets, then everything else. Fill zones and re-check
   after each group.
6. **Clean up.** Zero unconnected items, DRC clean against the fab rules, schematic parity, silkscreen
   (`design.silkscreen-assembly`).

## Rules for the plan

- Every statement in the plan is checkable on the board ("C12 and C13 within 2 mm of U3 pins 4–5, same layer").
- A departure from the plan is allowed and logged as a decision with its reason; the plan is then updated.
- If the board cannot be made to fit, say so early: change the layer count or the placement, or escalate with the
  evidence — do not shrink clearances below the fab profile.
