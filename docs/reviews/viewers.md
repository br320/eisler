# Review: viewers (wave 2)

Verdict: **pass with fixes**. No blocker. The package builds, its 16 tests pass, the production bundle works when
consumed by a separate Vite app, and every viewer rendered real KiCad 10 fixtures in Chromium with correct anchors.
One behaviour (re-focusing the same anchor) will be hit in normal use and has no host workaround; the rest is minor.

## What I ran

All with Node 26.13.1, Chromium 158 headless (SwiftShader), 1280 x 720. Scratch files are in
`packages/viewers/.tmp/critic/` (git-ignored).

| Check | Result |
|---|---|
| `npx tsc -b packages/viewers`, `tsc -p tsconfig.dev.json` | clean |
| `npx vitest run packages/viewers` | 16 passed (2 files, 15 s) |
| `dev/check-gallery.mjs` against the Vite dev server (started without `--open`) | all 20 fixtures ok, light theme |
| A separate consumer app (`.tmp/critic/app`) built with Vite against the **library bundle** (`index.js` + `viewers.css` + lazy chunks), served by a static server that returns real 404s and answers HEAD | builds; typechecks against `dist/*.d.ts` with the repo's base tsconfig |
| 13 happy-path scenarios through that app, descriptors shaped like `packages/server/src/views.ts` produces them (sheet ids `/` and `/pic_sockets/`) | no console errors; gerber stackup, GLB, mermaid, PDF all render from the built chunks |
| 15 failure/adversarial scenarios (404 per viewer, non-GLB model, invalid mermaid, markdown with `<script>`, `onerror`, `javascript:` link, remote image, 5 000-row CSV, no analysis loader) | every fetch failure names the URL and status; no script ran; remote image not requested; CSV capped at 2 000 with a download link |
| Interaction through DevTools input events | below |

Interaction results (anchor compared with an independent oracle computed from the element's bounding rect):

- Schematic point click at (600, 400): `{point, x: 180.758, y: 110.884, sheet: "/"}`; oracle 180.7595, 110.8876.
- Region drag after six wheel steps (476 %): `x 141.603, y 77.283, w 6.665, h 4.443`; oracle 141.6039, 77.2853, 6.6651, 4.4435.
- Board click: `x 152.948, y 93.327, layer "F.Cu"`; oracle 152.9495, 93.3302. After "Back" (flipped): `x 154.392`,
  which is the mirror of the unflipped 142.609 about the board centre, same y, `layer "B.Cu"`; copper text reads
  the right way round.
- Marker on another sheet is listed, clicking it switches the sheet and the pin appears. `focus` switches sheet and
  centres the target. Layer state and flip survive a reload (`localStorage`). Keyboard `+`, `0`, `1`, `c`, `Esc` work.
- Touch: two-finger pinch 147 % -> 293 %; a tap in comment mode yields a point anchor.
- Text: line focus highlights line 3; selecting line 5 gives `{text, quote, line: 5}`; markdown selection gives `line: 3`.
- PDF: `focus {page: 2}` -> iframe `...schematic.pdf#page=2`; "Comment on page 2" -> `{page, page: 2}`.
- Board with all 10 layers zoomed to the limit (31 497 %): still draws and pans, no crash.
- No WebGL (`--disable-3d-apis`): the notice is shown, no exception.
- Read-only (`onAnchor` absent): no comment controls anywhere.

Side effect to disclose: my first scratch build was started through `npx`, which ran in the package directory and
rebuilt `packages/viewers/dist/` (the same output as `npm run build`). I re-emitted the declarations with
`npx tsc -b packages/viewers`; `dist/` is complete again. No source file was touched.

## Findings

### Major

**1. Asking for the same focus twice does nothing, and the host cannot work around it.**
`src/stage/Stage.tsx:141-152`. The focus effect is skipped when `appliedFocus.current === focusKey`, and the key
is the anchor's JSON. Observed: `focus = {point, 62.5, 48.2, sheet "/"}` centres pin `m2` at (503, 336); after
dragging the view away (pin at 803, 536) and passing a new, equal anchor, the pin stays at (803, 536). Passing
`undefined` in between does not help either, because the effect returns before clearing `appliedFocus`. So
clicking the same finding or feedback item again after panning is a dead click, which is the ordinary way the
web app will use `focus`. Fix: reset `appliedFocus` when `focus` becomes undefined, or let the host pass a nonce.
The text viewer has the same shape (`TextViewer.tsx:79-83`, effect keyed on `focusKey`).

### Minor

**2. A mermaid diagram that fails to render leaves mermaid's error graphic in `document.body`.**
`src/text/mermaid.ts:17,40`. With an invalid `.mmd` file (and with an invalid fenced block in markdown) the viewer
shows its own error correctly, but `<div id="dev-mermaid-1">` with a 221 px tall SVG stays appended to the host
page's body; the document grew from 720 to 941 px. One more per failure. `suppressErrorRendering: true` in
`mermaid.initialize`, or removing `#d<id>` in the failure path, fixes it.

**3. `HtmlViewer` has no failure state.** `src/viewers/SimpleViewers.tsx:68`. A 404 URL shows the server's
response body in the iframe ("not found") with no message and no URL; the spec asks this of every viewer. The PDF
viewer already solves the same problem with a HEAD probe.

**4. `focus` with a `layer` does not make that layer visible.** `src/viewers/SvgLayersViewer.tsx:200-201`.
Focusing `{point, layer: "B.Cu"}` with default visibility zoomed to the spot (399 %) but the visible layers stayed
`Edge.Cuts, F.SilkS, F.Cu`, so a DRC issue on the back copper is pointed at on a view that does not show it.

**5. Content at an unchanged URL is never reloaded, and the notes do not say so.** By reading:
`src/shared/load.ts:69-87` reloads only when the URL changes, and `ArtifactViewer.tsx:35` keys on
`path|kind`. Plain files (`.md`, `.json`, `.csv`, `.pdf`, `.glb`, analysis bundles) keep their URL when a stage
rewrites them, so the web app must remount the viewer itself (for example `key={entry.path + entry.updatedAt}`).
This belongs in the notes under "web".

**6. Drill holes are drawn as filled discs in the layer view.** KiCad plots holes as white fills, and the CSS mask
uses alpha, so each hole takes the layer's tint (near white once layers are screen-blended) instead of showing the
backdrop. Visible in `.tmp/critic/shots/board.png` and `footprint.png`. Cosmetic; the notes mention holes are in
every footprint layer file but not this consequence.

**7. Comment-mode shortcut ignores upper-case `C`.** `src/stage/Stage.tsx:275` maps only `"c"`; with Caps Lock or
Shift nothing happens, while the tooltip and notes say `C`.

## Dependants

- **web**: the public API matches the spec; additions (`onOpenSource`, `fileUrl`, three extra viewers) are optional
  and documented. `import "@eisler/viewers/viewers.css"` and the lazy chunks resolve through a normal Vite build.
  Needs finding 1 fixed and the note from finding 5.
- **server**: descriptors as currently produced (`/name/` sheet ids, per-layer SVGs with `--mode-single
  --exclude-drawing-sheet`, sorted gerber list with `role`) work unchanged. The server answers HEAD, which the PDF
  viewer relies on.
- **report**: the generated HTML uses no storage, module scripts or fetch, so the `sandbox="allow-scripts"` iframe
  is not a problem today.

## Not verified

Raspberry Pi performance, Firefox, a physical tablet (the notes say the same). The no-WebGL still image depends on
contract request 1; today the server sends no image, so the fallback is the notice plus download.

## Notes file

Sufficient to use and extend the package: API with examples, anchors per viewer, theming variables, measured
symbol/footprint frames, pcb-stackup facts, tooling traps. Missing: finding 5, and the focus limitation until
finding 1 is fixed.

## Resolution

Fixer pass, 2026-11-28. Each finding was reproduced first (failing component tests for 1, 3, 4, 7; the reviewer's
scenarios in Chromium for 2), then fixed in `packages/viewers/` only. No dependency added, no contract change.
After the fixes: `npx tsc -b packages/viewers` and `tsc -p tsconfig.dev.json` clean, `npx vitest run
packages/viewers` 21/21 (5 new), `check-gallery` 20/20, and a consumer app built against `dist/` driven in
Chromium 158 (`packages/viewers/.tmp/fixer/verify.mjs`).

| # | Finding | Status |
|---|---|---|
| 1 | Re-focusing the same anchor is a no-op | **Fixed.** New optional `ViewerProps.focusToken`; a focus is applied when the anchor value changes, when the token changes, or when `focus` returns after being absent (`src/shared/focus.ts`, used by the pages, layers, text and PDF viewers; `Stage` forgets a withdrawn focus). Both of the reviewer's suggestions are implemented because clear-then-set alone is swallowed by React batching inside one event handler. An equal anchor object without a new token still does nothing, on purpose (hosts rebuild the object every render). Text viewer re-scrolls; PDF iframe reloads at the page. Chromium: pin dragged to (804, 583) returns to (504, 383) with a new token, after clear + set, and from another sheet. |
| 2 | Failed mermaid render leaves an error graphic in `<body>` | **Fixed.** `suppressErrorRendering: true` and the scratch element is removed after every render. Chromium: invalid `.mmd` and invalid fenced block leave `<body>` with only the app root, document height 720 px; the viewer's own error still shows; a valid diagram still renders. |
| 3 | `HtmlViewer` has no failure state | **Fixed.** Same HEAD probe as the PDF viewer (moved to `shared/load.ts` as `probeUrl`). 404 → "The page could not be loaded / Could not load <url>: HTTP 404 Not Found", no iframe. The server must answer HEAD for HTML artifacts (it does today). |
| 4 | Focus with a layer does not show the layer | **Fixed.** The layers viewer makes the focused anchor's layer visible and active. Chromium: `{point, layer: "B.Cu"}` → visible `Edge.Cuts, F.SilkS, B.Cu, F.Cu`, active B.Cu, 399 %. It does not flip the view for back layers (noted as a limit). |
| 5 | Unchanged URL is never reloaded; notes silent | **Fixed in the notes** ("Reloading" under how it is built, and the instruction to key on `entry.path + entry.updatedAt` under "web"). No code change: the viewer cannot know a file changed, and `entry.updatedAt` is the host's signal. |
| 6 | Drill holes drawn as tinted discs | **Still open** (cosmetic). Not cheap: a luminance mask inverts the problem because copper is plotted in colour; a real fix needs hole-free layer exports or a drill mask from the server. Recorded under "Unfinished and known limits". |
| 7 | Shortcut ignores upper-case `C` | **Fixed.** Single-character keys are matched case-insensitively. |
| 8 | Reviewer rebuilt `dist/` | No action needed; `dist/` was rebuilt with `npm run build -w @eisler/viewers` after the fixes. The cause (npx under the package directory runs the library build) is now in the notes; it bit this pass once too, with the same harmless result. |

For the web owner: pass `focusToken` (change it on every "open" click) and key the viewer on `entry.updatedAt`.
