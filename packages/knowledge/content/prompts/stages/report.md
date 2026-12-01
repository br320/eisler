# Stage brief: report — project `{{slug}}`

## Goal

Tell the owner what was designed and let them verify it: a step-by-step web slideshow, easy to digest, with
visuals, in which every result shows where it came from.

## Contract: what must exist

- `report/report.json` — the report's content: ordered slides with their text, figures and source references.
- `report/index.html` — the rendered slideshow.
- Images under `report/assets/`: write them there through the `out` parameter of the `render_*` tools
  (`render_schematic`, `render_board`, `render_board_3d`); a slide can only show an image stored there. The
  generated slides pick pictures up by name: `report/assets/sch.png` (KiCad writes one file per sheet,
  `sch-1.png`, `sch-2.png` …), `placement.png`, `board-top.png` (any `board*.png`) and `board-3d.png`.

Checks that must pass: `report.valid`, `harness.feedback-resolved`, `harness.progress-note`.

## Working order

1. Render the pictures under the names above, and look at each before you use it.
2. `report_skeleton` builds the generated slides from the project's records
   (`report_skeleton { discardUnreadable: true }` recovers a damaged `report.json`).
3. Add the narrative slides with `report_upsert_slide`.
4. `report_render`, then fix what it reports and render again.

## What the report must cover, in order

1. The brief and the derived specification; assumptions and how the gate decided them.
2. The concept: block diagram, key decisions with the alternatives rejected.
3. Calculations and simulations: inputs with sources, results, margins, charts.
4. The schematic and the board, with renders; the layout plan and how the board meets it.
5. The requirements verification matrix: every row of the table in `spec/spec.md` with its method, closing stage,
   result and a link to its evidence (analysis run, check result, review, decision). Rows still open — those that
   close at `first-article` — form the bring-up test plan.
6. Verification: check results, review findings and how each was resolved, deviations and arbitration rulings.
7. Parts and library: BOM, cost, the release status of every symbol, footprint and model used, and the items left
   `unsettled` with what the first article must confirm for each.
8. The manufacturing package, the fab rules it was designed to, the DFM review, and the owner's JLCDFM and quote step.
9. How the run went: each upstream change (from which stage, what changed) and each stall action the harness took
   (`metrics/progress.jsonl`, the decision log); metrics per stage (rounds, check failures, findings, cost).
10. Known limitations and what the first prototype must confirm.

Every number links to its script and inputs, datasheet page, check result or decision. State uncertainty plainly.

## Read first

`kb_read` → `review.report` (the checklist the critic answers), `design.naming` for the project's file layout.

## Stage files

This stage has one critic (blind, role `report-critic`) and needs no review package. Keep your progress note in
`reviews/report/progress.md` (the generator role says how), and answer each blocking finding in
`reviews/report/responses.json` (`FindingResponse[]`).
