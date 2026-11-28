# Spec: verification

Wave 3 · owns `packages/verification/` · package `@eisler/verification` · depends on `@eisler/contracts`,
`@eisler/kicad-lib`, `@eisler/parts`, `@eisler/store`, `@eisler/knowledge`, `@eisler/kicad-runner`.

Third-party dependencies: none. Tests: vitest, node environment. Code against `docs/notes/` for the built
packages. Library files this package writes are committed with `parts.recordChange` (which also writes the
changelog line).

**Revision 3 — the packages this one builds on exist; read their notes before coding.**
- `docs/notes/kicad-lib.md`: use `symbolFacts` / `footprintFacts` / `modelFacts` (`table` + `summary`),
  `pinPadAgreement`, `contentHash`, `lintSymbol` / `lintFootprint` (which also apply the model rules to the
  footprint's model reference), and `symbolClasses` / `footprintClasses` for `knowledge.checklist(kind, classes)`
  (items carry `exempt` and `onlyFor`; do not filter on `needsDatasheet` yourself). Two limits to state in the
  dossier so a verifier is not misled: `modelFacts` size of a leaded part is the **land-pattern extent**, not the
  lead span; and `footprintFacts.summary` reports positions as written (rounded to the pad grid — 0.001 mm after
  the knowledge follow-up). A `not-checked` lint issue blocks promotion like an error.
- `docs/notes/parts.md`: `parts.itemFile(item)`, `parts.itemHash(item)`, `parts.itemStatus(item)`,
  `parts.statusOf(ipn)`, `parts.findDatasheet` / `verifyDatasheet`, `readLock(project)`. **A status file is
  honoured only while its `contentHash` equals `libraryItemHash` of the current file** (`sha256File` for models) —
  write it with `parts.itemHash`. Commit status and evidence files with `parts.recordChange` (it returns null for
  clean paths, so calling it again is safe). `datasheet_read` / `datasheet_page` take the library document path.
  `libraryService(parts, statusReport, attest)` is how the two functions here reach the server.
- `docs/notes/kicad-lib.md` `previewBoard` + `kicad.boardRender` / `boardGlb` is how to render a footprint with
  its model for the dossier (what `model_inspect` does).
- `docs/notes/harness.md`: delegates are offered to the generator only; the delegate conversation gets exactly
  `delegate.tools` (an unknown name is reported, not fatal); `ToolContext.delegatedBy` is filled for every tool
  call a delegate makes. Tool `data` reaches programs through pi durable `details.data`.
- Renders and scratch go to `<library>/.cache/verification/` (git-ignored).

## Purpose

Makes sure symbols, footprints and 3D models are **checked**, and that every item carries a release status that
separates what was verified against a datasheet from what was proven on real hardware (PLAN §5.4). It owns the
verification and attestation records, the status files and the rules for moving between statuses, the independent
verifier agent's tools and brief, and the status report a design gives about everything it uses.

## Public API

```ts
import type { LibraryItemRef, LibraryItemStatus, ReleaseStatus, VerificationRecord, AttestationRecord, EvidenceRecord, VerificationCheck,
  StatusReport, AgentIdentity, SourceRef, CheckDefinition, ToolPackage, LibraryPaths, ProjectPaths, LibraryService } from "@eisler/contracts";
import type { Parts } from "@eisler/parts";
import type { KicadRunner } from "@eisler/kicad-runner";

export interface VerificationOptions { library: LibraryPaths; parts: Parts; kicad: KicadRunner; minimumStatus?: ReleaseStatus /* default "datasheet-verified" */; now?: () => Date }
// content hashes: kicad-lib `contentHash` (= kicad-core `libraryItemHash`; models: SHA-256 of bytes) — the same function parts writes into lock.json
export function createVerification(options: VerificationOptions): Verification;

export interface Verification {
  /** Current status. Recomputes the content hash; a changed item is reported (and persisted) as `draft`. */
  status(item: LibraryItemRef): Promise<LibraryItemStatus>;
  evidence(item: LibraryItemRef): Promise<EvidenceRecord[]>;
  /** What a verifier needs: extracted facts, lint result, symbol↔footprint agreement, the class-specific checklist, renders. */
  dossier(item: LibraryItemRef, options?: { renderDir?: string }): Promise<Dossier>;
  /** Stores a verifier's record and, if it passes every rule, promotes the item to `datasheet-verified`. */
  submitVerification(input: { item: LibraryItemRef; datasheet: SourceRef; checks: VerificationCheck[]; notes?: string; verifier: AgentIdentity; author: AgentIdentity }): Promise<{ record: VerificationRecord; status: LibraryItemStatus; promoted: boolean; refusedBecause?: string[] }>;
  /** A person's attestation (web UI only). Grants `prototype-proven` or `production`. */
  attest: LibraryService["attest"];
  statusReport(project: ProjectPaths): Promise<StatusReport>;
  /** Writes `release/<revision>/status-report.json` (stable JSON) and returns it. Idempotent. */
  writeStatusReport(project: ProjectPaths, revision: string): Promise<StatusReport>;
  /** Items of the given parts that are below `minimumStatus`. */
  outstanding(ipns: readonly string[]): Promise<{ ipn: string; item: LibraryItemRef; status: ReleaseStatus }[]>;
}
export interface Dossier {
  item: LibraryItemRef; contentHash: string; status: LibraryItemStatus;
  facts: import("@eisler/kicad-lib").ItemFacts; lint: import("@eisler/kicad-lib").LintIssue[];
  pairing?: { with: LibraryItemRef; missingPads: string[]; unusedPads: string[] };     // symbol ↔ footprint, footprint ↔ model
  checklist: import("@eisler/knowledge").ChecklistItem[];
  usedByParts: string[]; datasheets: SourceRef[]; renders: string[];
}

export function createChecks(v: Verification): CheckDefinition[];         // verification.status
export function createToolPackage(v: Verification): ToolPackage;          // tools + the `library_verify` delegate
```

## Files (in the library repository; layout from `LibraryPaths`)

```
verification/<kind>/<name>/0001.json     VerificationRecord or AttestationRecord, append-only, numbered
status/<kind>/<name>.json                LibraryItemStatus { status, contentHash, evidence: [record ids], updatedAt }
```

Every write is committed with a changelog line through `parts.recordChange` (action `status` or `create`), so the
library log shows who verified or attested what, and when.

## Status rules (the only code that may change a status)

| Transition | Rule enforced in code |
|---|---|
| any → `draft` | `status()` finds `contentHash(current file)` ≠ `status.contentHash`. Written back with a changelog line "content changed; status reset". Evidence for the old hash stays on disk and is no longer counted. |
| `draft` → `datasheet-verified` | `submitVerification` succeeds only if **all** hold: (1) `verifier.conversationId` is defined and ≠ `author.conversationId`, and `verifier.role` is `library-verifier`; (2) the record's `contentHash` equals the item's current hash; (3) every checklist id for the item (`knowledge.checklist(kind, itemClasses)` — a power symbol or other item class gets the subset that applies to it, which for a power symbol has no datasheet items) appears in `checks` exactly once; (4) every check that `needsDatasheet` has a `source` with a document and a page, and the document's SHA-256 matches a datasheet stored in the library; (5) every check has `pass: true`; (6) `lintSymbol`/`lintFootprint` has no errors; (7) deterministic pairing passes — for a symbol, each part using it has a footprint whose pad numbers cover its pin numbers; for a model, its bounding box fits the footprint's fab outline within tolerance. A failing record is still stored (`verdict: "fail"`), and the item stays `draft` with `refusedBecause` listing the unmet rules. |
| `datasheet-verified` → `prototype-proven` | `attest({ grants: "prototype-proven", … })` with `attestedBy.role === "human"` and a non-empty `statement` naming the board; item must currently be `datasheet-verified` or higher **for the same content hash**. |
| → `production` | `attest({ grants: "production" })`, `attestedBy.role === "human"`; item must be `prototype-proven`. |
| demotion by a person | not in this version beyond the automatic reset; note the request if it comes up. |

No tool offered to a generator can set a status. `submitVerification` is reachable only through the verifier's tool
(`verification_submit`, role `library-verifier`); `attest` only through the server route. This is the "who may set
each" guarantee — test it.

## The verifier agent

`createToolPackage` exports an `AgentDelegate` (contracts) named **`library_verify`** with
`role: "library-verifier"`. A generator calls `library_verify({ kind, name })` when it has authored an item; the
harness runs an independent conversation and returns the outcome.

- `brief(args)`: built only from the dossier (and it stores nothing: the author's identity reaches the verifier's
  tools as `ToolContext.delegatedBy`, which the harness fills for every tool call a delegate makes) — the item's facts table, lint result, pairing result, the checklist
  with *how* to check each item, the paths of the renders, and the datasheet references attached to the parts that
  use the item. It contains nothing from the caller (no rationale, no "this should be fine"). It instructs the
  verifier to read the datasheet pages itself, compare each fact, cite page and figure/table for each check, and
  finish by calling `verification_submit`.
- `tools`: `verification_dossier`, `datasheet_read`, `datasheet_page` (from parts), `sym_inspect`, `fp_inspect`,
  `model_inspect` (from kicad-lib), `kb_checklist`, `kb_read` (knowledge), `view_image`, `verification_submit`.
- `collect(args, ctx, delegate)`: reads the newest record for the item written by that conversation and returns
  the verdict, the failing checks with expected/observed, and the resulting status. If the verifier ended without
  submitting, the result is an error telling the caller the verification did not complete.
- The author identity stored in the record is the *calling* agent (`ctx.caller`); the verifier identity is the
  delegate. Rule (1) above then holds by construction and is still checked.

## Tools

| Tool | Roles | Effect | Summary |
|---|---|---|---|
| `library_verify` *(delegate)* | generator | — | independent datasheet verification of one item |
| `library_status` | all | read | status + evidence summary of an item, or of every item a part uses |
| `library_outstanding` | all | read | items used by the project that are below the minimum status |
| `verification_dossier` | library-verifier | read | the dossier (facts, checklist, renders) |
| `verification_submit` | library-verifier | write | `submitVerification`; the tool fills `verifier` from `ctx.caller` and `author` from `ctx.delegatedBy`, and refuses when `delegatedBy` is absent (it was not called by a delegate) |
| `status_report` | all | read | the project's `StatusReport` |
| `status_report_write` | generator | write | `{ revision }` → `writeStatusReport`: writes `release/<revision>/status-report.json` (release stage) |

## Status report and check

- `statusReport(project)`: from `kicad/lib/lock.json`, with refs from parts' `schematicComponents(kicad, project)`
  (the `kicad.bom` export parts already uses: Reference, Value, IPN, DNP) when a schematic exists and from
  `concept/bom.json` otherwise. It must be **deterministic for unchanged files** apart from `generatedAt` (the
  report's freshness check and the release check compare it): for each part the status
  of symbol, footprint and model with evidence ids, the lowest of them, and `outOfDate` when the locked hash
  differs from the library's current hash. Locked items that belong to no part (power symbols) are reported in
  `otherItems` with the same fields. `counts` covers every item; `overall` = lowest of all, `otherItems` included.
  In the release stage the generator calls `status_report_write({ revision })`, which writes
  `release/<rev>/status-report.json`; the web UI and the report read the live report through `LibraryService`.
- `verification.status` (check): for the stage it runs in, every relevant item is at or above `minimumStatus` —
  symbols in `schematic`; footprints and models in `placement`; everything in `release`. Issues name the item and
  its current status; `outOfDate` snapshot items are errors (re-sync). `otherItems` count as symbols. At `release` the
  check also requires `release/<newest revision>/status-report.json` to exist and to equal a freshly computed
  report apart from `generatedAt`.

## Behaviour that matters

- **Statuses are derived, not trusted.** `status()` always recomputes the content hash with
  `kicad-lib.contentHash`, so editing an item by any path resets it.
- **Evidence is append-only.** Records are never edited or deleted; numbering is per item (`nextId`).
- **Dossier renders** go to `<library>/.cache/verification/…` (git-ignored by the library's `.gitignore` since
  the store follow-up) via kicad-runner; they are regenerated on demand.
- **Model checks are honest about their limits**: the deterministic part compares bounding boxes and origin; pin-1
  orientation of a 3D model is a checklist item the verifier judges from a render of footprint + model.
- All functions are idempotent where that makes sense: submitting the same record content twice stores one record.

## Contracts used

`LibraryItemRef`, `LibraryItemStatus`, `ReleaseStatus`, `statusRank`, `lowestStatus`, `VerificationRecord`,
`VerificationCheck`, `AttestationRecord`, `EvidenceRecord`, `StatusReport`, `LibraryLock`, `LibraryService`,
`AgentDelegate`, `AgentIdentity`, `SourceRef`, `CheckDefinition`, `EislerTool`.

## Acceptance (library repository under `packages/verification/.tmp/`, fixture items built with kicad-lib)

1. A new item reports `draft`. A complete passing record from a verifier with a different conversation id promotes
   it to `datasheet-verified`; the status file, the record, a changelog line and a commit exist.
2. Each refusal rule is exercised once: same conversation as the author; missing checklist item; a check without a
   page; a datasheet hash not in the library; one failing check; a symbol whose part's footprint lacks a pad.
3. Editing the item file resets it to `draft` on the next `status()` and `verification.status` then fails.
4. `attest` with a human identity grants `prototype-proven`; with an agent identity it throws; `production`
   requires `prototype-proven`.
5. `statusReport` for a fixture project with three parts at different statuses and one power symbol returns the
   right `overall`, `counts`, the power symbol under `otherItems`, and one `outOfDate` item after the library copy
   is changed. `writeStatusReport` writes the file; `verification.status` at `release` passes with it and fails
   without it.
7. A power symbol (`flags.power`) is promoted by a record that contains only the checklist items
   `knowledge.checklist("symbol", ["power-symbol"])` returns, none citing a datasheet; the same record for an
   ordinary symbol is refused for missing checklist items.
6. The `library_verify` delegate's parameter schema has exactly `kind` and `name` (no free-text channel from the
   caller to the verifier), and its brief contains the facts table and every checklist id. `verification_submit`
   called with a context lacking `delegatedBy` is refused.

## Out of scope

Authoring or editing items (kicad-lib); part records and datasheet storage (parts); creating the verifier
conversation (harness, from the `AgentDelegate`); the attestation form (web) and its route (server); deciding the
project's minimum status (app config).
