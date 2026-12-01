# Review checklist: PCB setup

Both critics answer every item; the role prompts give the format. Items marked (design review) need the review
package or the decision log: the blind critic answers them `n.a.`. Read `pcb/plan.md` against the board
(`pcb_describe`, `pcb_render`), the net classes and `kicad/<slug>.kicad_dru`.

- **PS-1 Outline and mounting.** Outline, datum, hole positions and sizes match the spec's mechanical rows, with the
  numbers shown; hole keep-outs per `design.connectors-mounting` rules 2–3.
- **PS-2 Stackup.** Layer count justified by current, return paths, the escape needs of the densest part and cost;
  symmetric; buildable by the fab; copper weight compatible with the finest pitch.
- **PS-3 Fab rules.** Applied in both halves; every extra custom rule is conditional.
- **PS-4 Net classes.** Every power net is in a class whose width is its calculated width, enforced by a
  conditional minimum-width rule outside courtyards; clearance per voltage domain (`design.creepage-clearance`);
  via size and count per current (`design.current-capacity`).
- **PS-5 Loops and returns.** The plan names each hot loop by reference designators with its target geometry
  (layer, side, order of parts), the return plane under it and what is kept out of that plane, the switch-node
  extent, and the feedback and sense routes (`design.switching-converters`).
- **PS-6 Fan-out and escape.** Every IC has a fan-out entry — escape direction and layer per pin row, via type,
  size and sites, the channels it needs — consistent with its pad pitch and the fab minimums
  (`design.routability` rules 1–5).
- **PS-7 Via strategy.** Sizes, via-in-pad or beside the pad, tented or filled, each with the fab rule that allows
  it and its price (`via.small-drill-surcharge`, `via.fill-price`); via drills meet the aspect ratio where the
  profile states one.
- **PS-8 Thermal paths.** Copper and vias for each hot part, with the analysis behind them.
- **PS-9 Checkable plan.** Every statement in `pcb/plan.md` can be checked on the finished board; the placement and
  routing order are given.
- **PS-10 Requirements.** The requirement rows this stage closes are met, with evidence.
