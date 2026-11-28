# Review: web (wave 3)

Verdict: **pass-with-fixes**. Every screen in the spec exists and works against the real `@eisler/server`; one
major routing defect (report slide feedback) and a handful of minor ones. Nothing blocks dependants.

## What I ran

- `npx tsc -b packages/web`, `npm run typecheck -w @eisler/web`: clean.
- `npx vitest run packages/web`: 16 passed (13 app tests against the mock API, 3 build tests incl. a production build).
- `dist-static/`: `index.html` references only `/assets/*-h1<hash>`; every `http(s)://` host in the bundle is a
  namespace or a documentation link (w3.org, chevrotain.io, github.com, eclipse.org, react.dev, wikipedia, langium).
- `node packages/web/dev/serve-fixture.ts --port 8097` (real server, KiCad 10 rendering the demo project), then:
  - `curl`: `/` 200; hard refresh of `/projects/usb-pd-source/artifacts/kicad/usb-pd-source.kicad_sch` → `index.html`
    `no-cache`; SSE first frame is a `run` snapshot without `id:`; `files/library:datasheets/...pdf` 200;
    `views/report` → html descriptor.
  - Headless Chromium 158 through `dev/check-app.mjs` with my own steps (`packages/web/.tmp/critic/steps.mjs`):
    gate "change one item + send back" (buttons enable/disable correctly, summary matches, decision stored, form
    disappears, header goes to Running); escalation window (focus lands in the guidance box, Escape closes it,
    banner "Decide" reopens it, "Accept as is" is accepted and the run resumes); unknown project and unknown
    artifact show the server's message with Retry; a JSON record in the manifest opens; back button works;
    `?token=abc&x=1` is stripped to `?x=1`; library item page with attest form renders.
  - Same script at 820x1180 and 1024x768 for Run, Gate, schematic, Reviews, Metrics: no console errors, no
    horizontal overflow, viewer pane 736x456 / 676x660; screenshots looked at (schematic at 820, gate at 1024).
- Harness cross-check (`packages/web/.tmp/critic/stages.mjs`, using `packages/harness/dist/stages.js`): which path
  the Run screen's "comment on the current stage" picks per stage, and which stage `owningStage` gives for the
  paths the app posts feedback to.
- `feedRows` exercised directly with parallel tool calls (`packages/web/.tmp/critic/feed.test.tsx`).

## Findings

### Major

1. **Feedback from "Comment on this slide" is posted to a path the harness cannot route.**
   `src/screens/Report.tsx:63,67` posts `{ path: "report", anchor: { kind: "slide", slide } }`. With the real
   stage table, `owningStage(DEFAULT_STAGES, slug, "report")` returns `undefined` (`report/index.html` and
   `report/report.json` both return `report`). The harness then falls back to `state.currentStage`
   (`packages/harness/src/project.ts:501`), which is absent once the run has completed — the normal moment to read
   the report. The item is stored without `routedTo`, so the Feedback screen shows "Waiting for an agent" and never
   offers "Re-run from report" (`src/screens/Feedback.tsx`, `isStageId(item.routedTo)`). The report package's own
   slide references use `report/report.json` (`docs/notes/report.md`, check issues). The notes list this as an
   "if"; it is a verified mismatch. Fix: post to `report/report.json` (or `report/index.html`) and adjust the
   marker lookup accordingly.

### Minor

2. **A stored gate decision is shown with every item on "Approve".** After "send back with changes", reloading
   `/projects/bench-supply/gate` shows the banner "You sent this round back with changes (1 item(s) changed)" but
   the changed item's radio is on Approve and its note is nowhere (screenshot
   `packages/web/.tmp/critic/shots-1024x768/gate-light.png`). `GateBody` renders items from local `choices` only
   (`src/screens/Gate.tsx:247,259,325`) and never from `decision.items`. What was sent is correct; what is shown
   afterwards is not.

3. **"Comment on the current stage" picks the first exact pattern, which is not always the main artifact.**
   `mainArtifact` (`src/screens/Run.tsx:310`) with the real stages gives: schematic → `kicad/<slug>.kicad_pro`
   (not the `.kicad_sch`), release → nothing (both patterns have `*`, button disabled), gate → `gate/decision.json`.
   Placement and routing give the board, concept the proposal. Prefer the first pattern whose kind is not `other`,
   and have a fallback for release.

4. **The event stream is never reopened after an HTTP error.** `src/store.ts:80` sets "reconnecting" on every
   `error`, but a browser closes an `EventSource` for good when the response is not 200 (checked in Chromium:
   `new EventSource("/api/projects/nope/events")` → `readyState` 2, one error, no retry). After a 401 (token
   changed), a 404, or a 5xx from anything in front of the server, the header says "Connection lost —
   reconnecting" indefinitely and no live update arrives until a reload. Connection refused (plain restart) does
   retry. Check `readyState === EventSource.CLOSED` and reopen with a delay, or say that a reload is needed.

5. **Parallel calls of the same tool are folded wrongly in the activity feed.** `feedRows`
   (`src/screens/Run.tsx:124-144`) keys open calls by `conversation:toolName`, one slot. Input start A, start B,
   end A (error), end B gives rows `A running` (forever), `B → "A done", failed`, plus an extra `B done` row.
   A per-key FIFO queue would be right in the common case (the contract has no call id).

6. **Acceptance 1 cannot be run as written**: root `package.json` has no `build:web` and root `tsconfig.json` does
   not reference `packages/web`. Integrator's files; the notes ask for both. `npm run build -w @eisler/web` works.

7. An unknown project (`/projects/nope`) shows the correct error, but the rail still lists the full project
   navigation for it (`src/App.tsx`, `ProjectFrame` rendered regardless of the load error).

## Checked and found sound

- Deep-link form equals what `packages/report/assets/report.js:245-248` emits (segments encoded, `library:` literal).
- Library item file layout in `Library.tsx` (`itemFile`) matches the contract comment on `LibraryItemRef`.
- Harness emits `stage`/`gate`/`escalation` followed by `run` (`project.ts:336-340`), so the store's reliance on
  `run` events for `status`, `currentStage` and cost holds; a fresh SSE connection replays nothing, a resumed one
  replays in order, so replayed older events converge on the snapshot.
- Gate bodies: approve → `{ round, action }`; send back → per-item `change` entries only; the two buttons cannot
  contradict each other.
- CSS: no colour outside `--ev-*` except the modal scrim; `prefers-reduced-motion` handled.

## Notes file

`docs/notes/web.md` is sufficient for the next builder: layout, API with examples, decisions, discovered facts,
deviations from the spec and limits are all there and matched what I observed. The only correction needed is
item 1 (the notes treat the report path as possibly wrong; it is wrong against the built harness).

## Resolution

Fixer pass, wave 3. `npx tsc -b packages/web`, `npm run typecheck -w @eisler/web` clean; `npx vitest run
packages/web`: 21 passed (5 new); `npm run build -w @eisler/web` rebuilt `dist-static/`. Not re-run in a real
browser against the real server; the fixes are covered by the tests against the mock API named below.

1. **Report slide feedback path — fixed.** Reproduced with `packages/harness/dist/stages.js`: `report` →
   undefined, `report/report.json` → `report`. `Report.tsx` now posts to `report/report.json`
   (`REPORT_FEEDBACK_PATH`) for both the slide and the whole-report comment. There was no marker lookup to adjust.
   Notes corrected.
2. **Stored gate decision shown as all-approve — fixed.** A decided round renders its items from
   `decision.items` (`choicesOf`), read-only, note included. Test: "shows a stored decision's changed items as
   changed, with their notes".
3. **Comment target of the current stage — fixed.** `mainArtifact` prefers an exact pattern whose kind is not
   `other` (schematic → `.kicad_sch`), uses `gate/package.json` at the gate, and for a stage with only wildcard
   patterns (release) takes the newest matching entry of the artifact manifest; the button stays disabled, with a
   reason, until such a file exists. Test: "comments on the stage's real main artifact". The release lookup has not
   been checked against a manifest written by a real release.
4. **Event stream not reopened after an HTTP error — fixed.** `ProjectStore` reopens a stream the browser closed
   (2 s, doubling to 30 s), refetching project and feedback and bumping every version counter first. It stops on
   401 (the token hint takes over). Still open in a small way: a project that stays 404 is retried indefinitely
   under "reconnecting" rather than reported as gone. Test: "reopens the stream after the server answered it with
   an error".
5. **Parallel calls of one tool misfolded — fixed** with a FIFO queue per conversation and tool name. Calls that
   finish out of order still swap result lines (no call id in the contract). Test: "pairs parallel calls of one
   tool with their own ends".
6. **Root `build:web` and tsconfig reference — still open.** Integrator files; the request stands in
   `docs/notes/web.md` under "Issues for other owners".
7. **Unknown project shows project navigation — fixed.** A `not_found` on load renders the plain rail with the
   error and Retry. Test: "says there is no such project and offers none of its screens".
