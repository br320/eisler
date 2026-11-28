# Current capacity of traces and vias

Summary: size power traces, pours and vias for temperature rise *and* voltage drop, with a script that states its
formula. Eisler's default estimate is the IPC-2221 curve fit, which is conservative for outer layers with planes
nearby; a result within 20 % of a limit is treated as a risk and reviewed.

Sources: the IPC-2221 trace-current curve fit, quoted here in the form in which it is universally reproduced
(calculators, textbooks). **IPC-2221 itself was not read**, so no clause or figure number is cited; IPC-2152 is the
newer, test-based reference and should be used when a copy is available. Copper properties are handbook values.

## Trace temperature rise (IPC-2221 curve fit)

```
I = k · ΔT^0.44 · A^0.725        A = cross-section in mil²   I in A   ΔT in °C
k = 0.048 external layers,  0.024 internal layers
A[mil²] = width[mil] · thickness[mil];   1 oz/ft² copper ≈ 1.37 mil ≈ 35 µm (the fab's stackup page uses 0.00135" for 1 oz foil)
```

Solved for width: `w[mil] = (I / (k · ΔT^0.44))^(1/0.725) / t[mil]`.

Defaults: ΔT = 10 °C for general routing, 20 °C where space is tight and the part temperatures have margin. The fit
comes from old measurements without planes; boards with a solid plane under the trace run cooler. Do not
extrapolate beyond about 35 A, 100 °C rise or 400 mil width.

## Voltage drop

```
R = ρ · L / (w · t)      ρ(Cu, 20 °C) = 1.72e-8 Ω·m,  temperature coefficient +0.39 %/°C
1 oz copper sheet resistance ≈ 0.5 mΩ per square at 20 °C (≈ 0.6 mΩ/sq at 70 °C)
```

Count squares along the current path (length / width). Budget the drop per power net in the concept stage and check
it again after routing.

## Vias

- Treat the barrel as a trace of width `π · (d_drill + t_plating)` and thickness `t_plating`. Assume 20 µm (0.8 mil)
  plating unless the fab confirms more; apply the internal-layer `k` to be conservative.
- Planning figure: a 0.3 mm via with 20 µm plating carries roughly 0.8 A for a 10 °C rise by the formula above (internal-layer `k`); use
  the script, not the figure, in a design.
- Use several vias in parallel for any current above 1 A and place them so current shares evenly (in line across
  the current path, not in series along it). Resistance of one 0.3 mm × 1.6 mm via ≈ 1.4 mΩ.
- Thermal relief spokes carry the pad's full current: for high-current through-hole pads use solid connection or
  check the spoke cross-section.

## Fusing is not the limit

The limits above are temperature-rise limits. Short-circuit survival (fuse or controller current limit versus trace
I²t) is a separate check for nets fed directly from a battery or connector.

## What a reviewer checks

- An analysis exists for each power net: current, width, copper weight, layer, ΔT, drop — with the formula named.
- Neck-downs at pads and vias are included, not just the nominal width.
