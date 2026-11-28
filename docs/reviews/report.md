# Review: report (wave 2)

Independent critic, 2026-11-28. Verdict: **pass with fixes**. No blocker; three majors, six minors.

## What I ran

- `npx tsc -b packages/report` — clean. `npx vitest run packages/report` — 5 passed.
- Scratch vitest files under `packages/report/.tmp/critic/` (removed afterwards) driving the public API and the
  five tools on the package's own fixture project (`createFixture`), modified per experiment.
- Headless Chromium 1440x900, 1280x720, 420x860 on the rendered fixture: screenshots from `file://`; a CDP session
  sending real key and mouse events; and the page served from a local server at
  `/api/projects/usb-pd-source/files/report/index.html` with `--dump-dom`.

What holds (verified): all eleven sections build; upsert/remove/skeleton/render are idempotent and render is
byte-stable; raw HTML, `javascript:` links, images and autolinks in markdown, titles, takeaways, steps, table
cells, captions and provenance paths are all escaped or reduced to text; path traversal in `src`/`ref.path` is
reported as "does not exist"; a wrong `value` with a `source` is caught, a hand-edited generated slide is caught
(`report-stale`); in real Chromium arrows/space/Home/End, step reveal, `o` overview, Esc, hash navigation, the
lightbox and the tap zones all work, zero network requests; served, every `a[data-path]` is rewritten to
`/projects/<slug>/artifacts/<path>` with `target="_parent"`. Visual quality is good. Stress (33 BOM lines, two
releases, a never-run and a failed analysis, a 400-word brief) builds, renders and validates.

## Major

### 1. The report stage's own check results feed the generated slides, so `report.valid` invalidates itself and the final report states a falsehood
`latestChecks` (`src/facts.ts:133-150`) reads every `checks/<stage>/<iteration>/*.json`, including
`checks/report/**`, and `checkYourselfSlides` lists every check whose newest result is not `pass`
(`src/sections-process.ts:217,223-226`). The harness stores each `report.valid` (and `harness.artifacts`,
`harness.feedback-resolved`) result of the report stage there, and a failed check costs an iteration (max 3).

Observed: skeleton built, render forgotten -> `report.valid` fails ("index.html does not exist"); stored that
result as `checks/report/1/report.valid.json`; ran `report_render` ("No problems"); `report.valid` now fails with
`slide check-open-risks: generated slide differs ...`; ran `report_skeleton` + `report_render`; check passes, and
the report now contains the row `check not passing | Report is complete, sourced and current | 1 problem(s):
report/index.html does not exist` with a source chip to `checks/report/1/report.valid.json`. That is the report
that gets committed. After storing the passing result, running `report.valid` once more fails `report-stale`
again. So one early failure burns a second iteration, and the delivered report lists its own (already fixed)
check as an open risk.

Same mechanism for reviews: with `reviews/report/01/blind.json` (verdict `revise`) present, `report_skeleton`
adds `reviews-report` with "the last round was not accepted" / verdict `fail`; the accepting round is written
after the report is final, so that statement stays.

Fix direction: leave the report stage's own checks and reviews out of the skeleton facts (the stage key is in
`CheckContext.stageKey` / `ToolContext.stageKey`, or filter `report.valid` and the `report` directory).

### 2. Served source links for library documents point into the project, and no link carries the page
`assets/report.js:218-225` rewrites every `a[data-path]` to `/projects/<slug>/artifacts/<data-path>`. For a
`SourceRef` the data-path is `ref.document` (`src/render.ts:103,117`), which the contract defines as relative to
the library **or** the project. Observed in the served DOM: the datasheet chip of the proof slide became
`href="/projects/usb-pd-source/artifacts/datasheets/ti/tps55288.pdf"`; that file exists only in the library
(validation accepted it via the library root, `src/validate.ts:62`). `library:` refs become
`/projects/<slug>/artifacts/library%3Aevidence/...`. The `#page=` fragment that the standalone link carries is
dropped by the rewrite, and web.md says the artifacts route takes the anchor in the query string. The notes list
this as untested; it is the "datasheet page" half of the owner's verifiability requirement, so it needs settling
with web before the report stage is used: emit `library:` for documents resolved in the library, and pass
page/anchor in whatever form the web route defines.

### 3. On picture-only slides the caption and the Source row are below the fold
Spec: one slide per screen, "provenance is always visible". Measured `scrollHeight - clientHeight` per slide in
Chromium: at 1440x900 `schematic-sheet-1`, `board-layer-1`, `board-3d-1` overflow by 36 px; at 1280x720 by 80 px
(screenshot: the schematic fills the slide, no caption, no source chips visible), and `parts-library-status`
(+153), `proof-buck-inductor-ripple` (+129), `release-package` (+99), `concept-feature-power-stage` (+52) also
scroll. The web app shows the report in an iframe, which is smaller than the window. The "solo" layout needs the
image height capped to what is left after head, caption and sources (`assets/report.css`, layout-solo / `.figure`).

## Minor

4. **`report.valid` does not notice generated slides that are missing.** `src/checks.ts:40-46` only compares
   slides already in the report. Observed: added a report-stage review after the skeleton was built; the check
   passed although a fresh skeleton has a `reviews-report` slide. The same applies to an analysis or failing
   check added later. The notes say the freshness check catches "reports that predate a change to their sources";
   it catches changed slides only. Compare fresh ids minus `omitted` minus narrative ids as well, or correct the
   notes.
5. **A crashed analysis run directory makes `report.valid` fail with advice that cannot fix it.**
   `src/validate.ts:166` takes the newest directory name under `runs/` as the newest run. sim's notes say a run
   directory without `result.json` is a crashed run every reader ignores. Observed: an extra
   `runs/20261128T090000Z-deadbeef/` holding only `log.txt` -> "cites analysis run ... but
   20261128T090000Z-deadbeef is newer; run report_skeleton again"; the skeleton keeps citing the finished run.
   Only count directories that contain `result.json`.
6. **`board-checks` takeaway claims results that do not exist.** `src/sections-build.ts:145-146`: with no
   failing check the takeaway is always "The board passes its design rules, matches the schematic and meets the
   fab house's rules." Observed with only a `pcb.fab-rules` result on disk (no DRC, no parity): same sentence,
   table shows one row. Build the sentence from the checks that are present.
7. **`report_skeleton` and `report_get` throw on an unreadable `report.json`** (`src/tools.ts:78,97` call
   `readReport` outside a try; the other three tools return `isError`). Observed with an unknown block kind and
   with invalid JSON. No report tool can repair or rebuild the file and the harness `write_file` refuses
   `report/**`, so the agent has no way out. Return a tool error and let `report_skeleton` take an explicit
   "discard the unreadable file" option.
8. **Numbers outside checked `value` blocks are free text.** Observed, all accepted by `validateReport`: a
   narrative `value` "1.2 A" citing `analysis/<id>/definition.json` (the "must carry source" rule only triggers on
   `result.json`, `checks/**.json`, `metrics/stages.jsonl`, `src/validate.ts:28,100-102`); a table cell "9.99 A"
   citing the run's `result.json`; "The ripple is 9.99 A." in a text block. This matches the letter of the spec;
   the report-critic brief should say so explicitly, since the check gives no cover here. Also `value: "2.553 A"`
   or `"≈2.55"` with a correct source is reported as a mismatch ("shows "2.553 A" but its source holds 2.553")
   without saying the unit belongs in `unit`.
9. **`report_render` always returns `changed`** (index and every asset) even when the bytes are identical
   (`src/tools.ts:162`); the other write tools omit it when nothing changed.

## Notes file

Good: layout, API with examples, spec differences and their reasons, limits, integrator items. Corrections
needed: the freshness claim (finding 4); add the self-reference behaviour (finding 1) until fixed; say that the
browser key/tap/lightbox paths are now exercised (they work); state that picture-only slides scroll on 720p-high
viewports until finding 3 is fixed.

## Resolution

Fixer, 2026-11-28. All changes are inside `packages/report/`. `npx tsc -b packages/report` clean;
`npx vitest run packages/report` 11 passed (3 files; the new cases are `test/hardening.test.ts`). Each finding was
reproduced first (the new tests failed against the unchanged code, or the browser measurement showed it).

| # | Finding | Result |
|---|---|---|
| 1 | Report stage's own checks and reviews feed the slides | **Fixed.** `facts.ts` leaves out `checks/report/`, `reviews/report/` and anything with `stageKey: "report"`. Test: fail result stored, render, check passes; passing result stored, check still passes; no `report.valid` or `reviews/report` in the skeleton. |
| 2 | Served links for library documents and anchors | **Fixed on the report side; the URL form still needs web's agreement.** A document found only in the library is emitted as `library:<path>`; every link carries its `Anchor` as `data-anchor`; served, the href is `/projects/<slug>/artifacts/<path>?anchor=<Anchor JSON>` with the `library:` prefix literal. Verified in Chromium against a stand-in server: `/projects/usb-pd-source/artifacts/library:datasheets/ti/tps55288.pdf?anchor=%7B%22kind%22%3A%22page%22%2C%22page%22%3A24%7D`. `docs/specs/web.md` does not define the query form and the web app does not exist yet, so the form is a proposal recorded in the notes (integrator item 4). |
| 3 | Picture-only slides push caption and sources below the fold | **Fixed.** Solo slides give the picture the height left over (CSS flex, `object-fit: contain`); other slides taller than the deck are scaled down by the script to a floor of 0.6. Measured in Chromium with real key events: nothing scrolls and every caption and Source row is on screen at 1440x813, 1280x633 and 500x773 viewports; at 1000x473 the picture slides fit and three dense slides still scroll at the floor. |
| 4 | `report.valid` misses generated slides absent from the report | **Fixed.** Fresh ids not in the report and not in `omitted` raise `report-stale` ("is missing"). Notes corrected. |
| 5 | Crashed analysis run directory | **Fixed.** Only run directories with `result.json` count as runs. |
| 6 | `board-checks` takeaway asserts unbacked results | **Fixed.** The sentence is built from the checks that have a stored result and names the absent ones. |
| 7 | `report_skeleton` / `report_get` throw on an unreadable `report.json` | **Fixed.** Both return a tool error listing the problems; `report_skeleton { discardUnreadable: true }` rebuilds over the file. |
| 8 | Numbers outside checked `value` blocks; unit-in-value message | **Partly fixed, rest by design.** The mismatch message now says the value must be the bare number and the unit goes in `unit`. Verifying table cells, text and unsourced narrative values is beyond the spec ("a `value` block's number ... when the source is machine-readable"); the gap is stated in the notes' limits and as integrator item 7 for the report-critic brief. |
| 9 | `report_render` always reports changed files | **Fixed.** Files are written only when their bytes differ; `renderReport` returns `changed`, and the tool omits it when empty. |

Notes file: freshness claim corrected, self-reference behaviour and browser coverage updated, served-link form and
the uncovered-numbers limit documented.

Found while verifying, not fixed (outside the findings): printing the fixture to PDF in Chromium gives 39 pages for
38 slides (the proof slide spills); this predates the fixes. The report stage's own `metrics/stages.jsonl` line is
not filtered (only relevant when the stage is run a second time).
