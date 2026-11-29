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

## Revision-round limits should be configurable per stage (2026-11-28)

The owner wants to keep a limit on review rounds, but make it customisable per stage, since some stages need more
rounds than others.

- **Today:** each stage's limit is hard-coded as `maxIterations` in `DEFAULT_STAGES`
  (`packages/harness/src/stages.ts`): intake, concept, concept integration, pcb-setup, release and report 3;
  schematic and placement 4; routing 6. Nothing in `eisler.config.json` or the UI can change it.
- **In this run:** `concept:usb-pd-port` hit its limit and escalated to the owner, then passed at iteration 5 after a
  retry (iteration numbers carry on across retries).
- **Possible change:** per-stage limits in `eisler.config.json` (with the current values as defaults), editable in
  the UI, applied to stages that have not started yet. Look at each stage's iteration counts from this run
  (`metrics/stages.jsonl`) before choosing new defaults.
