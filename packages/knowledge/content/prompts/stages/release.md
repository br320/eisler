# Stage brief: release — project `{{slug}}`

## Goal

Produce the complete manufacturing package from the reviewed design: files a fab and an assembler can build from
without asking questions, plus the record of what was released and what the first article must confirm.

## Contract: what must exist

- `release/<rev>/` with gerbers, drill files, position file, BOM, fabrication and assembly drawings, schematic PDF,
  STEP model and `manifest.json`, built by `release_build`.
- `release/<rev>/status-report.json` — the library status report for every item used, written by
  `status_report_write`.
- Part usage recorded for the released design and the release BOM written, by `parts_record_release`.
- The DFM, DFA and DFT review in the package: every item of `review.release` answered with its evidence — fab
  rules and finish, fab notes, fiducials, paste, vias in pads, probe access, assembly marks, the outputs inspected.
- The first-article list in the package: every library item left `unsettled` (from the status report) with what
  to inspect on the built board, and every requirement row whose closing stage is `first-article`.
- The owner's steps before ordering, recommended in the package: upload the gerber zip to JLCPCB's free DFM tool
  JLCDFM (`https://jlcdfm.com/`; it checks traces, solder mask, drilling, silkscreen and assembly) and compare its
  report with the fab notes; then upload the gerbers, BOM and position file to JLCPCB's online quote, confirm the
  board options the fab notes state (layers, thickness, copper, finish, via size option, via fill) and the part
  matches, and compare the quoted board and assembly price with the budget (`design.fab-cost`).

Checks that must pass: `kicad.drc`, `release.complete`, `verification.status` (all items, report written),
`parts.usage-recorded`, `harness.review-package`, `harness.feedback-resolved`, `harness.progress-note`.

## Working order

1. Confirm the board is still DRC clean and in parity with its zones refilled. Do not change the design here
   beyond documentation; a design fault found here goes upstream (below).
2. Add the board identification and the fabrication notes the drawings need (dimensions, stackup, finish, copper
   weights, via fill where used, the fab profile designed to and its retrieval date).
3. Build and record the release in this order: `release_build` → `parts_record_release` →
   `status_report_write`, all with the same revision. A rebuild removes what the two later calls wrote, so after
   any `release_build` run both again.
4. Open the outputs — every gerber layer, the drill file, the drawings, the STEP model — and look at each against
   the board.
5. Review the status report: anything below the required status is stated, not hidden.

## Upstream changes

`request_upstream_change` may reopen `routing` when a design fault is found here.

## Read first

`kb_read` → `review.release` (the checklist the critics answer), `design.silkscreen-assembly`,
`design.connectors-mounting`, `design.routability` (rule 5, vias), `design.fab-cost` (rule 8, assembly files);
`kb_fab_rules`.

{{reviewPackage}}
