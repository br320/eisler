# Spec: web

Wave 3 · owns `packages/web/` · package `@eisler/web` · depends on `@eisler/contracts` (API types),
`@eisler/viewers`. Revision 3: written against the **built** server and viewers — read `docs/notes/server.md` and
`docs/notes/viewers.md` first; they are the reference for every route and prop named here.

Third-party dependencies (already installed; do not add others): runtime `react@19.3.1`, `react-dom@19.3.1`; dev
`vite@7.3.8`, `@vitejs/plugin-react@5.2.0`, `@types/react@19.3.3`, `@types/react-dom@19.3.0`, `happy-dom@21.0.4`,
`@testing-library/react@16.3.3`, `@testing-library/dom@10.4.2`. Tests: vitest, happy-dom selected per file
(`// @vitest-environment happy-dom`), named `test/**/*.test.tsx`; copy the `localStorage` workaround from
`docs/notes/viewers.md` "Tooling" (Node 26's global shadows happy-dom's). `tsconfig.json`: `"jsx": "react-jsx"`,
DOM libs, `emitDeclarationOnly`. `@eisler/viewers` must be built (`npm run build -w @eisler/viewers`) before this
package can bundle; the root script `build:web` does both.

## Purpose

The web application — the only user interface. From it the owner starts a project from a brief, watches the run
live, passes the single human gate, opens and views every artifact, leaves feedback anchored to an artifact, handles
an escalation if a stage cannot converge, attests library items, and reads the final report. It is a static
single-page app served by `@eisler/server`; it runs on the owner's desktop and on a Raspberry Pi, is reached over
Tailscale, and must work with no internet.

## Stack and build

- React 19 + TypeScript + Vite 7; client-side routing with a small in-package history router (no dependency);
  plain CSS built on the viewers' `--ev-*` variables.
- **Everything is bundled.** No CDN links, no remote fonts (the viewers' system font stacks), no analytics.
  `npm run build -w @eisler/web` writes the site to `packages/web/dist-static/` (git-ignored; built at install
  time by deploy — PLAN D4). `index.html` is `no-cache`; other assets get a content hash **containing a digit** in
  their file name (the server marks only those `immutable`).
- One typed API client module built from `API_ROUTES` and the request/response types in contracts; no hand-typed
  URLs elsewhere. Errors are `ApiError` with codes `not_found`, `bad_request`, `conflict`, `unavailable` (honour
  `Retry-After`), `internal`, `unauthorized`, `range_not_satisfiable`.
- Live updates: one `EventSource` per open project on `/api/projects/:project/events`. The first message after
  every (re)connect is a `run` snapshot **without an event id** — replace the stored run state with it; later
  events carry ids and the browser resumes with `Last-Event-ID` by itself.
- **Token.** In token mode the owner opens `/?token=…` once; the server sets a cookie and everything (fetch,
  `EventSource`, images, iframes) works after that. The app only has to keep the first load intact, strip the
  token from the address bar afterwards (`history.replaceState`), and on a 401 show "open the link with your
  access token" instead of an empty screen.
- `npm run dev -w @eisler/web`: Vite with a proxy to a server on `127.0.0.1:8080`; `mock` mode serves canned
  responses and a scripted event stream from `src/mock/` so the UI can be developed without the backend.

## Routes and what they call

`:slug` is the project. All API paths are under `/api`. File and view URLs take a project-relative path, or
`library:<path>` for a library file — both forms come straight from `ArtifactRef.path` and the manifest.

| Client route | Screen | Server calls |
|---|---|---|
| `/` | **Projects** | `GET /projects`, `GET /health`; create: `POST /projects` `{ name, brief, start? }` → 201 `ProjectResponse` |
| `/projects/:slug` | **Run** | `GET /projects/:slug`, `GET /stages`, events; `POST …/run` `{ fromStage? }`, `POST …/stop`; `POST …/escalation` |
| `/projects/:slug/gate` | **Gate** | `GET …/gate` → `{ package, decision }`; `GET …/files/concept/bom.json`, `…/files/concept/budgets.json`; `POST …/gate` |
| `/projects/:slug/artifacts[/*path]` | **Artifacts** | `GET …/artifacts`; `GET …/views/<path>` (`?view=3d` for a board's 3D variant); files through the URLs inside the descriptor |
| `/projects/:slug/reviews` | **Checks and reviews** | `GET …/checks?iteration=all`, `GET …/reviews` |
| `/projects/:slug/decisions` | **Decision log** | `GET …/decisions` |
| `/projects/:slug/analyses[/:id]` | **Analyses** | `GET …/analyses`, `GET …/analyses/:id/runs` |
| `/projects/:slug/metrics` | **Capability assessment** | `GET …/metrics` |
| `/projects/:slug/feedback` | **Feedback** | `GET …/feedback`, `POST …/feedback` |
| `/projects/:slug/report` | **Report** | iframe `src` = `/api/projects/:slug/files/report/index.html` |
| `/projects/:slug/agents/:conversation` | **Transcript** | `GET …/conversations/:conversation` |
| `/library[/parts/:ipn]`, `/library/items/:kind/:name` | **Library** | `GET /library/parts?text=`, `GET /library/parts/:ipn`, `GET /library/items/:kind/:name`, `GET /library/views/<path>`, `POST /library/items/:kind/:name/attest` |

The server answers every non-API GET that is not a file with `index.html`, so deep links survive a hard refresh —
including artifact paths that end in an extension.

**The artifact deep link is a contract with the report package:**
`/projects/<slug>/artifacts/<path>?anchor=<encodeURIComponent(JSON.stringify(Anchor))>`, with `library:<path>`
for library files. The report's provenance chips emit exactly this; findings, check issues and feedback items in
this app link the same way. Parse `anchor`, pass it as the viewer's `focus`.

## Screens

- **Projects.** List with status badge, current stage, last update. "New project": a name and a large free-text
  brief box ("describe what you want, as you would to a design engineer"); submit creates and starts. A 201 whose
  `run.status` is not `running` means the start failed: say so and offer "Start" (which reports the error).
  Health strip: KiCad, ngspice, models (`configured` / `faux`).
- **Run.** The stage timeline from `/stages` and `RunState.stages` (per-feature concept stages expanded): status
  (`pending`, `generating`, `checking`, `reviewing`, `awaiting-human`, `passed`, **`accepted`** — shown as
  "accepted by owner", distinct from passed —, `escalated`, `failed`, `skipped`), iteration `n / max` (the
  iteration number keeps counting across retries and redirects; `max` moves with it), a chip per check and per
  critic. A live activity feed from `activity` events, grouped by conversation, generator and critics visually
  distinct, tool calls one line each. Cost so far. Stop / Start. Banner with a link when the run is
  `awaiting-gate`; a modal when it is `awaiting-human` (the `Escalation`: reason — including `agent-failure` and
  `check-error` —, summary, links to what is open; **Retry with guidance / Accept as is / Stop**).
- **Gate.** Summary, then each `GateItem` as a card (grouped by `feature`) with proposal, rationale and evidence
  links; per item **Approve / Change (+ note)**. BOM table from `concept/bom.json` (`ProjectBom`): quantity, value,
  MPN, unit price with a link to the stored evidence (`library:evidence/<id>.json`) and its date, stock — "unknown"
  is shown plainly and such lines are also gate items —, library status. Budgets from `concept/budgets.json`
  (`Budgets`): cost against target, area required against available, thermal analyses with pass/fail and links.
  **Feedback posted while waiting** (`GatePackage.feedback`) listed beside the items. Two buttons: **Approve and
  continue** / **Send back with changes**; no free-text question fields other than notes. Shows the stored
  `decision` only when its `round` equals the package's. A 409 (already decided / wrong round) refreshes the screen.
- **Artifacts.** Tree from the manifest grouped by kind (the manifest carries a `stage` only once the server
  follow-up passes `stageOf`; group by kind first, by stage when present). Selecting an entry fetches its
  `ViewDescriptor` and renders the viewer (next section). Side panel: markers for that artifact, provenance
  (`sources`), raw download. A board offers a 2D / 3D switch (`?view=3d`). A 503 `unavailable` shows "KiCad is not
  available on the server" with a retry after the given delay.
- **Checks and reviews.** Per stage and iteration (from each `CheckResult.stageKey` / `iteration`):
  `CheckResultView`, `ReviewView`; blind and design-review side by side; under each blocking finding the
  generator's `FindingResponse` (`ReviewsResponse.responses`). `onOpenIssue` / `onOpenFinding` navigate to the
  artifact deep link.
- **Decision log.** `DecisionLogView`, filter by stage and kind.
- **Analyses.** List with pass / fail / stale / **load error** (`AnalysisSummary.loadError`); opens the analysis
  viewer.
- **Capability assessment.** Per-stage table and simple bars (plain CSS): iterations, check failures, findings by
  critic and severity, tool calls and errors, cost, wall time; totals. A metrics line with outcome `stopped` is an
  attempt the owner stopped: include its cost in totals, show it greyed, do not count it as a stage result.
- **Feedback.** Every item with status, the stage that owns the artifact (`routedTo`), the stage it was delivered
  to (`deliveredTo`), and the agent's resolution. During a run nothing needs clicking; "Re-run from <stage>"
  appears for open items only when no run is active.
- **Report.** The slideshow in a same-origin iframe; "comment on this slide" reads the slide id from the iframe's
  URL hash and posts feedback with `{ kind: "slide", slide }`. A link in the report (the deep-link form above,
  opened in the parent window) navigates this app.
- **Transcript.** One conversation, paged (`?before=&limit=`), text only — for judging the models.
- **Library.** Parts search; status badges per symbol / footprint / model; usage count. Part detail: record,
  sources with datasheet links and offers (price, evidence link, age), items with evidence records, usage history,
  viewers for symbol / footprint / model (`GET /api/library/views/<library-relative path>`).
  **Attest** form (prototype-proven / production, statement, board revision, your name) → 201; a 409 shows the
  server's reason.

## Using the viewers (as built)

```tsx
import "@eisler/viewers/viewers.css";                       // once, at the app root
import { ArtifactViewer, CheckResultView, ReviewView, DecisionLogView, anchorLabel, type Marker } from "@eisler/viewers";

<div className="artifact-pane">                             {/* a sized box: the viewer fills 100 % of it, min 320 px */}
  <ArtifactViewer
    key={entry.path + entry.updatedAt}                      // remount when the content changes — plain-file URLs do not change
    entry={entry} view={view}
    markers={markers}                                       // feedback, findings, check issues for this path
    focus={anchorFromUrl} focusToken={openCount}            // change the token on every "open this" click
    onAnchor={(anchor) => openFeedbackForm({ path: entry.path, anchor })}
    loaders={{ analysis: async (id) => ({ summary, runs, fileUrl: (runId, rel) => `${filesUrl}/runs/${runId}/${rel}` }) }}
    onOpenSource={(source) => navigateToSource(source)}     // datasheet citations → the library PDF at its page
  />
</div>
```

- `filesUrl` comes from the `analysis` descriptor (`filesUrl`, server follow-up); until the server sends it, build
  it as `/api/projects/<slug>/files/analysis/<id>`.
- Anchors the viewers emit: SVG viewers with a scale → `point` / `region` with `sheet` (page id `/`,
  `/<sheet>/`) or `layer`; without a scale (symbols and footprints until the server sends an `SvgFrame`) →
  whole-artifact only; PDF → `page`; text → `text` with quote and line; analysis → `text`; the rest → `artifact`.
- Markers: number = position in the array; set `onOpen` to select the item in the side panel; severity strings
  drive the colour (`error`/`blocker`/`major` red, `warning`/`minor` amber, feedback accent).
- When an `artifacts` event names the open path, refetch the manifest entry and the descriptor (the `key` above
  then remounts the viewer).

## Feedback flow (must be effortless)

1. In any viewer the owner presses "Comment" (or `C`), clicks a point / drags a region / selects text; the viewer
   calls `onAnchor`; a small form takes the text; submit → `POST …/feedback` `{ target: { path, anchor }, text,
   author? }` → 201 `Feedback`.
2. The item appears at once as a marker and in the feedback list; `feedback` events move it `open` → `delivered`
   → `addressed` / `declined`, with the agent's note.
3. A comment box on the Run screen and on the Gate screen creates feedback anchored to the whole artifact
   (`{ kind: "artifact" }`) of the current stage's main artifact, or of `gate/package.json`.

## Design

Professional and restrained, and visibly the same product as the viewers:

- Use the viewers' variables for everything — type scale (`--ev-text-*`), spacing (`--ev-space-*`), radii,
  surfaces, borders, text colours, the single accent, the three status colours. Define no second palette. The app
  shell adds layout only: a slim left rail (project navigation), a header line (project name, run status, lowest
  library status of the design from the schematic stage on, cost), and the content area.
- One accent, used for the primary action on a screen and for selection. Status is never colour alone: icon and
  word with it.
- Dense but calm: 13 px body, tables with hairlines not boxes, no cards inside cards, no gradients, no shadows
  except on floating controls, motion limited to short opacity/position transitions (respect
  `prefers-reduced-motion`).
- Light and dark through `data-theme` on `<html>` (follows the system by default; a toggle stores the choice).
- Works from a 1280-px laptop to a tablet; the gate and the viewers are fully usable by keyboard; every empty state
  says what will appear and when; every error shows the server's message and a retry.

## Behaviour that matters

- **Live without reloads.** One small store per project: run state, stage states, an activity ring (~500 items),
  the set of changed artifact paths. After a reconnect the snapshot replaces run state; nothing else is assumed.
- **The gate is unmissable and safe**: an explicit click, a summary of exactly what will be sent, 409 handled.
- **Performance on a Pi**: route-level code splitting; the viewers' heavy chunks (three, gerber, mermaid) load
  only when used; initial JavaScript under ~300 kB gzipped; long lists (activity, transcript) virtualised.
  The first view of a board can take ~10 s on a desktop (KiCad renders every layer once) and longer on a Pi: show
  progress text, not a spinner alone.

## Contracts used

All of `api.ts`; `RunState`, `StageState`, `StageStatus`, `RunEvent`, `AgentActivity`, `GatePackage` (with
`feedback`), `GateDecision`, `Escalation`, `StageMetrics`, `StageRequirement`; `ArtifactManifest`,
`ViewDescriptor`, `Anchor`, `ArtifactRef`; `Feedback`; `CheckResult`, `Review`, `FindingResponse`,
`DecisionEntry`; `ProjectBom`, `Budgets`; analysis and parts types.

## Acceptance

1. `npm run build:web` (root) succeeds; `dist-static/` contains `index.html` and hashed assets; a test greps the
   output for external `http(s)://` resource references (none allowed beyond licence text and XML namespaces).
2. Component/integration tests against the mock API: create a project (including a 201 with a run that did not
   start); the timeline updates from a scripted event stream and shows `accepted` distinctly; the gate screen
   sends the expected `GateDecision` for "approve" and for "change one item + send back" and lists
   `GatePackage.feedback`; submitting feedback from a viewer anchor posts the expected body and the marker appears;
   the escalation modal sends each resolution; an artifact deep link with `?anchor=` reaches the viewer as `focus`;
   a 401 shows the token hint.
3. Served by `@eisler/server` (its fake controller, or the real app once it exists): `/` loads; a hard refresh on
   `/projects/x/artifacts/kicad/x.kicad_sch` loads; the schematic and board of the fixture project display; the
   report iframe shows the slideshow. Run this once in a real browser, in both themes, and record browser, steps,
   and screenshots in the notes.
4. With the network limited to the Eisler server, every screen works (browser dev tools: no request leaves the
   origin).

## Out of scope

The viewers themselves; the server; report rendering; user accounts; phone layout; editing design files in the
browser; internationalisation.
