# web — notes

Package `@eisler/web` (`packages/web/`). The web application: the owner's only interface. A static single-page
app (React 19, Vite 7, plain CSS on the viewers' `--ev-*` variables) served by `@eisler/server`. Depends on
`@eisler/contracts` and `@eisler/viewers`. **No dependency was added.** Status: every screen of
`docs/specs/web.md` is built; acceptance items 1–4 were run (see "Verified"); differences from the spec are
listed under "Where this differs from the spec".

## Using it

```sh
npm run build -w @eisler/viewers        # first: web bundles the viewers' built dist/
npm run build -w @eisler/web            # vite build → packages/web/dist-static/ (git-ignored), then tsc -b (types only)
npm run dev -w @eisler/web              # Vite on :5184, /api proxied to 127.0.0.1:8080 (EISLER_SERVER=<url> to change)
npm run dev:mock -w @eisler/web         # the whole app with no backend: canned data and a scripted event stream
npm run typecheck -w @eisler/web        # src (tsc -b) + tests + dev scripts + vite.config (tsconfig.dev.json)
npx vitest run packages/web             # 30 tests, ~25 s (one file runs a production build)

node packages/web/dev/serve-fixture.ts [--port 8090] [--token secret] [--script-after 15] [--reopen]
                                        # the REAL @eisler/server + built site + fixture workspace (below);
                                        # --reopen: after the routing round, routing reopens placement
node packages/web/dev/check-app.mjs --url http://127.0.0.1:8090 --theme dark name=/path@waitMs ...
                                        # headless Chromium: screenshot per route, console errors, off-origin requests
```

The server serves the site with `staticDir: "packages/web/dist-static"`. There is nothing to configure in the
app: it talks to the origin it was loaded from.

## What exists

| File | Holds |
|---|---|
| `src/main.tsx` | entry: strips `?token=`, applies the stored theme, starts mock mode when `MODE === "mock"`, renders `App` |
| `src/App.tsx` | shell (rail, header line, gate banner), route switch, lazy screens, token hint |
| `src/api.ts` | **the only place URLs are built**: `api.*` (every call), `urls.*` (event stream, files), `ApiError`, `apiUrl`, `encodePath`, `onUnauthorized` |
| `src/links.ts` | client routes (`routes.*`), the artifact deep link (`artifactLink`, `anchorFromSearch`) |
| `src/router.tsx` | history router: `navigate`, `useLocation`, `matchRoute`, `Link` |
| `src/store.ts` | `ProjectStore`: one `EventSource` per open project folded into an immutable snapshot; `useProjectLive` |
| `src/ui.tsx` | icons, status tables (`STAGE_STATUS`, `RUN_STATUS`, …), `Badge`, `Button`, `Modal`, `ErrorPanel`, `Empty`, `useAsync`/`Async`, `VirtualList`, formatting |
| `src/components.tsx` | `ArtifactPane` (descriptor fetch + viewer + progress + 503 retry), `FeedbackDialog`, `RefLink`, `sourceLink` |
| `src/theme.ts` | `system` / `light` / `dark`, stored under `eisler.theme`, applied as `data-theme` on `<html>` |
| `src/screens/*.tsx` | one file per screen: Projects, Overview, Stage, Run (Live activity), Gate, Artifacts, Decisions, Analyses, AnalysisReader, Metrics, Feedback, Report, Transcript, Library, Models (Reviews was removed by the concept B polish) |
| `src/app.css` | layout only; no colour, size or font that is not an `--ev-*` variable (one exception: the modal scrim) |
| `src/progress.tsx` | a stage's progress in words: `ROUND_CLASS`, `stallLook`, `figureLabel`, `historyRounds`, `Sparkline`, `StageProgressLine` (see "Harness v2" below) |
| `src/unsettled.tsx` | library items that need an in-person check: `UnsettledBadge`, `UnsettledChecks`, `InPersonChecks`, `usesLibrary`, `KIND_NAMES` |
| `src/mock/data.ts` | canned data: three projects (running in routing with a stall the critics diagnose, waiting at the gate, escalated on its cost limit), records, library (one unsettled footprint), the event `script` and a `reopenScript` |
| `src/mock/backend.ts` | `MockBackend`: the server's routes in memory, `requests` log, `overrides`, `emit` |
| `src/mock/install.ts` | `installMock` (replaces `fetch` for `/api/` and `EventSource`), `playScript`, `startBrowserMock` |
| `test/app.test.tsx` | 25 component/integration tests against the mock API (acceptance 2) |
| `test/build.test.ts` | builds the site and checks names, initial size and external references (acceptance 1) |
| `dev/serve-fixture.ts` | real server + scripted controller + fixture workspace, for acceptance 3 and for looking at the app |
| `dev/check-app.mjs`, `dev/flows.mjs` | browser check over the DevTools protocol; `flows.mjs` holds the interactive steps |
| `docs/screenshots/` | the screenshots of the browser run recorded below |

## Public API, one example each

The package exports only what another package needs to link into the app (`src/index.ts`):

```ts
import { artifactLink, anchorFromSearch, routes } from "@eisler/web";
artifactLink("usb-pd-source", { path: "library:datasheets/ti/tps55288.pdf", anchor: { kind: "page", page: 24 } });
// "/projects/usb-pd-source/artifacts/library:datasheets/ti/tps55288.pdf?anchor=%7B%22kind%22%3A%22page%22%2C%22page%22%3A24%7D"
anchorFromSearch("?anchor=%7B%22kind%22%3A%22page%22%2C%22page%22%3A24%7D");   // { kind: "page", page: 24 }
routes.gate("usb-pd-source");                                                    // "/projects/usb-pd-source/gate"
```

Inside the app, the pieces a new screen uses:

```tsx
const state = useAsync(() => api.decisions(slug), [slug, live.versions.decisions]);   // refetches when the store says so
<Async state={state} what="the decision log">{(data) => …}</Async>                    // loading / error+retry / data
const live = useProjectLive();            // { run, project, activity, feedback, changed, versions, connection }
<ArtifactPane slug={slug} entry={entry} markers={markers} focus={anchor} focusToken={openCount} onAnchor={…} />
<FeedbackDialog slug={slug} target={{ path, anchor }} onClose={…} onPosted={(item) => store.addFeedback(item)} />
<StatusBadge table={STAGE_STATUS} status={stage.status} />                            // icon + word, never colour alone
new ApiError("conflict", "…", 409)        // .code is one of the server's codes or "network"; .retryAfterSeconds on a 503
```

Tests and mock mode:

```ts
const backend = new MockBackend(); const uninstall = installMock(backend);
backend.overrides.push((request) => (request.path.endsWith("/gate") ? { status: 409, body: { error: { code: "conflict", message: "…" } } } : undefined));
backend.emit("usb-pd-source", { type: "stage", stage });      // as the server's event stream would
backend.last("POST", "/api/projects/usb-pd-source/feedback")?.body;
```

## Routes

As in the spec's table. `/projects/:slug` is the Run screen; `/projects/:slug/artifacts/<path>?anchor=<JSON>` is
the deep link (path segments URI-encoded, `library:` kept literal — the same form the report emits);
`/library`, `/library/parts/:ipn`, `/library/items/:kind/:name`. An unknown path shows "There is no page at this
address".

## Decisions and why

- **One module builds URLs** (`api.ts`, from `API_ROUTES`), one builds client routes (`links.ts`). A route that
  changes in contracts changes here in one place.
- **Live state is a small external store, not React state**: `ProjectStore` receives events and screens read an
  immutable snapshot with `useSyncExternalStore`. Lists a screen fetched over REST (checks, reviews, decisions,
  metrics, manifest, gate) are refetched when the matching counter in `live.versions` moves; nothing is patched
  into them from events, so the screen always shows what the server stored. `useAsync` keeps the previous data
  on screen while it refetches (no blanking on every event).
- **Activity renders at most once per 80 ms** however fast events arrive; the feed is a windowed list of
  26-px rows that follows the end until the reader scrolls up. A tool call is one line: its `tool-start` and
  `tool-end` are folded together (running → done / failed).
- **The gate posts only what the owner changed**: approve → `{ round, action: "approve" }`; send back →
  `{ round, action: "redirect", items: [{ id, action: "change", note }] }` (+ `note`, `decidedBy` when filled).
  "Approve and continue" is disabled while any item is marked Change, and "Send back" until every changed item
  has a note (or a general note exists), so the two buttons can never send a contradictory decision. The summary
  of what will be sent sits directly above the buttons and updates as items are changed. The decision form is
  shown only while the run is `awaiting-gate` and no decision of this round is stored.
- **409 at the gate** reloads the gate and shows the server's reason above the fresh state.
- **Escalation**: the window opens by itself on the Run screen when the run is `awaiting-human`; closing it
  decides nothing (a banner with "Decide" stays). Each button posts `{ escalationId, action, note? }`.
- **Artifacts layout**: tree and "about this artifact" share the left column below 1680 px so the viewer keeps
  the width (a board viewer has its own 272-px layer panel); from 1680 px the details move to a right column.
- **Markers** on an artifact = feedback for that path + findings of the *latest* review round per stage + the
  latest check issues (not excluded ones). The side-panel number equals the pin number. Opening a row navigates
  to the deep link, which is what moves the viewer (`focus` + `focusToken` = navigation count).
- **A descriptor is never shown with another artifact's entry**: `ArtifactPane` tags each fetched descriptor
  with the path/variant it was asked for.
- **Paths that are not in the manifest** (library files, evidence JSON, a link into a directory) open with a
  synthetic entry (`kind: "other"`, title = file name) through the same `views/` route.
- **Report links**: the report's `target="_parent"` links are intercepted in the same-origin iframe and followed
  with the router (no reload). Without that they still work — the server answers deep links with `index.html`.
- **Asset names carry a literal `h1` before Rollup's hash** (`index-h1DeKoO4QFue.js`). The server serves a file
  `immutable` only if its hash contains a digit, and a Rollup hash can be all letters about one time in four.
- **Mock data is one self-contained file** (`src/mock/data.ts`, type imports only) so mock mode, the tests and
  the fixture server all show the same project, and Node can load it without a build.

## Facts discovered

- **`Element.scrollIntoView()` returns a promise in Chromium 158.** `useEffect(() => el.scrollIntoView())`
  therefore returns a non-function and React throws "destroy is not a function" on unmount. Always use a block
  body in effects that call it.
- **`overflow-wrap: anywhere` on table cells** (the viewers' `.ev-table`) lets the browser shrink a column to one
  character. The app's own tables override it with `break-word` (`app.css`, "The app's own tables…").
- **Headless Chromium takes 20–25 s to start here** with a fresh profile. A check that depends on events
  arriving "a few seconds after start" misses them; `dev/flows.mjs` triggers the scripted events from the page
  (Stop, then Start again) instead.
- The server answers `/` and the assets **without** a token in token mode and 401 only on `/api/*`, so the app
  loads and can show the token hint.
- SSE events are named (`event: stage`), so `EventSource.onmessage` never fires: one listener per event type.
- Node 26 runs `dev/serve-fixture.ts` directly (type stripping); imports of other `.ts` files need the `.ts`
  extension and `allowImportingTsExtensions` in `tsconfig.dev.json`.
- `pkill -f <pattern>` / `pgrep -f` from a tool shell also match the shell's own command line; stop a dev server
  by its port (`ss -ltnp | grep <port>`).

## Where this differs from the spec

- **Generator's responses are listed under each review, not under each finding.** `ReviewView` (viewers) renders
  the findings and has no slot per finding; the Reviews screen shows, below each critic's review, one row per
  blocking finding with the generator's `fixed` / `deviation` answer, or "no answer yet".
- **Transcript is paged, not windowed.** 100 entries per request, "Load earlier entries" (`?before=`), and CSS
  `content-visibility: auto` so the browser skips off-screen entries. Entries have variable height; a windowed
  list was not worth the measuring code.
- **Library list shows the part's lowest status and the three item names**, not a badge per symbol / footprint /
  model: `PartsListResponse` carries one `status` per part. The per-item badges are on the part page.
- **Stock-unknown BOM lines are shown as "unknown"**; that they are also gate items is the harness's doing
  (the gate package), not something the screen derives.
- **"Re-run from <stage>"** uses `Feedback.routedTo` when it is a `StageId`; an item whose `routedTo` is absent
  or not a stage id shows "Waiting for an agent" instead of a button.
- **Run screen, completed run**: a "Start revision run" control with a stage picker was added (the controller
  takes `fromStage` only after completion).
- The `network` error code (request never answered) exists beside the server's codes.
- Root script `build:web` does not exist yet (root `package.json` is the integrator's): acceptance 1 was run as
  `npm run build -w @eisler/web` with the viewers already built.

## Verified

- `npx tsc -b packages/web` and `npm run typecheck -w @eisler/web`: clean.
- `npx vitest run packages/web`: **16 passed**. `app.test.tsx` (happy-dom, mock API): create a project and land
  on its run; a 201 whose run did not start → message + Start → the server's error; timeline from the event
  script, `accepted` shown as "Accepted by owner", a failed tool call as one line; the escalation window sends
  each of the three resolutions; gate approve body, change-one-item-and-send-back body, `GatePackage.feedback`
  listed, 409 refreshes; deep link `?anchor=` reaches the viewer as `focus` with findings and feedback pinned; a
  place picked in the viewer posts the expected feedback body and the marker appears at once; 503 → "KiCad is
  not available on the server" with retry; 401 → token hint. `build.test.ts`: `index.html` + assets all matching
  the server's immutable-name rule and no mock code; initial JavaScript < 300 kB gzipped (measured: **80 kB**
  JS + 8 kB CSS); no remote load and no host outside a reviewed list of namespaces and documentation links.
- `npm run build -w @eisler/web`: succeeds; `dist-static/` is 6.7 MB, almost all of it the viewers' lazy chunks
  (three, mermaid, ELK), fetched only when such a file is opened.
- **Real browser, real server (acceptance 3 and 4)** — Chromium 158.0.8127.88 (Linux Mint), headless,
  1280 × 800, driven by `dev/check-app.mjs` against `dev/serve-fixture.ts`: the real `@eisler/server` with KiCad
  10.0.5 rendering KiCad's `pic_programmer` demo as the project's design, the built `dist-static/`, and a
  scripted controller. Steps: every route below opened by direct navigation (= a hard refresh on a deep link),
  in light and in dark; the script records console errors, warnings, uncaught exceptions, failed requests and
  every request whose origin is not the server's.
  - Routes: `/`, `/projects/usb-pd-source` (run), `…/artifacts/kicad/usb-pd-source.kicad_sch`,
    `…/artifacts/kicad/usb-pd-source.kicad_pcb?anchor=<point>`, `/projects/bench-supply/gate`,
    `/projects/led-driver` (escalation window), `…/reviews`, `…/decisions`,
    `…/analyses/buck-inductor-ripple`, `…/metrics`, `…/feedback`, `…/report`, `…/agents/22`, `/library`,
    `/library/parts/ICS-00012`, `/library/items/footprint/VQFN-HR-26_4x3.5mm`,
    `…/artifacts/library:datasheets/ti/tps55288.pdf?anchor=<page>`.
  - Result: **all routes clean in both themes; no request left the origin.** The schematic (two sheets) and the
    board (15 layers, zoomed to the anchor with its pin) display; the report iframe shows the slideshow.
  - Interactive steps (`dev/flows.mjs`): Stop → header says Stopped; Start again → the routing row goes to
    "Checking, iteration 3 / 5" and 11 activity lines arrive with no reload; "Comment on page 1" in the PDF
    viewer → form → stored by the server as `F-0003` and listed beside the viewer; board "3D" → the model viewer
    with the GLB KiCad exported; report: slide changed to `#/board-overview`, "Comment on this slide" offers
    `slide board-overview`, and a link inside the report opens the board in the app without a reload.
  - Token mode (`--token secret`): `/` without the cookie shows "Open the link with your access token";
    `/?token=secret` loads the three projects and the address bar reads `/`.
  - Also at 1024 × 768 (dark), Run, Gate and the board: clean; the rail collapses to icons. Only the board
    screenshot was looked at.
  - Screenshots: `packages/web/docs/screenshots/` (`projects`, `run`, `sch`, `board`, `gate`, `esc`, `reviews`,
    `metrics`, `report`, `item` in light; `run`, `board`, `gate`, `analyses` in dark). Every screen was looked at
    in at least one theme while it was built; this final set was regenerated after the last CSS change and
    only the board, report, gate and run pictures of it were looked at again.
- Mock mode (`npm run dev:mock`) was driven the same way during development (all screens, both themes).

## Unfinished and known limits

- **Not run against the real harness** (the app package does not exist yet): run state, gate package, feedback
  status changes and metrics came from the scripted controller. The first run with real stages should check
  the timeline against real `StageState`s (titles, per-feature keys) and the "comment on the current stage"
  target (`mainArtifact` in `Run.tsx`): the first required artifact of a kind other than `other` that names one
  file (schematic → the `.kicad_sch`), else any that names one file, else the newest existing file matching a
  pattern (release → `release/<revision>/manifest.json`, looked up in the artifact manifest; the button is
  disabled until one exists). At the gate it is `gate/package.json`. The release lookup assumes the manifest
  lists `release/<rev>/manifest.json` as an entry; not checked against a real release.
- **The report shown was a three-slide stand-in**, not the report package's output. The hash form (`#/<id>`) and
  the link form follow `docs/notes/report.md`; not exercised with a real report.
- Not tested: Firefox, a physical tablet, a Raspberry Pi (no measurements of first paint or feed scrolling there).
- The modal has no focus trap (it takes focus, restores it, and closes on Escape; Tab can leave it).
- Feedback anchored to the report uses the path `report/report.json` (`REPORT_FEEDBACK_PATH` in `Report.tsx`).
  It has to be a file the report stage requires: the harness routes by `owningStage`, which matches
  required-artifact patterns, and the bare directory `report` matches none (verified with
  `packages/harness/dist/stages.js`), so such a comment had no `routedTo` once the run had completed.
- A stored gate decision is shown on the items (`choicesOf` in `Gate.tsx`): changed items are on "Change" with
  their note, read-only.
- The activity feed pairs a tool end with the oldest open call of the same tool in the same conversation
  (`AgentActivity` has no call id). Parallel calls that finish out of order get each other's result line.
- `LibraryStatus` in the header asks `status-report` once a stage from `library` on has started (`usesLibrary`); when that call fails
  it shows "Library status unavailable" (the reason is the tooltip) rather than an error panel.
- An activity burst older than the store's 500-item ring is gone from the feed; the transcript has everything.
- A reconnect the browser does by itself (dropped connection) replaces run state from the snapshot but does not
  refetch lists; they refetch on the next event of their kind or when the screen is reopened.
- When the event stream is answered with an HTTP error the browser closes it for good (`readyState` 2, no
  retry; seen in Chromium). `ProjectStore` then reopens it itself: after 2 s, doubling to 30 s, it refetches the
  project and the feedback, bumps every `versions` counter (a new stream replays nothing) and opens a new
  `EventSource`. On a 401 it stops: the token hint is showing and a reload is needed. A project that stays 404
  keeps being retried every 30 s with the header saying "reconnecting".
- An unknown project (`not_found` on load) shows only the top-level rail, not the project navigation.
- Symbols and footprints offer whole-artifact comments only in the library screens (no project to attach
  feedback to); inside a project they follow the descriptor (`unitsPerMm` + `frame`).
- Ideas not built (not in the spec): keyboard shortcuts for navigation, a "what changed since I last looked"
  view from `live.changed`, deep links to a single finding on the Reviews screen.

## Issues for other owners

- **integrator**: add to the root `package.json`
  `"build:web": "npm run build -w @eisler/viewers && npm run build -w @eisler/web"` (PLAN §12.1 item 4), and add
  `packages/web` to the root `tsconfig.json` references (declarations only, like viewers). Root `vitest`
  already picks up `packages/web/test/**/*.test.{ts,tsx}`.
- **integrator**: `dev/serve-fixture.ts` imports `@eisler/server` and `@eisler/kicad-runner`, which are not in
  this package's `package.json` (workspace links resolve them). Adding them as `devDependencies` would change
  the root lock file, so it was left for you to decide.
- **app**: pass `staticDir: packages/web/dist-static`; pass `stageOf` (the artifact tree shows the stage beside
  each entry) and `health` (the Projects screen shows KiCad, ngspice and models).
- **harness / app**: the Feedback screen offers "Re-run from <stage>" from `Feedback.routedTo`, and expects it to
  be a `StageId` (not a stage key such as `concept:power-stage`).
- **report**: the app reads the slide id from the iframe's `location.hash` (`#/<slide-id>`) and posts feedback
  with `{ path: "report/report.json", anchor: { kind: "slide", slide } }`.
- **viewers**: `ReviewView` has no place for the generator's response under a finding (see above); a
  `renderAfterFinding?: (finding) => ReactNode` prop would let the Reviews screen match the spec's wording.
  `.ev-table td { overflow-wrap: anywhere }` collapses narrow columns to one character per line.

## Wave-4 integration (2026-11-28)

- `Library.tsx`: a verification record whose `datasheet.document` is empty shows "No datasheet: the checklist of
  this item needs none" instead of an empty source link, and `refusedBecause` (now a contract field) is listed.
  `npm run build:web` and the 21 tests pass.
- **Run against the real harness** (the app's demo, headless Chromium 158 through `dev/check-app.mjs`): the gate
  was approved by clicking "Approve and continue"; run, schematic, board, gerbers, STEP, fab drawing, analysis,
  reviews, decisions, metrics, feedback, report, library, a library footprint and a library model opened clean
  (no console error, no failed or off-origin request). The Feedback screen offers "Re-run from report" for a
  comment posted on `report/report.json`, and that revision run works through the API. Screenshots:
  `packages/app/docs/screenshots/`. Still not exercised: typing feedback in the dialog against the real
  harness, the release stage's "comment on the current stage" target, clicking through the artifact tree.

## Added by the deploy builder (2026-11-28)

`screens/Projects.tsx`: when `/api/health` carries `modelProblems` (a server extension, see
`docs/contract-requests/deploy.md`; read through the local `Health` type) the health strip shows a red "Models
not configured" badge, the New project panel lists the reasons, and "Create and start" is disabled. Without
problems, `models: "faux"` now reads "Models scripted (demo)". No test was added; the 21 existing tests pass and
the state was looked at in headless Chromium against the installed service.

## Models screen (model-login builder, 2026-11-28)

- Route `/models` (`routes.models()`), rail item "Models", `src/screens/Models.tsx`: per provider a plain
  statement ("Claude subscription" / "API key from environment" / "Not signed in"), "Sign in with Claude" →
  the link (new tab) and the code field → signed in with "Sign out"; a model and thinking-level picker per role
  with "Save". `api.models`, `startModelLogin`, `completeModelLogin`, `cancelModelLogin`, `modelLogout`,
  `setModelRoles` in `api.ts` (`call` sends no body for `DELETE`).
- Projects: the "Models not configured" notice has a "Set up models" button; the models badge links to
  `/models` and names what is used ("Models: Claude subscription").
- Run: `LimitWaitBanner` (`components.tsx`) — while the run is running the screen asks `GET /api/models` every
  20 s and shows "Waiting for the subscription limit to reset" when a request is held. Since the model-switch
  change it names the limited model(s) and links to the Models page to switch (`offerSwitch={false}` on the
  Models page itself, which says the same without the link); see `docs/notes/model-switch.md`.
- Mock: `MockBackend.requireSignIn`, `signedIn`, `modelRoles`, `signInCode`, `modelsStatus()`; `data.models`.
  Default mock behaviour is unchanged (scripted demo).
- Test: `test/app.test.tsx` "models" (19 tests in the file now). Browser steps: `dev/flows-models.mjs`.
  Screenshots: `docs/screenshots/models-dark.png`, `models-signin-dark.png`.

## Live agent state on Run and Transcript (2026-11-28)

- `src/live.tsx`: `LiveAgents` (the "now" panel at the top of the Activity section), `AgentLiveCard`,
  `LivePartial`, `agentStatus(agent, now, waits)`, `useNow`, `ROLE_LABELS` (moved from `Run.tsx`).
- `ProjectStore`: `agents: AgentLive[]` and `lastActivityAt`. Every whole run state (the `run` snapshot that opens
  each event stream, a `run` event, every REST answer) replaces `agents` with `run.live`; a `live` event replaces
  one conversation's entry and `idle` removes it. Nothing is kept across a reconnect that the server did not say.
- The panel is driven by that state, not by the arrival of events: phase in words ("Thinking", "Writing",
  "Running write_file", "Waiting for the model to start answering", "Waiting for the subscription limit to
  reset" when `GET /api/models` reports a held request, "Retrying after a failed request", "Answer is being
  checked and reviewed"), a spinner while busy, "for 1 min 22 s · last output 3 s ago" counted by a one-second
  timer, and the end of the streamed reasoning or answer ("in progress — 12,428 characters so far, the end
  shown"). No output for 3 minutes (`SILENT_AFTER_MS`) while thinking, writing or requesting turns the card to
  the warning look without spinner; with no agent working it says so and shows the age of the last activity.
- Stage rows show a small spinner beside the conversation that is working.
- Transcript: reasoning of an assistant entry is a collapsible "Reasoning (n characters)" block (open when the
  entry has no text and was not interrupted), an aborted partial has an "interrupted" badge and a sentence, a
  failed request shows the provider's error, an entry with nothing says "(no text)". While the conversation works
  its live card is shown below the entries, labelled as not yet part of the transcript, and the newest page is
  fetched again whenever the agent's phase changes (earlier pages the reader loaded are kept).
- The activity feed now gets one `text` row per finished answer (before: a row per throttled partial), so the
  empty state reads "No finished step yet".
- Test: `test/app.test.tsx` "shows what an agent is doing from the run state it loads and from live events".
- Browser check (headless Chromium 158, real `@eisler/server` + real harness on SQLite with a faux generator
  thinking at 40 tokens/s, frontend built to a scratch directory, port 8097): the panel counted and its text grew
  with no activity rows; the service was killed with SIGTERM and started again while the page stayed open — the
  "Connection lost" banner came and went and the panel showed the re-sent request ("Thinking for 8 s") without a
  reload; the transcript showed the interrupted partials and the live card.
- Limits: elapsed times use the browser's clock against the server's timestamps (a skewed clock shifts them);
  "waiting for the subscription limit" is attributed to every agent in `requesting` (the models status does not
  say which conversation a held request belongs to) and follows the 20 s poll.
- Test fix: the "models" test in `app.test.tsx` read the role picker's value right after sign-in without waiting
  and failed about every second run of the file; it now waits for the value (6 of 6 runs pass).

## Parallel concept agents (added 2026-11-28, see `docs/notes/parallel-concept.md`)

- Models page: section "Design agents working at once" (number field + Save → `api.setMaxParallelAgents`),
  shown when `ModelsStatus.maxParallelAgents` is present; bounded by `MAX_PARALLEL_AGENTS` from contracts. Its text
  says a change applies the next time a feature finishes. The config-roles hint now says a change reaches
  running work from its next request (Part A made that true).
- Run page: the escalation banner/modal shows whenever an active run has `escalation` (other features may keep
  working, so not only in `awaiting-human`), and names the queued ones (`RunState.escalationQueue`). The limit
  poll and the activity feed treat `awaiting-human` with live agents as running.

## Phones and tablets (mobile builder, 2026-11-28)

Below **1024 px** the app is a responsive adaptation of the same design (same tokens, palette, both themes); at
1024 px and wider nothing changed (checked pixel by pixel, see "Verified" below). Everything is in the last
part of `src/app.css` ("Phones and tablets"), plus these code changes:

- `App.tsx`: one `Frame` component now holds rail + main column for every layout (before, four copies). Below
  1024 px a **menu bar** (`MobileBar`: menu button, project name, a "Gate" button while the gate is open) replaces
  the rail; the rail becomes a **drawer** (`.rail--open`, `visibility: hidden` while closed so focus cannot land
  in it) that closes on navigation, Escape and a tap on the scrim. Icon `menu` added to `ui.tsx`.
- `main.tsx` `trackVisualViewport()`: publishes `--app-vv-top` / `--app-vv-height` from `window.visualViewport`;
  below 1024 px the modal is a **bottom sheet sized to the visible viewport**, so the on-screen keyboard never
  covers the field or the buttons, and a focused field in a modal is scrolled into view when the keyboard opens.
- `index.html` viewport: `viewport-fit=cover` (safe-area insets are used for every edge: bars, drawer, page
  gutters, sheet footer) and `interactive-widget=resizes-content` (Chrome on Android shrinks the layout instead of
  covering it).
- Tables that are the main content of a phone screen become **one card per row** (`.table-cards`, each cell
  labelled from `data-label`): projects list, feedback, analyses list, library parts, model per role. Other
  tables (metrics, gate BOM, viewers' tables) scroll inside their own `.table-scroll` container.
- Artifacts screen: the list *or* the open artifact (class `artifacts--open`), with an "All" button back to the
  list; viewers get a fixed height (`100svh − 160 px`, landscape `100svh − 84 px`) so the page can still be
  scrolled past them from the bars and details.
- Run: stage list and activity stack and scroll with the page; Gate: the decision panel follows the items
  (not sticky); `.content` is `position: relative` below 1024 px (see facts). The working stage is centred only
  inside the stage list's own scroll container (`revealInStageList`, desktop); below 1024 px the screen opens at
  the top, with the header, run controls and the escalation / limit banners in view (it used `scrollIntoView`,
  which scrolled the whole page 400–1000 px down on touch sizes).
- Activity feed: text and tool rows are buttons. A tap (click, Enter) shows the row's whole text in
  `.feed__detail` under the list ("Full text of the selected step", scrolled into view; a second tap or × closes
  it). The tooltip stays for mouse users. Rows themselves stay one 26-px line so the list can stay virtual.
- Analyses: like Artifacts, below 1024 px the list *or* the open analysis (`analyses--open`), with an
  "All analyses" button (`.artifacts__back` styling) back to the list.
- Disabled buttons whose reason was only a tooltip (Gate "Approve and continue" / "Send back with changes", Run
  "Comment on the current stage") also write the reason in a `.touch-reason` line, shown only below 1024 px.
- Sizes below 1024 px: `--ev-control` 44 px (every button, select, tab, rail and tree row), type one or two
  pixels up per step (xs 12, sm 13, md 15, lg 17, xl 20), and 16 px in every input (phones zoom the page when
  a smaller field is focused).

Browser checks: `dev/check-app.mjs --device phone|small|landscape|tablet|keyboard|desktop` emulates a touch
device (real touch events, `pointer: coarse`, DPR 3) and **fails a route whose document scrolls sideways, or
whose document instead of `.content` scrolls at all**. `--steps dev/flows-mobile.mjs` drives the flows with
touch: `drawer`, `nav`, `board` (pinch, pan, double-tap, Fit, a layer toggle, press-and-hold → feedback sent),
`sch`, `model3d`, `keyboard` (feedback sheet in a 390 × 470 viewport), `gate` (approves!), `esc`, `feedback`,
`newproject`, `report` (needs a real rendered report in the fixture, see below), `signin` (mock server only).

```sh
node packages/web/dev/serve-fixture.ts --port 8095 &
npx vite --mode mock --port 5199 --strictPort   # in packages/web, for `signin`: the fixture has no models API
node dev/check-app.mjs --url http://127.0.0.1:8095 --device phone --steps dev/flows-mobile.mjs board=/projects/usb-pd-source/artifacts/kicad/usb-pd-source.kicad_pcb@9000
```

### Verified (headless Chromium 158, fixture server on port 8095, mock server on 5199)

- 18 routes (every screen, both viewers, PDF, library item, transcript) at 390 × 844 (light and dark),
  360 × 740, 844 × 390 and 820 × 1180: no sideways scroll, no document scroll, no console error except the
  fixture's own `GET /api/models` 404 on the Run screen (pre-existing: `serve-fixture.ts` passes no models
  service).
- Touch flows at 390 × 844: drawer → "Decision log" in two taps; board fit 48 % → pinch 145 % → double-tap
  290 % → Fit 48 %, one-finger drag moved the drawing by exactly (60, 40); layer toggle by tap; press-and-hold
  opened the feedback sheet with a point anchor, the comment was stored by the server (`F-0003`, `point`) and
  pinned; schematic pinch 28 % → 56 %; 3D: one-finger orbit and a pinch each changed the picture; gate approved
  by a tap (server stored `{ round: 1, action: "approve" }`); escalation sheet with 44-px buttons; report:
  a swipe and the 56 × 44 px next button each moved the slide (phone and landscape); new-project field focused
  at 16 px; Models (mock): "Sign in with Claude" → link `target=_blank`, code field focused at 16 px and in view,
  code pasted, sign-in finished, 10 role pickers 44 px tall. Smallest control found on a screen: 44 px.
- With the keyboard open (390 × 470): the feedback sheet's field (167–300) and Send button (414–458) on screen.
- 1440 × 900 before/after the change, 14 routes light + 3 dark + 2 mock: identical apart from antialiasing
  noise of a few pixels and live timers.
- Screenshots: `docs/screenshots/mobile/` (390 wide unless named landscape).

### Review fixes (fixer, 2026-11-28; `docs/reviews/mobile.md`, Resolution)

Run screen scroll, feed full text, analyses list-or-item, landscape Fit, touch targets, layer names, holds beside
a pin, disabled reasons: see the Resolution section of the review for the before/after numbers. Touch targets
added below 1024 px: mobile-bar "Gate" 44 px, `.ev-tab` min-width 44 px, Reviews fold summaries 44 px, the
Projects "Models: …" health link 44 px. `flows-mobile.mjs keyboard` now presses away from existing pins, so it
passes after a `board` run without restarting the fixture.

### Facts discovered

- **A tap that lands while a scroll container is still scrolling only stops the scroll** (Chromium, as on a real
  phone). Flows wait ~1 s after `scrollIntoView` before touching.
- **`.visually-hidden` legends (absolute, no positioned ancestor) made the whole document scroll** by their
  offset inside `.content` (2286 px on the gate page). On a phone that drags the menu bar away; below 1024 px
  `.content` is now positioned. The same latent issue exists on desktop and was left alone there
  (desktop had to stay unchanged); one line (`.content { position: relative }`) fixes it if wanted.
- Phone browsers often do not render a PDF inside an `<iframe>` (Android Chrome shows nothing, iOS the first
  page): the PDF viewer offers "Open the PDF at page n" below 1024 px.
- `Emulation.setTouchEmulationEnabled` + `mobile: true` makes `(pointer: coarse)` match in headless Chromium.
- A real keyboard cannot be emulated headless; the 390 × 470 `keyboard` device is the layout Chrome on Android
  produces with `interactive-widget=resizes-content`. iOS Safari keeps the layout viewport and moves the visual
  one, which `--app-vv-*` follows; that path is **not verified on a device**.

### Not done / limits

- Not tried on a physical phone or tablet (iOS Safari in particular: keyboard and `visualViewport`).
- Activity feed rows are one 26-px line (a dense log, below the 44-px target size); a tap selects one and shows
  its full text below the list.
- Tooltips (`title`) elsewhere are supplementary and stay hover-only (e.g. `stage__iteration`).
- Landscape phone: only the Artifacts viewer is sized to start with its controls on screen
  (`100svh − 134 px`: menu bar, status bar, artifact title bar). Analyses and library viewers sit under a page
  heading and keep `100svh − 84 px`: their controls are on screen after one scroll past the heading.
- Metrics, gate BOM and the viewers' data tables scroll sideways inside their container instead of becoming
  cards.
- The flows `gate` and `board` change the fixture (approve, a new feedback item); restart the fixture to reset.

## Gate evidence inline (2026-11-28)

The gate items' evidence is drawn on the page instead of listed as text and JSON links.

- `src/evidence.ts`: `parseEvidence(entry)` reads both forms an item's `evidence` takes: the contract's
  `ArtifactRef` and the strings agents write (`"analysis <id> run <runId>"`, `"analysis <id>"`,
  `"evidence E-<hex>"`, `"concept/bom.json"`, `"concept/budgets.json"`, any project path); paths
  `analysis/<id>[/runs/<runId>/…]` and `library:evidence/E-…` are recognised too. Anything else stays text.
  `groupEvidence(entries)` collapses repeats: one entry per analysis with every cited run id, newest first.
  Test: `test/evidence.test.ts`.
- `src/screens/GateEvidence.tsx` (used by `Gate.tsx` through `GateDataContext`, which holds the analyses list,
  budgets and BOM fetched once per round):
  - `ItemEvidenceView`: a `<details>` per item whose summary line counts analyses and their verdicts, budgets, BOM
    and stored pages. Open by default when the item cites at most 2 analyses (`OPEN_UP_TO`) and 3 stored pages;
    contents render (and fetch) only while open. It sits above the item's Approve / Change choice.
  - `AnalysisCard`: verdict of the **cited** run (from `AnalysesResponse.latest` when it is the latest, else
    `files/analysis/<id>/runs/<runId>/result.json`, cached per run; a 404 shows the latest run and says so; an
    older cited run says a newer one exists), "n of m limits met", failed limits always plus the first passing
    ones up to 3 (description, actual, limit), the run's SVG chart (click opens it full size; "Chart n" buttons
    switch series; a series without `plot` is drawn from its CSV), "Full result" = the viewers' `AnalysisViewer`
    in a sized box, opened on the cited run (the loader hands it `summary.latest = cited run`), and a link to
    the Analyses screen.
  - `BudgetMeters`: one meter per budget with a solid tick at the limit and a dashed tick for a second reference.
    Read from the contract (cost, area, thermal) plus the fields this project's concept stage added, each only
    when present: `cost.proposedCeilingUnit`, `cost.bomUnit`, `cost.status`, `area.utilisation`/`outlineMm`/
    `specOutline`, `mass.{estimatedG,targetG,restatedG}`, `power.inputCurrentA` (worst-case at 7.8 V vs the
    `spec…` key, `designMaximum`), `power.efficiencyPct` (minimum-type), `power.idleDrawUA`, `power.rail5VmA`,
    `thermal.{burst100W,ratedContinuousW_20V,status}`. The full set is shown once, in a "Budgets against their
    limits" section right after the Summary; items citing `budgets.json` get one line per budget.
  - `BomBreakdown`: parts cost per board by feature (from the "feature: …" prefix of each line's `note`; a
    prefix that is not one of the package's features counts as "shared") and the five most expensive lines.
    Shown above the BOM table and in items citing `bom.json`.
  - Stored pages: `library/files/evidence/<id>.json` is read for URL, date, type and `snapshot`; the link opens
    `library:<snapshot>` (PDF or HTML) in the Artifacts screen.
- `api.ts`: `api.libraryFile<T>(path)` and `api.text(url)` (CSV), both GET.
- Phones: a "Go to your decision" button above the summary (the decision panel is not sticky below 1024 px);
  budget lines stack label over bar and numbers. No server change.
- Verified against the live project `drone-usb-pd-source` (read-only: a scratch Vite config in
  `packages/web/.tmp/vite.live.config.ts` proxies GETs to 8081 with the token and refuses every other method),
  `dev/check-app.mjs` desktop (light and dark) and phone, scratch steps in `.tmp/flows-gate.mjs` scrolling to items,
  budgets, BOM, the decision and an opened "Full result": every route clean, no sideways scroll.
- Limits: the budget extras above are this concept stage's own keys, not contract fields; another project's
  extras are not drawn (the contract's three are). The `capability` object on G-01 is still shown as text by
  `ItemDetails`. The SVG charts follow the OS colour scheme, not the app's theme switch (as in the analysis viewer).

## Accept a library item for this design (added 2026-11-29)

`src/waivers.tsx` `WaiverPanel`: on the Checks and reviews screen, under a failing `verification.status` in the
newest round of each stage, every below-minimum item has an "Accept for this design" button that opens a reason
field and your name (`useOwnerName`), then `api.waiveItem` → `POST /api/projects/:p/waivers` with the content hash
from `result.data.belowMinimum` (results written before this change have none: the server then takes the current
content). Items already waived show "accepted by the owner (D-nnnn)". Items are read from the issues' `at.path`
(`library:footprints/…/<name>.kicad_mod`). Styles `.waiver*` in `app.css` wrap long names (no sideways scroll on
a phone; the textarea and buttons use the existing 44 px / 16 px touch sizes). The top bar's library badge title
lists the waivers. Not added to the mock backend (`src/mock/backend.ts`).

**Changed 2026-11-30 (harness v2):** the waiver is no longer a step the run waits for. The panel says so, the button
is a quiet "Accept for this design…", and an item the status report lists as `unsettled` shows "needs an in-person
check" with its reasons instead of the button. See "Harness v2" below.

## Overlay toggles on the drawings (2026-11-29)

Owner request: hide comments / ERC / DRC pins that cover the drawing. Built entirely in `@eisler/viewers` (see
`docs/notes/viewers.md`, "Overlay toggles"); **no server change**. The Artifacts screen already passes every
note as a `Marker` with its `kind` and `severity`. One web fix was needed: check-issue note ids were
`<checkId>/<index>`, which collide when the same check runs in several stages (the live project's ERC is stored
under both `schematic` and `placement`), giving duplicate React keys (a stale "Not placed" list) and pins that
could not be told apart. They are now `<stageKey>/<checkId>/<index>` (`notesFor` in `screens/Artifacts.tsx`).
The same issue reported by two stages still appears twice (two pins at one spot); deduplicating is left to the
integrator.

- What the owner sees: `Overlays <n drawn>` + `▾` at the left of the zoom controls on schematic and board views.
  The button hides or shows every pin (key `H`); the menu has Comments / ERC or DRC / Findings with counts and
  "errors only". Remembered per schematic vs board in `localStorage`, across artifacts and reloads.
- The "Comments and findings" list beside the viewer is untouched and still opens each item. Opening one (the
  `?anchor=` deep link plus `focusToken`) draws that item's pin even when its class is hidden, until the next
  toggle or focus. A comment placed while comments are hidden shows its new pin.
- Verified on a read-only copy of the live `drone-usb-pd-source` (scratch server script in
  `packages/web/.tmp/serve-live.ts`, real `@eisler/server` on port 8097 with a stub controller; copy and script
  deleted afterwards) with `dev/check-app.mjs --device desktop` and `--device phone`: board 278 DRC pins → 0 →
  278, DRC-off survives a reload; schematic sheet usb-pd-control 4 ERC pins hide/show, survive a reload, a deep
  link to one issue shows exactly that pin while hidden; placing a comment with everything hidden shows 1 pin.

## Review even when checks fail (added 2026-11-29)
Run page, Stages list: every unfinished started stage (not intake or gate) has a quiet button
"Review even when checks fail…" under its chips. It opens a dialog (reason required, your name) that calls
`api.setReviewDespiteChecks`. While on, the row shows a warning badge "Critics review despite failing checks"
(tooltip: who, when, why) and the button reads "Turn off"; a stage with the override on always shows it, even when finished.
Escalation sheet: an extra button "Retry and let the critics review despite failing checks" (not for `check-error`,
not when the override is already on; then the sheet says it is on). It sends `reviewDespiteChecks: true` with the retry.
Verified with `dev/check-app.mjs` on phone and desktop against a copy of a live project: no overflow, buttons wrap on phones.

## Harness v2: no round limit, progress, library stage, unsettled items (2026-11-30)

The owner's requirements of 2026-11-30 (contracts `b1e77c3`, `da87e80`): a stage runs until it passes or the owner
stops it; stalls are answered by the harness ("stall actions"), not by the owner; a `library` stage runs after the
gate; library facts no document can settle are `unsettled` and listed for an in-person check. **No server change**
(the server already passes run state, every event type, metrics and stage requirements through).

What the owner sees:

- **Run, stage rows.** "round 12" while a stage works, "12 rounds" once it has finished, "paused at round 12" when it
  waits again; no cap anywhere. Under the title, when `StageState.progress` exists (`StageProgressLine`): a sparkline
  of `progress.history` (zero baseline, muted line, accent dot for the latest value, a ring at an earlier best; each
  round a hover target "Round 9: 67 failing check items"), the figure ("67 failing check items" for a checkpoint
  round, "1 open blocking issue" for a review round), "best 24 in round 19" or "best so far (round 9)", the round class
  chip (`flat: nothing changed`, `flat: churning`, `flat: slow`, `no change made`, `worse than the best`, `improving`;
  none for `first`) and the stall action chip (`critics diagnosing`, `change of method`, `effort raised`,
  `arbitration`, `reopened placement`; none for `continue` / `pass`). Tooltips give the sentence behind each chip,
  flat rounds and new-information steps. A finished stage shows the line only when its history has more than one round.
- **Reopened stages.** A stage back at work after an `upstream` event says "Reopened by routing: <items>"; a stage
  that went back to pending (with rounds behind it) says "Waiting: it asked for placement to change, and resumes after
  it." or, without the event, "Waiting: the run went back to an earlier stage (<current>); …". Its chips are muted.
- **Activity feed.** Harness rows between the agents' steps (warning-coloured edge, only under "All"): "Routing
  reopened placement: <what>; <what>" from `upstream` events, and "Routing, round 13: 1 open blocking issue, flat:
  churning → change of method; open for two rounds or more: blind critic's B1 (round 10), 2 rounds" from `progress`
  events whose action is a stall action. A tap shows the full text (reasons, evidence, decision id).
- **Escalations.** Banner: "Stage “x” cannot go on by itself and waits for you." Reasons: check-error,
  agent-failure, budget ("reached the cost limit set for it"); `iteration-limit` still renders ("used every review
  round an older run allowed"). The sheet's text no longer says retry "gives more rounds".
- **Library stage** appears wherever stages are listed, from `GET /api/stages` and `STAGE_IDS` only (timeline, "Re-run
  from" picker, whose default is now the first stage after the gate, Feedback re-run). The top bar's library badge
  shows from the first started stage at or after `library` (`usesLibrary`), and its tooltip counts the items that
  need an in-person check.
- **Checks and reviews.** A "Needs an in-person check" section at the top from `StatusReport.unsettled` (each check id,
  the verifier's reason, the record id, a link to the item page). The waiver panel no longer reads as a step the run
  waits for (see the waiver section above); folds say "Round n".
- **Library.** Part page: under an item with `unsettled`, the badge and its checks. Item page: the badge, a sentence
  (designs may use it as a draft; check on the first article, then attest) and the checks. Evidence: verdict
  `unsettled` is a warning badge; a check with `undeterminable` shows "in person" instead of "fail".
- **Capability (metrics).** Columns "Rounds" (was Iterations) and "Tokens" (in · out, and "cache … read · … written"
  when a usage line has cache figures; the per-role tooltip has every figure). "Progress" (sparkline + first → last),
  "Stall actions" and "Compactions" appear only when some line has them, with totals.

Code:

| Where | What |
|---|---|
| `store.ts` | listens to `progress` and `upstream`; a `progress` record replaces the stage's `progress` at once (`progressOf`); `activity` is now `FeedItem[]` (`ActivityItem` or `HarnessItem`); `ProjectLive.upstream` keeps the last 50 upstream changes seen by this page; `STALL_ACTIONS` |
| `progress.tsx` | `ROUND_CLASS`, `stallLook(action, reopened?)`, `figureLabel`, `inSentence`, `historyRounds`, `Sparkline`, `ProgressSparkline`, `StageProgressLine` |
| `unsettled.tsx` | `usesLibrary(run)`, `UnsettledBadge`, `UnsettledChecks`, `InPersonChecks`, `KIND_NAMES` |
| `screens/Run.tsx` | `stageTitles`, `roundLabel`, `reopenNote`, harness feed rows (`harnessText`), escalation texts, `FIRST_AFTER_GATE` |
| `mock/data.ts` | no `maxIterations`; `library` requirement and state (passed, 4 rounds); routing stalled at 67 in round 10 with the critics diagnosing (`routingProgress`); `script` ends with `round11` (67 → 61, improving) as round 12 starts; `reopenScript` (routing reopens placement); led-driver escalated on `budget`, `oldEscalation` (`iteration-limit`); one unsettled footprint (`inductorPin1`) in items, evidence and the status report; metrics with cache tokens, progress, stall actions, compactions |
| `mock/backend.ts`, `dev/serve-fixture.ts` | an approved gate leads to the stage after the gate; an unsettled draft may be attested `prototype-proven` (the library's rule in `packages/verification/src/records.ts`) |

```tsx
<StageProgressLine progress={state.progress} iteration={state.iteration} reopened="placement" />
historyRounds({ ...progress, history: [9, 4, 4, 0], best: 0, bestIteration: 4 }, 4);   // [1, 2, 3, 4]
<InPersonChecks items={report.unsettled ?? []} />
```

Decisions:

- **Round numbers on the sparkline come from `bestIteration`.** The harness moves `bestIteration` only when the figure
  falls below the best (`packages/harness/src/progress.ts`), so the first history entry equal to `best` is that round.
  The placing is used only when the last entry lands on the current round or the one before (a round in progress has
  no figure yet: the harness increments `iteration` when it sends the generator back); otherwise points are labelled
  "Round k of this attempt".
- **A `progress` event patches the stage's progress** so the row moves even if no `stage` event follows; a later
  `stage` or `run` event replaces it as before.
- **Upstream changes are kept per page.** `RunState` does not carry them and the server replays events only after a
  `Last-Event-ID`, so after a reload a reopened stage shows only its status and the generic "went back to an earlier
  stage" note; the request is in the decision log (`UpstreamChange.decisionId`).
- **The status report is fetched on the Checks screen only once the library is in use** (`usesLibrary`); a failure
  then shows a compact error saying the in-person list is missing, never a silent empty list.
- **A stall row is not written for an `upstream` action**: the `upstream` event that comes with it says more.
- **Metrics keep the old columns where they were**: Progress sits after Rounds; Stall actions, Compactions and Tokens
  come last. The table already scrolled sideways inside its box at 1280 px before this change.

Smaller changes on the way: the Gate's approve hint no longer says "Approving starts the schematic" (it says the run
goes on by itself and comes back only if it cannot go on at all); the verification table of an evidence record now
sits in a `.table-scroll` box (it made the item page scroll sideways on a phone once the mock had such a record);
"1 check passes" instead of "1 checks pass"; `serve-fixture.ts --reopen` plays `reopenScript` after the routing
round, and `dev/flows.mjs` has a `reopen` step for it (`live` still expects the routing round alone).

### Verified (harness v2)

- `npm run typecheck -w @eisler/web`: clean. `npm run build:web`: passes (viewers, then web; `tsc -b` clean).
- `npx vitest run packages/web packages/viewers`: **59 passed** (web 30: `app.test.tsx` 25, `evidence.test.ts` 2,
  `build.test.ts` 3; viewers 29). New in `app.test.tsx`: the routing row before and after the script (round,
  figure, best, class, stall chip, the sparkline's accessible series) and "12 rounds" once passed; a reopen
  (`reopenScript`): routing pending "paused at round 12" with "reopened placement" and the waiting note, placement
  "Reopened by routing: …", the harness lines in the feed (upstream and a `change-method` stall with a recurring
  issue) and their absence under one conversation's tab; an `iteration-limit` escalation still renders; the Checks
  screen's in-person list and a failing `verification.status` (as the new check writes it: an `unsettled` warning
  with `belowMinimum[].unsettled`) showing the unsettled item without an accept button and the other with one; the
  item page's unsettled check and `unsettled` verdict; the metrics columns and figures.
- Real server, built site, headless Chromium 158 (`dev/check-app.mjs` against `dev/serve-fixture.ts`, port 8095):
  desktop 1440 × 900 light: Run, escalation (budget), Checks and reviews, Capability, part `IND-00004`, item
  `footprint/L_Coilcraft_XAL7070`: no console error, no off-origin request, except the fixture's known
  `GET /api/models` 404 on the Run screen. `flows.mjs live` (Stop, Start again, the script through the server's event
  stream): routing ends "Generating · round 12 · 61 failing check items · best so far (round 11) · improving", 9
  activity lines. `flows.mjs reopen` against `--reopen`: as in the unit test. Phone 390 × 844 dark (touch): Run
  after the reopen, Checks, Capability, part, item, escalation: no sideways or document scroll (the item page did
  scroll sideways before the evidence-table fix above; re-checked clean). Every screenshot was looked at.
- Screenshots: `packages/web/docs/screenshots/v2/` (`run-stall-light`, `run-reopen-light`, `run-reopen-phone-dark`,
  `checks-in-person-light`, `metrics-light`, `item-unsettled-light`, `escalation-budget-light`).
- Not checked in a browser: the waiver panel with an unsettled item (the fixture has no failing
  `verification.status`; the unit test covers it), tablet and landscape sizes.

Not done / limits:

- Not run against the v2 harness (it is being rewritten): `progress`, `upstream`, `unsettled` came from mock data
  and the fixture. Check against the first real v2 run: that the harness emits `stage` with `progress` (or `progress`
  events), the shape of `recurring[].issue` (`harnessText` reads `critic:round:findingId`, anything else verbatim),
  and that `history` stays one kind of round (the anchor above assumes it).
- The parts list cannot show unsettled items: `PartsListResponse` carries one status per part.
- The arbiter's ruling (`reviews/<stage>/<NN>/arbitration.json`) and `Finding.restates` are not shown: the reviews
  route does not return arbitrations, and the task did not ask for them.
- `ProgressRecord.closed` / `opened` / `changed` are not shown (only `recurring`, in the feed's stall rows).

Issues for other owners:

- **integrator (contracts)**: a reload loses upstream changes. `RunState.upstream?: readonly UpstreamChange[]` (the
  open requests) or `StageState.reopenedBy?: UpstreamChange` would let the Run screen say why a stage was reopened
  after a reload. `PartsListResponse` could carry `unsettled: number` per part for the parts list.
- **harness**: the web reads `StageState.progress` for the row and `progress` events for the feed's stall rows; an
  action is listed when it is `critics`, `change-method`, `effort` or `arbitrate`.

## Concept B: overview and drill-down (2026-12-02, branch `ui-concept-b`)

A UI concept built for the owner's review, answering the 2026-12-01 complaints in `run-observations.md`.
`packages/web/docs/concepts/b/README.md` has what is built, the screenshots and the limits. Routes: `/projects/:slug` is the overview (the Run
screen moved to `/projects/:slug/live`), `/projects/:slug/stages/:key[/:tab]` the stage pages,
`/projects/:slug/analyses/:id` the full-page analysis reader. The gate's body was rewritten
(`src/gatefold.ts` folds assumptions and risks into decision cards by shared `decisionIds`). Rule for the new pages:
the content area is the only scroll area.

### Concept B polished into the whole app (2026-12-02)

`packages/web/docs/concepts/b/README.md` lists every change by screen; `docs/concepts/b/polished/` holds the
screenshots. What someone extending the app needs:

- **Files.** `src/shell.css` holds the design tokens (they override the viewers' `--ev-*` defaults, light and dark),
  the rail, the desktop top bar and the phone shell. Per-area styles: `src/css/live.css` (Live activity,
  transcript), `src/css/files.css` (Artifacts, Library), `src/css/admin.css` (Projects, Models, Metrics, Feedback,
  Decisions, Report). They load after `app.css` and `concept.css` (`main.tsx`).
- **Navigation.** `projectItems` / `globalItems` in `App.tsx` are the only list of places; the rail, the phone's
  bottom navigation (first four project items plus More) and the More sheet all read them. A place that belongs to
  another (stage pages to Overview) says so with `also`. `parentOf(pathname)` is the phone's back arrow.
- **Superseded screen.** `/projects/:slug/reviews` redirects (replace) to the overview; `Reviews.tsx` is deleted.
  The waiver panel is on the stage Checks tab (latest round, failing checks), "Needs an in-person check" on the
  overview (and on that tab when `verification.status` fails).
- **Pages.** Use `PageHeader` (`crumbs`, `title`, `lead`, `meta`, `actions`; primary action last) and `.section`
  cards; nothing inside a page sets `overflow: auto`. `.hide-phone` hides what the bottom navigation offers.
- **Records cache.** `useProjectRecords` now caches per `ProjectStore` (a `WeakMap`), not per module: a test's or a
  reopened project's fresh store starts empty. Before, one test's records leaked into the next.
- **`.content { position: relative }`** now applies on every width (it was phone-only): on desktop, visually hidden
  labels made the document itself scroll when something called `scrollIntoView`.
- **Looking at real data safely.** `dev/serve-snapshot.ts` serves a copied workspace with the real server and no
  harness: run state from `.eisler/run-state.json`, conversations read-only from `.eisler/run.sqlite`, analyses and
  library through their real packages; starting, stopping, deciding and feedback are refused. `--gate-open` shows the
  run waiting at its gate. The server refuses symlinks out of the project root, so a copy without
  `gate/decision.json` (to see the undecided gate) needs real files: copy the small directories and hard-link
  `analysis/` (`cp -al`). Point Vite at it (`EISLER_SERVER=http://127.0.0.1:8093 npx vite --port 5190`) to look at
  source changes without a build. `dev/shots-concept-b.sh` takes the polished screenshots; `check-app.mjs` gained
  `--scale` (scale 1 phone shots are cheap to look at) and runs the step `gate-change` for a route named
  `21-gate-change`.
- **Android WebView.** The page is ready for a wrapper: `viewport-fit=cover` with safe-area insets on the app bar,
  bottom navigation and sheets; `theme-color` follows the theme; history navigation only (`pushState`), so the
  wrapper's back button should call `goBack()` while `canGoBack()`. Not tried in a WebView.

## "Get the Android app" (added 2026-12-02)

`App.tsx`, rail footer: a plain `<a href="/eisler.apk" download>` above the theme switch, hidden when the user agent
contains `EislerAndroid/` (the app's WebView). The server guards `/eisler.apk` like `/api` (token or tailnet
identity); 404 until `deploy/build-apk.sh` has run. No test added.
