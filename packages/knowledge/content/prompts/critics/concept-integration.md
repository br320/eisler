# Review checklist: concept integration

Both critics answer every item; the role prompts give the format. Items marked (design review) need the review
package or the decision log: the blind critic answers them `n.a.`. This package is what the owner approves at the
gate, the last time a person sees the design before release: judge it as that.

- **CI-1 Interfaces.** Every interface between features matches on both sides: voltage, current, sequencing, logic
  levels; shared parts consistent.
- **CI-2 Power tree.** Total load, efficiency chain and worst-case input current are analysed across features;
  every converter's input is inside its range at every corner.
- **CI-3 BOM.** Consolidated, one part number per function where possible; every line evidence-backed and active;
  every package the circuits need is present, so the library stage can build its footprint.
- **CI-4 Cost.** Unit cost at the build quantity against the target: BOM total plus boards and assembly at JLCPCB,
  broken down in `budgets.json` notes with the `cost.*` rule or evidence behind each amount, floors and allowances
  named and made gate items (`design.fab-cost` rules 4–7); the assembly service fits the board (rule 5).
- **CI-5 Area.** Required area (courtyards, escape rings, routing channels; `design.routability` rule 9) against
  the usable area (outline minus edge clearance and the keep-outs of holes and connectors).
- **CI-6 Thermal.** Total dissipation against what the board can shed at maximum ambient with the spec's cooling;
  each hot part has its estimate.
- **CI-7 Mechanical.** Outline, mounting, connector positions and the height envelope are consistent with the spec
  and the area budget.
- **CI-8 Requirements coverage.** Every requirement row is carried by a feature and has a closing stage; the rows a
  concept stage closes are closed with evidence.
- **CI-9 Gate package.** Every decision and assumption the owner should confirm is an item; each item can be
  approved or changed on its own, with its consequence; no open-ended questions; open intake questions carry their
  defaults; unknown-stock lines are risk items.
- **CI-10 Block diagram.** Matches the features, the power tree and the BOM.
