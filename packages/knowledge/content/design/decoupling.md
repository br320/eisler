# Decoupling and bulk capacitance

Summary: every supply pin gets a local ceramic capacitor whose current loop (pin → capacitor → ground return) is as
small as the footprint allows; bulk capacitance is sized from the load step and the converter's response, and every
capacitor value is taken at its DC bias and temperature, not at its nominal value. The datasheet's recommendation
for a specific IC always wins over the defaults here.

Sources: Eisler internal practice (general engineering knowledge; no external document read). Component datasheets
are the authority for any specific part and must be cited by page in the decision log.

## Rules

1. One 100 nF X7R (or the datasheet's value) per supply pin, placed on the same side as the IC, closest to the pin
   pair it serves. Pins that share a pad group may share a capacitor only if the datasheet shows it.
2. Order from the pin outward: smallest capacitor closest. The capacitor's ground via sits at the capacitor's
   ground pad, not at the end of a trace.
3. The supply reaches the pin *through* the capacitor's pad where the layout allows (source → capacitor → pin).
4. Derate ceramics: use the manufacturer's DC-bias curve. As a planning figure when no curve is at hand, assume a
   class-2 (X5R/X7R) part keeps about half its nominal capacitance at half its rated voltage in small cases
   (0402/0603), and record that it is an assumption to be replaced by the curve.
5. Voltage rating: at least 1.5 × the highest steady voltage on the net for ceramics, 2 × for nets that see
   hot-plug or inductive transients; aluminium and polymer parts per their datasheet ripple-current rating.
6. Bulk capacitance: size from the load step, `C ≥ ΔI · t_response / ΔV_allowed`, and from ripple current; write the
   calculation as an analysis script so the review can re-run it.
7. Analogue references and PLL supplies get the filter the datasheet shows (often a ferrite or resistor plus
   capacitor); do not share that filtered node with digital pins.
8. Hot-plugged inputs with long cables and low-ESR ceramics ring to nearly twice the input voltage. Add damping (an
   electrolytic or a series R-C sized near `R ≈ sqrt(L_cable / C_in)`) or a TVS, and show the worst-case peak.

## What a reviewer checks

- Every supply pin in the schematic has a capacitor on its own net segment; values are effective values.
- On the board: distance from each capacitor to its pin, the via positions, and that the loop does not cross a
  plane split.
