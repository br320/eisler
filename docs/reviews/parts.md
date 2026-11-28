# Review: parts (wave 2)

Independent critic review. Verdict: **pass-with-fixes** — no blocker; dependants can build on it. Four majors
should be fixed or decided before the concept/BOM gate relies on this package.

## What I ran

- `npx tsc -b packages/parts` — clean. `npx vitest run packages/parts` — 7 passed (5.5 s, KiCad 10 present).
- `packages/parts/.tmp/critic/exp1.mjs` against the built package: part-number sweep (E24 + E96 samples over 12
  decades, RES and CAP, round trip); a fresh workspace with stock-corpus fixtures; a `VersionStore` proxy whose
  `commit` throws once (crash between file write and commit); offers with invented stock / mismatched part / price
  equal to another number in the quote; clock moved 44 days; all thirteen tools and five checks called at least once.
- `packages/parts/.tmp/critic/exp2.mjs`: without `EISLER_ALLOW_LOCAL_FETCH`, a real datasheet download
  (`https://www.ti.com/lit/ds/symlink/tlv755p.pdf`, 3 MB, 51 pages) through `addDatasheet`, text and page image,
  a real product page through `fetchEvidence`, `localhost` refusal, `recordChange` for a deleted file,
  `parts.selection` on a part without an offer. (Custom user agent passed; nothing project-specific was sent.)

Works as specified, verified: generic numbers and round trip (621/648 sweep values; the rest are finding 5), save
idempotency, redirect following, evidence dedupe by hash, real PDF download + `%PDF` check + attachment to the
record, poppler text/image, loopback refusal, `recordChange` on a deletion, snapshot accepted by KiCad (builder's
test), checks returning `error` rather than `pass` when they cannot run, actionable error messages throughout.

## Findings

### Major

1. **A crash between writing and committing is never repaired on replay.**
   `save` compares the new content with the file on disk (`src/parts.ts:333`) and returns
   `{ changed: false, commit: null }` when equal; `recordUsage` likewise returns early when the entry is already in
   the file (`src/parts.ts:494-495`). Observed with a `commit` that throws once: after the retried `save` the record
   file is untracked and the library dirty; the next unrelated `recordChange` (an evidence fetch) sees the dirty
   changelog (`src/parts.ts:359`), writes no line of its own and commits — so `changelog()` shows
   `create RES-0603-10K0-F` paired with the *evidence* commit, the evidence fetch has no changelog line, and the
   record is still uncommitted until something next modifies that record. Same for `usage.jsonl` (dirty after the
   replayed `recordUsage`). Durable replay of write tools is exactly this path; `lock.libraryCommit` can then name a
   commit that does not contain the record. Fix direction: in the "identical" branches still call
   `recordChange`/commit when the path is dirty (as `addDatasheet` already does).

2. **Stock (availability) is taken on the model's word and nothing checks it.**
   `verifyOffer` checks the quote and the unit price only (`src/parts.ts:622-623`). Observed: `addOffer` with
   `stock: 9999999` and quote `"100 | $0.012"` (page says "In Stock: 12,500") is accepted and stored. `parts.bom`
   (`src/checks.ts:101-121`) neither requires `stock` nor compares it with `quantity × quantityBuilt`, so a line
   with no stock figure or stock 0 passes. The owner requirement is "cost and availability before schematic";
   the spec says the quote shows "the price (and stock if claimed)". The notes mention stock is unchecked; it
   needs the same number-in-quote rule as price, and the integrator must decide whether `parts.bom` requires
   stock >= build need.

3. **An offer is not tied to the part it prices.**
   Observed: `addOffer("ICS-00001", "TPS25750DRJKR", …)` with evidence and quote from the page of the resistor
   RC0603FR-0710KL is accepted (`src/parts.ts:628-645`). Any stored 2xx page containing some number equal to the
   price backs any part. Requiring the source's MPN to occur in `evidenceText` would close this cheaply. Related,
   weaker: the price rule matches *any* number in the quote (`numbersIn`, `src/parts.ts:172-181`) — `unitPrice: 100`
   with quote `"100 | $0.012"` is accepted (100 is the quantity).

4. **`buildBom` prefers a stale offer over a fresh one, then `parts.bom` fails the line.**
   `pricedSource` (`src/project.ts:121-133`) takes the cheapest offer whose `verifyOffer` is ok; age is ignored.
   Observed: offer at break 100 seen 44 days ago ($0.012) plus a fresh offer at break 1 ($0.10) → `bom_build`
   picks $0.012 and `parts.bom` reports `offer-stale … fetch the page again` although the page was just fetched.
   This is the normal reuse case (a library part carrying several price breaks from an earlier project, the agent
   refreshing one). There is also no way to remove an offer whose price break no longer exists, so such a line can
   stay failing. Fix direction: skip offers older than `MAX_OFFER_AGE_DAYS` in `pricedSource` (fall back to stale
   only when nothing fresh exists) and/or drop stale offers of the same distributor when a new one is added.

### Minor

5. **0 Ω and sub-1 pF generics are rejected.** `genericIpn({ class: "RES", resistanceOhm: 0, … })` → "must be a
   positive number" (`src/ipn.ts:67`); capacitance below 1 pF → "outside the range" (`src/ipn.ts:77`, e.g. 0.5 pF
   C0G). Zero-ohm jumpers are common; today they must be created as specific `RES-nnnnn` parts with a
   `creationNote`. Needs a deliberate scheme decision (e.g. `0R00`), not necessarily code now.
6. **Re-running `parts_record_release` after a rebuilt release does not update usage.** The tool description says
   "Run it again if the release is rebuilt"; `bom.json` is rewritten but `released` entries are once per
   (ipn, project, release) (`src/parts.ts:494`), so changed quantities and removed parts keep their old entries
   (code reading; consistent with the documented idempotency rule). Also a re-run after prices change rewrites the
   BOM of an already released revision.
7. **Power symbols vanish on a second `library_sync` before they are placed.** Observed: `library_sync
   { extraSymbols: ["GND"] }` then `library_sync {}` with no schematic yet → GND removed from snapshot and lock
   (`src/project.ts:256-259`). This follows the spec, but the tool description (`src/tools.ts:361`) does not tell
   the agent that extras must be repeated until placed.
8. **Every downloaded datasheet is committed twice** (`evidence/E-….pdf` and `datasheets/<mfr>/<mpn>.pdf`;
   observed 2 × 3 MB for one TI datasheet), and each repeat fetch adds a commit. The library repository will grow
   quickly on the Pi; consider making the datasheet the evidence snapshot.
9. **`datasheet_read` past the end reports raw poppler output.** `from` beyond the last page throws
   `pdftotext … Wrong page range given … (51)`; the friendly "has no page" branch (`src/tools.ts:325`) is not
   reached. The message is still usable (it names the page count).
10. `source_fetch` on a real manufacturer page: the first 8 000 characters shown are navigation menu; the price
    area is only in the `.cache/evidence-text/<id>.txt` file, which is an absolute library path the agent may not
    be able to read with project-scoped tools. Integrator should confirm the generator can read that path, or the
    tool should accept an offset / search term.

## Notes file

`docs/notes/parts.md` is sufficient for the next builder: API with examples, conventions, differences from the
spec (netlist → `kicad.bom`, extra members, price-in-quote rule) and limits are all stated and matched what I
observed. Missing: the crash behaviour in finding 1 is described as safe ("survives a crash") but is not; the
stale-offer selection (finding 4) is not mentioned.

## For the integrator to decide

- Stock rule for `parts.bom` (finding 2) and MPN-in-evidence rule (finding 3).
- Zero-ohm / sub-pF generic numbers (finding 5).
- Whether the datasheet should be stored once (finding 8).

## Resolution

Fixer pass, 2026-11-28. `npx tsc -b packages/parts` clean; `npx vitest run packages/parts` 8 passed (one new
test, two extended). The critic's `packages/parts/.tmp/critic/exp1.mjs` was re-run against the fixed build; its
output is quoted where relevant.

1. **Crash between write and commit — fixed.** `save` with identical content now commits through `recordChange`
   when the record file is uncommitted (`create` if the file has no commit, else `update`); `recordUsage` commits
   a known entry when `usage.jsonl` is dirty. `recordChange` treats an uncommitted changelog line as its own only
   when subject and action match; a line left by a different change is removed instead of being committed with
   the wrong commit, and returns when that change is replayed. New test "completes a write whose commit never
   happened…" covers crash → unrelated evidence fetch (own line, right commit) → replayed `save` (`create` line
   paired with its commit, file in HEAD, library clean) → the same for `recordUsage`. exp1: "library dirty after
   replay: false … record file in git HEAD? 1". Remaining limit: a call that is never replayed leaves its file
   uncommitted (notes).
2. **Stock on the model's word — fixed in the package; one decision left open.** A claimed `stock` must be a
   whole number shown in the quote as a number separate from the price (`…` may join passages); exp1: "offer
   refused: the quote does not show the stock 9999999". `parts.bom` now fails a line whose stated stock is below
   `quantity × quantityBuilt` (`insufficient-stock`) and warns when the offer states none (`stock-unknown`);
   `buildBom` prefers offers whose stock covers the need. **Still open for the integrator:** whether a missing
   stock figure must be an error (one line in `bomLineIssues`).
3. **Offer not tied to its part — fixed; the weaker point partly.** `verifyOffer(offer, { mpn })` requires the
   MPN in the evidence text; `addOffer`, `buildBom`, checks and `parts_get` pass it. exp1: "evidence … does not
   mention TPS25750DRJKR". Price rule: a price equal to the price break must be written twice, so
   `unitPrice: 100, quantity: 100, quote "100 | $0.012"` is refused. **Still open:** with `quantity: 1` the same
   quote still backs a price of 100 — a written number cannot in general be told from a price without knowing the
   page layout.
4. **Stale offer preferred — fixed.** `pricedSource` ranks recent offers before outdated ones (outdated only when
   nothing recent exists), and `addOffer` drops the same distributor's offers older than 30 days. Tested with the
   clock 31 days on, both across distributors and within one. exp1: "bom line picked: 0.1 2026-07-15".
5. **0 Ω and sub-1 pF generics — still open** (scheme decision for the integrator; recorded in the notes' limits).
6. **Re-run of `parts_record_release` — fixed as documentation plus one behaviour.** The tool text no longer
   promises an update; usage stays once per revision (the spec's rule). The released `bom.json` is now rewritten
   only when part numbers, quantities or refs changed, not when prices did.
7. **Unplaced power symbols dropped — fixed** in the `library_sync` description (behaviour follows the spec).
8. **Datasheet stored twice — still open** (storage layout decision for the integrator; not cheap: the evidence
   id scheme and `SourceRef.document` both depend on the two paths).
9. **Raw poppler error past the last page — fixed.** `pdfPagesText` returns no pages for "Wrong page range";
   `datasheet_read` then says "has no page 900" (tested).
10. **`source_fetch` shows only navigation — fixed with a tool addition.** `source_fetch` takes `find`, and a new
    read tool `source_text { evidence, find?, offset? }` shows passages or a window of a stored page without
    fetching again. Not verified against the live ti.com page in this pass (no internet request was made).
    **Integrator:** add `source_text` to the stage tool lists.

No finding was rebutted.
