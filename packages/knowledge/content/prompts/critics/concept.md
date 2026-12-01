# Review checklist: concept

Both critics answer every item; the role prompts give the format. Items marked (design review) need the review
package or the decision log: the blind critic answers them `n.a.`. Re-run the analyses a conclusion rests on
(`analysis_rerun`) and open the datasheet pages it cites.

- **CO-1 Requirements met.** Each requirement row the feature carries is met at its worst-case corner (input range
  with transients, load, ambient, tolerances), with the margin shown and its source.
- **CO-2 Alternatives.** At least one real alternative is compared in numbers, and the choice follows from them.
  (design review: the decision records it.)
- **CO-3 Lifecycle.** Every part is active — not "not recommended for new designs", last-time-buy or obsolete — by
  a page fetched in this run; any exception is a logged decision with its reason.
- **CO-4 Supply.** Price and stock from stored evidence; stock covers the build; every part has its JLCPCB / LCSC
  number and class from a fetched JLCPCB part page, basic parts preferred and each extended part justified
  (`design.fab-cost` rules 1–3); single-source and long-lead parts are named as risks; a line with unknown stock
  is a gate risk item.
- **CO-5 Errata.** The errata of each IC were read (or the page showing there are none is cited), and each
  erratum that applies is handled.
- **CO-6 Ratings.** Voltage (with transients), current, power and temperature of every selected part against the
  worst case, from the datasheet page cited; every regulator input inside its operating range at every corner.
- **CO-7 Ceramic capacitors.** Capacitance at DC bias and temperature from the manufacturer's curve, voltage rating
  per `design.decoupling` rule 5.
- **CO-8 Transients and protection.** Each external input's worst transient (hot-plug ringing, cable inductance,
  reverse connection, inductive spikes, ESD) is shown by analysis or simulation, and its protection is rated for it.
- **CO-9 Analyses sound.** Inputs sourced; assertions encode the requirement; the model is valid in the regime used
  (a hand model fails this item where saturation, switching transients or loop stability decide the answer);
  re-running gives the stated result.
- **CO-10 Faults and states.** Behaviour at power-up (enable and gate pins defined), sequencing, short circuit and
  overload at every output; external power outputs current-limited.
- **CO-11 Thermal.** Every part dissipating more than about 0.25 W has an estimate with its dissipation computed;
  θJA is not carried over from the datasheet's test board uncorrected; the spec's ambient and cooling are used.
- **CO-12 Area.** The area estimate counts courtyards, the escape rings of fine-pitch parts and routing channels
  (`design.routability` rule 9), not courtyard fill alone.
- **CO-13 Interfaces.** Voltages, currents, sequencing and signals to other features are stated and match the
  block diagram.
- **CO-14 Risks.** Open points and risks are stated plainly; nothing is presented as verified that is not.
