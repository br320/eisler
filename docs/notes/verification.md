# verification — notes

Package `@eisler/verification` (`packages/verification/`). Depends on contracts, kicad-lib, parts, store, knowledge,
kicad-runner; no third-party dependency, none added. Status: spec implemented; the seven acceptance items pass.

Build `npx tsc -b packages/verification` · test `npx vitest run packages/verification` (13 tests, ~10 s). The tests
build their items with kicad-lib, so they need no stock corpus; one assertion (render paths in the brief) runs
only when `bin/kicad-cli` exists. `pdftotext` (poppler) is needed, as for parts. Scratch: `packages/verification/.tmp/`.

**Harness v2 (2026-11-30)** — read "Unsettled verdict, library stage and coverage" at the end first: an `unsettled`
verdict replaces owner waivers for facts no document settles, `library.coverage` is a second check, and a part's 3D
model is now the record's or the one its footprint references (`partItems`).

## What exists

| File | Holds |
|---|---|
| `src/records.ts` | record files (`verification/<kind>/<name>/NNNN.json`), ids, `deriveStatus` — the status rules |
| `src/assess.ts` | `assess(parts, item)`: facts, lint, classes, checklist, pairings, datasheets; `modelFit` |
| `src/verification.ts` | `createVerification` → `Verification`: `status`, `evidence`, `dossier`, `submitVerification`, `attest`, `statusReport`, `writeStatusReport`, `outstanding` |
| `src/report.ts` | `buildStatusReport`, `sameReport`, `statusReportFile`, `reportItems` |
| `src/checks.ts` | `createChecks(v)` → `verification.status` + `library.coverage`; `kindsForStage` |
| `src/coverage.ts` | `coverageCheck(v)` → `library.coverage` (the library holds every item the approved BOM needs) |
| `src/tools.ts` | `createToolPackage(v)`: six tools + the `library_verify` delegate; `describeDossier`, `verifierBrief` |
| `test/verification.test.ts` | the acceptance list |

## Public API, one example each

```ts
import { createVerification, createChecks, createToolPackage, deriveStatus, modelFit, NO_DATASHEET } from "@eisler/verification";

const v = createVerification({ library, parts, kicad, minimumStatus: "datasheet-verified" });   // minimumStatus and now are optional

await v.status({ kind: "symbol", name: "OPA" });          // LibraryItemStatus; throws when the item file does not exist
await v.evidence(item);                                   // every record of the item, oldest first (all content hashes)
const d = await v.dossier(item);                          // { item, contentHash, status, facts, lint, classes, pairings, checklist,
                                                          //   usedByParts, datasheets, renders (absolute PNG paths), notes }
await v.dossier(item, { renders: false });                // no KiCad call
const r = await v.submitVerification({ item, datasheet: { document: "datasheets/TI/X.pdf", sha256 }, checks, notes,
  verifier, author, contentHash: d.contentHash });        // { record, status, promoted, refusedBecause? } — never throws for a refused record
await v.attest({ item, grants: "prototype-proven", statement: "Built on usb-pd rev A, 5 boards", project: "usb-pd",
  boardRevision: "A", attestedBy: { role: "human", name: "…" } });   // LibraryItemStatus; throws when a rule is not met
await v.statusReport(project);                            // StatusReport
await v.writeStatusReport(project, "A");                  // release/A/status-report.json; unchanged content keeps the file
await v.outstanding(["ICS-00001"]);                       // [{ ipn, item, status }] below minimumStatus
v.parts; v.library; v.minimumStatus;

createChecks(v);                                          // [verification.status, library.coverage]
createToolPackage(v);                                     // { name: "verification", tools, delegates: [library_verify] }
libraryService(parts, v.statusReport, v.attest);          // parts' function; every method of v is bound (arrow property), pass them as they are
deriveStatus(records, contentHash);                       // { status, evidence, unsettled? } — pure
verificationOutcome(record);                              // "pass" | "unsettled" | "finding" | "none" (refused on procedure only)
modelFit(stepText, modelName, footprintModel);            // string[] of problems, [] = fits
```

### Tools

| Tool | Roles | Arguments | Notes |
|---|---|---|---|
| `library_verify` (delegate) | generator | `{ kind, name }` — nothing else | role `library-verifier`; result `data: { recordId, verdict, status, failing[], unsettled[], refusedBecause[] }`, `isError` only for verdict `fail` (an `unsettled` result is done, not an error) |
| `library_status` | all | `{ kind, name }` or `{ ipn }` | status + records of an item, or the items of a part |
| `library_outstanding` | all | `{}` | from `statusReport(project)`: items below the minimum, parts whose snapshot is out of date |
| `verification_dossier` | library-verifier | `{ kind, name }` | text = `describeDossier`, `data` = the `Dossier`, `images` = the renders |
| `verification_submit` | library-verifier | `{ kind, name, contentHash, datasheet?: { document, sha256? }, checks: [{ id, expected, observed, pass, undeterminable?, page?, locator?, quote?, document? }], notes? }` | write; `isError` only for verdict `fail`, with the reasons |
| `status_report` | all | `{}` | text summary, `data` = the `StatusReport` |
| `status_report_write` | generator | `{ revision }` | write; `changed: [release/<rev>/status-report.json]` |

The delegate's `tools` list: `verification_dossier`, `datasheet_read`, `datasheet_page`, `sym_inspect`, `fp_inspect`,
`model_inspect`, `kb_checklist`, `kb_read`, `view_image`, `verification_submit`.

`verification_submit` conveniences: a check with `page` (or `quote`) cites the record's datasheet; a check with
`document` cites that other stored datasheet (device datasheet + separate package drawing); a check without them
cites `{ document: "dossier" }`. `datasheet.sha256` may be omitted, and a per-check `document` never carries a
hash in the arguments — the tool records the hash of the stored file as it is at that moment (`datasheetRef`), so
rule 4 can check it. A path that is not a stored file gets no hash and is refused by rule 4 with a message naming
the path. `description` of each check is filled from the checklist.

## Files written (library repository)

```
verification/<kind>/<name>/0001.json   VerificationRecord (+ refusedBecause) or AttestationRecord; one numbering per item
status/<kind>/<name>.json              LibraryItemStatus — written only by this package
.cache/verification/<kind>/<name>/…    renders (git-ignored): <name>.png | <name>_unit<n>.png, 3d-<footprint>/<model>-{top,iso}.png
```

Record ids are `V-<kind>-<name>-<nnnn>` / `A-<kind>-<name>-<nnnn>`; the file is `<nnnn>.json`, so a `V` and an `A`
of one item never share a number (`V-symbol-OPA-0001`, `A-symbol-OPA-0002`).

Every write goes through `parts.recordChange` with subject `<kind>:<name>` (kicad-lib's form): one commit holds
the record and the status file. Action `status` when the status file changed, `create` when only a record was
added (a failing record). Committer: the verifier, the attesting person, or `harness` for an automatic reset.

## How the status is decided

**The records decide; the status file is the published result.** `deriveStatus(records, currentHash)` walks the
item's records oldest first and counts only those whose `contentHash` is the current one:

- a `VerificationRecord` with `verdict: "pass"`, verifier role `library-verifier` and a verifier conversation that
  exists and differs from the author's → at least `datasheet-verified`;
- a later verification **with a failed check** (a finding, not a procedural refusal) takes `datasheet-verified`
  back to `draft` — a re-verification that finds a real fault must not leave the item usable. It does not touch a
  status a person attested;
- an `AttestationRecord` from role `human` grants `prototype-proven` on an item that is at least
  `datasheet-verified` at that point, and `production` on one that is `prototype-proven`;
- an `unsettled` verification (2026-11-30) leaves the item `draft` with `LibraryItemStatus.unsettled` listing the
  undeterminable checks; see the section at the end.

`status(item)` computes that, compares it with `status/<kind>/<name>.json`, and rewrites + commits the file when
they differ: a changed content hash ("content changed; status reset (was …)"), or a file that claims more than
the records support ("status file brought in line with the records"). So a status file written by anything else
does not survive the first `status()` call. An item that was never verified has **no** status file; its
`updatedAt` is then the item file's modification time. `sameReport` ignores every `updatedAt` (and
`generatedAt`): a touched, checked-out or copied file with unchanged content does not make a written report stale.

A status file that a crashed call wrote and did not commit is committed by the next `status()` of that item with
the changelog line "status <status> committed after an interrupted write" (the original "content changed; status
reset (was …)" wording cannot be rebuilt: the earlier status is gone from the working tree). To keep reads cheap,
each instance asks git about a status file once per file content (`#committed`), not on every call.

`parts.itemStatus` / `parts.statusOf` read the status file with the hash rule only. They agree with `v.status`
except between an edit of the records by hand and the next `v.status` call.

## Promotion rules as implemented (`submitVerification`)

A record is always stored; `refusedBecause` lists every rule it did not meet.

1. `verifier.role === "library-verifier"`, `verifier.conversationId` defined and ≠ `author.conversationId`.
2. `input.contentHash` (what the verifier looked at; the tool requires it) equals the current hash. The record
   stores the hash the verifier gave, so a record for old content never counts for new content.
3. Every id of `knowledge.checklist(kind, classes)` exactly once — missing, repeated and foreign ids are each a
   refusal. Classes come from `symbolClasses` / `footprintClasses`.
4. When the checklist has a datasheet item: the record's `datasheet` must be a file under `datasheets/` whose
   SHA-256 equals `datasheet.sha256` (`parts.verifyDatasheet`); every datasheet check must cite a document and a
   page; the cited document must be sound in the same way and **the page must exist** (`parts.datasheetText` for
   that page — an addition to the spec). A check citing the record's datasheet inherits its hash. When the
   record's datasheet itself is unsound that is said once, not once per check.
5. Every check has `pass: true` — or, on a checklist item marked `mayBeUndeterminable`, `undeterminable: true` with
   `pass: false` and an `observed` that names the pages searched. Such checks make the verdict `unsettled`, not a
   refusal; on any other item, passed at once, or without pages named they are refusals.
6. Lint (`lintSymbol` / `lintFootprint`) has no `error` and no `not-checked` issue; warnings do not block. For a
   **model** the lint is the model rules (`model.*`, `name.model`, `lib.footprint.model*`) of the footprints it
   belongs to — kicad-lib evaluates those on the footprint's model reference.
7. Pairing. Symbol: for every part using it, the part's footprint exists and has a pad for every pin number.
   Model: on every footprint it belongs to (the footprint of the same name, plus the footprints of parts whose
   `model3d` it is) `modelFit` reports nothing; a model with no such footprint is refused (nothing to fit it to).
   **Footprint: pairings are computed and shown, but do not block** (the spec lists symbol and model only; a
   shared footprint such as an 0603 must not be blocked by one part's wrong symbol).

`modelFit` (tolerance `MODEL_FIT_TOLERANCE_MM` = 0.2): the model's XY bounding box, Y flipped into footprint
coordinates, must lie inside F.Fab body ∪ pad box + tolerance, must cover the body within the tolerance, must
have its top above the board, and must not reach below the board unless the footprint is through-hole. Verified
on kicad-lib's chip and SOIC-8 models (both fit their footprints; the SOIC model on the 0603 footprint does not).

Idempotency: a record whose content (everything but `id` and `createdAt`) equals a stored one is not stored
again; the call still runs the commit, so a call interrupted between write and commit is repaired by its replay.
Exception: when a verification **with a finding** for the same content hash was recorded after that equal record,
the equal record has been overruled and the submission is stored as a new record (it then promotes again, and a
replay of it finds the new record). Without this the caller was told "pass" while the item stayed a draft.

## Status report and check

- Items come from `kicad/lib/lock.json`; **without a lock** (before the schematic stage) the parts are those of
  `concept/bom.json`, each with the library's current status and `outOfDate: false` — useful at the gate.
- Refs: `parts.schematicComponents` when `kicad/<slug>.kicad_sch` exists (one KiCad BOM export per report), else
  `refs` of the BOM lines. `value` is the part record's.
- Each status is the library's **current** one; `outOfDate` = some item of the part has another hash in the lock
  than in the library (or is missing from either). An item the library no longer has is `draft` with an empty
  `contentHash`.
- `counts` counts each distinct item once (a symbol shared by ten parts is one item). `overall` of a design with
  no items is `draft`, not the empty minimum `production`.
- A lock part without a record throws (the report cannot describe it); `verification.status` then has status `error`.
- `verification.status` issue codes: `missing-lock`, `below-minimum-status` (`at` = `library:<item file>`),
  `snapshot-out-of-date`, `pin-pad-mismatch`, `status-report-missing`, `status-report-unreadable`,
  `status-report-stale`. Kinds per stage (`kindsForStage`): `schematic` → symbols (incl. `otherItems`);
  `placement` → footprints and models; any other stage → all. Out-of-date and pin/pad issues are raised in every
  stage. At `release` the newest revision is the directory of the manifest with the greatest `createdAt`, or the
  last directory by name while no manifest exists.
- **`pin-pad-mismatch` in the check is an addition.** Rule 7 is evaluated when a symbol is verified; a part
  record created afterwards (same symbol, another footprint) would never be compared. The check compares every
  part of the design, from the library files.

## Differences from the spec

- `Dossier.pairing?` is **`Dossier.pairings: Pairing[]`** (`{ with, parts, missingPads, unusedPads, problems }`):
  a symbol is used with several footprints, a footprint with symbols and a model. `Dossier` also has `classes` and
  `notes` (limits of the facts; renders that failed — a failed render is reported there, the dossier still returns).
- `submitVerification` input: `datasheet` is optional (power symbols) and `contentHash` is added (rule 2 would
  otherwise hold by construction). `dossier` takes `renders: false`.
- `Verification` has `parts`, `library`, `minimumStatus` (the check and the tools need them; `createChecks(v)`
  keeps the spec's signature).
- Stored verification records carry `refusedBecause` (`docs/contract-requests/verification.md`).
- A failing re-verification demotes `datasheet-verified` (see "How the status is decided"); the spec's table
  only says a failing record leaves a draft a draft.
- The status file of a never-verified item is not created (the spec does not say either way).
- `brief()` renders (it calls `dossier`), so `library_verify` takes a few seconds of KiCad time before the
  verifier starts; a replayed delegate call renders again into the same files.

## Facts discovered

- Footprint SVGs are rasterised at 1200 dpi (`FOOTPRINT_RENDER_DPI`); symbols at 300. At 300 dpi a SOIC-8 was
  about 90 x 60 px and its pin-1 mark unreadable; at 1200 the render is 1070 x 415 px and pads, silkscreen dot and
  fab chamfer are distinct (looked at). A 30 mm connector gives roughly 1500 px, still fine for `view_image`.
- `kicad.symbolSvg(<single-symbol file>, dir, { symbol })` writes `<name>_unit<n>.svg`; `footprintSvg(prettyDir,
  dir, { footprint })` writes `<name>.svg`. `boardRender` of `previewBoard` with the model copied to
  `<dir>/lib/3d/<name>.step` shows board, pads and model (looked at: SOIC-8, top and `rotate: "-45,0,30"`).
- `lintFootprint` reports a non-mechanical footprint without a `(model …)` as an error, so a footprint cannot be
  promoted before it references a model (the model file itself need not be verified first).
- The mechanical-footprint checklist is the full footprint checklist (knowledge exempts nothing for it), so a
  mounting hole needs a stored drawing as its datasheet.
- `view_image` accepts `library:.cache/verification/…` paths; the brief lists renders in that form.

## Verified

- After the review (see `docs/reviews/verification.md`, "Resolution"): the tests now also submit a check citing
  a second stored datasheet through `checks[].document` (stored with that file's hash, record passes), and read
  the report through `libraryService(parts, v.statusReport, v.attest)` after touching a draft item's file
  (`sameReport` true). The crash-then-read commit, the resubmission after a finding and the footprint render size
  were run with `packages/verification/.tmp/fixer/check.mts` (scratch, git-ignored) against the test workspace.
- `npx tsc -b packages/verification` clean; `npx vitest run packages/verification` 9 passed:
  (1) draft → `datasheet-verified`, record + status file + one changelog line with a commit, `parts.itemStatus`
  agrees, the same record again stores and commits nothing; (2) one refusal each for: same conversation, missing
  checklist id, check without a page, wrong datasheet hash, page beyond the document, a failing check, stale
  content hash, nine-pin symbol on an eight-pad footprint — record stored with `refusedBecause`, item stays draft,
  library clean; (7) power symbol promoted by its three-item checklist without a datasheet, the same record
  refused for an ordinary symbol; (4) agent attestation throws, production before prototype-proven throws,
  empty statement throws, person → `prototype-proven` → `production`, repeat is a no-op; (6) delegate schema is
  exactly `kind` + `name`, brief holds the pad table, every checklist id, the hash, the datasheet and render
  paths; generator-visible tools are the four read/report ones; `verification_submit` refused for a generator
  and without `delegatedBy`; submit through the tool then `collect` → pass; (5) report with three parts at
  `draft` / `datasheet-verified` / `prototype-proven`, GND under `otherItems`, counts, determinism, `outstanding`,
  check pass at `schematic` / fail at `placement`, `status_report_write`, release check pass → missing → stale
  after a library edit with exactly one `outOfDate` part; (3) edited symbol → `draft`, persisted with a changelog
  line, old records kept, check fails, attestation of the new content refused; `deriveStatus` cases; `modelFit`.
- By hand: dossiers with renders for a symbol, a power symbol, a footprint and a model; the SOIC 3D render looked at.

## Unfinished / known limits

- **Not run against the harness**: the delegate was exercised by calling `brief` / `collect` and the tools with
  hand-made `ToolContext`s, not through a pi durable conversation.
- The schematic branch of `statusReport` (refs from `schematicComponents`) has no test here; the tests use the
  BOM branch. It is four lines over a function parts tests.
- `status()` writes and commits when it finds a changed item. Read tools and checks call it, so a read can
  commit to the library. Writes of this package are serialised in-process; there is no lock against another
  package committing at the same moment (same limit as store / parts).
- One git status call per record submission, and one per status file content per instance on a plain
  `status()` (that is what commits a status file a crash left uncommitted).
- An item reverted to earlier content gets its earlier status back (records are matched by hash). Intended:
  the evidence was for exactly that content.
- `modelFit` cannot see orientation or a model that is centred but mirrored; that is checklist item
  `model3d.rotation`, judged from the render. A part whose body legitimately overhangs F.Fab and pads by more
  than 0.2 mm (some connectors) is refused until F.Fab shows the real body.
- The page-exists test proves the page number is real, not that the cited fact is on it.
- An attestation's statement is only required to be non-empty; "names the board" is the web form's job
  (`project`, `boardRevision` are stored when given).
- No demotion by a person (out of scope in this version; nobody asked for it during the build).
- Renders are regenerated on every dossier; nothing is cached by hash.

## Ideas, not built

- `library.verify-all`: list every library item with status and what blocks it (for a library-management task).
- Cache dossier renders by content hash.
- A per-item "evidence age" warning (datasheet revision newer than the one verified against).

## For the integrator

1. Add `{ "path": "packages/verification" }` to the root `tsconfig.json` references.
2. Contract requests: `docs/contract-requests/verification.md` (`refusedBecause`; `datasheet` optional).
3. app wiring: `createVerification({ library, parts, kicad, minimumStatus })`, `createToolPackage(v)`,
   `createChecks(v)`, `libraryService(parts, v.statusReport, v.attest)`. Tool names for the stage lists:
   `library_verify` (delegate), `library_status`, `library_outstanding`, `status_report`, `status_report_write`.
4. Decide whether a failing verification should set `isError` on `library_verify` / `verification_submit`
   results (it does today, so the model reacts; it also counts as a tool error in the stage metrics).
5. Decide whether footprint pairings should block promotion too (today: symbol and model only, as the spec says;
   the `pin-pad-mismatch` check issue covers the design either way).
6. The release-stage order matters: `release_build` replaces `release/<rev>/`, so `status_report_write` (and
   `parts_record_release`) must run after it; the stage brief should say so.

## Issues for other owners

- **web / report**: a stored verification record may carry `refusedBecause: string[]`; a record for an item
  without a datasheet has `datasheet.document === ""`; a check answered from the dossier has
  `source.document === "dossier"`.
- **knowledge**: `checklist("footprint", ["mechanical-footprint"])` equals the ordinary footprint checklist, with
  every datasheet item (thermal pad, pin-1 marking). Either that is intended (drawing as datasheet, items marked
  not applicable) or the mechanical class wants `exempt` entries.
- **parts**: `parts.itemStatus` trusts any status file with a matching hash. `v.status` corrects a file the
  records do not support, but only when it is called; `parts_search` ranking and `BomLine.status` read the file.

## Wave-4 integration (changes made by the app builder, 2026-11-28)

- **Contract requests**: `VerificationRecord.refusedBecause` is in contracts; `StoredVerificationRecord` is now an
  alias of the contract type. `datasheet` stays required: `document: ""` (`NO_DATASHEET`) is now the documented
  contract meaning "none".
- **A dossier also lists the datasheet the item names itself.** `assess` adds the document in the item's own
  `Datasheet` property to `Dossier.datasheets` when it is a stored file under `datasheets/` (with its SHA-256).
  Reason: an item no part uses — a mounting hole's symbol and footprint — had "None" under "Datasheets of the
  parts that use it", so its verifier could not know which stored drawing to compare with. The generator sets
  the property (`sym_create { datasheet }`, `fp_create { options: { datasheet } }`); the schematic brief says so.
- **The delegate has now run through real pi durable conversations**: eleven `library_verify` calls in the app's
  demo (symbols, footprints, models, three power symbols, the mounting hole's symbol and footprint), each a
  fresh `library-verifier` conversation that calls `verification_dossier`, `datasheet_read` and
  `verification_submit`; every record promoted, and `verification.status` passed at schematic, placement and
  release. The demo's verifier is scripted, so this proves the mechanics, not a verifier's judgement.

## Board features and owner waivers (added 2026-11-29, fix/library-gate)

> 2026-11-30: owner waivers are **legacy**. They are still read (projects that recorded one keep working: the item
> is an `owner-waiver` warning), but no new run should need one: a fact no document settles is now an `unsettled`
> verdict, and the `below-minimum-status` remedy no longer sends the generator to the owner. See the last section.

Why: a live run (`drone-usb-pd-source`, placement) could not converge. Mounting holes and test pads have no
manufacturer datasheet, so every datasheet item was refused ("no datasheet is named…", "no datasheet page is
cited"); and the XT30 datasheet assigns no pin 1, so `pad-numbering`/`pin1-marking` can never be confirmed. A
person's attestation needs `datasheet-verified` first, so it did not help, and nothing consumed `exclusion`.

**Board features** (`src/assess.ts` `isBoardFeature`): a footprint, or a non-BOM non-power symbol, that **no part
record uses** and that has **at most one distinct pad/pin number**, gets the item class `board-feature` (added to
knowledge). The class is assigned here, not by kicad-lib lint, because it depends on the parts database.
- The checklist leaves out `footprint.pad-numbering`, `footprint.thermal-pad`, `footprint.pin1-marking` and
  `symbol.power-pins`, `symbol.unit-split`, `symbol.alternate-variants` (`exempt: ["board-feature"]`).
- Rule (4) of `#judge`: for a board feature the record-level datasheet is optional; each `needsDatasheet` check
  cites either a page of a stored drawing (validated as before) or a knowledge-base rule:
  `{ document: "kb:design.connectors-mounting", locator: "rule 2", quote? }` — the section must exist, the
  locator must be `rule N` with N in the section's `## Rules` list (`knowledge.sectionRule`), and a quote must be
  in that rule. A check citing only the dossier is refused.
- A `kb:` citation on any other item is refused ("stands in for a datasheet only on a board feature"): an item a
  part uses still needs that part's datasheet. Lint and every other rule apply unchanged.
- `verification_submit`: `document: "kb:<section>"` per check; under a record-level `datasheet` of
  `kb:<section>`, a check with only `locator: "rule N"` cites that section. The dossier keeps the checklist labels
  (`[needs a datasheet page]`, parsed by the demo's scripted verifier) and adds one paragraph for a board feature.

**Owner waivers** (`src/waivers.ts`): an entry in the project's `decisions/log.jsonl` with `kind: "exclusion"`,
`author.role: "human"`, `waives: { kind, name, contentHash }` and `key: waiverKey(waives)` (contracts
`isOwnerWaiver`). Only the harness's `waiveLibraryItem` writes one (server route `POST /api/projects/:p/waivers`);
`log_decision` refuses `waiver:` keys and cannot set `waives`, and an agent-authored entry with `waives` is ignored.
- `v.statusReport(project)` adds `waivers` (absent when none, so older written reports compare equal): the waivers
  of items in the report, below the minimum, whose **current** content hash is the waived one. Edit the item and
  the waiver is no longer in effect. `writeStatusReport` writes it into `release/<rev>/status-report.json`.
- `verification.status`: a waived item is a **warning** `owner-waiver` ("…; accepted by the owner for this design:
  <reason> (D-nnnn)"), not an error. `data.belowMinimum` lists `{ kind, name, contentHash, status, waivedBy? }` for
  the web UI.
- Remedy text of `below-minimum-status` now says which path applies: a board feature → verify against the KB rule
  (named in its description); a part's item → verify against its datasheet, and if the datasheet cannot settle a
  point, stop calling `library_verify`, write what the owner must decide in the review package. It counts failed
  verifications of the current content.

```ts
import { readWaivers, waiverFor, KNOWLEDGE_REF_PREFIX } from "@eisler/verification";
const waivers = await readWaivers(project);            // Map "kind:name:hash" → OwnerWaiver
waiverFor(report.waivers, item, status.contentHash);   // OwnerWaiver | undefined
```

Tests: two added (board feature verified against `kb:design.connectors-mounting` rule 2, a `kb:` citation refused
on a part's footprint; waiver: agent entry ignored, human entry → warning + report, edit → error again).

Known limits: a waiver cannot be withdrawn except by editing the item (a later decision superseding it is not
read). The report package's "How proven are the library parts?" slide does not list waivers yet (see below).

### Issues for other owners (board features / waivers)
- report: `libraryStatusSlides` should list `StatusReport.waivers` as owner waivers (data is in the status report).
- app: the demo's scripted verifier parses the dossier's checklist labels with a regex; keep the labels or update it.

## Unsettled verdict, library stage and coverage (added 2026-11-30, harness-v2)

Why: the owner is in the loop only at the gate, rounds never run out and design problems never escalate. In the
first run the XT30 connector could never be verified (its one-page drawing numbers no contact and marks no
polarity) and only an owner waiver let the run go on. The contracts (commit `b1e77c3`) added
`VerificationCheck.undeterminable`, verdict `unsettled`, `LibraryItemStatus.unsettled` and `StatusReport.unsettled`.

### The rule

- A check may carry `undeterminable: true` only when its checklist item has `mayBeUndeterminable: true`, with
  `pass: false` and an `observed` that names the pages searched (`/\b(pages?|pp?\.)\s*\d/i`: "pages 1-2", "p. 3").
  Rule 4 still applies: it cites a stored datasheet and the page that should have shown the fact. Otherwise it is
  a refusal: "<id> is marked undeterminable, but this checklist item must be settled from the documents …",
  "… passed at once …", "… observed must say what was searched, naming the pages …".
- Verdict: `fail` when any rule is not met (a real failing check is a rule-5 refusal); else `unsettled` when some
  checks are validly undeterminable; else `pass`. An `unsettled` record has no `refusedBecause`.
- `deriveStatus` walks the records with `verificationOutcome(record)`: `finding` (a failed check that is not
  undeterminable, from anyone), `pass` / `unsettled` (independent verifier, no refusal), `none` (refused on procedure).
  `pass` → `datasheet-verified` (clears the list); `unsettled` → `draft`, `evidence: [record id]`,
  `unsettled: [{ id, reason: observed, recordId }]` — it also takes `datasheet-verified` back, since the newest
  counting verification decides, but never touches a person's attestation; `finding` → `draft` and clears the list;
  `none` changes nothing (as before for `datasheet-verified`). "A later failing record clears it" is implemented as
  "a later record with a finding": a record refused only on procedure is not a verification of the item.
- A person's `prototype-proven` attestation is accepted on an unsettled draft (in `deriveStatus` and `attest`): the
  first-article check is exactly what settles it. Evidence becomes `[unsettled record, attestation]`.
- Status file: an unsettled draft gets one (`status/<kind>/<name>.json` with `unsettled`), so `parts.itemStatus`
  and the web UI see it; a never-verified draft still has none. `STATUS_FIELDS` compares `unsettled` too.
- Replays: `#store` treats a stored record as overruled when a later verification of the same content has another
  counting outcome (finding after pass, pass after unsettled, …); then the same content is stored again. A record
  refused only on procedure is never stored twice.

```ts
const r = await v.submitVerification({ item, datasheet, checks: [...passing, { ...pin1, pass: false, undeterminable: true,
  observed: "datasheet pages 1-2 searched: the drawing numbers no contact and marks no + or -" }], verifier, author });
r.record.verdict;        // "unsettled"
r.status.unsettled;      // [{ id: "footprint.pin1-marking", reason: "datasheet pages 1-2 searched: …", recordId: "V-footprint-…-0003" }]
(await v.statusReport(project)).unsettled;   // [{ kind, name, contentHash, checks }] — absent when none
```

### Checklist items flagged `mayBeUndeterminable` (knowledge `content/checklists/`)

Only two, both footprint items about *which* terminal is pin 1 / polarity:

| Item | Why it may be undeterminable | What stays determinable |
|---|---|---|
| `footprint.pad-numbering` | Some polarised parts' documents number no terminal and mark no polarity. Seen: Amass XT30PW-M30 (`datasheets/Amass/XT30PW-M30.G.Y.pdf`, one page): the outline drawing, PCB layout and matching drawing carry no contact number and no +/− (looked at a crop, see `parts.md`). ICs always number their pins, so it never applies to them. | Interchangeable terminals and single pads pass ("not applicable"); the symbol–pad agreement is computed. |
| `footprint.pin1-marking` | Same documents: when no pin 1 / polarity is assigned, the *correct corner* cannot be established. | A missing mark, or one at a corner the documents contradict, still fails (render). Non-polarised parts need no mark (`fp.zero-orientation-polarity`). |

Deliberately not flagged: pad count, pitch, pad size, body/courtyard, hole sizes (the owner's list: these are always
dimensioned or derivable), `footprint.thermal-pad` (the house rule `fp.thermal-pad-paste` covers a missing paste
recommendation), `footprint.datasheet-identity`, every symbol item, every model item. `symbol.pin-map` is never
undeterminable; its `how` now says what to do when the documents number and name no contact at all: the numbering
is then the library's own and passes when the symbol has the package's contacts, numbered as its footprint's pads,
with names the documents do not contradict — the physical question goes to `footprint.pad-numbering`. Without that
sentence the XT30 symbol could only fail (the first run's verifier failed it for exactly this). knowledge's loader
refuses `mayBeUndeterminable` on an item with `needsDatasheet: false` (only a fact that must come from a document
can be missing from it), so `model3d.rotation` (judged against the footprint's own marking) cannot be flagged.

The first run's 111 records: failing checks were mostly pad-size (29), pad-pitch (22), pin1-marking (16). Of those,
only XT30's pad-numbering / pin1-marking / pin-map were "the documents do not say"; the pad-size and pad-pitch ones
were capacitor catalogues without a land pattern (a calculation is the house method) and real errors.

### Brief, tools, check

- The dossier labels flagged items `[may be undeterminable]` after the existing first label (the demo's regex still
  matches). `verifierBrief` adds rule 6 (only when the checklist has a flagged item): when to use it, what `observed`
  must contain, what it is not for (a fact a document settles, a fact that does not apply, an unreadable page — crop
  it with `datasheet_page`), and what happens to the item. Step 1 now mentions `datasheet_page`'s text and `crop`.
- `verification_submit` accepts `checks[].undeterminable`; `library_verify` / `verification_submit` set `isError`
  only for `fail`. `collect` lists the unsettled checks separately and tells the generator to store a document that
  settles them if one exists, else the item is done. `library_status` shows the list; `library_outstanding` lists
  unsettled items apart from the ones that still need work (`data.unsettled`); `status_report` lists them.
- `verification.status`: an item below the minimum whose status has `unsettled` is a **warning** `unsettled`
  ("…; an independent verifier found every other checklist item right, but no stored document settles <id> (<what
  was searched>)… The design may use it: <ids> must be checked in person on the first article (<record id>)."). It
  takes precedence over an owner waiver of the same item. `data.belowMinimum[].unsettled` lists the ids. The
  `below-minimum-status` remedy no longer mentions the owner; it explains the unsettled path.
- Up to and including the `library` stage (`STAGE_IDS` order) the check works without `kicad/lib/lock.json`: the
  report comes from `concept/bom.json` (an error `missing-bom` when neither exists); later stages (and unknown stage
  ids) still require the lock (`missing-lock`). `kindsForStage("library")` = symbols, footprints and models.

### `library.coverage`

Error codes: `missing-bom`, `empty-bom`, `missing-record` (an IPN of the BOM without a part record), `missing-item`
(a symbol, footprint or model named by the record or referenced by its footprint is not in the library), `no-model`
(no model at all and the footprint is not mechanical — `footprintClasses` `mechanical-footprint`), and once the lock
exists `part-not-locked`, `not-locked`, `lock-out-of-date` (locked hash ≠ the library's current hash). Every
message starts with `part <IPN>`. Board features and power symbols are no BOM part and are not required.

### A part's 3D model is the record's or its footprint's

65 of the first run's 72 part records name no `model3d`: their footprints reference
`${KIPRJMOD}/lib/3d/<footprint>.step` (the house convention). `itemsOf(record)` returned no model for them, so the
report never required those models to be verified, and `syncProjectLibrary` never copied them (the lock had 5
models; every one of the 29 `library.lint` errors at the schematic was `lib.footprint.model-missing`). Now parts'
`partItems(parts, record)` adds the models the footprint references, and the report (`model3d` slot: the record's
model first), `outstanding`, `library_status { ipn }`, `library.coverage` and `assess` use it. `assess` counts a part
as a user of a model when its footprint references it, so the model's dossier lists that part's datasheets.

### For the integrator (harness v2)

1. `createChecks(v)` returns both checks; the library stage's list (`library.lint`, `verification.status`,
   `library.coverage`) in `packages/harness/src/stages.ts` matches the ids.
2. Library-stage tools: `library_verify`, `library_status`, `library_outstanding`, `status_report`, plus parts'
   `library_sync`, `datasheet_read`, `datasheet_page`, and the kicad-lib authoring tools. `library_sync` at the end
   writes the lock that `library.coverage` then compares.
3. Decide whether `kindsForStage("schematic")` should keep requiring symbols now that the library stage verified
   everything before (it is harmless: the library stage already brought them to the minimum).
4. The waiver route (`POST /api/projects/:p/waivers`, harness `waiveLibraryItem`) can be retired from the UI;
   this package still reads existing waivers.

### Issues for other owners (unsettled)
- report / web: both already read `StatusReport.unsettled` (report `sections-process.ts` "check-unsettled", web
  `src/unsettled.tsx`, built concurrently). Two details for web: an `unsettled` check issue is not a waiver candidate
  (`waivers.tsx` offers only `below-minimum-status` / `owner-waiver`, which is right), and the attestation form may
  now grant `prototype-proven` to an unsettled draft, so it should show the unsettled checks the person confirms.
- knowledge: `describeChecklist` (`src/sections.ts`, used by `kb_checklist` and the `checklist.*` sections) does
  not show `mayBeUndeterminable`; a "(may be undeterminable)" marker there would match the dossier.
