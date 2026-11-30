# Observations from the first real run (USB-PD source)

Things the owner noticed while watching, to evaluate once the run is complete. Workflow changes wait until then.

The run's data (cost, context size, cache misses, critic findings, escalations) is analysed against these notes, and
against current agent and electronics-design practice, in `docs/reviews/first-run-process-review.md` (2026-11-29).
That review ranks recommendations and marks which are safe during the freeze.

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
  schematic and placement 4; routing 6, raised to 15 on 2026-11-29 at the owner's request. Nothing in `eisler.config.json`
  or the UI can change it.
- **In this run:** `concept:usb-pd-port` hit its limit and escalated to the owner, then passed at iteration 5 after a
  retry (iteration numbers carry on across retries).
- **Possible change:** per-stage limits in `eisler.config.json` (with the current values as defaults), editable in
  the UI, applied to stages that have not started yet. Look at each stage's iteration counts from this run
  (`metrics/stages.jsonl`) before choosing new defaults.

## Schematic layout needs real design standards, checked visually by critics (2026-11-28)

The owner wants proper standards for schematic layout: good visual layout and flow, verified by the critics.

- **Today:**
  - The only layout guidance is a few lines in `packages/knowledge/content/iec/conventions.md`: signal flow left to
    right, supplies up and ground down, one function per sheet region, text not overlapping graphics or wires.
  - The schematic brief adds "Draw in signal-flow order".
  - There is no schematic layout checklist: `packages/knowledge/content/checklists/` covers library symbols,
    footprints and 3D models only.
  - The blind critic's role prompt tells it to look at renders, but nothing defines what a good sheet looks like, so
    a critic has nothing to judge layout against.
  - Tool limits that affect layout (`docs/notes/kicad-sch.md`): reference and value text positions are computed and
    cannot be moved by the agent, overlap warnings are estimates, and moving a symbol drags wire ends without
    re-routing.
- **Possible change:**
  - A written schematic layout standard in the knowledge base, covering:
    - sheet structure and what goes on the root sheet;
    - signal and power flow direction;
    - grouping of a functional block with its support parts (decoupling beside its pin, feedback network beside its
      IC);
    - spacing and alignment to grid;
    - wire routing (no crossings where a label reads better, no wires through symbols);
    - label and net-name placement;
    - text that never overlaps;
    - sheet size and fill;
    - title block.
  - A schematic layout checklist that both critics must answer item by item, from rendered images of every sheet.
  - Tooling the agent needs to meet it: movable reference/value text, real overlap detection from the rendered sheet,
    wire re-routing on move.
- **After the run:** look at the finished sheets and the critics' reviews of the schematic stage to see what they
  caught and what they let through.
