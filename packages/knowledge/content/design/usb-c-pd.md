# USB Type-C and USB Power Delivery specifics

Summary: a Type-C port is defined by its CC pins. A source advertises current with pull-ups (Rp) and must keep VBUS
off until it detects a sink's pull-down (Rd); higher voltages are negotiated by Power Delivery messages on CC.
Above 3 A the source must first confirm an electronically marked 5 A cable. Everything on the connector must
survive a short to a 20 V VBUS.

Sources: Eisler internal practice, written from general engineering knowledge of the USB Type-C and USB PD
specifications. **The USB-IF documents were not opened by the builder**; every number below must be confirmed
against the specification revision the design targets and against the PD controller's datasheet, which is the
authority for a specific design. Cite the datasheet page in the decision log.

## Connector and CC

1. Receptacle pinout: four VBUS and four GND pins; CC1 and CC2 are separate nets (never tie them together); for a
   USB 2.0-only port both D+ pins are joined and both D− pins are joined at the receptacle.
2. A sink presents Rd = 5.1 kΩ from each CC pin to ground. A source presents Rp on each CC pin to advertise
   default / 1.5 A / 3.0 A (commonly 56 kΩ / 22 kΩ / 10 kΩ to 5 V, or the equivalent current sources). A PD
   controller normally provides these internally.
3. A source keeps VBUS at 0 V until it detects Rd on one CC pin, and removes VBUS when the sink detaches. VBUS must
   be actively discharged on detach and on a voltage step down.
4. The unused CC pin becomes VCONN (supply for the cable's e-marker). A source that offers more than 3 A must
   supply VCONN and read the cable marker first.

## Power Delivery

5. Fixed supply voltages are 5, 9, 15 and 20 V. Up to 3 A needs no special cable; 5 A (100 W at 20 V) requires an
   e-marked 5 A cable, checked by the source before it advertises more than 3 A.
6. A source's advertised capabilities must be ones it can deliver from its real input: when the input cannot
   support a voltage or power level, the capability list changes (the controller's configuration, not the layout).
7. Voltage transitions have slew and settling limits; the converter's output capacitance and the controller's
   ramp setting must meet them. Verify with a simulation or the controller's design tool.
8. Capacitance directly on VBUS at the connector is limited while detached (the bulk capacitance sits behind the
   VBUS switch); confirm the limits for source and sink in the specification.

## Protection and layout

9. CC, SBU and D± pins sit next to VBUS pins: use a controller or protection device rated for a short to 20 V
   VBUS (more for extended-range designs), and ESD protection placed at the connector.
10. VBUS path: connector → VBUS switch (back-to-back FETs or a load switch that blocks reverse current) → converter
    output. Size traces and vias for 5 A where 5 A is offered (`design.current-capacity`), including the ground
    return pins.
11. Route CC as ordinary low-speed signals away from the switch node; D+/D− as a 90 Ω differential pair, short,
    with no stubs beyond the receptacle's pin join.
12. Connect the receptacle shell as the connector's datasheet recommends (commonly to ground directly, or through
    a parallel R-C); mounting legs are mechanical — give them the fab's component-hole annular ring.

## What a reviewer checks

- VBUS is switched, discharged and reverse-blocked; CC protection rating; e-marker/VCONN path when > 3 A is offered.
- The capability list matches what the converter and the input can actually deliver, with the calculation.
