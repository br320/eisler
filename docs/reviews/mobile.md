# Review: mobile-friendly web UI (critic, 2026-11-28)

Scope: `git diff -- packages/web packages/viewers packages/report` plus the untracked `packages/web/dev/flows-mobile.mjs`
and screenshots, in the worktree `eisler-wt-mobile` (branch `feat/mobile`), on top of the pending model-switch /
parallel-concept edits. The critic did not edit code.

**Verdict: pass with fixes.** I found no blockers. On a phone I could follow a run, pass the gate (approve, and
redirect with an item note), open every artifact type I had data for, leave anchored feedback by touch, sign in
and pick models, and start a project. Three major findings make it painful on a phone. Desktop is unchanged.

## How it was checked

- Build: `vite build` for viewers and web, then `npm run typecheck` (web): clean.
  `npx vitest run packages/web packages/viewers packages/report` gave 8 files and 65 tests, all passed.
- Servers (my own, stopped afterwards): `serve-fixture.ts` on port 8097 and the mock-mode Vite server on port
  5197. The mock server has the models API and a live activity feed. For the desktop comparison I also built HEAD's
  web and viewers into `.tmp/base`, served them with that copy's fixture on port 8098, and deleted the copy
  afterwards. For the report I copied a real rendered report from `packages/report/.tmp/report` into the fixture
  workspaces.
- Headless Chromium through `dev/check-app.mjs --device small|phone|landscape|tablet|keyboard|desktop`. This uses
  real touch events and `pointer: coarse`. I ran my own steps modules (kept in `.tmp/critic/`):
  - a per-route audit: `document.scrollWidth` against `innerWidth`, whether the document or `.content` scrolls
    sideways, visible controls smaller than 44 px, elements cut off at the right edge, text under 12 px and
    overlapping controls;
  - targeted touch probes for the problems below.
- 29 routes cover every screen, every artifact kind in the fixture (board, schematic, symbol, footprint, PDF,
  BOM, budgets, proposal, DRC, review, gate package, spec, decision log), an analysis, the report and a transcript.
  I ran them at 360×740, 390×844 (light and dark), 844×390 and 820×1180. I also ran the builder's flows: `nav`,
  `drawer`, `board`, `sch`, `model3d`, `esc`, `feedback`, `newproject`, `report`, `keyboard` and `signin`.

## What works (observed)

- **No horizontal scroll anywhere.** On all 29 routes at all four touch sizes, `scrollWidth == innerWidth`. The
  document never scrolls, `.content` never scrolls sideways, and nothing outside a scroll container is cut off
  at the right edge. No text is under 12 px.
- **Navigation:** the menu opens the drawer, a tap on "Decision log" goes to the route and the drawer closes. In
  landscape (844×390) the drawer is 739 px tall in a 390 px view; it scrolls by touch and its last item (theme)
  can be reached.
- **Board** at 360: fit 44 % → pinch 131 % → double-tap 263 % → Fit 44 %. A one-finger drag moved the drawing by
  exactly (60, 40) and did not scroll the page. A layer toggle works by tap.
  - Press-and-hold opens the feedback sheet with a point anchor, and the server stored the point.
  - In comment mode, a tap gives a point and a drag gives a region (3 of 3 drags gave a region dialog).
- **Schematic** pinch: 25 % → 51 %.
- **3D:** one-finger orbit and a pinch each changed the picture (360 and landscape).
- **Report:** a swipe and the 56×44 px next button each moved the slide (360 and landscape).
- **Gate at 360, by touch only:** "Change" on an item (81×44), item note (292×44, 16 px font), "Send back with
  changes" (184×44). The server stored `{action: "redirect", items: [{id: "G-01", action: "change", note: …}]}`.
- **Escalation sheet:** 360×728 with 44 px buttons. In landscape the body scrolls (409/243) and the buttons sit at
  334–378 of 390. With the keyboard open (390×470), the note field is at 195–306 and the buttons end at 458.
- **Feedback sheet with the keyboard open (390×470):** the field is at 167–300 and Send at 414–458.
- **Models (mock):** "Sign in with Claude" opens a `_blank` link. The code field takes focus at 16 px and is in
  view, a pasted code finishes sign-in, and the 10 role pickers are 44 px with a 16 px font. No control on the
  page is under 44 px.
- **New project:** the name field and the brief textarea take focus at 16 px; "Create and start" is 44 px.
- **Feedback list:** cards with statuses (Open, Delivered, Addressed).
- **Desktop at 1440×900**, 29 routes, mobile build against HEAD build: pixel-identical except a live timestamp
  (≤ 44 px, `bom`/`sch`/… at 399,761, and the run clock). In the report iframe the touch block in `report.css`
  does not apply on desktop: the iframe is 940, 1024 and 1184 px wide at 1024, 1280 and 1440, and the next button
  and bar are identical (34×30, 44) in both builds.

## Findings

### Major

1. **The Run screen opens scrolled past its header, run controls and banners on phones and tablets.**
   `packages/web/src/screens/Run.tsx:19` calls `row.scrollIntoView({ block: "center" })` for the working stage.
   On desktop that scrolled only the stage list's own container. Below 1024 px the list no longer scrolls by
   itself (`app.css` "Run: the stage list … scroll with the page", `.run__stages { overflow: visible }`), so the
   call scrolls `.content` instead.
   - Measured on `/projects/usb-pd-source` (mock server), `.content.scrollTop` on open:
     - 1026 at 390×844
     - 821 at 844×390
     - 427 at 820×1180
     - 0 at 1440×900

     The page header (with Stop/Resume) is not visible on any of the touch sizes.
   - The escalation banner with "Decide" and the `LimitWaitBanner` render above the stage list
     (`Run.tsx:450–461`), so they are scrolled off too. That matters most for the new parallel-concept case: one
     feature escalates while others keep working (the stage stays "working") and the owner has dismissed the
     sheet. The same applies to the subscription-limit banner that offers the model switch.
   - On `/projects/led-driver` (no working stage) the page opens at 0 with the banner at y=206.

2. **Activity feed text is cut to about 45 characters; the full text is only in a hover tooltip.** Rows are one
   26 px `nowrap` line (`app.css:770`), and the full text is in `title` (`Run.tsx:178`, `Run.tsx:190`).
   - At 360×740 with the mock live run, 5 of 6 rows were truncated. For example, "Reading the review package:
     layer plan, critical…" only reads in full in the tooltip.
   - This breaks the goal's "no hover-only affordances" for the panel the owner watches to follow a run. The
     transcript link on the group header is the only touch route to the text.
   - The builder lists this as a limit in `docs/notes/web.md`, but it is a core surface.

3. **Tapping an analysis on a phone shows nothing new.** `Analyses.tsx:88–90` renders the list and then the detail
   in one column. At 360×740, a tap on "Inductor temperature rise" changed the URL to `…/analyses/thermal-inductor`
   and highlighted the card, but `.content.scrollTop` stayed 0. The detail heading is at y=967, below the 740 px
   viewport. The owner has to guess that the chart is further down.
   - Compare the Artifacts screen, which switches to "list *or* item" with an "All" back button.

### Minor

4. **Landscape phone: the viewer's zoom controls, including the Fit/reset control, start off-screen.** At 844×390
   on the board:
   - the pane spans y=134–440;
   - the stage ends at 439;
   - "Fit" is at 378–422 in a 390 px view.

   The rule `height: max(240px, calc(100svh - 84px))` (`app.css:2260`) subtracts only the menu bar and status bar,
   not the artifact title bar the pane sits under. The controls can be reached by dragging the 44 px artifact bar
   (that scrolled 150 px), and pinch works meanwhile. `web.md` says the viewer's controls "stay on screen", which
   is not what I observed. Portrait sizes are fine: Fit is at 539–583 of 740 and 608–652 of 844.

5. **Touch targets under 44 px** (measured at 390×844 unless noted):
   - The mobile bar "Gate" link is 86×36 (`app.css:1831` `min-height: 36px`).
   - Layer rows (`viewers.css:1516–1525`):
     - the visibility toggle is 40×44;
     - the layer-name button (it selects the active layer) is 19 px tall;
     - the colour swatch is 28×28;
     - the opacity range is 16 px tall.
   - The Run feed's "All" tab is 40 px wide.
   - Reviews screen (`/reviews`): the reference buttons (`button.ev-link.ev-ref`) and the "What the critic was
     given" disclosures are 19 px tall.
   - JSON viewer (BOM, budgets, DRC, review and gate-package JSON): tree disclosures are 21 px tall.
   - Analysis detail: the run radio and the compare checkbox are 22×22 with no larger hit area.
   - Projects: the "Models: …" health link is 23 px tall.

6. **Layer names are truncated in the side panel on tablet and landscape.** At 820×1180 and 844×390, names show
   as "F.Cu (…", "B.Silk…", "Edge.…" and "F.CrtY…". The coarse-pointer rules made the slider 96 px wide and the
   toggle 40 px, which leaves the name about 51 px. The full name is only in the tooltip.

7. **Press-and-hold within about 23 px of a pin opens the pin instead of placing a comment.** At 390×844, a
   700 ms hold on the drawing 23 px from a pin's centre opened the pin, and the page scrolled 166–212 px to the
   comment list. Holds elsewhere placed comments. This is Chromium's touch adjustment snapping to the pin's
   enlarged `::after` target (`viewers.css` "A finger needs a bigger target"). It is reasonable, but it is
   surprising when the owner wants to comment next to an existing pin.

8. **Some reasons are given only in `title`.** On a phone a tap on a disabled button does nothing and says nothing:
   - Gate "Approve and continue" when items are marked Change, and "Send back with changes" when nothing changed
     (`Gate.tsx:400–415`).
   - Run "Comment on the current stage" when it is not available (`Run.tsx` `run__comment`).
   - `stage__iteration` explanations.

   This predates the change, but it now hits touch users.

9. **Small layout nit at 360:** the artifact title truncates to "usb…" next to "2D layers | 3D". The full path is
   on the next line, so nothing is lost.

## Not verified

- Gerber viewer by touch: the fixture has no gerbers. It uses the same `Stage`.
- iOS Safari's `visualViewport` path (`main.tsx` `trackVisualViewport`). Only the Android-style resized layout
  (390×470) could be emulated.
- Any physical device.
- The fixture's `GET /api/models` 404 on Run and Models predates the change (`serve-fixture.ts` has no models
  service). I used the mock server for those screens.

## Notes and docs

- `docs/notes/web.md`, `viewers.md` and `report.md` describe the change accurately, with two exceptions:
  - the landscape claim in finding 4;
  - the omission of the Run auto-scroll in finding 1.
- The builder's flows hold up when re-run. `flows-mobile.mjs keyboard` fails if an earlier `board` run left a pin
  where it presses; restart the fixture between runs (finding 7 explains why).

## Resolution (fixer, 2026-11-28)

Every finding was reproduced at the stated size first (own servers: mock Vite on 5196, `serve-fixture.ts` on
8096, both stopped afterwards; probe steps modules in `.tmp/fix/`). Nothing was rebutted.

1. **Fixed.** `Run.tsx` `revealInStageList` centres the working stage only when `.run__stages` scrolls by itself;
   it never scrolls `.content`. `/projects/usb-pd-source`, `.content.scrollTop` on open: 0 at 390×844, 844×390
   and 820×1180 (page header with Stop at y = 112 / 86 / 89). At 1440×900 the stage list still scrolls itself to
   the working stage (`run__stages.scrollTop` 209, as before).
2. **Fixed.** Text and tool rows are buttons; a tap shows the whole text in "Full text of the selected step"
   below the list, scrolled into view (360×740: tapped "Reading the review package: …", detail at y = 655–740 with
   the full sentence). Close with × or a second tap. Covered by a new assertion in `web/test/app.test.tsx`.
3. **Fixed.** Analyses below 1024 px shows the list *or* the open analysis, with "All analyses" back. 360×740: a
   tap on "Inductor temperature rise" leaves the list hidden and the detail at y = 242; 844×390: y = 73.
4. **Fixed for the Artifacts screen.** In landscape its pane is `100svh − 134 px`. 844×390 board: pane 134–390,
   Fit 328–372 (mock and fixture). Analyses and library viewers keep `100svh − 84 px` under their page heading
   (controls on screen after one scroll); `web.md` now says so instead of "stay on screen".
5. **Fixed.** At 390×844 an audit of projects, reviews, analysis detail, board, run, gate, BOM JSON and models
   found no control under 44 px (counting `.ev-hit` / toggle labels and `::after` targets): mobile-bar Gate
   44 px; layer toggle 44×44, name button 44 px tall, swatch target 44×44, slider 80×44; feed tabs min-width 44;
   Reviews reference buttons get a 45-px invisible `::after` target and the fold summaries 44 px; JSON and
   `.ev-details` summaries 44 px; analysis radio and checkbox in 44×44 labels; "Models: …" link 44 px.
   The feed's own rows stay 26 px (a dense virtual log); noted in `web.md`.
6. **Fixed.** Coarse pointer: side panel 320 px and names wrap. 820×1180 and 844×390 on the fixture board: no
   name cut ("F.Cu (top_layer)" on two lines).
7. **Fixed.** A touch press counts as the pin's only within 22 px of its centre. 390×844 fixture: hold 23 px from
   a pin → feedback sheet with a point anchor, page did not scroll; hold 16 px away → the pin (inside its
   target); a tap on the pin still opens it. `flows-mobile.mjs keyboard` now presses away from pins and passes
   after a `board` run on the same fixture.
8. **Fixed for the cited buttons.** Gate decision buttons and Run "Comment on the current stage" write their
   reason in a `.touch-reason` line below 1024 px (bench-supply gate at 390: "Mark at least one item “Change”, or
   write a note saying what to change."; hidden at 1440). `stage__iteration` keeps its tooltip only: it explains,
   it does not unblock anything.
9. Left as is (nothing lost, as the review says).

Checks after the fixes: `npx tsc -b` and `tsc -p packages/web/tsconfig.dev.json` clean; viewers and web
`vite build` clean; `npx vitest run` (whole repo) 28 files, 222 tests passed. Builder flows at 390×844 on the
fixture: `nav` (steps pass; route marked FAIL only by the fixture's pre-existing `GET /api/models` 404),
`board`, `sch`, `feedback`, `newproject`, then `keyboard` (390×470) after `board`: all pass. `report` was not
re-run (needs a real rendered report copied into the fixture; report files were not changed). Desktop 1440×900
Run and Analyses screenshots look as before. Screenshots refreshed: `run-dark`, `board-viewer-dark`,
`board-viewer-landscape-light`, `gate-light`, `reviews-light`; added `analysis-light`.
