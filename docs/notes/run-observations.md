# Observations from the first real run (USB-PD source)

Things the owner noticed while watching, to evaluate once the run is complete. Workflow changes wait until then.

## Schematic: one sheet per concept feature (2026-11-28)

The schematic has a sheet for every concept feature, including `board-mechanics`, which holds no circuit and does
not need a sheet.

- **Pushed by the harness, not chosen by the model.** The schematic brief says so in two places
  (`packages/knowledge/content/prompts/stages/schematic.md`): step 1, "One sheet per feature; the root sheet is the
  board's block diagram", and the required artifacts, "one sheet per functional block". Features come from intake
  (`spec/features.json`) and are concept units, not necessarily circuit blocks.
- **To check after the run:** did either critic flag the empty or mechanical sheet? If not, the critics' checklists
  may be anchored on the same brief.
- **Possible change:** let the brief say "one sheet per functional circuit block; mechanical-only features get no
  sheet", or let intake mark which features carry circuitry.
