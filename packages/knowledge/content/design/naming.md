# Naming: nets, sheets, files, library items

Summary: names are part of the design's documentation. A net name states what the net *is*, the same way everywhere;
sheet and file names are predictable from the project slug; library names follow the library naming rules
(`kb_style_rules` with kind `naming`).

Sources: Eisler internal practice (no external document read); workspace paths are defined in PLAN §4; library and
part-number naming in PLAN §5.

## Nets

1. Upper case, digits, `_`, and a leading `+` or `-` for supply rails. No spaces.
2. Supply rails by voltage: `+5V`, `+3V3`, `+12V`; rails that are not a fixed voltage by role: `VIN`, `VBUS`, `VBAT`.
   Grounds: `GND` (one ground unless the design justifies more: `AGND`, `PGND`, joined at a stated point).
3. Signals by function, bus prefix first: `I2C_SDA`, `I2C_SCL`, `USB_DP`, `USB_DN`, `CC1`, `CC2`, `SPI_MOSI`.
4. Active-low signals end in `_N` (`RESET_N`, `FAULT_N`); in a symbol's pin name the overbar form `~{RESET}` is used.
5. Differential pairs end in `_P` / `_N` (or `DP` / `DN` for USB) so KiCad pairs them.
6. Every net that carries more than 1 A, or that a rule or analysis refers to, has an explicit name (no `Net-(U3-Pad4)`).
7. Net classes are named for what they constrain: `Power_5A`, `HV_60V`, `USB_Diff90`.

## Sheets and schematic

8. Root sheet is the block diagram of the board: one hierarchical sheet per functional block (feature), named
   after the feature in lower-case words (`input-protection`, `buck-boost`, `motor-driver`).
9. Sheet files: `<slug>.kicad_sch` for the root, `<block>.kicad_sch` for each block. Title block: project, sheet
   title, revision, date.

## Files

10. KiCad project files are named after the project slug: `kicad/<slug>.kicad_pro`, `.kicad_sch`, `.kicad_pcb`,
    `.kicad_dru`. Analyses live in `analysis/<id>/` with an id that says what is calculated
    (`inductor-ripple`, `thermal-q1`).
11. Release outputs carry the slug and revision: `<slug>-<rev>.zip`.

## Library items

12. Symbols, footprints and models: see the naming rules (`name.*`). Symbol properties `IPN`, `MPN`, `Manufacturer`
    are spelled exactly so; the BOM, usage history and status report key on them.
