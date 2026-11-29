# report — notes

Package `@eisler/report` (`packages/report/`). Depends on `@eisler/contracts`, `@eisler/store`, `marked@18.3.0`
(runtime) and `happy-dom@21.0.4` (one test). No dependency was added. Never runs KiCad or git itself
(`VersionStore.head()` through store is the only repository access).

Build `npx tsc -b packages/report`; test `npx vitest run packages/report` (14 tests in 4 files, about 2 s).

## What exists

| File | Holds |
|---|---|
| `src/types.ts` | `Report`, `Slide`, `Block`, `Provenance`, `ValueSource`, `ReportDeps`, `REPORT_SECTIONS`, `SLIDE_LIMITS` |
| `src/storage.ts` | `readReport`, `writeReport`, `upsertSlide`, `removeSlide`, `mergeSkeleton`, shape checks |
| `src/facts.ts` | `loadFacts`: every project file the skeleton reads, loaded once |
| `src/sections-design.ts` | sections 1–4: brief, concept, parts and cost, proof |
| `src/sections-build.ts` | sections 5, 6, 9: schematic, board, release; `EXPECTED_IMAGES` |
| `src/sections-process.ts` | sections 7, 8, 10, 11: decisions, reviews, how it went, what to check yourself |
| `src/skeleton.ts` | `buildSkeleton` |
| `src/slides.ts`, `src/format.ts` | slide helpers (`generated`, `slideWords`, metric sums), text and number formatting |
| `src/validate.ts` | `validateReport`, `readSourceValue` |
| `src/render.ts`, `src/markdown.ts`, `src/diagram.ts` | `renderReport`; safe markdown; Mermaid flowchart → inline SVG |
| `assets/report.css`, `assets/report.js` | the slideshow's stylesheet and script, copied into `report/assets/` on render |
| `src/checks.ts`, `src/tools.ts` | `report.valid`; the five tools |
| `test/fixture.ts` | `createFixture(name)`: a complete project under `packages/report/.tmp/<name>/` with fake services |
| `test/hardening.test.ts` | the cases from the wave-2 review: self-reference, missing slides, crashed runs, unreadable file, library links |
| `test/followups.test.ts` | plan revision 3: accepted stages, stopped attempts, unreadable analyses, gate rounds and gate feedback |

`assets/` is read at run time relative to the compiled file (`dist/../assets`, and `src/../assets` under vitest), so
it must ship with the package (`"files": ["dist", "assets"]`).

## Public API, one example each

```ts
import * as report from "@eisler/report";
const deps: report.ReportDeps = { analyses, library, minimumStatus: "datasheet-verified" }; // sim + parts/verification services

const fresh = await report.buildSkeleton(project, deps);          // generated slides only; writes nothing
await report.writeReport(project, report.mergeSkeleton(await report.readReport(project), fresh)); // what report_skeleton does
await report.upsertSlide(project, {                               // idempotent by id; second call → { changed: false }
  id: "why-buck-boost", section: "Concept", title: "Why one converter is enough",
  takeaway: "The input range straddles two of the output voltages.",
  blocks: [{ kind: "steps", items: [{ title: "8 V in, 20 V out needs boost" }, { title: "25.2 V in, 5 V out needs buck" }] }],
}, { after: "concept-system" });
await report.removeSlide(project, "metrics-time");                // { changed }
const { indexHtml, assets, changed } = await report.renderReport(project, { library }); // "report/index.html", ["report/assets/report.css", …], files written by this call ([] when current)
const { ok, problems } = await report.validateReport(project, { library, analyses }); // [{ slide: "proof-x", problem: "…" }]; `analyses` adds a problem per unreadable analysis
const [reportValid] = report.createChecks(deps);                  // CheckDefinition "report.valid"
const pkg = report.createToolPackage(deps);                       // report_skeleton, report_get, report_upsert_slide, report_remove_slide, report_render
```

A fact block with a checked number:

```ts
{ kind: "value", label: "Peak-to-peak inductor ripple", value: "2.553", unit: "A", verdict: "info",
  source: { kind: "analysis-output", analysisId: "buck-inductor-ripple", runId: "20261127T101500Z-1a2b3c4d", name: "ripple_pp" },
  provenance: [{ label: "run 20261127T101500Z", ref: { path: "analysis/buck-inductor-ripple/runs/<runId>/result.json" } },
               { label: "tps55288.pdf, p. 24", ref: { document: "datasheets/ti/tps55288.pdf", page: 24 } }] }
```

## How it works

- **Skeleton.** Eleven sections in the order of `REPORT_SECTIONS`; `Slide.section` is the section title. Every
  section always yields at least one slide: when its source files are missing, a slide that says so
  (`<section>-none`), which is how "absent without a slide saying why" can never happen for generated content.
  Slide ids are stable (`brief`, `brief-spec-<n>`, `brief-assumptions-<n>`, `brief-questions`, `brief-gate`,
  `concept-system`, `concept-feature-<id>`, `parts-cost`, `parts-bom-<n>`, `parts-budgets`,
  `parts-library-status`, `proof-<analysis id>`, `schematic-sheet-<n>`, `schematic-erc`, `board-setup`,
  `board-placement-<n>`, `board-layer-<n>`, `board-3d-<n>`, `board-checks`, `decisions-overview`, `decision-<id>`,
  `reviews-<stage>`, `reviews-open-minor`, `release-package`, `release-order`, `metrics-totals`,
  `metrics-stages-<n>`, `metrics-iterations|findings|cost|time`, `metrics-stopped`, `metrics-human`, `check-open-risks`,
  `check-assumptions-<n>`, `check-library`). Long text is cut with `…`; long tables show the first rows, say how
  many there are, and link the file. `generated()` shortens prose until the slide is inside the word limit, so
  generated slides always validate.
- **Where facts come from.** BOM: `release/<rev>/bom/bom.json` when present, else `concept/bom.json`; each priced
  line cites `library:evidence/<offerEvidence>.json` with the retrieval date in the chip label. Checks: the newest
  stored `CheckResult` per check id across `checks/<stage>/<iteration>/` (by `startedAt`); JSON files there that
  are not shaped like a `CheckResult` (raw KiCad reports) are skipped. **The report stage's own results are left
  out** (`REPORT_STAGE = "report"` in `facts.ts`: the directories `checks/report/` and `reviews/report/`, and any
  result or review whose `stageKey` is `report`). They are not facts about the design and they change while the
  report is being checked, so reading them made `report.valid` invalidate the slides it had just accepted and
  froze a superseded failure into the delivered report. Reviews: `reviews/<stage>/<iteration>/
  {blind,design-review}.json`, responses from the working copy `reviews/<stage>/responses.json` or the newest
  frozen one. Release: the manifest with the newest `createdAt`. Metrics: see "Stage outcomes" below. Library status: `deps.library.statusReport(project)`, cited to `release/<rev>/status-report.json`
  when it exists, else `kicad/lib/lock.json`; a thrown error becomes a visible "could not be read" slide.
  Escalations are counted from `StageMetrics.outcome` `escalated` or `accepted` (the plan names no escalation file).
- **Stage outcomes (plan revision 3).** `readStageMetrics` splits `metrics/stages.jsonl` into *stage results* (the
  **last** line per stage key whose outcome is not `stopped`) and *stopped attempts* (every line with `outcome:
  "stopped"`). Totals (`metrics-totals`, the feedback count, and a `metric` value source without `stageKey`) sum
  both, for every field: a stopped attempt's rounds, cost and time were spent. The stage table and the four bar
  charts show stage results only. Stopped attempts get their own slide `metrics-stopped` (their cost, and a table
  with stage, start date, rounds, tool calls, cost, time), and `metrics-totals` says how many there were. A `metric`
  source with a `stageKey` reads the stage result; a stage that has only stopped attempts has none (error).
  A stage **accepted by the owner after escalation** is recognised by `acceptedAfterEscalation` (`facts.ts`): its
  result line says `accepted`, or says `escalated` (what the harness writes) and the newest human decision in the
  log with that `stageKey` and a key starting `escalation:` has a title ending "accepted as is" (the harness's
  `Escalation <id>: accepted as is`; a later `…: retry` cancels it, and "stop" logs nothing). Then: `reviews-<stage>`
  gets a value "How the stage ended: accepted by the owner after escalation" whose provenance is that decision
  (`decisions/log.jsonl`, text anchor on the id) and a takeaway saying the owner, not the critics, accepted it; the
  stage table shows "accepted by owner" in the Outcome column; `metrics-human` counts it among the escalated stages
  and adds "Of those, accepted by the owner after escalation as they were" with the decisions as provenance. If
  the line says `accepted` and no such decision is in the log, the provenance is the metrics file.
- **Unreadable analyses.** An `AnalysisSummary` with `loadError` yields the slide `proof-<id>` (title: the
  definition's title when it survived, else the id) saying the analysis could not be read and why, with a link to
  `definition.json` when that file exists. It also shows as "could not be read" in the budget table and as an
  "analysis not proven" row on `check-open-risks`. `validateReport(project, { analyses })` adds the problem
  `analysis "<id>" could not be read …` on slide `proof-<id>` — also when that slide was removed from the report.
  `report.valid` and `report_render` pass `deps.analyses`; a bare `validateReport(project)` cannot know (it reads
  `report.json` only).
- **Gate rounds and gate feedback.** `brief-gate` gets one more table when there is something to list: the earlier
  rounds' redirects (human decisions with `stageKey: "gate"` and key `gate:…`, the last four; shown is the logged
  text after its first line, i.e. the owner's note and item changes) and the feedback given at the gate (at most
  six), each with what became of it; provenance is the decision-log entries and the `feedback/<id>.json` files.
  A feedback file does not record that it was posted at the gate, so "given at the gate" means: its target is under
  `gate/`, or its `createdAt` lies between `gate/package.json` `createdAt` and `gate/decision.json` `decidedAt`
  (inclusive). With `round > 1` the takeaway says "in round N, after sending it back …" and the title becomes "The
  human decision at the gate". The slide then holds six blocks, the limit.
  "Assumptions nobody confirmed": every `SpecAssumption` unless the gate was approved and an unchanged gate item of
  kind `assumption` has the same id or mentions it in its title or proposal.
- **Images.** The package renders no KiCad file. It picks up pictures from `report/assets/` by name prefix:
  `sch*` (schematic sheets), `placement*`, `board*` (layer views), `board-3d*`, and the release's `role: "render"`
  PNGs. When the design file exists and no picture does, the slide still references the first expected name
  (`sch-1.png`, `board-top.png`, `placement.png` — `EXPECTED_IMAGES`), the page shows an "Image not available"
  placeholder, and `validateReport` names the missing file and the tool to render it. `report_skeleton`'s
  description tells the agent these names. kicad-runner's `render_schematic { out: "report/assets/sch.png" }`
  writes `sch-1.png`, `sch-2.png`, which matches.
- **Merging.** `report_skeleton` replaces generated slides, keeps narrative slides (`generated !== true`) behind
  the slide they followed, and leaves the file untouched when nothing but `generatedAt` would change (idempotent).
  A narrative slide that reuses a generated id takes that id over. `report_upsert_slide` strips `generated`, so
  only `buildSkeleton` produces generated slides.
- **Rendering.** `report/index.html` plus `report/assets/report.css`, `report.js` and images. Images already under
  `report/assets/` are referenced in place; others are copied as `copied-<12 hex of sha256>-<name>` and stale
  `copied-*` files are removed. A figure whose `src` ends in `.mmd` is drawn as inline SVG (flowcharts only; if it
  cannot be parsed the source text is shown). Output depends only on `report.json` and the image files. The page
  starts with a title slide (id `cover`, reserved) with a clickable table of contents; it is not in `report.json`.
  Without JavaScript, and in print, the slides are a plain document, one slide per page (A4 landscape).
- **Slideshow.** Keys: right / PageDown / Space next, left / PageUp / Shift+Space back, Home, End, `o` overview,
  Esc closes. Footer arrows, swipe, and a click in the outer eighth of the deck also move. `steps` blocks reveal one
  item per "next". The footer progress bar is the section navigation (one segment per section, sized by slide
  count). URL hash `#/<slide-id>`. Figures open full screen on click. `compare` is a before/after slider.
  `prefers-reduced-motion` and dark mode are honoured.
- **Provenance chips.** Every `value`, `figure`, `table`, `bars` and `compare` block renders a "Source" row. A chip
  shows the label and the path (page, locator); the full path, quote and hash are in the tooltip. Project files
  get a relative link (`../<path>`, works from a copy of the project folder). Each link carries `data-path` and,
  when the reference names a spot, `data-anchor` (the contracts `Anchor` as JSON; a `SourceRef.page` becomes
  `{ "kind": "page", "page": n }`). A `SourceRef.document` that exists in the project keeps its path; one found
  only in the library is emitted as `library:<path>` (`renderReport(project, { library })`, default library root
  `<project>/../../library`). When the page is served from `/api/projects/<slug>/files/…`, the script rewrites every
  `a[data-path]` to `/projects/<slug>/artifacts/<path>[?anchor=<encodeURIComponent(Anchor JSON)>]` with
  `target="_parent"`; the `library:` prefix is kept literal, each path segment is URI-encoded. Example:
  `/projects/usb-pd-source/artifacts/library:datasheets/ti/tps55288.pdf?anchor=%7B%22kind%22%3A%22page%22%2C%22page%22%3A24%7D`.
  URLs in a `SourceRef` are shown as text, never as a link.
- **One slide per screen.** A slide that holds only pictures (`layout-solo`, class `slide-solo` on the section)
  gives the picture the height left after heading, caption and Source row (flex column, image `object-fit:
  contain`), so caption and sources are on screen at any window or iframe size. Any other slide that is taller than
  the deck is scaled down by the script (`fit()`: CSS `zoom` on `.slide-inner`, recomputed on show, resize and
  load) to a floor of 0.6; below that it scrolls. Print resets the scale.
- **Markdown** in `text` blocks goes through `marked`; raw HTML is shown as text, and links and images are reduced
  to their text with the address in brackets (a report must not load or link anything outside the project).
- **`report.valid`** = `validateReport` + a freshness check (issue code `report-stale`): every slide marked
  `generated` must equal what `buildSkeleton` produces now, and every slide `buildSkeleton` produces now must be in
  the report unless its id is in `omitted` or a narrative slide uses it. That catches hand-edited facts, changed
  sources, and sources added after the skeleton was built (a new analysis, a newly failing check). Issues carry `at: { path: "report/report.json", anchor: { kind: "slide", slide } }`.

## Differences from the spec (and why)

- **`value.source` (`ValueSource`)** is new. The spec requires the check to re-read a number's machine-readable
  source but gives a `value` block no way to name it. Kinds: `analysis-output`, `check-count`, `metric` (one stage,
  or the total when `stageKey` is omitted), `json` (file + JSON pointer); optional `scale`. A shown number matches
  when it is the source rounded to the digits shown; `value` must be the bare number (`"2.553 A"` or `"≈2.55"` is
  a mismatch, and the message says the unit belongs in `unit`). An `analysis-output` that cites a run older than
  the newest **finished** run (a run directory with `result.json`; crashed runs are ignored, as sim does) is also
  a problem. On narrative slides, a `value` that cites an analysis result, a check result or
  the metrics file and shows a digit **must** carry `source`.
- **`bars` block** is new: the spec asks for a bar chart of the metrics but has no chart block. One measure,
  horizontal bars, values printed beside them.
- **`Report.omitted`** is new: ids of generated slides removed on purpose, so `report_skeleton` does not restore
  them (`{ restoreRemoved: true }` does).
- **Staleness of `index.html`** is decided by content, not time: the page carries
  `<meta name="eisler-report-source" content="<sha256 of report.json>">`. File times do not survive a git checkout.
- **`renderReport` returns paths** (`indexHtml: "report/index.html"`, project-relative assets), not the HTML text,
  plus `changed`: the files this call wrote or removed. Files are written only when their bytes differ, so a
  second render changes nothing and `report_render` then returns no `changed`.
- **`report_skeleton { discardUnreadable: true }`** is new: when `report.json` is damaged (invalid JSON, unknown
  block kind) `report_skeleton` and `report_get` return a tool error that lists the problems instead of throwing;
  only with this flag does `report_skeleton` replace the file (narrative slides in it are lost). No other tool can
  write `report/report.json`, so this is the agent's way out.
- **`board-checks` takeaway** claims only what a stored result shows: "passes its design rules" needs `kicad.drc`
  or `kicad.drc-placement`, "matches the schematic" needs `kicad.parity`, "meets the fab house's rules" needs
  `pcb.fab-rules`; absent ones are named ("No stored result exists for …").
- **`validateReport(project, options?)`** takes an optional `{ library, analyses }`; by default the library is
  `<project>/../../library`. The check and the render tool pass `context.library` and `deps.analyses` (only
  `list` is used; see "Unreadable analyses").
- Extra limits: a table holds at most 12 rows and a bar chart 14 bars; `section` must be one of the eleven titles.
- Words counted against the 120 limit: takeaway, `text` blocks and `steps`. Tables, captions and labels are data.
- Mermaid block diagrams are drawn by a small in-package layout (no Mermaid runtime, nothing to install).
- The stylesheet is longer than "a few hundred lines" (one declaration per line, light and dark, print); the
  script is about 320 lines.

## Verified

- `npx tsc -b packages/report`: clean. `npx vitest run packages/report`: 14 passed (4 files).
- Wave-2 follow-ups (`test/followups.test.ts`, 2026-11-28): an `escalated` line plus the harness's "accepted as is"
  decision gives the owner-acceptance value, takeaway and table text, with the decision as provenance; a `stopped`
  line is in the cost total (re-read and confirmed by the value check after render), on `metrics-stopped`, and in
  neither the stage table nor the cost bars; an analysis with `loadError` gives `proof-<id>`, an open-risk row, a
  `report_render` problem and a failing `report.valid`; a round-2 gate lists the round-1 redirect and the comment
  posted while the gate was open, not the comment posted during placement. Not looked at in a browser.
- Acceptance 1–4 are the tests in `test/report.test.ts` and `test/render.dom.test.ts` (happy-dom): one slide or
  more per section with existing provenance; idempotent upsert, narrative slide kept in place by
  `report_skeleton`, removed generated slide stays out; no `http(s)` resource reference, no `url()`/`@import`,
  identical bytes on a second render, raw HTML in markdown not interpreted; first slide visible, keyboard moves on
  and reveals steps, overview opens; `report.valid` passes, then fails for an outdated page, a value edited away
  from its analysis output, the same edit with `source` removed (`report-stale`), and a deleted provenance file.
- Acceptance 5, real browser: the rendered fixture opened from `file://` in headless Chromium at 1440×900 and
  420×860, in dark mode, and printed to PDF. Looked at: cover, gate, both block diagrams, BOM, budgets, library
  status, proof, reviews, decision, release, metrics table and bars, a before/after slide. Found and fixed there:
  arrowheads missing on every diagram after the first (a shared SVG marker id on a hidden slide), cyclic diagrams
  laid out wrongly, source chips overflowing value tiles, print spilling a slide over two pages (now 38 slides →
  38 pages). Keys, step reveal, overview, Esc, hash navigation, the lightbox and the tap zones were exercised with
  real events in Chromium by the wave-2 critic (`docs/reviews/report.md`) and work. Not exercised by hand:
  dragging the compare slider.
- After the review (2026-11-28), headless Chromium, every slide reached with real `ArrowRight` key events, measuring
  `scrollHeight - clientHeight` and whether every caption and Source row ends inside the slide: at viewports
  1440×813, 1280×633 and 500×773 no slide scrolls and all captions and sources are on screen (dense slides scaled
  to between 0.65 and 0.98); at 1000×473 the picture slides fit and three dense slides (`parts-library-status`,
  `proof-buck-inductor-ripple`, `release-package`) still scroll at the 0.6 floor. Note `chromium --headless
  --window-size=W,H` gives a viewport 87 px shorter than H.
- Served like the files route (a local server at `/api/projects/usb-pd-source/files/`, DOM dumped by Chromium): 101
  links rewritten, all `target="_parent"`; the datasheet chip is
  `/projects/usb-pd-source/artifacts/library:datasheets/ti/tps55288.pdf?anchor=…page…24…`, price evidence is
  `…/artifacts/library:evidence/E-….json`, decision chips carry the `text` anchor.
- An empty project (only `initProject`) builds 13 slides, renders and validates.

## Unfinished / known limits

- The served-link form (`/projects/<slug>/artifacts/<path>?anchor=<Anchor JSON>`, `library:<path>` for library
  files) is the one `docs/specs/web.md` now fixes. Verified against a stand-in server, not the real web app. The
  code is the ten lines under "Source links" in `assets/report.js`.
- Acceptance after escalation is read from the harness's decision title ("accepted as is") because the metrics
  line keeps `escalated` and no file carries the stage status. If the harness rewords that title the report falls
  back to plain "escalated" (nothing false is shown, the acceptance is just not named). A metrics line with
  `outcome: "accepted"` is handled too.
- "Feedback given at the gate" is inferred from times and the target path (see above). Only the current gate
  package's presentation time is on disk, so comments made while an earlier round was open are listed only if they
  target `gate/`. They still appear in the feedback table on `metrics-human`.
- An unreadable analysis that has no `definition.json` has no file to cite: if it is the only row on
  `check-open-risks`, that table has no provenance and `validateReport` says so (beside the load-error problem).
- An accepted stage is not added to `check-open-risks`; it shows under Reviews and How it went only.
- Standalone (from a zip), a datasheet that lives only in the library has no link, only its path and page as text:
  the library is not inside the project folder.
- `report.valid` checks numbers only in `value` blocks that carry `source`. It gives no cover for: a narrative
  `value` that cites a file other than an analysis `result.json`, a `checks/**.json` or `metrics/stages.jsonl`
  (for example `analysis/<id>/definition.json`) and has no `source`; numbers in table cells; numbers in `text`
  blocks. Generated slides are covered by the freshness check instead. The report critic must check those by eye.
- The report stage's own line in `metrics/stages.jsonl` is not filtered (it is written when the stage ends, after
  the report is final, so it only shows up if the stage is run again, and then describes the previous run).
- Slides denser than the 0.6 scale floor allows still scroll on very short viewports (under about 500 px high).
- Print: on the fixture the proof slide spills onto a second page in Chromium's PDF output (39 pages for 38
  slides). Present before the review fixes; not fixed.
- `validateReport` does not notice an image under `report/assets/` that was re-rendered after the last
  `report_render` when it is referenced in place (the page shows the new file anyway); copied images are frozen at
  render time.
- `revision.commit` is HEAD when the skeleton was built. The harness commits after checks pass, so it is normally
  one commit behind the commit that contains the report. Not checked.
- The decision slides pick at most eight entries by a simple weight (human, then deviation, then number of
  alternatives and evidence). The agent can add or remove decision slides.
- Diagram layout: flowcharts only, subgraphs flattened, node shapes all drawn as rounded boxes, no crossing
  minimisation beyond one ordering pass.
- The schematic image provenance is the root `.kicad_sch`; sheet files are not mapped to sheet images.
- No test covers a project with several releases, several analyses or more than 16 BOM lines.

## Issues for other owners

None found.

## For the integrator

1. Add `{ "path": "packages/report" }` to the root `tsconfig.json` references.
2. `ReportDeps.minimumStatus` should be set from the app's `minimumStatus` config (defaults to
   `datasheet-verified`).
3. The report stage's brief should tell the agent the order: render pictures into `report/assets/` (names above),
   `report_skeleton`, add narrative slides, `report_render`, fix what it returns. `report_skeleton`'s description
   says the same.
4. `report.valid` calls `deps.analyses.list` and `deps.library.statusReport`; if either is not deterministic for
   unchanged files the freshness check will report `report-stale` (this includes the `loadError` text).
5. The additions to the spec's types (`ValueSource`, `bars`, `Report.omitted`) live in this package; no contract
   request was needed.
6. The report-critic brief must say that `report.valid` verifies only `value` blocks with a `source` and the
   generated slides; numbers in narrative tables, text and unsourced values are the critic's to check against
   the cited file (see limits).
7. `report_skeleton` now takes `discardUnreadable`; the report stage brief can mention it as the recovery for a
   damaged `report.json`.

## Ideas not built

- A structured marker for "accepted as is" (for example `outcome: "accepted"` on the metrics line, or a decision
  `key` suffix) would remove the dependency on the harness's title wording.
- `Feedback` could record the run status at posting time (`awaiting-gate`), which would make gate feedback exact.
- Listing owner-accepted stages on `check-open-risks`.

- `postMessage` of the current slide id to the parent window, so the web app can anchor feedback without reading
  the iframe's hash.
- Verifying table cells against their sources the way `value` blocks are.

## Touch sizes (mobile builder, 2026-11-28)

`assets/report.css`, block "Touch": below 860 px or with a coarse pointer the bar is 48 px, the footer 60 px,
previous/next are 56 × 44 px and the bar buttons 40 px tall; bar and footer keep clear of the safe-area insets.
The script was unchanged: swiping the deck (≥ 60 px, mostly horizontal) and the outer-eighth tap zones already
existed. Verified inside the app's Report screen in headless Chromium at 390 × 844 and 844 × 390 with a report
rendered by this package's tests: a swipe and a tap on "next" each moved the slide. `npx vitest run
packages/report`: 14 passed.
