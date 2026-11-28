# Spec: parts

Wave 2 · owns `packages/parts/` · package `@eisler/parts` · depends on `@eisler/contracts`, `@eisler/kicad-core`,
`@eisler/kicad-runner`, `@eisler/store`, `@eisler/knowledge`.

Third-party dependencies: none (Node built-ins: `node:sqlite`, global `fetch`, `child_process` for poppler).
Tests: vitest, node environment. Wave-1 packages are built — code against
`docs/notes/{kicad-core,kicad-runner,store,knowledge}.md`.

## Purpose

The parts database and library management (PLAN §5): text part records in the library git repository, the internal
part number scheme, a generated SQLite index for searching, usage history and the bias toward parts already in the
library, **evidence-backed** cost, availability and datasheets (everything fetched is stored with its URL, time and
hash), the structured change log, the project BOM, and the project-local library snapshot that KiCad consumes. It
also provides the agent tools for selecting and creating parts.

It does **not** author symbols/footprints/models (kicad-lib) and does not decide release status (verification); it
reads status files and reports them.

## Public API

```ts
import type { PartRecord, PartClass, UsageEntry, LibraryLock, LibraryChange, LibraryItemRef, LibraryItemStatus, ReleaseStatus,
  AgentIdentity, CheckDefinition, ToolPackage, LibraryPaths, ProjectPaths, VersionStore, SourceRef, FetchEvidence, Offer,
  ProjectBom, LibraryService, StatusReport } from "@eisler/contracts";
import type { KicadRunner } from "@eisler/kicad-runner";

export interface PartsOptions {
  library: LibraryPaths;
  versions: VersionStore;                 // of the library repository (already init()ed by store.initWorkspace)
  kicad: KicadRunner;                     // netlist for parts.bom-match and release usage
  suppliers?: readonly SupplierProvider[]; // default [webFetchProvider()]
  fetch?: typeof fetch;                   // injectable for tests
  now?: () => Date;
}
export function openParts(options: PartsOptions): Promise<Parts>;

/** Where prices, stock and documents come from. Every result carries stored evidence. */
export interface SupplierProvider {
  readonly id: string;                                                                   // "web-fetch", later "nexar", "digikey"
  /** Retrieves a URL and returns the response; parts stores it as evidence. Providers that cannot fetch arbitrary URLs omit it. */
  fetch?(url: string, signal?: AbortSignal): Promise<{ status: number; contentType: string; body: Uint8Array }>;
  /** Looks a part up by manufacturer part number. API providers implement it; `web-fetch` does not. */
  lookup?(query: { manufacturer?: string; mpn: string; quantity: number }, signal?: AbortSignal):
    Promise<{ raw: { url: string; status: number; contentType: string; body: Uint8Array }; offers: Omit<Offer, "evidence" | "seenAt">[] }>;
}
export function webFetchProvider(options?: { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number; userAgent?: string }): SupplierProvider;

export interface Parts {
  // ── part numbers ──
  genericIpn(spec: GenericSpec): string;                         // pure; see scheme
  nextIpn(cls: PartClass): Promise<string>;                      // "ICS-00013"

  // ── records ──
  get(ipn: string): Promise<PartRecord | undefined>;
  list(): Promise<PartRecord[]>;
  /** Creates or updates a record, appends to changelog.jsonl, commits. Idempotent: identical content → no commit. */
  save(record: Omit<PartRecord, "schema" | "createdAt" | "createdBy"> & Partial<Pick<PartRecord, "createdAt" | "createdBy">>, by: AgentIdentity, context?: { project?: string }): Promise<{ record: PartRecord; changed: boolean; commit: string | null }>;
  /** THE way any library file gets committed: one changelog line + one commit for the given paths. Used by kicad-lib tools (through app) and verification. */
  recordChange(change: Omit<LibraryChange, "at" | "commit">, paths: readonly string[]): Promise<string | null>;
  changelog(options?: { subject?: string; limit?: number }): Promise<LibraryChange[]>;

  // ── search / reuse ──
  search(query: PartQuery): Promise<PartCandidate[]>;            // ranked; existing parts first
  usage(ipn: string): Promise<UsageEntry[]>;
  recordUsage(entry: Omit<UsageEntry, "at">): Promise<void>;     // idempotent per (ipn, project, event, release)
  statusOf(ipn: string): Promise<{ lowest: ReleaseStatus; items: LibraryItemStatus[] }>;   // reads library/status/**; missing file = draft

  // ── evidence ──
  /** Fetches through a provider, stores body + FetchEvidence under library/evidence/, commits. Same body (sha256) → same record. */
  fetchEvidence(url: string, options?: { provider?: string; signal?: AbortSignal }): Promise<FetchEvidence>;
  evidence(id: string): Promise<FetchEvidence | undefined>;
  evidenceText(id: string): Promise<string>;                     // HTML → text, PDF → pdftotext, text as is
  /** Adds an offer to a part source. Refuses unless the evidence exists, its snapshot hash matches and `quote` occurs in its text. */
  addOffer(ipn: string, mpn: string, offer: Omit<Offer, "seenAt">, by: AgentIdentity): Promise<PartRecord>;
  /** Result of re-checking an offer now: evidence present, snapshot unaltered, quote found, age. */
  verifyOffer(offer: Offer): Promise<{ ok: boolean; problems: string[]; ageDays: number }>;

  // ── datasheets ──
  /** Downloads (through fetchEvidence) or copies a file into library/datasheets/<manufacturer>/<mpn>.pdf, writes .meta.json, commits; dedupes by sha256. */
  addDatasheet(input: { manufacturer: string; mpn: string; url?: string; file?: string }, by: AgentIdentity): Promise<SourceRef>;
  datasheetText(ref: SourceRef, pages?: { from: number; to: number }): Promise<{ page: number; text: string }[]>; // pdftotext -layout
  datasheetPageImage(ref: SourceRef, page: number, outFile: string, dpi?: number): Promise<string>;              // pdftoppm -png

  // ── index ──
  rebuildDatabase(): Promise<{ parts: number }>;                 // library/db/parts.sqlite from the text records; node:sqlite
  close(): Promise<void>;
}

export type GenericSpec =
  | { class: "RES"; package: string; resistanceOhm: number; tolerancePct: number; powerW?: number; tcrPpm?: number }
  | { class: "CAP"; package: string; capacitanceF: number; tolerancePct: number; voltageV: number; dielectric: string };
export interface PartQuery { text?: string; class?: PartClass; parameters?: Record<string, number | string | { min?: number; max?: number }>; package?: string; limit?: number }
export interface PartCandidate { record: PartRecord; score: number; why: string[]; status: ReleaseStatus; usageCount: number; lastUsed?: string }

// ── project side ──   (ProjectBom / BomLine are contracts types)
export function buildBom(parts: Parts, selection: { ipn: string; quantity: number; refs?: string[]; note?: string }[], options: { project: string; quantityBuilt: number }): Promise<ProjectBom>;
export function syncProjectLibrary(parts: Parts, project: ProjectPaths, input: { ipns: readonly string[]; extraItems?: readonly LibraryItemRef[] }): Promise<{ lock: LibraryLock; changed: string[] }>;
export function readLock(project: ProjectPaths): Promise<LibraryLock | undefined>;
/** After `release_build`: writes release/<revision>/bom/bom.json from the schematic and records `released` usage. */
export function recordRelease(parts: Parts, project: ProjectPaths, revision: string): Promise<{ bom: ProjectBom; recorded: number }>;
export function libraryService(parts: Parts, statusReport: (project: ProjectPaths) => Promise<StatusReport>, attest: LibraryService["attest"]): LibraryService;

export function createChecks(parts: Parts): CheckDefinition[];   // parts.selection, parts.bom, parts.bom-match, parts.library-sync, parts.usage-recorded
export function createToolPackage(parts: Parts): ToolPackage;
```

## Part numbers (PLAN §5.2)

- Generic: `RES-<package>-<value>-<tol>[-<power>][-<tcr>]`, `CAP-<package>-<value>-<tol>-<voltage>-<dielectric>`.
  - `<value>`: IEC 60062 RKM code, three significant digits, multiplier letter in place of the decimal point:
    `10R0`, `4K70`, `100K`, `1M00`; capacitors `4P70`, `100N`, `4U70`, `100U`. Values that need more than three
    significant digits are rejected with a clear error (extend the scheme deliberately, not silently).
  - `<tol>`: IEC 60062 letter — `B` 0.1 %, `C` 0.25 %, `D` 0.5 %, `F` 1 %, `G` 2 %, `J` 5 %, `K` 10 %, `M` 20 %.
  - `<voltage>`: `6V3`, `16V`, `50V`; `<dielectric>`: `C0G`, `X7R`, `X5R` …; `<package>`: imperial chip code `0402`.
  - Class defaults (omitted from the IPN): resistor power = standard for the package, TCR 100 ppm. Non-default →
    suffix `-0W25`, `-25PPM`.
  - `genericIpn` is pure and total over valid specs; `parseGenericIpn` (internal, tested) inverts it. The value
    code agrees with knowledge's `iec.value-code` rule (scope `part-number`); a test applies that rule's pattern.
- Specific: `<CLASS>-<nnnnn>` from `nextIpn`. Writes are serialised (write tools run one at a time) and the record
  file is created with an exclusive flag, so a number is never reused.
- Mounting holes and other mechanical items are ordinary `MEC-…` parts whose datasheet is a mechanical drawing.
- A record's `value` is the schematic value text (`10k`, `100n`, `TPS25750D`), `parameters` holds SI numbers
  (`resistance: 10000`, `tolerance: 0.01`, `voltageRating: 50`).

## Behaviour that matters

- **Records are the truth; SQLite is disposable.** `library/db/parts.sqlite` (tables `parts`, `sources`,
  `parameters`, `usage`) is rebuilt when missing or older than any record, using `node:sqlite` (built in; no native
  npm module, which matters on the Pi). Deleting it loses nothing.
- **Every change is a commit plus a changelog line.** `save`, `recordChange`, `fetchEvidence`, `addOffer`,
  `addDatasheet` append to `changelog.jsonl` and commit the affected paths through the library `VersionStore` with
  the agent identity (`commit({ message, paths, author })`; store adds role/model trailers). The changelog line is
  written with `commit: null` (it is inside the commit it describes); `changelog()` fills `commit` by matching
  lines to `versions.log({ path: "changelog.jsonl" })` in order. The library's first commit and first changelog
  line are written by `store.initWorkspace`.
- **Reuse bias** (PLAN §5.3). `search` scores: hard filter on class and on parametric fit (a requested 1 % resistor
  is satisfied by 0.5 %; a requested 25 V capacitor by 50 V; record what was relaxed in `why`), then
  `score = fit + statusWeight + usageWeight` with status `production` > `prototype-proven` > `datasheet-verified` >
  `draft`, and usage = log-scaled count plus a recency bonus. Lifecycle `not-recommended`/`obsolete` sorts last and
  says so.
- **Creating a part** (`parts_create`): for generics, compute the IPN; if the record exists, return it (reuse, no
  new part). For specifics, run `search` with the given MPN and parameters first; if any candidate fits, refuse
  unless `creationNote` is given, and store the note. A record may reference a symbol/footprint/model that does not
  exist yet (status `draft`); `parts.library-sync` will fail until they do.
- **Evidence (owner requirement: cost and availability before schematic, for real).** Nothing about price, stock or
  a datasheet is accepted from the model's memory.
  - `fetchEvidence(url)` asks the provider to retrieve the URL (only `http:`/`https:`; private and loopback
    addresses are refused unless `EISLER_ALLOW_LOCAL_FETCH=1`, which tests and the demo set), caps the body
    (default 25 MB), and stores `library/evidence/<id>.<ext>` + `<id>.json` (`FetchEvidence`: url, retrievedAt,
    sha256, content type, HTTP status, provider). `id` = `E-` + first 16 hex of the sha256, so fetching the same
    bytes twice yields one record with the latest `retrievedAt` appended to a `seen` list in the JSON (not a
    second file). A non-2xx response is stored too and returned as an error result that says so — a blocked page is
    evidence of a blocked page, not of a price.
  - An `Offer` needs `evidence` (the id) and `quote`: text copied from the stored page that shows the price (and
    stock if claimed). `addOffer` and `verifyOffer` confirm that the evidence record and snapshot exist, the
    snapshot's sha256 still matches, the HTTP status was 2xx, and `quote` occurs in `evidenceText(id)` (comparison
    insensitive to whitespace runs and typographic quote marks, as knowledge's `checkQuote` does). `seenAt` is set
    from the evidence's `retrievedAt`, never from the caller.
  - API providers (`lookup`) return offers together with the raw response; parts stores the response as evidence
    and uses the provider-supplied quote. None exists today (PLAN D3).
  - **There is no search tool.** The agent must supply a URL (a manufacturer product page, a distributor product
    page it can construct from an MPN). Distributor sites may refuse automated requests; the tool reports the
    status honestly and `parts.bom` then fails, which is the intended outcome when nothing could be verified.
- **Datasheets** are downloaded with `addDatasheet({ url })` (through `fetchEvidence`; the response must be a PDF —
  check the `%PDF` magic, not the content type) or copied from a file the owner supplied, stored once per
  manufacturer/MPN at `library/datasheets/<manufacturer>/<mpn>.pdf` with a `.meta.json` (evidence id, url, sha256),
  and committed. `SourceRef.document` is the library-relative path and `SourceRef.sha256` the file hash. Text and
  page images come from poppler (`pdftotext`, `pdftoppm`; present on the dev host, installed by deploy on the Pi).
- **Project snapshot** (`syncProjectLibrary`, PLAN §5.6): for the given IPNs **and `extraItems`** (items that
  belong to no part — power symbols `GND`, `+5V`, `PWR_FLAG`), compose `kicad/lib/eisler.kicad_sym` with
  `composeSymbolLibrary(symbolNodes(…))` from kicad-core, copy footprints to `kicad/lib/eisler.pretty/`, models to
  `kicad/lib/3d/`, upsert `eisler` entries in `kicad/sym-lib-table` and `kicad/fp-lib-table` with
  `${KIPRJMOD}/lib/…` URIs (`upsertLibTableEntry`), write `lock.json`. Item hashes in the lock are
  **`libraryItemHash` / `itemNodeHash` from kicad-core** for symbols and footprints and `sha256File` for models —
  the same function verification uses, so "locked hash ≠ library hash" means the content really differs. Extra
  items already in the lock are kept when the tool is called again without them only if the schematic still uses
  them (read `lib_id`s from `kicad.netlist()` components plus power symbols listed in the previous lock);
  otherwise snapshot items no longer used are removed. Idempotent. Symbols placed in a schematic use
  `lib_id "eisler:<Symbol>"`, footprints `eisler:<Footprint>`.
- **Release** (`recordRelease`): reads `release/<revision>/manifest.json` (contracts `ReleaseManifest`; error if
  missing), takes components from `kicad.netlist(project.kicadSchematic)` (`fields.IPN`, refs, DNP excluded),
  builds the released `ProjectBom` with current offers and statuses, writes `release/<revision>/bom/bom.json`, and
  appends one `released` usage entry per IPN with `release: revision`. Idempotent per revision.

## Checks

| Id | Stage | Passes when |
|---|---|---|
| `parts.selection` | concept | `concept/<feature>/components.json` is a `ConceptComponent[]`; every `ipn` names an existing record with at least one source that has a stored datasheet and an offer for which `verifyOffer` is ok |
| `parts.bom` | concept-integration | `concept/bom.json` is a valid `ProjectBom`; every line has an existing record, a source with a stored datasheet (file present, hash matches), and an offer that `verifyOffer` accepts and that is at most 30 days old — **an offer without evidence, with a missing or altered snapshot, or whose quote is not in the snapshot is an error**; totals recomputed and equal; new parts carry a `creationNote` when alternatives existed |
| `parts.bom-match` | schematic | from `kicad.netlist()`: every component that is in the BOM (`in_bom`) has an `IPN` field naming an existing record, and the set of IPNs covers the approved `concept/bom.json` (extra parts are warnings, missing parts errors). A netlist that cannot be produced is `status: "error"` |
| `parts.library-sync` | schematic onward | `lock.json` exists; every locked item file in `kicad/lib/` has the locked hash; every IPN used has all its items present; every `lib_id` in the schematic resolves to a symbol in the snapshot |
| `parts.usage-recorded` | release | for the newest release manifest: `release/<revision>/bom/bom.json` exists and a `released` usage entry with that `release` exists for every line |

## Tools (`createToolPackage`)

| Tool | Effect | Summary |
|---|---|---|
| `parts_search` | read | query → ranked candidates with status, usage, why |
| `parts_get` | read | record + item status + usage + each offer's verification state |
| `parts_create` | write | generic spec or specific part → record (reuse rules above) |
| `parts_add_source` | write | add an interchangeable manufacturer + MPN |
| `source_fetch` | write | `{ url }` → stores evidence, returns its id and the page text (truncated, with the full text's path). Declared `write` because it commits to the library; offered to the generator only |
| `parts_add_offer` | write | `{ ipn, mpn, distributor, unitPrice, currency, quantity, stock?, evidence, quote }` — refused without valid evidence |
| `datasheet_add` | write | from URL (downloaded and stored) or a project file → library datasheet |
| `datasheet_read` | read | text of pages |
| `datasheet_page` | read | page rendered as an image (for pin tables and land-pattern drawings) |
| `bom_build` | write | selection → `concept/bom.json` (also records `selected` usage) |
| `library_sync` | write | `{ ipns?, extraSymbols? }` → snapshot the library items into the project (default IPNs: the BOM's) |
| `parts_record_release` | write | `{ revision }` → `recordRelease` |
| `library_changelog` | read | recent library changes |

All write tools are idempotent and rely on the harness running them one at a time.

## Contracts used

`PartRecord`, `PartSource`, `Offer`, `FetchEvidence`, `PART_CLASSES`, `UsageEntry`, `LibraryLock`, `LibraryChange`,
`LibraryItemStatus`, `ReleaseStatus`, `lowestStatus`, `ProjectBom`, `BomLine`, `ConceptComponent`,
`ReleaseManifest`, `LibraryService`, `VersionStore`, `SourceRef`, `CheckDefinition`, `EislerTool`, `KICAD_FORMAT`,
`EISLER_LIB_NICKNAME`, `PART_FIELDS`, workspace paths (`LibraryPaths.evidence`).

## Acceptance (library and project repositories created under `packages/parts/.tmp/` with `store.initWorkspace`)

1. `genericIpn`: 10 kΩ 1 % 0603 → `RES-0603-10K0-F`; 4.7 kΩ 5 % 0402 → `RES-0402-4K70-J`; 100 nF 10 % 50 V X7R
   0603 → `CAP-0603-100N-K-50V-X7R`; 4.7 µF → `4U70`; round-trips through the parser; 10.25 kΩ is rejected.
2. `save` twice with identical content commits once; the changelog has one more line; `versions.log()` shows the
   agent role.
3. With three resistor records of differing status and usage, `search` ranks the used, higher-status one first and
   explains why; `parts_create` for a fitting specific part is refused without `creationNote`.
4. **Evidence.** Against a local HTTP server started by the test (with `EISLER_ALLOW_LOCAL_FETCH=1`):
   `source_fetch` stores body and record and commits them; `parts_add_offer` with a quote present in the page is
   accepted; with a quote not in the page, an unknown evidence id, or evidence of a 403 response it is refused;
   after the snapshot file is edited by hand `parts.bom` fails that line; an offer made to look 31 days old fails;
   `datasheet_add` from the server's PDF stores it with the right hash and refuses an HTML response.
5. `syncProjectLibrary` on two parts plus `extraItems: [{ kind: "symbol", name: "GND" }]`, with symbol/footprint
   files copied from the stock corpus *as test fixtures*, produces a `kicad/lib/` that `kicad.symbolSvg` and
   `kicad.footprintSvg` accept, lib tables with `eisler` entries, and a lock listing the power symbol; running it
   again changes nothing; lock hashes equal `libraryItemHash` of the library files; `parts.library-sync` passes and
   fails after one snapshot file is edited.
6. `recordRelease` against a fixture release manifest and a small schematic writes `bom/bom.json` and the usage
   entries; `parts.usage-recorded` passes, and fails for a newer manifest without them.
7. `rebuildDatabase` after deleting `db/parts.sqlite` restores search results; `datasheetText` and
   `datasheetPageImage` work on a PDF fixture.

## Out of scope

Symbol/footprint/model authoring and facts (kicad-lib); verification records, status transitions, the status report
(verification — `libraryService` receives those as functions); distributor API providers and any search engine
(the `SupplierProvider` interface is the extension point); stamping fields on schematic symbols (kicad-sch reads
the record through a function app passes it); KiCad database libraries (`.kicad_dbl`).
