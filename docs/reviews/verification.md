# Review: verification (wave 3) — independent critic

Verdict: **pass with fixes**. The status rules, records, report, check, tools and delegate do what the spec asks on
real items. Two things will bite the next builder as written (both small to fix); the rest is polish.

## What I ran

- `npx tsc -b packages/verification` — clean.
- `npx vitest run packages/verification` — 9 passed (5 s).
- My own scripts (scratch, git-ignored): `packages/verification/.tmp/critic/run.mts`, `crash.mts`, `bound.mts`,
  run with `node <file>` against a fresh workspace under `packages/verification/.tmp/critic/ws/`, using the built
  packages, kicad-lib-built items (chip, SOIC, TQFP, QFN, DFN, SOT-23, 2x3 header, mounting hole; one- and
  two-unit symbols, a power symbol), `bin/kicad-cli` for renders and for the schematic BOM export, real PDFs
  through `pdftotext`. Output of the main run: `packages/verification/.tmp/critic/out.txt`.

## Findings

### Major 1 — `libraryService(parts, v.statusReport, v.attest)` throws for the status report

The notes (API section and "For the integrator" item 3) say "both are bound, pass them as they are". `attest` is
an arrow property and is bound; `statusReport` is a prototype method that reads `this.#parts`
(`packages/verification/src/verification.ts:399-401`).

Observed (`bound.mts`): `await libraryService(parts, v.statusReport, v.attest).statusReport(project)` →
`Cannot read private member #parts from an object whose class did not declare it`. `attest` through the same
service works. This is the path the web UI and the report use to read the live report, and the wiring line is the
one the spec and the notes both give. Fix: make `statusReport` (and ideally every public method) bound, or correct
the notes to `(project) => v.statusReport(project)`.

### Major 2 — a check that cites a second stored datasheet through `document` can never pass

`verification_submit` offers `checks[].document` ("only when this check used another stored datasheet",
`src/tools.ts:169`). `checkSource` (`src/tools.ts:201-213`) attaches a hash only when the document equals the
record's datasheet, the schema has no per-check hash, and rule 4 (`src/verification.ts:315-321` →
`parts.verifyDatasheet`) refuses a reference without one.

Observed (`run.mts` section C): OPA symbol, record datasheet `datasheets/Acme/X1.pdf`, one check with
`document: "datasheets/Acme/PKG-D0008A.pdf"` (stored with `parts.addDatasheet`), page 1 →
`symbol.datasheet-identity: datasheet reference datasheets/Acme/PKG-D0008A.pdf carries no hash`, record stored as
fail. The message is not actionable for the verifier: there is no argument through which it can supply the hash.
A footprint whose identity comes from the device datasheet and whose land pattern comes from a separate package
drawing is the ordinary case for this. Fix: hash the stored file for a per-check document as `datasheetRef`
already does for the record's datasheet. Unguarded by a test.

### Minor 3 — a crash between the status reset and its commit loses the changelog line for good

`#syncStatus` writes the status file, then commits (`src/verification.ts:160-163`). If the commit does not happen,
the next `status()` finds file and records in agreement and returns without committing (`:154-158`, `change` is
undefined on a read).

Observed (`crash.mts` X2): verified symbol edited and committed, `status()` with `recordChange` failing once →
second `status()` returns `draft`, library still dirty, changelog has no "content changed; status reset" line.
It stays that way until a later `submitVerification` for that item. The spec asks for that changelog line. (The
submit path is fine — X1: a replay after a failed commit commits record and status file and leaves the library
clean.) The notes mention the uncommitted file, not the lost log line.

### Minor 4 — the report is not deterministic for a never-verified item whose file is touched

`updatedAt` of an item with no status file is the item file's mtime (`src/verification.ts:152`).

Observed (`run.mts` G): `utimes` on the draft `OPA.kicad_sym`, content unchanged → the part's `symbol.updatedAt`
in `statusReport` changes (06:20:54Z → 07:21:07Z), so `sameReport` (`src/report.ts:26-28`) is false. With the
default `minimumStatus` a draft fails the release check anyway; with `minimumStatus: "draft"` (an app-config
choice the spec allows) a rewrite of identical content, a checkout or a copy to the other host makes
`verification.status` report `status-report-stale` for an unchanged design. Suggest a constant (or leaving
`updatedAt` out of the comparison).

### Minor 5 — resubmitting an identical passing record after a finding reports "pass" while the item stays draft

`#store` returns an existing record with equal content (`src/verification.ts:356-359`).

Observed (`run.mts` E): conversation 2 passes R (record 0001), conversation 3 files a finding (0002, item →
draft), conversation 2 submits the same passing content again → `{ record: V-symbol-R-0001, verdict: "pass",
promoted: false, status: draft }`, no `refusedBecause`; `describeSubmission` would say "every rule is met … is now
draft". Needs the same verifier conversation, which the harness does not normally produce (one conversation per
`library_verify` call), so it is an edge; a different conversation promotes correctly (0003).

### Minor 6 — the dossier's 2D footprint render is too small to judge markings

`RENDER_DPI = 300` for footprint SVGs (`src/verification.ts:92,206`); kicad-lib's `fp_inspect` uses 600.

Observed: SOIC-8 dossier render is 268 × 104 px, the footprint itself about 90 × 60 px — pads are blobs, pin-1
marking and silkscreen cannot be told apart (looked at the PNG). The 3D scenes (984 × 784) and symbol renders are
clear. The verifier also has `fp_inspect`, so this is not blocking.

## Checked and found sound

- Promotion rules 1–7, each refusal, power-symbol subset, attest rules (agent refused, production needs
  prototype-proven, grants other than the two refused, missing item reported with its path).
- A status file forged to `production` is corrected to what the records support on the next `v.status`, with a
  changelog line. The generator's `write_file` refuses `library:` paths, so records cannot be forged by a tool.
- `modelFit` passes kicad-lib's own model on its own footprint for all seven package families I built (chip,
  SOIC, TQFP, QFN with thermal pad, DFN, SOT-23, THT header) — no family is unpromotable.
- Dossier renders through `bin/kicad-cli`: symbol units, footprint, footprint + model top and angled; the library
  stays clean after dossiers (`.cache` ignored).
- The schematic branch of `statusReport` (untested by the builder): refs `R1, R2, R10` in natural order from a real
  schematic through KiCad's BOM export, `#PWR` ignored, GND under `otherItems`.
- Check: `missing-lock`, `below-minimum-status`, `snapshot-out-of-date`, `status-report-missing`; stage → kinds.
- Item names that are not item names, revision names with `/` or `..`, a fractional page, a datasheet path outside
  `datasheets/`: all refused with a message that says what to do.
- Parallel `status` / `submitVerification` / `statusReport` on one instance: no deadlock, no lost write.
- Harness side read, not run: `delegates.ts` gives `collect` the delegate's conversation id and fills
  `delegatedBy` with the caller's, which is what `verification_submit` and `collect` rely on. All ten names in the
  delegate's tool list exist and are open to `library-verifier`.

## Notes file

Enough to use and extend the package; the differences from the spec are stated. One wrong statement: the binding
of `v.statusReport` (finding 1). Worth adding: finding 2's limit until fixed, and that a read (`status()`, any
check or read tool) commits to the library as `harness` — it is there, under "known limits", and I confirmed it
(`library_status` moved the library HEAD).

## Not done

- The delegate was not run through a pi durable conversation (neither by the builder nor by me).

## Resolution (fixer, 2026-11-28)

Build and tests after the changes: `npx tsc -b packages/verification` clean; `npx vitest run packages/verification`
9 passed. Scratch confirmation on real items: `packages/verification/.tmp/fixer/check.mts` (run with `node`,
against the test workspace).

| Finding | Result | What was done |
|---|---|---|
| Major 1 — `v.statusReport` unbound | **fixed** | Reproduced by reading the code and the critic's `bound.mts`. Every public method of `LibraryVerification` is now an arrow property (`status`, `evidence`, `dossier`, `submitVerification`, `attest`, `statusReport`, `writeStatusReport`, `outstanding`), so the wiring line in the spec and the notes works as written. Test (5) now reads the report through `libraryService(parts, v.statusReport, v.attest)`. |
| Major 2 — `checks[].document` can never pass | **fixed** | Reproduced with a new assertion in test (6): the record came back `fail`. `checkSource` (`src/tools.ts`) now hashes the stored file of a per-check document with the same `datasheetRef` the record's datasheet uses; a path that is not a stored datasheet still gets no hash and is refused by rule 4. `document` must be text. Test (6) submits one check against a second stored PDF and asserts the stored source `{ document, sha256, page }` and a passing record. |
| Minor 3 — changelog line lost after a crash between status write and commit | **fixed, with a limit** | A plain `status()` that finds file and records in agreement now runs the commit for the status file once per file content per instance (`#committed`); a clean file costs one git status and commits nothing. Observed: crash → next `status()` → library clean, changelog line "status draft committed after an interrupted write" with a commit; a third call adds nothing. Limit: the line cannot say "(was datasheet-verified)" as the original would have. |
| Minor 4 — report not deterministic when a draft's file is touched | **fixed** | `sameReport` ignores every item `updatedAt` as well as `generatedAt`; status, content hash and evidence are still compared. Test (5) changes the mtime of a draft footprint and expects `sameReport` true. `updatedAt` of a never-verified item is still the file's mtime (it is shown, not compared). |
| Minor 5 — identical pass resubmitted after a finding says "pass" while the item stays draft | **fixed** | `#store` no longer reuses an equal record when a verification with a finding for the same content hash was recorded after it; the submission becomes a new record and promotes. Observed: 0001 pass, 0002 finding (draft), same pass again → 0003, promoted, `datasheet-verified`; once more → 0003 again (replay), nothing stored. |
| Minor 6 — footprint render too small | **fixed** | Footprint SVGs are rasterised at 1200 dpi (symbols stay at 300). SOIC-8 render is now 1070 x 415 px; pads, pin-1 dot and fab chamfer are distinct (PNG looked at). |
| Minor 7 — delegate not run through a pi durable conversation | **still open** | Not something this package can do alone: it needs the harness and a model conversation. Unchanged; listed under "Unfinished" in the notes. |
