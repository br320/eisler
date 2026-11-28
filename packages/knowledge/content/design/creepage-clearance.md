# Clearance and creepage basics

Summary: electrical spacing has two parts — *clearance* (shortest distance through air) and *creepage* (shortest
distance along a surface). For low-voltage boards (all nets below 30 V) the fab's manufacturing minimum is usually
the binding limit; above that, spacing is set per net class from the working voltage and written into the design
rules. Safety-isolated designs (mains, reinforced insulation) need the product safety standard and are outside what
this note can decide.

Sources: Eisler internal practice. The table below is the IPC-2221 conductor-spacing table **as recalled from common
reproductions; IPC-2221 was not read**, so the values are planning figures to be confirmed against the standard or
a calculation before a design above 30 V relies on them.

## Rules

1. Define a net class for every voltage domain above 30 V (peak, including ringing) and give it a clearance.
2. Use the peak voltage *between the two conductors*, not to ground.
3. Solder mask is not counted as insulation for clearance unless the table column says "coated"; never for safety.
4. Add spacing around switch nodes and inductor terminals for ringing (measure or simulate the overshoot).
5. Keep high-voltage nets away from board edges, mounting holes and unplated slots by at least their clearance.
6. Connector pin pitch can force less than the table value at the pins; that is accepted at the pins (the
   connector's rating governs) and restored immediately beyond them.

## Planning figures (IPC-2221 style, mm, between conductors)

| Peak voltage | Internal layers | External, bare, to 3050 m | External, under solder mask |
|---|---|---|---|
| 0–30 V | 0.05 | 0.1 | 0.05 |
| 31–50 V | 0.1 | 0.6 | 0.13 |
| 51–100 V | 0.1 | 0.6 | 0.13 |
| 101–150 V | 0.2 | 0.6 | 0.4 |
| 151–300 V | 0.2 | 1.25 | 0.4 |
| 301–500 V | 0.25 | 2.5 | 0.8 |

Every value here is below or near the fab minimum for low voltages: the larger of this table and the fab profile
(`kb_fab_rules`) applies.

## What a reviewer checks

- The highest peak voltage on the board is stated with its source, and a net class exists for each domain > 30 V.
- Custom rules in the `.kicad_dru` carry those clearances after the fab block.
