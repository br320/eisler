# Connectors, mounting holes and mechanical placement

Summary: the mechanical parts fix the board: outline, mounting holes and connectors are placed first, to
dimensions taken from the mechanical requirement, and locked. Everything else is placed around them in order of
electrical criticality.

Sources: Eisler internal practice (no external document read); hole and edge minimums come from the fab profile
(`kb_fab_rules`); connector keep-outs come from each connector's datasheet.

## Rules

1. Outline: a single closed shape on `Edge.Cuts`, dimensions from the spec, origin at a stated datum (a mounting
   hole centre or the lower-left corner). Inside corners get a radius the router can cut (≥ 1 mm unless the fab
   states less).
2. Mounting holes: non-plated unless grounding through the screw is intended (then plated with a pad and stated in
   the plan). Clearance hole sizes for a normal fit: M2 2.2 mm, M2.5 2.7 mm, M3 3.2 mm, M4 4.3 mm.
3. Keep-out around each mounting hole for the screw head or standoff: at least the head diameter plus 0.5 mm
   (M3 pan head ≈ 6 mm → 6.5 mm keep-out circle) on both sides, free of parts, tracks on outer layers and vias.
4. Connectors: position from the mechanical requirement; mating face flush with or overhanging the board edge as
   the datasheet shows; observe the mating-cable keep-out and unplug clearance; orient so pin 1 and the keying are
   documented on the silkscreen.
5. Through-hole and mechanically loaded connectors need retention (through-hole legs or pegs); do not rely on
   surface-mount signal pads alone to take insertion force.
6. Copper, including planes, stays back from the board edge by the fab profile's copper-to-edge distance; parts
   stay 1 mm from the edge unless they are edge connectors (panel tabs and handling).
7. Tall parts: check height against the enclosure or stack envelope stated in the spec, both sides.
8. Fiducials: three on each assembled side for machine assembly when the board has fine-pitch parts and space
   allows (1 mm copper dot, 2 mm mask opening); if omitted on a small board, say so in the plan.
9. Test points for every power rail and for programming/debug signals, reachable with the board mounted. A test
   point is a bare round copper pad at least 1.0 mm across (a spring-probe target), solder mask open, no paste,
   one pad numbered 1, no part placed on it.
10. Ceramic capacitors crack when the board flexes: keep them at least 3 mm from mounting holes, from connectors
    that are plugged by hand and from panel break-off edges (more for 1206 and larger), and where one must sit near
    such a point, orient its long axis parallel to the bend line (the nearest edge). The 3 mm is an Eisler planning
    figure.

## Placement order (PCB stages)

Outline and stackup → mounting holes and connectors (locked) → power stage hot loops → remaining power components
→ high-speed / sensitive analogue → controllers and their decoupling → everything else → test points, fiducials,
silkscreen.

## What a reviewer checks

- Hole positions and outline against the spec's mechanical requirement, with the numbers shown.
- Keep-outs respected; connector orientation and overhang; nothing fixed was moved to ease routing.
- Ceramic capacitors clear of the flex points (rule 10).
