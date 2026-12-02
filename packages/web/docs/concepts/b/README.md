# Concept B: overview and drill-down (polished)

The project opens on an **overview**: one row per stage or concept feature, and every number in it is a link.
A row opens a **stage page** with link tabs: Summary, Checks, Reviews, Conversation, Artifacts and Analyses. An
**analysis** is a full page of its own. The **gate** is a short decision page: one card per decision, with its
assumptions and risks folded in, and a decision bar pinned to the bottom.

The polish pass (2026-12-02) made B the whole app rather than four new pages beside the old ones:

- one way to each thing;
- one shell for desktop and phone;
- one set of tokens;
- one scroll area per page.

The phone layout is built to be packaged as an Android WebView app.

## Screenshots

`polished/desktop/` is 1440×900; `polished/phone/` is 390×844 at scale 2. Each screen is in light and dark
(`-light.png`, `-dark.png`), first screen only. The screenshots use three sources:

- **Real data:** a private copy of the `usb-pd-source` run, read through `dev/serve-snapshot.ts`. That is a
  read-only server: no harness, no model sign-in, nothing resumed.
- **Real data with the gate open:** the same copy, with the run shown as waiting at its gate and without the
  stored decision, so the undecided state can be seen.
- **Mock backend:** `vite --mode mock`, for Models, Report and a running run.

`dev/shots-concept-b.sh` takes them all.

| Screen | Files |
|---|---|
| Overview | `1-overview` |
| Stage: summary, checks, reviews (round 4), conversation | `2-stage-summary`, `3-stage-checks`, `4-stage-reviews`, `5-stage-conversation` |
| Analysis reader, analyses list | `6-analysis`, `7-analyses` |
| Live activity (stopped run, real), and running (mock) | `8-live`, `32-live-running` |
| Artifacts: browser, and one open document | `9-artifacts`, `10-artifact` |
| Decision log, Cost and capability, Feedback | `11-decisions`, `12-metrics`, `13-feedback` |
| Library, Projects (real), Projects (mock, three projects) | `14-library`, `15-projects`, `33-projects` |
| Gate, undecided: everything approved, and one item marked Change with no note yet | `20-gate-open`, `21-gate-change` |
| Gate on mock data (undecided) | `34-gate-mock` |
| Models, Report | `30-models`, `31-report` |
| Phone only: the More sheet | `phone/40-more` |

The screenshots of the unpolished concept are still in `desktop/`, `phone/`, `full-desktop/` and `full-phone/`
for comparison.

## What changed, by screen

**Shell (`App.tsx`, `shell.css`)**
- The rail lists each place once. Project: Overview, Gate, Live activity, Artifacts, Analyses, Decision log,
  Feedback, Report, Cost and capability. Then Eisler: Projects, Library, Models.
- "Checks and reviews" is gone from the navigation. Its content lives on the stage pages, and its address
  (`/projects/:slug/reviews`) redirects to the overview with `replace`, so the back button does not bounce.
  The waiver panel ("Accept for this design…") moved to the stage's Checks tab, on the failing checks of the
  latest round. "Needs an in-person check" moved to the overview, and also shows on that Checks tab when the
  library status check fails. `screens/Reviews.tsx` is deleted; `responsesTo` moved to `rounds.ts`.
- Rail items stay lit on their sub-pages. Overview stays lit on stage pages, Live activity on transcripts.
- Desktop top bar: the project name, the run's status, the current stage as a link, the library status and
  the cost. At 1024–1180 px the rail shrinks to icons.
- **Phone (below 1024 px):**
  - **App bar** (52 px plus the safe-area inset): a back arrow and the project's name. The back arrow goes to
    the page's parent in the app's own hierarchy (`parentOf` in `App.tsx`): stage → overview,
    analysis → analyses, artifact → artifacts, part → library, overview → projects. The Android back button
    follows the browser history as usual.
  - **Bottom navigation** (58 px plus the inset): Overview, Gate (with a dot while it waits), Live, Artifacts,
    More. Outside a project: Projects, Library, Models, More.
  - **More** opens the full menu as a bottom sheet with two columns of 48-px rows, the theme switch and a close
    button. It closes on Escape, a tap outside it, or navigation.
  - The run's status and cost no longer take a bar of their own; they are on the overview.
  - First-screen chrome went from about 230 px to 52 px (top), plus 58 px at the bottom.
  - The gate banner is one line with its button.
- `index.html`: `theme-color` for light and dark, `mobile-web-app-capable` and `format-detection`, plus the
  viewport (`viewport-fit=cover`, `interactive-widget=resizes-content`). `theme.ts` keeps `theme-color` in step
  when the owner picks a theme, so a WebView's system bar matches the app bar.
- **Tokens (`shell.css`):** one palette per theme, the type scale (14 px body on desktop, 15 px on phone, 24 px
  page titles), 8/12 px radii, a lift shadow for overlays and hover tones. They override the viewers' `--ev-*`
  defaults, so the viewers match the app.
- Neutral badges are visible on the page background. Focus rings show for keyboard focus only.
- `.content` is positioned on every width, which fixes the document scrolling on desktop: visually hidden
  labels had made the page scroll away from the rail.

**Shared pieces (`ui.tsx`)**
- `PageHeader` takes breadcrumbs, a title, a lead, a meta line and actions, with the primary action last. Every
  page uses it. On phones the breadcrumbs hide, because the back arrow does their work.
- `Empty` has an icon and a calmer frame. `Loading` and `ErrorPanel` match it.
- `.hide-phone` hides what the bottom navigation already offers.

**Overview**
- The header carries the run's status, where it is and when it last moved. Its action is "Live activity", or
  "Open the gate" (primary) while the gate waits; on a phone the Live action is left to the bottom navigation.
- The totals are tiles: five across on desktop, three across on a phone, with the cost taking the rest of the
  last row.
- Rows are 52 px tall with a hover tone. The group heading for concept features is quiet.

**Stage page**
- `PageHeader` with the feature's stage, its status, rounds, cost and start time.
- On desktop the tabs are a tab bar. On a phone they are a 3×2 segmented control with 44 px targets, and only
  counts that need attention are shown.
- The rounds table is in columns on desktop.
- Conversation tab: on desktop, the 13 conversation chips are grouped into rows. Generator first, then one row
  per review round with its two critics. On a phone it is a select.
- Empty states have icons.

**Analysis reader and analyses list**
- A long agent-written title is split at its first colon: the heading, then the rest as a line under it
  (`splitTitle` in `analysisList.tsx`). The list uses the same split, so rows lead with a short bold name.
- A list inside a section card no longer draws a second frame.

**Gate**
- The header reads "Owner gate", with a lead, the round, and either "Waiting for your decision" or "Decided".
- **Decision bar, undecided state:**
  - The bar floats at the bottom of the content, with a status icon, a headline ("27 of 27 items approved as
    proposed" or "26 of 27 …, 1 to change") and a line that says what is missing ("Say what to change for the
    item marked “Change”.").
  - It has three actions: Note (opens the note and name fields), Send back with changes, and Approve and
    continue (primary).
  - On a phone it is a bottom sheet edge to edge, with 48-px buttons ("Send back" there, with the full name as
    its accessible label).
  - What is sent is unchanged.
- Approve / Change are two pill toggles, green and amber, 44 px tall on a phone.
- "Folded in" says "1 risk" or "2 assumptions and 1 risk" instead of "0 assumption(s), 1 risk(s)".
- The summary's figures sit in a ruled band.

**Live activity, transcript** (`screens/Run.tsx`, `screens/Transcript.tsx`, `css/live.css`)
- One scroll area. The stage list and the activity feed no longer scroll inside their own boxes.
- The left column holds "Now" (the live agents, or why none is working, and the comment button) and
  "Activity" (the latest 40 steps, with "Show 40 earlier steps").
- The right column holds the stages. Each stage links to its stage page and shows only what is happening now.
- The transcript has breadcrumbs back to the stage's Conversation tab and reads in the normal font.

**Artifacts, Library** (`screens/Artifacts.tsx`, `screens/Library.tsx`, `css/files.css`)
- The artifact list has a header with a count and a filter, and foldable kinds. Large groups (121 check results,
  112 datasheets) start folded.
- Each entry has a context line, so the five `proposal.md` files can be told apart by feature.
- With nothing open, the page shows a "Start with" grid.
- An open artifact on desktop: the list pane, then one column. The viewer fills the first screen; Comments and
  Provenance follow as cards.
- On a phone you see either the list or the artifact. Documents flow at their own height, and drawings get a
  fixed-height canvas.
- Library parts are a linked list: columns on desktop, cards on a phone.
- Part and item pages use the same header pattern. Their tables become cards on a phone.

**Projects, Models, Cost and capability, Feedback, Decision log, Report** (`css/admin.css`)
- Brought into the same header, section and card patterns.
- Tables become cards or priority columns on a phone; there is no sideways scroll.

## Rules every page keeps

- The content area is the only scroll area. The exceptions are overlays (the gate's details drawer and the
  phone's More sheet) and drawing canvases.
- No sideways page scroll at 360 px and up. `check-app.mjs --device phone` fails a route that scrolls the
  document or scrolls sideways.
- Touch targets are at least 44 px on a phone, and nothing depends on hover: titles only add to what is shown.
- Status is always an icon and a word; red, amber and green are used only for status.

## Left rough

- The decision bar's note field opens inside the bar. On a phone with the keyboard open, the bar plus keyboard
  leave little of the cards in view. That is acceptable for a note, but not tried on a device.
- "Review despite failing checks" and the stage comment button stay on Live activity's stage rows. They are not
  on the stage page.
- The analysis reader still has no run comparison.
- Folding gate items by `decisionIds` is still a heuristic on an agent field. The real fix, one item per
  decision, belongs in the harness.
- The phone layout was checked in headless Chromium with touch emulation, not on a device or inside an
  Android WebView. The WebView wrapper should let the page draw under the system bars (edge to edge) for the
  safe-area insets to apply, and pass the hardware back button to `history.back()`.
