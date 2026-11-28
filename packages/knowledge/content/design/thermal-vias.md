# Thermal vias and copper heat spreading

Summary: an exposed pad cools through vias into a plane only if the vias are many, close to the heat, and land on
continuous copper. Estimate the junction temperature with a lumped model before layout and again with the real
copper areas after; the datasheet's θJA applies only to its stated test board.

Sources: Eisler internal practice; copper conductivity is a handbook value. Package thermal data come from the
part's datasheet and must be cited by page.

## Rules

1. Under an exposed pad use a grid of vias: 0.3 mm drill at 1.0–1.2 mm pitch is a good default; follow the
   datasheet's pattern when it gives one. Do not go below the fab profile's via drill and annular ring.
2. Vias in a solder pad wick solder. Either keep them small (≤ 0.3 mm) and tented on the far side, or place them in
   mask-defined gaps between paste windows. Filled-and-capped vias are a fab upcharge: log the decision.
3. Connect thermal vias with solid connection (no thermal relief) to every plane of that net.
4. The plane the vias reach must be continuous for at least the package size in every direction; a plane cut by
   routing next to the pad does little.
5. Heat spreads in copper only a short distance: beyond roughly 15–20 mm from the source, extra 1 oz copper adds
   little. Prefer more layers of copper under the part to a wider pour far away.
6. Keep temperature-sensitive parts (electrolytics, references, crystals) off the hot plane region.

## Estimating

```
One via, conduction along the barrel:   R_th = L / (k · A)
  k(Cu) ≈ 390 W/(m·K);  A = π · (d + t) · t   (t = plating, assume 20 µm)
  0.3 mm drill, 1.6 mm long, 20 µm plating  →  about 200 K/W per via; nine in parallel ≈ 22 K/W
Junction temperature:   T_j = T_ambient + P · (θ_JC + θ_board + θ_board→ambient)
```

The lumped estimate (`builtin-thermal` analysis) uses per-part dissipation × θ from the datasheet with a correction
for the copper area actually provided. State its limits in the analysis: it is an estimate, not a field solution.
Require margin: estimated T_j at maximum ambient at least 20 °C below the rated maximum, or record why less is
acceptable.

## What a reviewer checks

- Each part dissipating more than about 0.25 W has an estimate with its dissipation derived from a calculation.
- Via count, drill and connection style under exposed pads; continuity of the plane they reach.
