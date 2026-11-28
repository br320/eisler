# Spec: server

Wave 2 · owns `packages/server/` · package `@eisler/server` · depends on `@eisler/contracts`, `@eisler/kicad-runner`,
`@eisler/store`.

Third-party dependencies (installed by the integrator): `hono@4.13.23`, `@hono/node-server@2.1.11`. Tests:
vitest, node environment. kicad-runner and store are built — code against `docs/notes/kicad-runner.md` and
`docs/notes/store.md` (`boardSvg({ drawingSheet })` arrives with the wave-1 follow-ups; `buildManifest` returns the
manifest without writing it; `ReleaseManifest` is a contracts type).

> **Built (wave 2).** `docs/notes/server.md` is the reference; it wins over this spec. Most relevant differences:
> default bind `127.0.0.1`; error codes `unauthorized` and `range_not_satisfiable`; SSE ids start at
> `Date.now() × 1000` and the `run` snapshot carries none; `library:<path>` in the project files/views routes;
> schematic page ids `/` and `/<sheet>/`; `describeView({ variant, modelGlb, cacheLimitBytes })`; library view
> cache under `library/.cache/views/`. Follow-ups pending: `docs/notes/wave2-followups.md`.

## Purpose

The HTTP side of the only user interface: a small Node server that exposes the REST API and the live event stream
defined in contracts (`api.ts`), serves project and library files, derives browser-viewable views of KiCad artifacts
by asking KiCad to render them, and serves the prebuilt static frontend. It contains no design logic and never
talks to pi durable: it drives runs only through the injected `RunController`.

## Public API

```ts
import type { RunController, LibraryService, AnalysisService, WorkspacePaths, HealthResponse } from "@eisler/contracts";
import type { KicadRunner } from "@eisler/kicad-runner";

export interface ServerOptions {
  workspace: WorkspacePaths;
  controller: RunController;
  library: LibraryService;
  analyses: AnalysisService;
  kicad: KicadRunner;
  staticDir?: string;                 // prebuilt frontend (packages/web/dist-static); absent → API only
  /** GLB for a library STEP model (app wires this to kicad-lib's model render). Absent → library models are `download`. */
  modelGlb?: (stepPath: string) => Promise<string>;
  host?: string;                      // default "127.0.0.1" (as built; REQUIREMENTS §4: never all interfaces by default)
  port?: number;                      // default 8080
  health?: () => Promise<Pick<HealthResponse, "kicad" | "ngspice" | "models">>;
  authToken?: string;                 // when set, see "Token mode"
  log?: (line: string) => void;
}
export interface EislerServer { readonly url: string; close(): Promise<void> }
export function startServer(options: ServerOptions): Promise<EislerServer>;

/** Exposed for tests and for the viewers' fixture generator. */
export function describeView(input: { root: string; relativePath: string; urlBase: string; cacheDir: string; kicad: KicadRunner }): Promise<import("@eisler/contracts").ViewDescriptor>;
```

Use `hono@4.13.23` + `@hono/node-server@2.1.11` (installed by the integrator; pure JavaScript, fine on arm64).

## Routes

Exactly `API_ROUTES` in contracts, with the request/response types named beside them there. Notes:

| Route | Behaviour |
|---|---|
| `GET /api/health` | versions and availability; never fails |
| `GET/POST /api/projects`, `GET /api/projects/:project` | through the controller; `POST` creates and (unless `start: false`) starts the run. Slug derived from the name when absent; 409 if it exists |
| `POST …/run`, `…/stop`, `…/gate`, `…/escalation`, `…/feedback` | pass through to the controller; map `{ accepted: false }` to HTTP 409 with the reason |
| `GET …/events` | Server-sent events of `ServerEvent`. Assign `seq` per project in memory; keep the last 500 events and replay those after `Last-Event-ID`; send a `run` snapshot first on every connect; comment heartbeat every 15 s; close cleanly on client disconnect. Multiple browsers may connect. |
| `GET …/artifacts` | `buildManifest` (store), cached and invalidated by `artifacts` events |
| `GET …/files/*path` | raw bytes, `resolveInside` the project root, correct `Content-Type` (`.kicad_*` → `text/plain`; svg, pdf, png, json, csv, md, step → `model/step`, glb → `model/gltf-binary`), `ETag` from mtime+size, range requests for large files. `.eisler/run.sqlite*` is never served. |
| `GET …/views/*path` | `ViewDescriptor` for the artifact (below) |
| `GET …/decisions`, `/checks`, `/reviews`, `/metrics`, `/feedback` | read the project files in the PLAN §4 layout (`readJsonl`, directory walks). `checks` returns the latest iteration per stage key and check id, or every iteration with `?iteration=all`; stage key and iteration come from the `CheckResult` itself (`stageKey`, `iteration`), not from directory names (the directory name is a lossy form of the key). `reviews` returns the `Review` files and, in `responses`, each iteration's `responses.json` (`FindingResponse[]`). |
| `GET …/analyses`, `…/analyses/:analysis/runs` | `AnalysisService` |
| `GET …/status-report` | `LibraryService.statusReport` |
| `GET …/conversations/:conversation` | `controller.transcript` |
| `GET /api/stages` | `controller.stageRequirements()` |
| `GET /api/library/…` | `LibraryService`; `files` and `views` like the project ones, rooted at the library |
| `POST /api/library/items/:kind/:name/attest` | `LibraryService.attest` with `attestedBy: { role: "human", name }` — the only way `prototype-proven` / `production` is granted |
| anything else | static frontend; unknown non-API paths fall back to `index.html` (client-side routing). There is **no** special report route: the slideshow is served by the files route at `/api/projects/<slug>/files/report/index.html`, where its relative asset URLs resolve. |

Errors: JSON `ApiError` with a stable `code` (`not_found`, `bad_request`, `conflict`, `unavailable`, `internal`);
never a stack trace in the body. Validate request bodies by hand or with pi-schema's `compile`; reject unknown
project slugs with 404 before touching the filesystem.

## Derived views

`describeView` maps an artifact to a `ViewDescriptor` and makes sure the derived files exist under
`<root>/.eisler/views/<sha256 of source file>/…`, so a view is rendered once per content and reused:

| Artifact | View | How |
|---|---|---|
| `*.kicad_sch` (root or sheet) | `svg-pages` | `kicad.schematicSvg(rootSchematic)` → one page per sheet |
| `*.kicad_pcb` | `svg-layers` | one `kicad.boardSvg(board, out, { layers: [layer], fitToBoard: false, drawingSheet: false })` per layer present in the board (copper, silk, mask, paste, fab, courtyard, Edge.Cuts, user drawings). **Never fit to the board**: fitted exports move the origin to the board's corner (verified: `viewBox="0 0 160.02 99.06"` for a board at 73.66, 40.64), and anchors and DRC markers are in file coordinates. Unfitted exports are in file coordinates at 1 unit = 1 mm (`unitsPerMm: 1`), all layers in one frame; the viewer zooms to the board. Front copper, front silk and Edge.Cuts visible by default. Plus a `model` alternative offered through `?view=3d` (`kicad.boardGlb`). |
| `kicad/lib/eisler.kicad_sym`, `library:symbols/*.kicad_sym` | `svg-pages` | `kicad.symbolSvg`, one page per symbol unit |
| `*.kicad_mod` | `svg-layers` | `kicad.footprintSvg` per layer |
| `*.step` | `model` or `download` | `model` when a GLB exists for it (a release has `3d/<slug>.glb` beside the STEP); for a library model, `model` with the file `options.modelGlb(stepPath)` returns when that function is provided; otherwise `download`. The server does not build scratch boards itself. |
| gerber directory (`release/<rev>/gerbers/`) | `gerber` | list the gerber files (`role: "gerber"`) **and the release's drill files** from `release/<rev>/drill/*.drl` (`role: "drill"`); the browser renders them. The drill directory itself maps to the same descriptor. |
| `*.pdf` | `pdf` · images → `image` · `.md` → `markdown` · `.json`/`.jsonl` → `json` · `.csv` → `csv` · text → `text` |
| `analysis/<id>/` | `analysis` |
| `report/` | `html` (`/api/projects/<slug>/files/report/index.html`) |
| anything else | `download` |

- Rendering can take seconds on a Pi: render on first request, de-duplicate concurrent requests for the same view
  with an in-flight map, and return 503 `unavailable` with `Retry-After` if KiCad is missing rather than hanging.
- `unitsPerMm` is 1 for schematic and board exports (confirmed, PLAN §2.2). For symbol and footprint exports the
  viewers builder confirms scale and frame (`fp export svg` may centre on the footprint origin); until then those
  descriptors omit `unitsPerMm` and the viewer offers only whole-artifact anchors for them.
- The cache directory is bounded (delete least-recently-used entries above ~500 MB).

## Behaviour that matters

- **No design state in the server.** After a restart everything is rebuilt from the controller and the files.
- **Path safety.** Every path parameter goes through `resolveInside`; symlinks out of the root are refused.
- **Pi-friendly.** No server-side rendering framework, streaming file responses, gzip/brotli only for text, memory
  bounded by the event ring and the in-flight map. Static assets are served with long cache headers when their file
  name contains a content hash, `no-cache` for `index.html`.
- **Network.** Binds `127.0.0.1` by default (as built). To be reachable from another device the caller passes the
  Tailscale address as `host` and sets `authToken` (app does both from its config). No TLS.
- **Token mode.** With `authToken` set, `/api/*` needs the token as `Authorization: Bearer <token>`, as
  `?token=<token>`, or as the cookie `eisler_token`. The first request that carries a valid `?token=` (the owner
  opens `http://pi:8080/?token=…` once) gets `Set-Cookie: eisler_token=…; HttpOnly; SameSite=Strict; Path=/`, so
  `<img>`, `<iframe>`, `EventSource` and the report's relative assets — none of which can send a header — work
  afterwards. Static frontend files are served without a token.
- Listeners on `controller.subscribe` must not throw; a slow SSE client is dropped, not buffered without bound.

## Contracts used

All of `api.ts`; `RunController`, `RunEvent`; `LibraryService`, `AnalysisService`; `ViewDescriptor`,
`ArtifactManifest`; workspace paths.

## Acceptance (a fake `RunController` and fake services defined in the tests; a fixture project directory built
from a copy of the `pic_programmer` demo under `packages/server/.tmp/`)

1. Create project → list → get; start run; an SSE client receives the initial `run` snapshot and then events the
   fake controller emits; reconnecting with `Last-Event-ID` replays only what was missed.
2. `GET …/files/kicad/x.kicad_sch` returns the file; `GET …/files/report/index.html` and a relative asset beside
   it are served; with `authToken` set a request without credentials is 401 and one with the cookie succeeds; `GET …/files/../../etc/passwd` and an encoded variant return
   404/400; the run database is not served.
3. `GET …/views/kicad/<demo>.kicad_sch` returns `svg-pages` with two pages whose URLs serve SVG;
   `GET …/views/kicad/<demo>.kicad_pcb` returns `svg-layers` including `F.Cu` and `Edge.Cuts`, and the `Edge.Cuts`
   SVG has the full-page `viewBox` with path data at the board's file coordinates (the demo outline starts at
   73.66, 40.64); a second request does
   not start KiCad again (assert through a counting wrapper around the runner).
4. Posting a gate decision and feedback reaches the fake controller with the typed bodies; a refused decision is 409.
5. With `staticDir` pointing at a folder holding `index.html`, `/` and `/projects/x` both return it and
   `/api/nope` returns a JSON 404.

## Out of scope

The frontend (web, viewers); authentication beyond the optional token; multi-user accounts; TLS; any pi durable
access; writing design files; rendering gerbers server-side.
