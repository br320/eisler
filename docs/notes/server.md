# server — notes

Package `@eisler/server` (`packages/server/`). The HTTP side of the UI: REST + SSE from contracts `api.ts`, project
and library files, derived views of KiCad artifacts, the static frontend. Depends on `@eisler/contracts`,
`@eisler/kicad-runner`, `@eisler/store`, `hono@4.13.23`, `@hono/node-server@2.1.11`. No dependency was added.
Status: spec implemented; the five acceptance items pass (KiCad 10.0.5). The wave-2 follow-ups
(`docs/notes/wave2-followups.md`, section "server") are applied — see "Wave-2 follow-ups" below.

## What exists

| File | Holds |
|---|---|
| `src/server.ts` | `startServer`, `ServerOptions`, `EislerServer` — binds the port, owns shutdown |
| `src/app.ts` | every route (hono), token mode, project lookup, manifest cache, health, static frontend |
| `src/events.ts` | `ProjectEvents` — per-project sequence numbers, 500-event ring, SSE fan-out, slow-client drop |
| `src/views.ts` | `describeView`, the render cache (`view.json` marker, in-flight map, LRU prune), layer parsing |
| `src/files.ts` | content types, `safePath`, `fileResponse` (ETag, 304, ranges, br/gzip), `jsonResponse` |
| `src/project-data.ts` | readers for `checks/`, `reviews/`, `feedback/` |
| `src/validate.ts` | hand-written request-body validation, slug from name |
| `src/errors.ts` | `HttpError` and the stable error codes |
| `test/server.test.ts` | the acceptance list, two tests from the review, two for the follow-ups (10 tests, ~16 s; the KiCad one skips without the corpus) |

Build `npx tsc -b packages/server`; test `npx vitest run packages/server`.

## Public API, one example each

```ts
import { startServer, describeView, HttpError } from "@eisler/server";

const server = await startServer({
  workspace, controller, library, analyses, kicad,        // contracts services + a KicadRunner
  staticDir: "packages/web/dist-static",                   // absent → API only (non-API paths are a JSON 404)
  modelGlb: (stepPath) => kicadLib.renderModelGlb(stepPath), // absent → library STEP files are `download`
  itemFrame: async (path) => frameFor(path),               // absent/undefined → symbol and footprint views have no frame
  stageOf: (project, path) => stageOwning(path),           // absent → manifest entries carry no `stage`
  host: ["127.0.0.1", "100.64.0.7"], port: 8080,           // a string or a list; default 127.0.0.1; port 0 picks a free port (tests)
  health: async () => ({ kicad, ngspice, models }),        // absent → kicad from runner.version(), ngspice unavailable, "faux"
  authToken: process.env.EISLER_TOKEN,                     // absent → open to whoever can reach `host`
  log: console.log,
});
server.url;            // URL of the first address; "http://127.0.0.1:8080" when bound to 0.0.0.0 (a URL a browser on the host can open)
server.urls;           // one per address, in the order of `host`: ["http://127.0.0.1:8080", "http://100.64.0.7:8080"]
await server.close();  // ends event streams, closes every listener and its connections

const view = await describeView({
  root: project.root, relativePath: "kicad/demo.kicad_pcb",
  urlBase: "/api/projects/demo",        // file URLs are `<urlBase>/files/<path relative to root>`
  cacheDir: project.viewCache,          // must be inside root (the files route serves it)
  kicad,
  variant: "3d",                        // optional: board → `model` (GLB) instead of `svg-layers`
  modelGlb, itemFrame, cacheLimitBytes, // optional
});                                     // throws HttpError { code, status, headers }
```

`describeView` has four optional inputs the spec's signature lacks (`variant`, `modelGlb`, `itemFrame`,
`cacheLimitBytes`). `ServerOptions` has `itemFrame`, `stageOf` and `host: string | string[]`, and `EislerServer`
has `urls`, none of which the spec's "Public API" block shows yet.

## Bind address

`host` defaults to **`127.0.0.1`** (`docs/REQUIREMENTS.md` §4: localhost and/or the Tailscale interface, "never to
all interfaces by default"; `docs/specs/server.md` now says the same). To reach the server from another machine the
caller passes `host` (the Tailscale address, or `0.0.0.0` on a trusted network) and should set `authToken`. A start
on a non-loopback address without a token logs a `WARNING` line per such address; it is not refused.

`host` may be a list: one listener per address (duplicates dropped), **all on the same port** and all on one app,
so projects, manifest cache and event buffers are shared — a browser on either address sees the same stream and
sequence numbers. With `port: 0` the first address picks the port and the others bind that number. If one address
cannot be bound, `startServer` rejects with `Could not bind <host>:<port>: <reason>` (the original error is the
`cause`) after closing the listeners that did open. An empty list is an error. One `server: listening on …` line
is logged per address.

## Wave-2 follow-ups (applied)

1. **Drill marks** only on copper: `boardLayersView` passes `drillMarks: true` for `*.Cu` and `false` for every
   other layer. The board-layers cache variant is now `layers-2`, so entries rendered with holes are not served
   (old `layers/` directories of boards stay until the size bound removes them). Demo: `F.Paste` went from 13 kB
   of circles to an empty SVG under 2 kB.
2. **`host` list**, `EislerServer.urls` — see "Bind address".
3. **`stageOf(project, path)`** is passed to `buildManifest` (bound to the project's slug), so artifact entries
   carry `stage`. It is read when the manifest is built; the manifest cache is unchanged.
4. **Descriptor fields.** `model`: `previewUrl` when `<model name>-top.png` exists beside the `.step`/`.glb`
   (a release's `3d/<slug>-top.png`); the board `?view=3d` model has none. `analysis`: `filesUrl` =
   `<urlBase>/files/analysis/<id>`. Symbol and footprint views: `itemFrame(absolutePath)` is asked on every
   request (not cached; it is geometry, not a render) and a frame adds `unitsPerMm: 1` and `frame`; without the
   function, or when it returns `undefined`, the descriptor is as before. An `itemFrame` that throws is an error
   response (500), like a failing `modelGlb`, not a silent descriptor without frame. One frame per descriptor: for
   a symbol library with several symbols the contract has room for one `frame` only, so the function should
   return `undefined` unless the frame holds for every page (kicad-lib's `itemFrame` returns `undefined` today).
5. **Gate feedback**: nothing added here. The harness fills `GatePackage.feedback` in `getGate`
   (`packages/harness/src/harness.ts`), and the route passes the package through unchanged.
6. **`AnalysisSummary.loadError`**: `GET …/analyses` returns what `AnalysisService.list` returns, untouched.

## Routes: what the spec left open

- **Response bodies.** `POST /api/projects` → 201 `ProjectResponse`; `GET /api/projects/:p`, `POST …/run`,
  `POST …/stop` → `ProjectResponse` (the summary's `status`/`currentStage`/`updatedAt` are taken from the run just
  returned, so both halves agree). **Create with a start that fails is still 201**: the project exists, so the
  answer carries the run from `getRun` (not running) and the start error goes to the log; the client sees
  `run.status` and can `POST …/run`, which reports the error. (Before, it was a 500 and the retry a 409.) `POST …/gate`, `…/escalation` → `AcceptedResponse`, or 409 `conflict` whose
  message is the controller's reason. `POST …/feedback` → 201 `Feedback`. `POST …/attest` → 201 `LibraryItemStatus`.
- **Error codes**: `not_found`, `bad_request`, `conflict`, `unavailable` (with `Retry-After: 30`), `internal`,
  plus two the spec does not list: `unauthorized` (401, token mode) and `range_not_satisfiable` (416). Messages are
  the first line of the error only, with the workspace root removed from any path in them
  (`Invalid JSON in projects/demo/gate/decision.json: …`). Paths outside the workspace are not rewritten.
- **`POST …/run` and `…/stop`** accept an empty body. Bodies are parsed as JSON whatever the `Content-Type`; limit 1 MB.
- **`metrics`** comes from `controller.listStageMetrics` (the controller owns the reduction of
  `metrics/stages.jsonl`), not from the file; totals are sums over the returned stages.
- **`gate`**: `package` from `controller.getGate` (the harness adds the open feedback items as `feedback`), `decision` from `gate/decision.json` as stored (it may belong to
  an earlier round than the package; compare `round`).
- **`checks`**: every `*.json` under `checks/` that has `checkId`, `status` and `issues` (raw KiCad reports beside
  them are skipped). Stage key and iteration from the result; the directory names are used only when a result lacks
  them, so nothing stored is hidden.
- **Unreadable files** under `checks/`, `reviews/` and `feedback/` (not valid JSON, e.g. a KiCad report caught half
  written) are skipped and logged (`server: skipped unreadable <path>: …`, once per request); the rest of the route
  is served. `gate/decision.json` is a single file and still answers 500 when it is not valid JSON.
- **`reviews`**: only frozen rounds (`reviews/<dir>/<iteration>/*.json`); a file with `critic`, `verdict`,
  `findings` is a `Review`. A `responses.json` gets its stage key from a review of the same round (else of the same
  stage directory, else the directory name).
- **`artifacts`**: `buildManifest(project, { library, stageOf })`, cached in memory per project, dropped on an
  `artifacts` event. Entries have a `stage` when `ServerOptions.stageOf` is given and returns one for the path.
- **`library:` paths.** `…/projects/:p/files/library:<path>` and `…/views/library:<path>` are answered from the
  library root, so an `ArtifactRef` path can be used as is (the manifest lists library datasheets that way).
- **Attestation**: 404 when `getItem` knows no such item; an error thrown by `LibraryService.attest` becomes 409
  `conflict` with its message.
- **Unknown project**: slug pattern, then the controller's project list (remembered per slug), before any file access.

## Decisions and why

- **Sequence numbers start at `Date.now() * 1000`** when a project's stream is created, not at 1. After a server
  restart a browser reconnects with its old `Last-Event-ID`; with a counter from 1 that id could be above the new
  numbers and hide events. They still increase by exactly 1 per event.
- **The `run` snapshot is sent without an `id:` line** (its `seq` field is the current number). The browser's
  position then moves only with real events, so a connection lost during replay loses nothing.
- **Subscriptions are per project and permanent** (made at start for every listed project, otherwise on first
  request or on create), so events are buffered while no browser is connected. Memory: 500 events per project.
- **Slow SSE clients**: each stream has a 1 MB queue; a client whose queue is full when the next event or heartbeat
  arrives is closed and dropped. It reconnects and replays. Verified by hand (a client that never reads is dropped
  after ~1 MB; a disconnect removes the client).
- **Compression is done here** (brotli quality 4 or gzip, for text types and JSON ≥ 1 kB, never with `Range`),
  not with hono's `compress`, to keep the event stream and binary files out of it by construction.
- **Files**: `ETag` = mtime + size (+ encoding suffix); `If-None-Match` → 304; one byte range → 206; several
  ranges → the whole file. `.git/` is refused as well as `.eisler/run.sqlite*` (not asked for; the repository is not
  an artifact). Both are checked on the real path too, so a symlink inside the root cannot reach them.
  A path that leaves the root is 400; the run database is 404.
- **The wildcard path is cut from the raw request URL** at the position the route gives it (after the slug, so
  projects named `files` or `views` work) and decoded once — also for `library:` paths, so a `%` in a file name
  (`library:100%25done.txt`) works. `@hono/node-server` normalises `..`
  before routing — also `%2e%2e` — so `/files/../../etc/passwd` never reaches the handler (404 "No route");
  a path with encoded slashes (`..%2f..%2fetc%2fpasswd`) reaches `resolveInside` and is 400.
- **Derived files are served by the files route** from the cache directory (`Cache-Control: immutable`, since the
  directory name is the content hash). That is why `cacheDir` must be inside the root.
- **Library view cache is `library/.cache/views/`**, not `.eisler/views/`: the library repository ignores
  `.cache/` (store), and `.eisler/` there would show up as untracked files.
- **Cache entry** = `<cacheDir>/<sha256>/<variant>/` (`pages`, `layers` for footprints, `layers-2` for boards, `3d`, `glb`) with `view.json` written
  last; an entry without it, or with a missing file, is rendered again. The schematic hash covers every
  `.kicad_sch` in the directory plus the root's name (any sheet changes the pages); other views hash the one file.
- **Schematic**: the root is the `.kicad_sch` named like a `.kicad_pro` in the same directory, else the requested
  file. Page ids are `/` and `/<sheet>/` — the form of `anchor.sheet` in KiCad's ERC issues (one level deep;
  kicad-runner derives sheet names from file names).
- **Board layers** come from the board's `(layers …)` table, filtered to copper, silk, mask, paste, fab,
  courtyard, `Edge.Cuts`, `Dwgs.User`, `Cmts.User` (adhesive, Eco, Margin, `User.N` are left out). Every such
  layer is rendered even when empty. Drill holes are plotted on the copper layers only. Titles add KiCad's user name: `F.Cu (top_layer)`.
- **Footprint layers** are the layer names found in the file (`*.Cu` / `F&B.Cu` expanded to F and B); one
  `footprintSvg` call per layer into its own sub-directory. Default visible: `F.Cu`, `F.SilkS`, `F.Fab`.
- **STEP**: `<name>.glb` beside it → `model` (with `previewUrl` when `<name>-top.png` is there too); else `modelGlb` (library only) → the returned file is copied into the
  cache; else `download`. A failing `modelGlb` is an error response, not a silent `download`.
- **Other kinds**: `.glb` → `model`; `.kicad_pro` → `json`; `.html` and any directory holding `index.html` → `html`;
  `.mmd` and other plain text → `text`; a directory with no view → 400.
- **KiCad missing**: when a render fails, `kicad.version()` is asked; if that fails too the answer is 503
  `unavailable`, otherwise 500 `internal` with KiCad's first error line.
- **`health.ok`** is `kicad.available`. A KiCad version that answered is kept; a failure is retried after 30 s.
- **Static frontend**: every non-API GET that is not a file returns `index.html` (also paths with an extension —
  `/projects/x/artifacts/kicad/x.kicad_sch` is a client route). `immutable` only for names with a hash that
  contains a digit; everything else `no-cache`.
- **Token**: compared in constant time; the cookie is set on any response to a request with a valid `?token=`.

## Facts discovered

- `@hono/node-server` 2.1.11 cancels the response `ReadableStream` when the client disconnects, which is what
  removes an SSE client. Its `serve()` returns the `http.Server`; `listening`/`error` events work as usual.
- hono answers `HEAD` through the `GET` route and strips the body.
- First board view of the demo (15 layers, serial through the runner's queue) and the schematic
  together take ~10 s on this host; a second request starts no KiCad process.
- `fp export svg --layers <one layer>` and `sym export svg` work on library files as used here (SOT-23 from the
  stock library: six layers; the demo symbol library: one page per unit).
- `fetch` always sends `Accept-Encoding`, so tests see compressed responses and the `-br`/`-gzip` ETag.

## Verified

- `npx tsc -b packages/server` — clean. `npx vitest run packages/server` — 10 tests pass. The follow-ups are
  covered there: two loopback addresses on one port both answer `/api/health` and a taken address rejects the
  start by name; `F.Paste` has no circle and `F.Cu` has; a footprint view carries the injected frame and a symbol
  view without one does not; `previewUrl`, `filesUrl` and manifest `stage`.
- By hand (scripts not kept): library symbol and footprint views and their SVGs; board `?view=3d` → GLB;
  gzip on a large JSON file and on `artifacts`; `.kicad_pro` → `json`; a runner with a missing `kicad-cli` → 503
  with `Retry-After`; SSE disconnect and slow-client drop.

## Unfinished / known limits

- No TLS and no accounts: put a reverse proxy in front for anything beyond a trusted local network. The token
  cookie has no `Secure` flag for the same reason (plain HTTP on the LAN).
- Gerber, STEP-with-`modelGlb`, `analysis/` and `report/` descriptors are not covered by a test (no release
  fixture); the code paths are a directory listing each.
- A `host` list shares one port; there is no per-address port.
- A slow SSE client is dropped from the fan-out and its stream closed (memory stays bounded); the socket itself
  can stay open until the peer or the server closes it.
- Slugs derived from names drop accents (`Ünïcode Board` → `unicode-board`); letters with no ASCII base
  (`ß`, `ø`, non-Latin scripts) still become dashes.
- Empty board layers are not filtered out; hidden-by-default layers are still rendered on the first request.
- The cache bound is checked after each render only, and counts whole `<sha>` entries by directory mtime.
- Old cache entries of changed files stay until the size bound removes them.
- Nested schematic sheets: page ids follow kicad-runner's file-name-derived sheet names, not KiCad sheet paths.
- A reconnect with a `Last-Event-ID` older than the 500-event ring replays the ring only; the snapshot covers
  run state, not missed activity.
- Symbol and footprint views have `unitsPerMm` and `frame` only when `itemFrame` supplies a frame; kicad-lib's
  returns `undefined` for every item today, so in practice they still offer whole-artifact anchors only.

## Issues for other owners

- **integrator**: add `packages/server` to the root `tsconfig.json` references.
- **app / deploy**: the default bind address is `127.0.0.1`; pass the Tailscale address (or a list with loopback)
  as `host`, and an `authToken`, to be reachable. All addresses of a list share `port`.
- **integrator**: the "Public API" block of `docs/specs/server.md` does not show `itemFrame`, `stageOf`,
  `host: string | string[]` or `EislerServer.urls`.
- **web**: `POST /api/projects` can return 201 with a run that is not running (the start failed); show
  `run.status`, do not assume `running`.
- **app**: pass `stageOf` (artifact entries have no `stage` without it) and `itemFrame` (called with the file's
  absolute path; adapt kicad-lib's `itemFrame(kind, fileText)`).
- **web / viewers**: schematic page ids are `/` and `/<sheet>/`; board layer titles carry the user layer name;
  the `run` snapshot event has no `id`; error code `unauthorized` exists in token mode.
- **app**: pass `health` (ngspice and model availability are unknown to the server), and `modelGlb` when
  kicad-lib offers a model render. Use `sandboxRoot` on the runner if the workspace is outside `$HOME`.

## Added by the deploy builder (2026-11-28)

- `ServerOptions.runBlocked?: () => string | undefined`: while it returns a reason, `POST /api/projects` with
  `start` (checked before the project is created) and `POST /api/projects/:project/run` answer 409 `conflict`
  with that reason. app passes the model problems. Creating with `start: false` is not affected.
- `ServerOptions.health` may also return `modelProblems?: readonly string[]`; it is passed through in
  `/api/health` beside the contract's fields (`docs/contract-requests/deploy.md`).
- Observed while deploying: in token mode the static frontend (`/`, assets) is served without the token; only
  `/api/*` is protected. See `docs/notes/deploy.md`, "For the integrator".

## Added by the model-login builder (2026-11-28)

- `ServerOptions.models?: ModelsService` (contracts). Routes: `GET /api/models`, `POST /api/models/login`,
  `POST /api/models/login/:login/code`, `DELETE /api/models/login/:login`, `POST /api/models/logout`,
  `PUT /api/models/roles`. Without the option they answer 404. A `ModelsServiceError` becomes 404 / 400 / 409
  with its message. The code in the body of `…/code` is validated without being echoed and is passed to the
  service only.
- `ServerOptions.runBlocked` may return a promise and is asked on every create-and-start and start.
- `ServerOptions.health` returns the contract's `modelProblems` / `modelsVia` (now part of `HealthResponse`).
- Not covered by `test/server.test.ts`; the routes are tested through the composed application in
  `packages/app/test/models.test.ts`.

## Live agent state (2026-11-28)

- `RunEvent` has a `live` type (`AgentLive`: what one agent conversation is doing now). `ProjectEvents` keeps only
  the newest `live` event per conversation in the ring (`src/events.ts`), so one event per second neither pushes
  activity out of the 500-event ring nor replays stale states. They are numbered and sent like every other event.
- The `run` snapshot that opens every event stream, and `GET /api/projects/:project`, carry `run.live` and
  `run.lastActivityAt` because the controller's `getRun` does; the server adds nothing. A client that connects or
  reconnects therefore starts from the current live state.
- `GET …/conversations/:id` items may carry `thinking`, `interrupted`, `error` (passed through).
- No server test was added; the path was exercised with curl and a browser against the real harness (see web notes).

## `PUT /api/models/parallel` (added 2026-11-28)

Body `{ maxParallelAgents: integer 1..MAX_PARALLEL_AGENTS (64, contracts) }` → `ModelsStatus` (with `maxParallelAgents`). 404 when the models
service does not offer `setMaxParallelAgents`. See `docs/notes/parallel-concept.md`.

## `POST /api/projects/:project/waivers` (added 2026-11-29)

Body `WaiveItemRequest` `{ kind, name, reason, contentHash?, decidedBy? }` → 201 `DecisionEntry`. The hash is the
library's current content hash (`library.getItem`); a `contentHash` that differs from it is 409 (the owner looked
at other content). 404 for an unknown item, 400 for a missing reason. Calls `controller.waiveLibraryItem`; a
controller without it is 409. `curl -X POST …/waivers -d '{"kind":"footprint","name":"XT30…","reason":"…"}'`.

## `POST /api/projects/:project/review-despite-checks` (added 2026-11-29)
Body `{ stageKey, enabled, reason?, decidedBy? }` (`SetReviewDespiteChecksRequest`) → the stage's `StageState`.
`reason` is required (400) to turn it on, at most 2000 characters. 409 when the harness has no
`setReviewDespiteChecks` or the stage has not started in this run. `POST /escalation` also takes optional
`reviewDespiteChecks: boolean` and `decidedBy`: with `action: "retry"` the override is turned on before the retry.
The only way to set the override; behaviour lives in the harness (see harness notes).

## Tailnet identity sign-in and `/eisler.apk` (added 2026-12-02)

`src/tailnet.ts`, `ServerOptions.tailnetIdentity`, `ServerOptions.androidApk`; tests `test/tailnet.test.ts` (3 tests).

**Rule.** With `authToken` set, a request to `/api/*` or `/eisler.apk` that carries no valid token (query, bearer,
cookie) is let in when its source address is a Tailscale address (100.64.0.0/10, fd7a:115c:a1e0::/48; `::ffff:`
mapped IPv4 unwrapped) and `tailnetIdentity.check(address, port)` allows it. Allowed only when Tailscale says the
device's owner is this host's user (user id and login name both match), the device is not tagged, not shared in
(`Node.Sharer` set), and the address is not one of this host's own Tailscale addresses. Everything else is 401
`unauthorized`, with the reason in the message. Loopback and LAN addresses never reach `whois`: the token rule as
before. Without `authToken` the server is open as before and `tailnetIdentity` is not consulted. The application
shell (`/`, assets) is still served to anyone who can connect (it holds no data).

```ts
import { createTailnetIdentity, startServer } from "@eisler/server";
await startServer({ ..., authToken, tailnetIdentity: createTailnetIdentity(), androidApk: "/repo/android/dist/eisler.apk" });
// tests: createTailnetIdentity({ self: async () => ({ userId, loginName, addresses }), whois: async (ip) => peer })
```

**Where the identity comes from** (`localTailscale()`): `GET /localapi/v0/whois?addr=<ip>:<port>` and
`/localapi/v0/status?peers=false` on `/run/tailscale/tailscaled.sock` (Host header `local-tailscaled.sock`); when the
socket cannot be used, `tailscale whois --json <ip>` / `tailscale status --json --peers=false`. A 404 / "no match" is
"unknown device" (refused). Status must be `BackendState: Running`. Timeouts 3 s.

**Cache.** One verdict per address for 60 s (allowed or refused); a failure to ask Tailscale is kept 5 s, so a stopped
tailscaled is not asked on every request yet recovery is quick. This host's own identity is cached 60 s. Expired
entries are pruned on write. Consequence: a device removed from the tailnet keeps access for up to 60 s.

**Why this is safe enough.** The server listens only on loopback and the Tailscale address. On the Tailscale
interface every packet is WireGuard-authenticated per peer key, and Tailscale only accepts from a peer the source
address assigned to that peer; tailscaled also installs a netfilter rule (`ts-input`) that drops 100.64.0.0/10
sources arriving on any other interface, so a LAN host cannot spoof a tailnet source (and could not complete a TCP
handshake blind anyway). The source address therefore names one device, and `whois` names its owner, checked per
device by Tailscale's own sign-in (here GitHub `br320@github`). The token remained a single shared secret in a link;
the identity rule removes that link from the phone without opening the server to other users' or shared devices.
What it does not protect against: anyone who controls one of the owner's signed-in devices (as with the token
cookie on that device), and this host's own processes are deliberately kept on the token (own address refused).
Fail closed: Tailscale down, unknown address, odd answer → 401.

**Logging.** `auth: let in <device> (<login>) from <ip> by Tailscale identity` once per device; `auth: refused <ip>:
<reason>` once per distinct reason (at most 100 kept).

**`GET /eisler.apk`**: `androidApk` streamed with `Content-Type: application/vnd.android.package-archive`,
`Content-Disposition: attachment; filename="eisler.apk"`, ETag/ranges as every file. Behind the same auth as `/api`
(token or tailnet identity). No option → 404; option but no file → 404 "has not been built … (deploy/build-apk.sh)".

**Plumbing fact.** `@hono/node-server` calls `fetch(request, { incoming, outgoing })`; the peer is
`incoming.socket.remoteAddress/remotePort`. `EislerApp.fetch` now passes that `env` through (`NodeEnv` type).
