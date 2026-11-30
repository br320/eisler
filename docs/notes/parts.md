# parts — notes

Package `@eisler/parts` (`packages/parts/`). Depends on contracts, kicad-core, kicad-runner, store, knowledge (test
only). No third-party dependency; uses `node:sqlite`, global `fetch`, and poppler (`pdftotext`, `pdftoppm`) through
`child_process`. Status: spec implemented; the seven acceptance items pass; review findings resolved as listed in
`docs/reviews/parts.md` ("Resolution").

Build `npx tsc -b packages/parts` · test `npx vitest run packages/parts` (8 tests, ~15 s; 7 need KiCad 10 and the
stock corpus for fixtures and are skipped without them). Poppler: `pdftotext`, `pdfinfo`, `pdftocairo` (all in
`poppler-utils`).

**Harness v2 (2026-11-30)** — see "Datasheet page economy and part models" at the end: `datasheet_page` returns the
page text plus a 1400 px grayscale image with `crop` / `dpi` / `image` / `color`, and `partItems` /
`syncProjectLibrary` now include the 3D model a part's footprint references.

## What exists

| File | Holds |
|---|---|
| `src/ipn.ts` | generic part numbers: `genericIpn`, `parseGenericIpn`, `valueCode`, `genericRecordFields`; specific numbers |
| `src/parts.ts` | `openParts` → `Parts`: records, changelog/commit, search, usage, status, evidence, offers, datasheets, index |
| `src/database.ts` | the generated SQLite index (`parts`, `sources`, `parameters`, `usage`) |
| `src/suppliers.ts` | `SupplierProvider`, `webFetchProvider`, `assertFetchableUrl` (address rule) |
| `src/text.ts` | HTML → text, quote normalisation, poppler calls |
| `src/project.ts` | `buildBom`, `syncProjectLibrary`, `readLock`, `recordRelease`, `libraryService`, `schematicUse`, `schematicComponents` |
| `src/checks.ts` | `createChecks` — the five `parts.*` checks |
| `src/tools.ts` | `createToolPackage` — the fourteen agent tools (the spec's thirteen plus `source_text`) |
| `test/parts.test.ts`, `test/fixtures.ts` | acceptance list; local HTTP server, PDF builder, stock-corpus fixtures, schematic writer |

## Public API, one example each

```ts
import { openParts, genericIpn, parseGenericIpn, buildBom, syncProjectLibrary, readLock, recordRelease,
  libraryService, createChecks, createToolPackage, webFetchProvider } from "@eisler/parts";

const parts = await openParts({ library, versions: openVersionStore(library.root), kicad });   // throws if the library has no commit

genericIpn({ class: "RES", package: "0603", resistanceOhm: 10_000, tolerancePct: 1 });          // "RES-0603-10K0-F"
genericIpn({ class: "RES", package: "0402", resistanceOhm: 0 });                                // "RES-0402-0R00" (jumper: no tolerance segment)
genericIpn({ class: "CAP", package: "0402", capacitanceF: 0.5e-12, tolerancePct: 5, voltageV: 50, dielectric: "C0G" });   // "CAP-0402-0P50-J-50V-C0G"
parseGenericIpn("CAP-0603-100N-K-50V-X7R");                                                     // the GenericSpec
await parts.nextIpn("ICS");                                                                     // "ICS-00001"

await parts.save({ ipn, class: "ICS", generic: false, description, value, parameters, symbol: "TPS25750D",
  footprint: "QFN-38…", sources: [{ manufacturer, mpn }], lifecycle: "active" }, by, { project: "demo" });
                                                           // → { record, changed, commit }; identical content → changed false, no commit
await parts.get(ipn); await parts.list();
await parts.recordChange({ action: "update", subject: "symbols/R", summary: "pin length", by }, [fileOrDir]);
                                                           // one changelog line + one commit; null when the paths are clean
await parts.changelog({ subject: ipn, limit: 20 });        // LibraryChange[] oldest first, `commit` filled in

await parts.search({ class: "RES", package: "0603", parameters: { resistance: 1e4, tolerance: 0.01 }, text: "yageo" });
await parts.alternatives(record);                          // records with the same MPN, or same class + fitting parameters
await parts.recordUsage({ ipn, project: "demo", quantity: 4, refs: [], event: "selected" });
await parts.usage(ipn);
await parts.statusOf(ipn);                                 // { lowest, items: LibraryItemStatus[] }
await parts.itemStatus({ kind: "symbol", name: "GND" }); parts.itemFile(item); await parts.itemHash(item);

const ev = await parts.fetchEvidence("https://…", { by }); // StoredEvidence (= contracts FetchEvidence, `seen` filled); non-2xx is stored and returned too
await parts.evidence(ev.id); await parts.evidenceText(ev.id);
await parts.addOffer(ipn, mpn, { distributor, unitPrice: 0.012, currency: "USD", quantity: 100, evidence: ev.id, quote: "100 | $0.012" }, by);
await parts.verifyOffer(offer, { mpn });                   // { ok, problems[], ageDays }; with the source, the page must name its MPN
await parts.addDatasheet({ manufacturer, mpn, url }, by);  // or { file: "/abs/x.pdf" } → SourceRef { document, sha256 }
await parts.findDatasheet(manufacturer, mpn); await parts.verifyDatasheet(source.datasheet);   // [] when sound
await parts.datasheetText(ref, { from: 3, to: 4 });        // [{ page, text }]
await parts.datasheetText(ref, { from: 3, to: 3 }, { x: 0, y: 0.5, width: 0.5, height: 0.5 });   // text of a region of one page
await parts.datasheetPageImage(ref, 3, "/abs/p3.png");     // PageImage { file, width, height, dpi, bytes, note? }: 1400 px long side, grayscale
await parts.datasheetPageImage(ref, 3, "/abs/p3c.png", { crop: { x: 0.2, y: 0.4, width: 0.6, height: 0.35 }, dpi?, color? });
await partItems(parts, record);                            // symbol, footprint, models: the record's model3d and those its footprint references
await parts.rebuildDatabase(); await parts.close();

const bom = await buildBom(parts, [{ ipn, quantity: 4 }], { project: "demo", quantityBuilt: 25 });   // does not write
const { lock, changed, missing } = await syncProjectLibrary(parts, project, { ipns, extraItems: [{ kind: "symbol", name: "GND" }] });
await readLock(project);
await recordRelease(parts, project, "A");                  // → { bom, recorded }
libraryService(parts, verification.statusReport, verification.attest);   // contracts LibraryService
createChecks(parts); createToolPackage(parts);
```

Conventions a caller must know:

- `PartRecord.symbol` / `footprint` / `model3d` are bare library item names (`R`, `R_0603_1608Metric`), no
  `eisler:` prefix; `save` rejects anything else.
- `parameters` are SI: `resistance` Ω, `capacitance` F, `tolerance` as a fraction (0.01), `voltageRating` V,
  `powerRating` W, `currentRating` A, `tcr` 1/K, `package` text. `genericRecordFields(spec)` produces them.
- Tools return `changed` paths as `library:<path>` for library files and project-relative paths otherwise.

## Decisions and why

- **0 Ω jumpers and sub-1 pF capacitors (wave-2 follow-up).** Resistance 0 → value code `0R00` and no tolerance
  segment (`RES-0603-0R00`, power/TCR suffixes still allowed: `RES-0603-0R00-0W25`). `GenericSpec` for `RES` now has
  `tolerancePct?: number`: ignored for 0 Ω, required otherwise (`genericIpn` / `genericRecordFields` throw
  "tolerancePct is required"). `parseGenericIpn("RES-0402-0R00")` returns a spec without `tolerancePct`;
  `RES-0402-0R00-F` is rejected. `genericRecordFields` of a jumper gives `value: "0R"`, description
  `Resistor 0R jumper <package> <power> W` and parameters `package`, `resistance: 0`, `powerRating` — no
  `tolerance` and no `tcr`, so a search that asks for a tolerance does not match a jumper. Capacitance from 0.1 pF
  to below 1 pF → `0Pnn`, hundredths of a picofarad (`0P50`, `0P10`, `0P15`); below 0.1 pF, or not a multiple of
  0.01 pF, is rejected. Leading-zero codes other than `0R00` and `0P10`…`0P99` stay invalid (0.5 Ω is still
  `500L`). `parts_create.generic.tolerancePct` is no longer required by the schema; the tool refuses a capacitor or
  a non-zero resistor without it.

- **Every commit goes through `recordChange`**, which first asks `versions.isDirty(paths)`: clean paths → no
  changelog line, no commit (this is what makes every write tool idempotent).
- **Crash between write and commit** (durable replay of a write tool). Three rules together repair it:
  (1) `save` with identical content is a no-op only when the record file is clean; when it is uncommitted the
  replayed call commits it through `recordChange` (`create` when `versions.log({ path })` is empty, else
  `update`) and returns `changed: true`. `recordUsage` likewise commits a known entry when `usage.jsonl` is
  dirty. `addOffer`, `addDatasheet`, `parts_create`, `parts_add_source` inherit this through `save`.
  (2) A changelog line left uncommitted stands for a later `recordChange` only when its `subject` and `action`
  equal that change (the replay); then no second line is written. (3) An uncommitted line of a *different*
  change is removed before the new line is appended, so it is never paired with the wrong commit; the interrupted
  change gets its line back when its own call is replayed. "Uncommitted" = lines beyond the number of commits
  that touched `changelog.jsonl` (`VersionStore` cannot show a file at HEAD). Limit: if the interrupted call is
  never replayed, its file stays uncommitted and unlogged until something saves that record again.
- **`changelog()` fills `commit`** by pairing lines with `versions.log({ path: "changelog.jsonl" })` oldest-first.
  This relies on one line per commit; a hand-edited changelog would shift the pairing.
- **Usage is committed but not changelogged.** `recordUsage` appends to `usage/usage.jsonl` and commits it
  (`usage: …`, author `harness`) so the library never stays dirty; the usage log is its own log. Idempotency: a
  `released` entry is written once per (ipn, project, release); a `selected`/`removed` entry is skipped when it
  equals the project's latest selection entry (same event, quantity, refs). So select → remove → select is
  recorded three times, and re-running `bom_build` records nothing.
- **Usage count** (`summariseUsage`) = distinct (project, release) releases + projects whose latest
  selection event is `selected`. Score = fit (10, −0.5 per relaxed parameter, +≤5 for text words matched)
  + 3 × status rank + min(4, log2(1 + count)) + recency (1 within 90 days, 0.5 within a year). A lifecycle other
  than `active` subtracts 1000 and says so in `why`.
- **Parametric fit.** Keys in `tolerance, tcr, esr, rdsOn, dropoutVoltage` are met by a smaller value; keys in
  `voltageRating, powerRating, currentRating` by a larger one; every other number must match within 0.1 %; text
  compares case-insensitively; `{min,max}` is a range. A record without the parameter does not fit.
- **Status is checked against content.** `itemStatus` returns the stored status only when the status file's
  `contentHash` equals the item's current `libraryItemHash` (SHA-256 for a model). No status file, no item file,
  or a different hash → `draft` with empty evidence. parts never writes status files.
- **Evidence id is content-only** (`E-` + 16 hex of the body's SHA-256), so identical bytes from two URLs (typical
  for "access denied" pages) share one record. The top-level fields describe the latest fetch; `seen` keeps
  `{ at, url, httpStatus }` for every fetch. Each fetch commits (the record changed).
- **`seenAt` is trusted only when the evidence knows it**: `verifyOffer` requires `offer.seenAt` to be the
  record's `retrievedAt` or one of its `seen[].at`, so a forged recent time fails. To refresh a price, fetch the
  page again and call `parts_add_offer` again (same distributor + sku + quantity replaces the old offer).
- **The quote must show the numbers** (addition to the spec, see "For the integrator"): besides occurring in
  the stored text, the quote must contain the offer's `unitPrice` as a number (read both as `1,234.50` and
  `1.234,50`; `$0.10` matches 0.1) and, when `stock` is given, the stock as a *separate* written number
  (`stock` must be a whole number ≥ 0). When `unitPrice` equals `quantity`, the value must be written twice
  (the price break in `100 | $0.012` is not a price of 100). A quote may join passages that are apart on the
  page with `…` or `...`; the whole quote is tried first, then every passage must occur (`quoteOccurs`).
- **The evidence must name the part.** `verifyOffer(offer, { mpn })` also requires the MPN to occur in the
  evidence text (case and whitespace insensitive). `addOffer`, `buildBom`, the checks and `parts_get` pass the
  source; `verifyOffer(offer)` alone (the spec's signature) skips this one test.
- **Stock in `parts.bom`.** A line whose offer states a stock below `quantity × quantityBuilt` is an error
  (`insufficient-stock`); an offer that states no stock is a warning (`stock-unknown`, integrator ruling). Its
  message ends "list this line as a gate item" and its `at` is
  `{ path: "concept/bom.json", anchor: { kind: "text", quote: <IPN> } }` (the other `parts.bom` issues carry the
  path only).
- **Which offer prices a BOM line** (`pricedSource`): verified offers are ranked — at most 30 days old with
  stock that covers the need (or no stated stock), then recent but short, then outdated; within a rank the
  preferred source, then the price break that applies. An outdated offer is used only when nothing recent
  exists (and `parts.bom` then reports `offer-stale`). `MAX_OFFER_AGE_DAYS` lives in `src/parts.ts`.
- **A new offer retires the distributor's outdated ones.** `addOffer` drops offers of the same distributor on
  that source that are older than 30 days (their price breaks may no longer exist); the changelog summary says
  how many. Offers of other distributors are untouched. There is still no tool that removes a single offer.
- **Released BOM.** `recordRelease` rewrites `release/<rev>/bom/bom.json` only when the lines' part numbers,
  quantities or refs differ from the file; a re-run after prices changed leaves the released BOM alone. Usage
  entries stay once per (ipn, project, release): a design changed after release is a new revision.
- **Fetch safety.** Only `http:`/`https:`; the host and every redirect hop are resolved and refused when any
  address is loopback, private, link-local, CGNAT, multicast or IPv6 ULA/link-local, unless
  `EISLER_ALLOW_LOCAL_FETCH=1`. Redirects are followed by hand (max 5). Body cap 25 MB, timeout 30 s. DNS rebinding
  between the check and the request is not defended against.
- **Datasheets attach themselves.** `addDatasheet` points every record source with that manufacturer + MPN at the
  stored file (one `save` per record); `parts_create` / `parts_add_source` attach an already stored datasheet.
  Same bytes again → no datasheet commit (only the evidence record gains a sighting).
- **`parts_create` reuse rules.** Generic: the computed IPN exists → returned, nothing created. Specific: a record
  of the same class with the same MPN → returned (this also makes a replayed call idempotent); otherwise fitting
  alternatives without `creationNote` → refused with the list. A *specific* `RES`/`CAP` (shunt, polymer cap)
  always needs a `creationNote`.
- **`library_sync` default parts** are the BOM's plus every IPN already placed in the schematic (the spec says the
  BOM's only; without the union a part placed outside the BOM could never resolve).
- **Snapshot.** `lock.json` is rewritten only when its `parts`/`items` change, so `syncedAt` and `libraryCommit`
  are those of the last real change. `recordHash` = SHA-256 of the record file text. Files in `eisler.pretty/` and
  `3d/` that the lock no longer names are deleted. Items a record names that the library lacks are returned in
  `missing`, left out of the lock, and the tool reports `isError`.
- **The index** is rebuilt when missing, when any record file, class directory or the usage log is newer than it,
  or after any write in this process. It is built beside the target and renamed. Search filters class, package
  and text in SQL and scores the parsed records in TypeScript.
- **`source_fetch`** writes the full page text to `library/.cache/evidence-text/<id>.txt` (git-ignored) and shows
  the first 8 000 characters, or with `find` up to six passages (±500 characters) around that text.
  **`source_text { evidence, find?, offset? }`** (read, not in the spec's tool table) shows passages or an 8 000
  character window of an already stored page without fetching again — real product pages start with thousands of
  characters of menus (observed on ti.com), and the stock and MPN rules need the agent to find the right lines.
- `datasheetText` with `from` beyond the last page returns `[]` (poppler's "Wrong page range" is caught), so
  `datasheet_read` answers "has no page N".

## Differences from the spec

- **Schematic contents come from the files and from `kicad.bom`, not `kicad.netlist()`.** The runner's `Netlist`
  has no DNP or in-BOM flag and no power symbols. So: `schematicUse(project)` parses every `kicad/*.kicad_sch` with
  kicad-core for `lib_id`s, `Footprint` and `IPN` fields (used by `syncProjectLibrary` and `parts.library-sync`);
  `schematicComponents(kicad, project)` runs `kicad.bom` with fields `Reference, Value, IPN, ${DNP}` into
  `.eisler/kicad/parts-components.csv` (used by `parts.bom-match` and `recordRelease`). KiCad itself leaves out
  symbols excluded from the BOM and `#` references. A failed export makes `parts.bom-match` `status: "error"`.
- `Parts` has more members than the spec lists: `library`, `kicad`, `now()`, `alternatives`, `itemStatus`,
  `itemFile`, `itemHash`, `lookupOffers`, `findDatasheet`, `verifyDatasheet`, `libraryHead`; `save` accepts
  `context.summary`; `fetchEvidence` accepts `by` (commit author, default `harness`). `StoredEvidence` is an alias of contracts
  `FetchEvidence` (which now has the optional `seen`); `fetchEvidence` and `evidence` always fill `seen`.
- `syncProjectLibrary` also returns `missing`.
- `parts.bom` additionally fails a line whose price is not an offer recorded on the part (`offer-not-recorded`)
  or that does not repeat its offer (`offer-mismatch`). The creation-note rule applies to specific parts only.
- `recordRelease` throws when a populated BOM component has no IPN, and takes `quantityBuilt` from
  `concept/bom.json` (1 when absent).

## Facts discovered

- `kicad-cli sch export bom` with the default (empty) `--group-by` writes one row per reference; the DNP column
  holds `DNP` or is empty; every field is double-quoted CSV.
- A schematic built with kicad-core `list(…)` — `lib_symbols` holding the library node renamed `eisler:<name>`,
  instances with `lib_id`, `at`, `unit`, flags, `uuid`, properties and `instances` but **no `(pin …)` entries** —
  is accepted by `sch export bom`.
- `composeSymbolLibrary` of stock `R`, `C`, `GND` plus a `.pretty` of two stock footprints is accepted by
  `sym export svg` / `fp export svg` (3 and 2 files).
- `pdftotext` ends every page with a form feed, so splitting on `\f` gives pages; `pdftoppm -singlefile` writes
  exactly `<prefix>.png`.
- `node:sqlite` `DatabaseSync` works on Node 26 without a flag; rows come back as plain objects.

## Verified

- `npx tsc -b packages/parts` clean; `npx vitest run packages/parts` 8 passed: (1) part numbers incl. round trip,
  10.25 kΩ rejected, `RES-0402-0R00` and `CAP-0402-0P50-J-50V-C0G` both ways, 0.05 pF rejected, knowledge's
  `iec.value-code` pattern (it accepts `0R00` and `0P50` as is); (2) save twice → one commit, one line, role in the log;
  (3) ranking, relaxation note, status ignored for changed content, `parts_create` reuse / refusal / note;
  (4) `source_fetch` commit, repeat sighting, offers refused for absent quote, wrong price, unknown id, 403
  evidence, `file:` URL, invented stock, stock not in the quote, price equal to the price break, a page that
  does not name the MPN; `source_text` find; `insufficient-stock`; `stock-unknown` as a
  passing warning with the gate-item wording and the IPN in `at`; a recent offer preferred over an outdated
  cheaper one and outdated same-distributor offers dropped; datasheet stored / HTML refused / repeat is a no-op; `bom_build` idempotent; `parts.bom`
  pass → `offer-stale` at +31 days → fail on an edited snapshot → pass when restored; `parts.selection` fails
  only the part without sourcing; (5) snapshot accepted by KiCad, idempotent, lock hashes = `libraryItemHash`,
  placed power symbol kept, `parts.library-sync` pass → `snapshot-changed`; `parts.bom-match` pass with a warning;
  (6) release BOM (DNP excluded), usage once per revision, `parts.usage-recorded` pass → fail for a newer
  manifest; (7) index rebuilt after deletion, datasheet text and page image, page beyond the end; (8) a `commit` that
  throws once: unrelated change in between keeps its own changelog line, replayed `save` and `recordUsage`
  commit, changelog pairs `create` with the right commit, library clean.
- By hand: `assertFetchableUrl` refuses `127.0.0.1`, `localhost`, `192.168.1.1`, `[::1]`, `169.254.169.254`, `ftp:`.

## Unfinished / known limits

- The builder made no request to the real internet; the critic did (TI datasheet and product page worked).
  Distributor pages may still refuse the default user agent (PLAN D3).
- Sub-1 pF capacitors: the market states their tolerance in absolute terms (±0.05 pF, ±0.1 pF); the scheme has
  only the percentage letters, so the caller gives the percentage (±0.05 pF on 0.5 pF = 10 % → `K`) and a
  tolerance with no letter (±0.1 pF on 0.3 pF = 33 %) cannot be a generic part — make it a specific `CAP-nnnnn`.
- A jumper's maximum resistance and rated current are not in the generic record (`genericRecordFields` cannot
  know them); they are on the source's datasheet only.
- Follow-up 2 (runner flags) not taken: when this was applied kicad-runner had no `excludeDnp` / netlist flags
  yet, and the CSV path works; `schematicComponents` is unchanged.
- A downloaded datasheet is stored twice (evidence snapshot and `datasheets/…pdf`).
- The price rule cannot tell a price from another number in the quote in general (`unitPrice: 100`,
  `quantity: 1`, quote `100 | $0.012` still passes); only the price-equals-break case is caught.
- `lookupOffers` (API providers) is implemented but untested — no provider with `lookup` exists.
- `parts.selection` is asserted only in its failing form; the passing path shares its code with `parts.bom`.
- Dropping an unplaced extra symbol on a later sync, and `libraryService`, have no test.
- Hierarchical designs: `schematicUse` reads every `.kicad_sch` in `kicad/`, including sheets no longer referenced.
- Model files are `.step` only. A footprint's `(model …)` path is not rewritten or checked here.
- Page text of very large PDFs is extracted on every `verifyOffer`; there is no text cache for evidence.
- Currency conversion does not exist: `totals.unitCost` is absent when lines are in different currencies or any
  line has no price.
- No cross-process locking (same as store); the harness runs write tools one at a time.

## Ideas, not built

- A `parts_set_lifecycle` tool (records carry `lifecycle`, nothing changes it except `save`).
- Reuse ratio per project as a metric helper (data is in `ProjectBom.totals`).
- Evidence text cache keyed by evidence id.

## For the integrator

1. **Numbers-in-quote and MPN-in-evidence rules** (decision): `addOffer`/`verifyOffer` refuse a quote that does
   not contain the unit price (and the stock, when given), and evidence that does not name the MPN. It stops a
   real quote being paired with an invented number or another part's page, but an offer whose page only shows a
   reel price ("$35.00 / 5000") cannot be recorded as a per-piece price. `quoteNumberProblems` and the MPN test
   in `src/parts.ts` `verifyOffer` are the two places to relax.
   **Stock rule in `parts.bom`** (ruled): stated stock below the build need is an error, no stated stock stays a
   warning whose message tells the generator to list the line as a gate item (`src/checks.ts` `bomLineIssues`).
   **`source_text`** is a fourteenth tool (read); add it to the stage tool lists next to `source_fetch`, and
   confirm whether the generator can read `library/.cache/evidence-text/<id>.txt` at all.
2. (done) `seen` is in contracts `FetchEvidence`; `StoredEvidence` is now an alias of it.
3. app wiring: `createToolPackage(parts)`, `createChecks(parts)`; give kicad-lib `parts.recordChange` as its
   commit callback; `libraryService(parts, statusReport, attest)` with verification's two functions.
4. Stage tool lists: `datasheet_read` / `datasheet_page` take `document` (the library path from `parts_get`),
   not an IPN.
5. (2026-11-30) `datasheet_page` takes `{ document, page, crop?, dpi?, image?, color? }` and returns text plus a
   grayscale image; it needs `pdftocairo` (poppler-utils). The app doctor checks only `pdftotext`; add `pdftocairo`
   if a host could have one without the other. `library_sync` now also snapshots the models footprints reference.

## Issues for other owners

- **kicad-runner**: `Netlist` components carry neither `dnp` nor an in-BOM flag (kicadxml has
  `<property name="dnp"/>` and `exclude_from_bom`); parts works around it with `kicad.bom`. `kicad.bom` cannot pass
  `--exclude-dnp`.
- **verification**: a status file is honoured only while its `contentHash` equals `libraryItemHash` of the
  current file, so write the hash with that function (and `sha256File` for models); commit status and
  verification files with `parts.recordChange`.
- **kicad-lib**: one symbol per `symbols/<Name>.kicad_sym` whose symbol name equals the file name —
  `syncProjectLibrary` throws otherwise.
- **kicad-sch**: placed symbols must use `lib_id "eisler:<Symbol>"`, a `Footprint` field `eisler:<Footprint>` and
  an `IPN` field; `parts.library-sync` reports any other library nickname as `unresolved-symbol`.

## Wave-4 integration (change made by the app builder, 2026-11-28)

- `library_sync` takes **`extraFootprints`** beside `extraSymbols`: library footprints that belong to no part
  (the footprint of a non-BOM symbol such as a mounting hole). They become `extraItems` of
  `syncProjectLibrary`; like extra symbols they stay in the snapshot while the schematic places a symbol whose
  `Footprint` field names them. Exercised by the app demo: the snapshot holds `MountingHole_2.2mm_M2`, the lock
  lists it, `parts.library-sync` passes, and the status report shows it under `otherItems`.
- `Parts` methods are not bound: pass `parts.recordChange` wrapped in a closure.
- In the demo a BOM line whose offer states no stock gave the `stock-unknown` warning and the gate package
  carried it as a `risk` item, as ruled.

## Concurrent part creation (added 2026-11-28, see `docs/notes/parallel-concept.md`)

`parts_create` runs one call at a time per tool package (claim-or-reuse queue in `createToolPackage`), so two
features creating the same specific part get one record and the second call reuses it. Tested in "ranks the
used…" (two concurrent calls, one `DIO-00003`); the test fails without the queue.

## Datasheet page economy and part models (added 2026-11-30, harness-v2)

### `datasheet_page`

Why: the first run made 356 `datasheet_page` calls returning about 88 MB of base64 images (largest 743 KB): every
call rendered a whole page at 150 dpi, RGB, and nothing else.

Arguments `{ document, page, crop?: { x, y, width, height }, dpi?, image?, color? }`:
- Default: the page's text (`pdftotext -layout`, line ends trimmed, blank runs collapsed, cut at 12 000 characters)
  **and** a grayscale PNG fitted to `PAGE_IMAGE_LONG_SIDE` = 1400 px on its long side (letter: 127 dpi, A4: 119 dpi).
- `crop`: a region as fractions of the page from its top-left corner as shown (rotation applied). The region gets
  the same 1400 px budget, so a quarter page shows about twice the detail; the text is then the region's text
  (`pdftotext -x -y -W -H` at 72 dpi). Validated: each value 0–1, non-empty, inside the page.
- `dpi` (50–600) replaces the fit; an image is capped at `MAX_PAGE_IMAGE_SIDE` = 2000 px on its long side and the
  result says when the resolution was lowered ("crop a smaller region for more detail").
- `image: false`: text only, no rendering. `color: true`: an RGB image (about twice the bytes).
- The result text names the image size, dpi and KB; `data` = `{ document, page, crop?, textLength, file, width,
  height, dpi, bytes }`. A page beyond the end is `isError` "… has no page N".
- `Parts.datasheetPageImage(ref, page, outFile, options?)` now returns `PageImage` (was the path) and takes
  `{ crop?, dpi?, longSide?, color? }`; `Parts.datasheetText(ref, pages?, crop?)` takes a crop for one page.

Measured on stored datasheets (copies in `packages/parts/.tmp/ds/`, script `packages/parts/.tmp/page-check.mts`),
every image looked at with `Read`:

| Page | Before (150 dpi RGB, pdftoppm) | Default now | Crop | Legibility |
|---|---|---|---|---|
| TI TPS55288 p52, VQFN package outline (letter) | 1275×1651, 127 KB | 1080×1397, 127 dpi, 44 KB | bottom view `{0.2, 0.44, 0.6, 0.34}`: 1397×1025, 274 dpi, 57 KB | default: body and lead dimensions readable, GD&T frames and the tiny pin numbers barely; crop: every dimension, tolerance frame and pin number clear |
| TI TPS55288 p53, example land pattern | — | 1080×1397, 50 KB | `{0.1, 0.12, 0.8, 0.45}`: 1394×1015, 205 dpi, 54 KB | crop: all pad dimensions and pin numbers clear |
| Amass XT30PW-M30 p1 (A4) | 1241×1754, 477 KB | 984×1392, 119 dpi, 131 KB | drawings `{0.05, 0.29, 0.4, 0.42}`: 943×1400, 285 dpi, 84 KB | default: PCB layout dims (11.00, 5.00, 2-Ø1.80…) readable; crop confirms no contact number or +/− anywhere |
| GCT USB4105 p1 (A4, `/Rotate 270`, shown landscape) | 1755×1241, 385 KB | 1392×984, 119 dpi, 133 KB | top-left quarter: 1397×988, 239 dpi, 67 KB | default: pin table and PCB layout readable |
| Infineon BSZ024N04LS6 p10 | 1241×1754, 90 KB | 984×1392, 32 KB | — | — |

So a page costs roughly a third of its former bytes by default (fewer pixels: about −35 %; grayscale: about −55 %
of the rest, e.g. XT30 p1 477 → 315 KB RGB at 1400 px → 131 KB gray), and a crop shows more detail than the old
whole page for fewer bytes. `color: true` on TPS55288 p52: 93 KB.
`dpi: 600` on a whole letter page was lowered to 181 dpi (1539×1991, 69 KB). Rendering takes 0.1–0.25 s.

Decision: **grayscale by default.** Datasheet drawings and tables read the same in gray; `color: true` remains for a
page that codes meaning in colour. It needs `pdftocairo` (same `poppler-utils` package as `pdftotext`; the app's
doctor checks only `pdftotext`).

### A part's 3D model; the snapshot holds the footprints' models

- `footprintModelNames(text)` / `footprintModels(parts, footprint)`: the models a footprint references in the
  house form `(model "${KIPRJMOD}/lib/3d/<name>.step")` (kicad-lib's `modelReference`). Stock paths
  (`${KICAD10_3DMODEL_DIR}/…`) and `.wrl` are not library items and are ignored.
- `partItems(parts, record)`: `itemsOf(record)` plus those models (deduplicated). verification uses it for the
  status report, `outstanding`, `library_status { ipn }`, `library.coverage` and the model's users.
- `syncProjectLibrary` adds the models of every footprint it snapshots (parts', extra and still-placed ones);
  `parts.library-sync` requires them in the lock (`item-missing`). A referenced model the library lacks is in
  `missing` and makes `library_sync` an error.
- Found in the first run: 65 of 72 records name no `model3d`; the lock held 5 models and `kicad/lib/3d/` none of
  the other footprints' models, so every `library.lint` error at the schematic (29 in each of 4 rounds) was
  `lib.footprint.model-missing`. One real footprint (`USB_C_Receptacle_GCT_USB4105_16P_TopMnt_Horizontal_Slot0.80mm`)
  references a model the library does not have; it will now show as missing.

### Facts discovered

- `pdftoppm` 22.02 writes RGB PNGs even with `-gray`; `pdftocairo -png -gray` writes real 8-bit grayscale (less
  than half the bytes on datasheet pages). Both take `-r`, `-x/-y/-W/-H` (pixels at `-r`), `-singlefile`.
- `pdfinfo -f N -l N` prints `Page    N size: W x H pts` and `Page    N rot: R`; the size is the unrotated media
  box (GCT's drawings are portrait media with `rot: 270`). A page beyond the end exits 99 with "Wrong page range".
- `pdftotext -r 72 -x -y -W -H` crops in points of the page as shown (rotation applied), like `pdftocairo`.
- Anthropic's vision guide says images whose long edge exceeds 1568 px are scaled down before the model sees them;
  1400 px stays under that.

### Known limits (this change)

- `parts.statusOf(ipn)` (BOM line status, `parts_search` ranking, `libraryService.getPart`) and
  `libraryService.getItem().usedBy` still use `itemsOf`: a model only the footprint references is not in them.
- Region text of a crop is whatever `pdftotext` puts in the box: text crossing the box edge is cut.
- No cache: every call renders again (0.1–0.25 s); render files are named by a hash of the arguments, so a repeat
  overwrites its own file under `.eisler/renders/`.
