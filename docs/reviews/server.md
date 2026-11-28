# Review: server (wave 2)

Independent critic, 2026-11-28. Verdict: **pass with fixes**. No blocker: web, viewers and app can build on it.

The package builds clean and its 6 tests pass. Every route in `API_ROUTES` exists and answered correctly when I
drove a live server against a copy of the `pic_programmer` demo with KiCad 10.0.5. One major item is a conflict
between the spec and the requirements that the integrator must settle; one major is a real defect in the checks
route. The rest is minor.

## What I ran

- `npx tsc -b packages/server` — clean. `npx vitest run packages/server` — 6 passed, 11 s.
- A scratch server (`packages/server/.tmp/critic/serve.mjs`, imports `dist/`) with a fake controller and a fixture:
  the demo project, symlinks out of the root and to the run database, a fake release (`gerbers/`, `drill/`,
  `3d/*.step` + `.glb`), `analysis/`, `checks/` and `reviews/` trees, projects named `files` and `views`, a library
  with a stock SOT-23 footprint, the demo symbol library, a STEP file and a `.git/`. Driven with `curl --path-as-is`.
- `describeView` called directly (`.tmp/critic/dv.mjs`) on edge cases.
- Variants: token mode, a runner pointing at a missing `kicad-cli`, a `staticDir`, and a client that never reads
  the event stream (`stress.sh`, `stress2.sh`).

## Verified working

- **Views**: schematic → `svg-pages` with `/` and `/pic_sockets/`; board → 15 `svg-layers`, `unitsPerMm: 1`,
  `Edge.Cuts` SVG has `viewBox="0 0 297.0022 210.0072"` and path data starting `M73.6600 40.6400`; `?view=3d` → GLB;
  library footprint (6 layers) and symbol library (one page per unit); `library:` paths from a project route;
  release STEP with a GLB beside it → `model`; library STEP without `modelGlb` → `download`; `gerbers/` and `drill/`
  both → the same `gerber` descriptor with roles; `analysis/<id>` → `analysis`; `report` → `html`.
- **Render once**: three concurrent first requests for the board all returned after one 10 s render; the next
  request took 3 ms.
- **Path safety**: symlink to `/etc/passwd`, symlinked directory to `/etc`, `..`, `%2e%2e`, `..%2f` → 400/404;
  the run database is 404 directly, through `%2f`, through a file symlink and through a directory symlink;
  `.git/config` is 404 on both the library route and the `library:` form.
- **Events**: snapshot first without `id:`, consecutive ids, replay after `Last-Event-ID` returns only what was
  missed, a stale id replays the ring, a new client gets no backlog, unknown project → 404 JSON.
- **Slow client**: with 2 million events sent to a socket that never reads, server RSS ended at 121 MB against
  119 MB in a control run with no such client, so buffering is bounded. (The dead socket itself is left open.)
- **Token mode**: 401 without credentials; bearer, `?token=` and cookie all work; `Set-Cookie` is also set on
  404 and file responses; a token containing space, `+`, `/`, `=` round-trips through the cookie.
- **KiCad missing**: 503 `unavailable` with `Retry-After: 30` in 10 ms; health reports `ok: false`.
- **Files**: 206 for `bytes=0-9` and `bytes=-5`, 416 for out-of-range, whole file for multi-range, `HEAD` has
  `Content-Length`, brotli on SVG with `Vary`, derived files `immutable`.
- **Bodies**: 2 MB body refused with 400 both with `Content-Length` and chunked; validation messages name the field.
- **Static**: hashed asset `immutable`, `index.html` fallback `no-cache`, symlink and `..%2f` do not escape.

## Findings

### Major

**1. Default bind address contradicts the requirements (integrator decision).**
`docs/REQUIREMENTS.md` §4: "the server binds to localhost and/or the Tailscale interface, never to all interfaces
by default; access is limited to the tailnet plus the server's auth token". `packages/server/src/server.ts:41`
defaults to `0.0.0.0` and `authToken` is optional, so a default start is an unauthenticated API on every interface
(it can start runs that spend model money, post gate decisions and attest library items as `human`). The builder
followed `docs/specs/server.md` ("Binds `0.0.0.0` by default") and `docs/specs/deploy.md:49`, which say the
opposite of the requirements. REQUIREMENTS is the stated source of truth. Fix is one line here (default
`127.0.0.1`) plus the two specs; app/deploy then pass the Tailscale address explicitly. Not changed by the builder
and not mentioned in the notes as a conflict.

**2. One unreadable JSON file under `checks/`, `reviews/` or `feedback/` turns the whole route into a 500.**
Observed: a truncated `checks/schematic/2/broken.json` made `GET …/checks` and `…/checks?iteration=all` return
500 for the project until the file was removed; every other check result was hidden. Cause: `readJson` throws on
invalid JSON and `readChecks` does not catch per file (`packages/server/src/project-data.ts:35`; same pattern at
`:56` for reviews and `:79` for feedback). The notes say raw KiCad reports live beside the results; those are
written by `kicad-cli` directly, not atomically, so a poll during a DRC run or a file left by a crash is enough.
This is the opposite of the stated intent ("so that no stored result is hidden"). Skip the bad file, log it, and
keep serving the rest.

### Minor

**3. A project whose slug is `files` or `views` cannot serve its files/views.**
`GET /api/projects/files/files/kicad/a.txt` → 404 "No such file" (the file exists);
`GET /api/projects/views/views/a.md` → 404 `No artifact "views/a.md"`. `wildcard()` cuts at the first
`/files/` or `/views/` in the path, which is the slug (`packages/server/src/app.ts:121`). Both are valid slugs
(a project named "Files" derives one). Cut after the route prefix instead of searching.

**4. `library:` paths are percent-decoded twice.**
`GET /api/projects/demo/files/library:100%25done.txt` → 400 "not valid percent-encoding";
`GET /api/library/files/100%25done.txt` → 200. `rootFor` calls `decodeWildcard` on an already decoded path
(`packages/server/src/app.ts:126`). Any library file with `%` in its name is unreachable through the project
form; no escape results (`resolveInside` still runs).

**5. Create-and-start is not atomic toward the client.**
With a controller whose `startRun` throws, `POST /api/projects` returned 500 but the project existed afterwards
(`GET` → 200), and a retry of the same request is 409 (`packages/server/src/app.ts:259-261`). The UI cannot tell
"failed" from "created but not started". Suggest returning 201 with the run state from `getRun` and logging the
start failure, or documenting it for web.

**6. Slug from a name with accents keeps the split.**
`"Ünïcode Board"` → `u-ni-code-board`. `slugFromName` normalises to NFKD but does not remove the combining marks,
so each becomes a dash (`packages/server/src/validate.ts:48-51`). Strip `\p{M}` after normalising.

**7. Error bodies carry absolute server paths.**
`{"code":"internal","message":"Invalid JSON in /home/…/checks/schematic/2/broken.json: …"}` and
`Could not render "…": KiCad did not write /home/…/.eisler/views/<sha>/layers/F_Cu.svg`. No stack trace, as the
spec asks, but `publicMessage` passes the first line through untouched (`packages/server/src/errors.ts:43`).
Acceptable on a private network; worth making project-relative.

**8. Every board layer SVG contains the drill holes (issue for kicad-runner, affects viewers).**
The empty `F.Paste` layer of the demo is 13 kB: black filled `<circle>` elements at every drill position, and
the same in `Edge.Cuts`, courtyard and mask layers. `boardSvg` in kicad-runner passes no `--drill-shape-opt`, so
KiCad's default (actual drill shape) applies to all layers. Stacked in the layer viewer, each visible layer paints
the holes in its own colour, and "empty" layers are not empty. The server has no option to pass; kicad-runner
would need one. Not recorded in `docs/notes/server.md`.

## Notes file

Sufficient for the next builder: public API with an example, every departure from the spec, the cache layout,
page-id form and known limits are there. Missing: the bind-address conflict (finding 1) and the drill marks
(finding 8). The claim "a client that never reads is dropped after ~1 MB" holds for memory; the socket stays open.

## Tests

The six tests cover the acceptance list. One unguarded behaviour worth a test once fixed: a malformed file under
`checks/` must not fail the route (finding 2). Nothing else requested.

## Resolution

Fixer, 2026-11-28. All changes are in `packages/server/`. `npx tsc -b packages/server` clean;
`npx vitest run packages/server` — 8 passed (6 before, 2 added).

1. **Default bind address — fixed in code; specs still open for the integrator.** `startServer` now defaults to
   `127.0.0.1` (`src/server.ts`), and logs a `WARNING` when started on a non-loopback host without `authToken`.
   The test server now starts without `host` and asserts the `listening on 127.0.0.1:` line. `docs/specs/server.md`
   and `docs/specs/deploy.md:49` still say `0.0.0.0`; they are not mine to edit. Recorded in the notes ("Bind
   address", "Issues for other owners"): app/deploy must pass the Tailscale address explicitly.
2. **Malformed JSON under `checks/`, `reviews/`, `feedback/` — fixed.** Each file is read through `readJsonOrSkip`
   (`src/project-data.ts`): a file that cannot be read or parsed is logged and skipped, the rest is served. New test
   "keeps serving checks, reviews and feedback when one stored file is not valid JSON" covers all three routes and
   `?iteration=all`, and checks the log lines.
3. **Slugs `files` / `views` — fixed.** `wildcard()` takes the path at the position the route gives it (after the
   slug, or after `/api/library`) instead of searching for the marker. Tested for both slugs, files and views.
4. **`library:` double decode — fixed.** `rootFor` no longer decodes again. Tested with `library:100%25done.txt`;
   `library:..%2f..%2fetc%2fpasswd` is still 400.
5. **Create with a failing start — fixed** as the review suggested: 201 with the run from `getRun`, the start error
   (with stack) in the log. Tested. Noted for web: a 201 does not imply `running`.
6. **Accented names — fixed.** Combining marks are removed after NFKD: `Ünïcode Board` → `unicode-board` (tested).
   Letters without an ASCII base (`ß`, `ø`) still become dashes; noted as a limit.
7. **Absolute paths in error bodies — fixed for workspace paths.** The workspace root is removed from every error
   message sent to a client (`Invalid JSON in projects/demo/gate/decision.json: …`, tested); logs keep the full
   path. A path outside the workspace (the `staticDir` in "has no index.html") is not rewritten.
8. **Drill holes in every board layer SVG — still open, not the server's.** kicad-runner's `boardSvg` has no option
   for it. Now recorded in `docs/notes/server.md` under known limits and "Issues for other owners".
9. **"Review written; everything else verified working"** — no action needed. The remark that a dropped slow SSE
   client's socket stays open is now in the notes' known limits; not changed (memory is bounded, which is what the
   spec asks).

Not changed, seen while fixing: `GET …/gate` still answers 500 when `gate/decision.json` is not valid JSON (one
file, written by the controller; hiding it would hide a real fault).
