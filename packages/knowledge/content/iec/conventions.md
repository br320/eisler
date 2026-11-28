# IEC conventions Eisler applies

Summary: Eisler draws symbols and schematics in the IEC tradition — rectangular resistors, plain-rectangle ICs,
signal flow left to right, supplies up and ground down — and writes generic part values with the IEC 60062 RKM code.
The IEC standards are sold, not published, and **were not read**; everything here is written from established
engineering practice and is `internal` provenance. No clause of any standard is cited. The machine-readable form of
these rules is `iec/rules.json` (ids `iec.*`).

Sources: IEC 60617, IEC 60062, IEC 61082 by tradition only (see `sources/SOURCES.md`, status `not-read`); PLAN §5.2
for the part-number codes.

## Graphical symbols (IEC 60617 tradition)

| Device | Draw it as |
|---|---|
| Resistor | rectangle 2.54 mm × 5.08 mm (2:1), corners on the 1.27 mm grid; variable: add a diagonal arrow; thermistor: a diagonal line with a flat end and the letter θ |
| Capacitor | two straight parallel plates; polarised: `+` beside the positive plate |
| Inductor | four half-circles in a row; core: one or two lines alongside |
| Ferrite bead | inductor graphic or rectangle, reference prefix `FB` |
| Diode | triangle against a bar; Zener: bent bar ends; Schottky: S-shaped bar; TVS: two opposed Zeners or one with a bidirectional bar; LED: two arrows leaving |
| BJT, MOSFET | standard three-terminal graphics; draw the body diode on power MOSFETs |
| Integrated circuit | plain rectangle, pins named from the datasheet; no distinctive-shape logic gates |
| Fuse | rectangle with a line through its length |
| Crystal | a rectangle between two plates |
| Connector | one rectangle with numbered pins, or one pin graphic per contact; shield pins named `SHIELD` |
| Ground / supply | horizontal-bar ground pointing down; supply bar or arrow pointing up, labelled with the net name |

## Schematic documents (IEC 61082 tradition)

- Signal flow left to right: inputs and sources on the left, outputs and loads on the right.
- Potential top to bottom: positive supplies toward the top, ground toward the bottom.
- One function per sheet region or sheet; the power tree reads left to right from the input connector.
- Lines horizontal or vertical; junctions are explicit dots; four-way junctions are avoided (offset one branch).
- Every net that leaves a sheet has a named label; power nets use power symbols, not wires across the sheet.
- Text reads from the bottom or from the right; values and references do not overlap graphics or wires.

## Values and tolerances (IEC 60062 codes, as fixed in PLAN §5.2)

The multiplier letter stands where the decimal point would be; three significant digits in part numbers.

| Quantity | Letters | Examples |
|---|---|---|
| Resistance | `R` (×1), `K` (×10³), `M` (×10⁶), `G` (×10⁹) | `10R0` = 10 Ω, `4K70` = 4.7 kΩ, `1M00` = 1 MΩ |
| Capacitance | `P` (pF), `N` (nF), `U` (µF) | `100N` = 100 nF, `4U70` = 4.7 µF, `22P0` = 22 pF |

Tolerance letters: `B` ±0.1 %, `D` ±0.5 %, `F` ±1 %, `G` ±2 %, `J` ±5 %, `K` ±10 %, `M` ±20 %.

On the schematic, the `Value` field shows the human form (`4.7k`, `100n`); the RKM form lives in the `IPN`.

## Reference designators

Eisler uses the letter prefixes common in industry and in KiCad: `R` resistor, `C` capacitor, `L` inductor, `FB`
ferrite bead, `D` diode/LED/TVS, `Q` transistor, `U` integrated circuit, `J` connector, `K` relay, `F` fuse, `SW`
switch, `T` transformer, `Y` crystal or oscillator, `TP` test point, `H` mounting hole, `FID` fiducial, `BT`
battery, `RV` variable resistor, `RN` resistor network, `JP` jumper.

**These are not the IEC 81346 letter codes** (which would give, for example, `V` for semiconductors and `X` for
connectors). The owner asked for "normal IEC conventions"; the common prefixes were chosen because every
datasheet, assembly house and KiCad library uses them. This choice is listed in the notes for the owner to confirm.
Designators are numbered per sheet block in reading order and are never reused within a project.
