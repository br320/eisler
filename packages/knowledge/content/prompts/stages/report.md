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

Checks that must pass: `report.valid`, `harness.feedback-resolved`.

## Working order

1. Render the pictures under the names above.
2. `report_skeleton` builds the generated slides from the project's records
   (`report_skeleton { discardUnreadable: true }` recovers a damaged `report.json`).
3. Add the narrative slides with `report_upsert_slide`.
4. `report_render`, then fix what it reports and render again.

## What the report must cover, in order

1. The brief and the derived specification; assumptions and how the gate decided them.
2. The concept: block diagram, key decisions with the alternatives rejected.
3. Calculations and simulations: inputs with sources, results, margins, charts.
4. The schematic and the board, with renders; the layout plan and how the board meets it.
5. Verification: check results, review findings and how each was resolved, anything accepted as-is or escalated.
6. Parts: BOM, cost, library release status of every symbol, footprint and model used.
7. The manufacturing package and the fab rules it was designed to.
8. Known limitations and what should be confirmed on the first prototype.
9. Run metrics per stage (iterations, check failures, findings, cost).

Every number links to its script and inputs, datasheet page, check result or decision. State uncertainty plainly.

## Read first

`kb_read` → `design.naming` for the project's file layout.

This stage has one critic (blind, role `report-critic`) and needs no review package. When you are sent back with
findings, answer each blocking finding in `reviews/report/responses.json` (`FindingResponse[]`: `critic`,
`iteration`, `findingId`, `action` `"fixed"` or `"deviation"`, `note`, and `decisionId` for a deviation).
