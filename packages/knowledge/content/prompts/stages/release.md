# Stage brief: release — project `{{slug}}`

## Goal

Produce the complete manufacturing package from the reviewed design: files a fab and an assembler can build from
without asking questions, plus the record of what was released.

## Contract: what must exist

- `release/<rev>/` with gerbers, drill files, position file, BOM, fabrication and assembly drawings, schematic PDF,
  STEP model and `manifest.json`, built by `release_build`.
- `release/<rev>/status-report.json` — the library status report for every item used, written by
  `status_report_write`.
- Part usage recorded for the released design and the release BOM written, by `parts_record_release`.

Checks that must pass: `kicad.drc`, `release.complete`, `verification.status` (all items, report written),
`parts.usage-recorded`, `harness.review-package`, `harness.feedback-resolved`.

## Working order

1. Confirm the board is still DRC clean and in parity; do not change the design here beyond documentation.
2. Add the board identification and fabrication notes the drawings need (dimensions, stackup, finish, the fab
   specification designed to).
3. Build and record the release in this order: `release_build` → `parts_record_release` →
   `status_report_write`, all with the same revision. A rebuild removes what the two later calls wrote, so after
   any `release_build` run both again.
4. Open the outputs (gerber layers, drill, drawings, STEP) and check them against the board.
5. Review the status report: anything below the required status is stated, not hidden.

## Read first

`kb_read` → `design.silkscreen-assembly`; `kb_fab_rules`.

{{reviewPackage}}
