# viewers — notes

Package `@eisler/viewers` (`packages/viewers/`). Browser components that display every artifact type from a
`ViewDescriptor` and let the owner point at something to comment on. Built with Vite 7 in library mode; React is a
peer dependency. Status: complete against `docs/specs/viewers.md`; the differences from the spec are listed under
"Where this differs from the spec".

## Using it

```sh
npm run build -w @eisler/viewers        # vite build (dist/index.js, dist/chunks/*, dist/viewers.css) then tsc -b (dist/*.d.ts)
npm run dev -w @eisler/viewers          # fixture gallery on http://localhost:5183 (manual test surface)
npm run typecheck -w @eisler/viewers    # src + gallery + fixtures/records.ts + tests
npm run check:gallery -w @eisler/viewers -- --theme dark   # headless Chromium over every fixture (dev server must be running)
npx vitest run packages/viewers         # 24 tests, ~15 s (one of them runs a production build)
```

`npx tsc -b packages/viewers` alone emits declarations only. The JavaScript and CSS come from `vite build`, so
**`@eisler/web` needs `npm run build -w @eisler/viewers` before it can bundle** (root script `build:web`, PLAN §12.1).

The host imports the stylesheet once and gives the viewer a sized box (viewers fill 100 % of their parent, minimum
height 320 px):

```tsx
import "@eisler/viewers/viewers.css";
import { ArtifactViewer, type Marker } from "@eisler/viewers";

<div style={{ height: "70vh" }}>
  <ArtifactViewer
    entry={entry}                      // ArtifactEntry
    view={view}                        // ViewDescriptor from the server
    markers={markers}                  // Marker[]: feedback, findings, check issues to pin
    focus={{ kind: "point", x: 101.6, y: 78.7, sheet: "/" }}   // optional: zoom to this anchor
    focusToken={openCount}             // optional: change it to go to the same anchor again
    onAnchor={(anchor) => openFeedbackForm({ path: entry.path, anchor })}   // omit → read-only
    loaders={{ analysis: async (id) => ({ summary, runs }) }}   // run files come from the descriptor's filesUrl
    onOpenSource={(source) => openDatasheet(source.document, source.page)}  // optional
  />
</div>
```

## Public API (`src/index.ts`)

| Export | Use |
|---|---|
| `ArtifactViewer(props: ViewerProps)` | Picks the viewer by `view.kind`; wraps it in an error boundary; remounts when the artifact changes. Use this one. |
| `SvgPagesViewer` | `svg-pages`: schematic sheets, symbol units. Tabs per page. |
| `SvgLayersViewer` | `svg-layers`: boards, footprints. Layer list, tint, opacity, presets, flip. |
| `GerberViewer` | `gerber`: rendered top/bottom picture + file list with X2 attributes. |
| `ModelViewer` | `model`: GLB with orbit controls; without WebGL the descriptor's `previewUrl` image. |
| `PdfViewer` | `pdf`: browser's PDF viewer in an iframe, page field. |
| `TextViewer` | `markdown`, `text`, `json`, `csv`; also `.jsonl`/`.ndjson` (table) and `.mmd`/`.mermaid` (diagram) by file extension. |
| `AnalysisViewer` | `analysis`: needs `loaders.analysis` for the summary and runs; chart and data files come from the descriptor's `filesUrl`. |
| `ImageViewer`, `HtmlViewer`, `DownloadView` | `image`, `html`, `download` (not named in the spec's API list; the dispatcher needs them). |
| `CheckResultView({ result, onOpenIssue? })` | One `CheckResult`, issues grouped error → warning → info, exclusions last. |
| `ReviewView({ review, onOpenFinding? })` | One `Review`, findings grouped blocker → major → minor → note. |
| `DecisionLogView({ entries })` | Decision log, newest first, superseded entries struck through. |
| `anchorLabel(anchor)` | `"sheet power, (102.4, 55.9) mm"`, `"U3 pin 7"`, `"page 4"`, `"line 12: “quote”"`, `"net VBUS"`, `"whole artifact"`. |
| types `ViewerProps`, `Marker`, `ViewerLoaders`, `AnalysisBundle` | |

Examples for the record views:

```tsx
<CheckResultView result={checkResult} onOpenIssue={(at) => navigateTo(at.path, at.anchor)} />
<ReviewView review={review} onOpenFinding={(at) => navigateTo(at.path, at.anchor)} />
<DecisionLogView entries={entries} />
anchorLabel({ kind: "ref", ref: "U3.7" })   // "U3 pin 7"
```

`ViewerProps` is the spec's, plus three optional additions:
- `focusToken?: string | number`: see "Markers and focus". Needed to re-apply an unchanged `focus`.
- `loaders.analysis` may also return `fileUrl(runId, relativePath)`. It is an override: when the host supplies it,
  it wins. Otherwise the viewer builds `<filesUrl>/runs/<runId>/<relative path>` from the descriptor's `filesUrl`
  (trailing slashes on `filesUrl` dropped, the run id and each path segment URL-encoded). With neither, charts are
  listed by file name with a note saying so.
- `onOpenSource(source: SourceRef)`: makes datasheet citations in the analysis viewer clickable. Without it they
  are plain text (or ordinary links when `document` is an http(s) URL).

### Anchors each viewer emits

| Viewer | `onAnchor` receives |
|---|---|
| svg-pages with `unitsPerMm` | "Comment" button (or key `C`), then click → `{ kind: "point", x, y, sheet: page.id }`; drag → `{ kind: "region", x, y, width, height, sheet }`. File mm (through `frame` when the descriptor has one), rounded to 1 µm. |
| svg-layers with `unitsPerMm` | same, with `layer: <active layer id>` (the highlighted row; click a layer name to change it). Correct when the view is flipped. |
| svg-pages / svg-layers without `unitsPerMm` | `{ kind: "artifact" }` only, with a line explaining why. |
| pdf | `{ kind: "page", page }` for the page number in the toolbar field, or `{ kind: "artifact" }`. |
| text | select text → `{ kind: "text", quote, line? }` (`line` = first line of the quote in the source file, when found); or `{ kind: "artifact" }`. |
| analysis | per output / assertion row → `{ kind: "text", quote: <name or id> }`; or `{ kind: "artifact" }`. |
| gerber, model, image, html, download | `{ kind: "artifact" }`. |

### Coordinates and `frame`

Anchors, markers and `focus` are always in **file millimetres**. `shared/frame.ts` is the only place that converts
(`fileToSvg`, `svgToFile`); `shared/placement.ts` uses it for anchors (`pickToAnchor`), marker positions and focus
targets (`anchorTarget`), and the stage uses it for the mm read-out under the cursor.

- Without `frame` (schematics, boards): file = svg / `unitsPerMm`, as before.
- With `frame` (`SvgFrame`, symbols and footprints): file = (svg − origin) / `unitsPerMm`, Y negated when `yUp`.
  Example: `{ unitsPerMm: 1, frame: { originX: 100, originY: 50, yUp: true } }` — a click at SVG (110, 30) emits
  `{ kind: "point", x: 10, y: 20 }`, and a marker at file (10, 20) is drawn at SVG (110, 30).
- A region anchor's `(x, y)` is the corner with the smallest file coordinates and its width/height are positive,
  also when `yUp` (so on a symbol it is the corner that is lowest on the screen). A region marker or focus is
  read the same way.
- `frame` without `unitsPerMm` is ignored: the viewer then has no scale and offers whole-artifact comments only.
- Flip on the layers viewer is unaffected (it is applied before the frame, in the stage).

### Markers and focus

- A marker's number is its position in `markers` (1-based), the same on its pin and in lists.
- `point` / `region` markers are drawn on SVG viewers that have `unitsPerMm`. A marker whose `sheet` is another
  page is listed beside the drawing as "on sheet X"; clicking it switches the page. `sheet` matches a page's `id`
  or `title`. Everything else (`ref`, `net`, `uuid`, `text`, `page`, `artifact`, or any marker on a viewer without a
  scale) is listed in the side strip, never dropped. Clicking a pin or a row calls `marker.onOpen`.
- A `point` marker's `uuid` appears in the pin's tooltip.
- `focus`: `point`/`region` → the SVG viewers switch to the sheet and zoom to it with a pulsing ring; `page` → the
  PDF jumps; `text` → the text viewer scrolls to the line or the quote. Other combinations are ignored.
  On the layers viewer a focus that names a `layer` also makes that layer visible and active (and saves that with
  the rest of the layer state); it does not flip the view.
- **When a focus is applied** (`shared/focus.ts`, `useFocusRequest`): when the anchor's *value* changes, when
  `focusToken` changes, and when `focus` is given again after a render without it. A new object with the same
  value is deliberately not a new request, because hosts rebuild the object on every render and the view must not
  jump back each time. So to reopen the same finding after the user panned away, the host changes `focusToken`
  (e.g. a click counter). Clearing and setting `focus` only works across two separate renders; two `setState`
  calls in one event handler are batched and the viewer never sees the gap — use the token.
- Colours: feedback = accent; `error`/`blocker`/`major` = red; `warning`/`minor` = amber; anything else = neutral.

### Overlay toggles (2026-11-29)

The owner can hide the pins drawn over a schematic or board. Files: `shared/overlays.ts` (settings, storage,
filter, counts; pure), `stage/OverlayMenu.tsx` (the control), `Stage` props `overlays` and `StageFocus.reveal`.

- Where: at the left end of the stage's zoom controls (bottom right), on `SvgPagesViewer` (`overlays="schematic"`)
  and `SvgLayersViewer` (`overlays="board"`). Footprints use the board scope, symbols the schematic scope. Gerber,
  PDF, model and text viewers draw no pins, so they have none. The control is absent when nothing is placed.
  Below 560 px wide the group floats as its own box just above the zoom controls (one row would overflow a
  phone); its buttons and menu rows are 44 px under `pointer: coarse`.
- `Overlays <n>` (toggle, `aria-pressed` = shown) hides or shows every pin at once; key `H` does the same. `▾`
  opens a menu: "All markers", then one checkbox per class present with its count — Comments (`feedback`), ERC
  (schematic) / DRC (board) (`check`), Findings (`finding`) — and "ERC/DRC errors only" when some check issues are
  not errors (`error`/`blocker`/`major`/`critical`). Ticking a class also lifts "hide all". Counts are the pins
  *placed on this view*; markers listed in the side strip are never hidden (they are already off the drawing).
  The menu closes on Escape or a press outside it.
- Persisted per scope in `localStorage["eisler.viewers.overlays:schematic" | ":board"]` as
  `{ shown, classes: { feedback, finding, check }, errorsOnly }`, read and written in try/catch (blocked storage →
  defaults, all shown). So the choice carries across artifacts, sheets and reloads.
- Hidden is not lost. A focus request reveals the markers whose anchor equals the focus anchor (`markersAt`,
  compared with sorted keys because the host may rebuild the anchor from a URL), via `StageFocus.reveal`. A
  comment the user places is revealed too: on a pick the stage records the marker ids present, and the first new
  `feedback` marker that arrives after it is shown. Reveals end at the next focus request, when the focus is
  withdrawn, or when the user touches any overlay toggle. The focus ring and the comment draft are never hidden.
- Seen while verifying, not fixed (pre-existing): on a 390-px phone the schematic's sheet tabs (`.ev-tabs`, six
  sheets) overlap each other instead of scrolling.
- Not done: no per-severity filter beyond errors-only; no filter by check id (all 278 DRC warnings of a board are
  one class).

## Theming (CSS variables supplied by the host)

All defaults are declared with zero specificity (`:where(:root)`), so the host overrides any variable with an
ordinary rule. Dark theme follows `prefers-color-scheme` unless `<html data-theme="light|dark">` is set (put
`data-theme` on the root element; the light override is only honoured there).

| Variable | Meaning (light default) |
|---|---|
| `--ev-font`, `--ev-font-mono` | system UI and monospace stacks; no web fonts |
| `--ev-text-xs/sm/md/lg/xl` | type scale 11 / 12 / 13 / 15 / 18 px; `--ev-leading` 1.45 |
| `--ev-space-1..6` | spacing scale 4 / 8 / 12 / 16 / 24 / 32 px |
| `--ev-radius-sm`, `--ev-radius`, `--ev-control`, `--ev-side-width` | 4 px, 6 px, control height 28 px (36 px on touch), side panel 272 px |
| `--ev-surface`, `--ev-surface-sunken`, `--ev-canvas` | panels `#fff`, insets `#f3f4f6`, backdrop behind drawings `#e9ebee` |
| `--ev-border`, `--ev-border-strong` | hairlines and control borders |
| `--ev-text`, `--ev-text-muted` | text colours |
| `--ev-accent`, `--ev-accent-contrast`, `--ev-accent-soft` | the single accent `#2358c7`, text on it, its tint |
| `--ev-danger`, `--ev-warning`, `--ev-success` (+ `-soft`) | status only: errors, warnings, passes |
| `--ev-paper` | sheet behind schematics and symbols; **white in both themes** because KiCad's schematic colours assume it |
| `--ev-board` | backdrop behind board layers (dark in both themes; layers are blended with `screen`) |
| `--ev-shadow`, `--ev-color-scheme` | floating controls' shadow; `light`/`dark` for native scrollbars and inputs |

Layer tints are data colours, not theme colours: defaults per KiCad layer name are in
`SvgLayersViewer.tsx` (`LAYER_COLORS`), and the user can change each with the swatch.

## How it is built (and why)

- **Stage** (`src/stage/`): `view.ts` is the pan/zoom mathematics (pure functions); `Stage.tsx` is the surface.
  The drawing is laid out in SVG user units inside one CSS `translate() scale()`; pins, the draft selection and
  the controls are in screen space above it. Wheel (also trackpad pinch), drag, two-finger pinch, keyboard
  (`+ - 0 1`, arrows, `C`, `Esc`), Fit, 1:1 (true physical size at 96 dpi, only with `unitsPerMm`), mm read-out
  under the cursor.
- **No megabytes of DOM.** Schematic pages are `<img>`. Only the first few kB of an SVG are fetched to read its
  `viewBox` (`fetchHead` streams and cancels). Checked in Chromium at 1579 % on the 2.8 MB sheet and 921 % on the
  board: both stay sharp (Chromium re-rasterises images and masks at the transformed scale; no `will-change`).
- **Board layers are CSS masks**, not images: each layer is a `<div>` with `mask-image: url(layer.svg)` and
  `background-color: <tint>`, blended with `mix-blend-mode: screen`. This gives exact, user-chosen tints
  independent of KiCad's export colours and keeps opacity a plain `opacity`. A hidden layer has no mask, so its SVG
  is not fetched until first shown. A mask reports no load error, so each visible layer's URL is also probed with
  an `Image()`; failures are named under the stage and struck through in the layer list.
- **Fit for boards**: the `Edge.Cuts` layer (matched by `id === "Edge.Cuts"`) is fetched as text, inlined off-screen
  once and measured with `getBBox()`; fit shows that box plus 4 %. No such layer (footprints) → fit shows the page.
- **Layer order**: the first layer in the descriptor is drawn on top, as in KiCad's layer list. The server should
  list layers top-most first.
- **Presets**: Front = `F.*` + `Edge.Cuts`; Back = `B.*` + `Edge.Cuts` and flips the view; All = everything,
  unflipped. Inner layers are only in All. Flip mirrors about the centre of the fit box; anchors and pins stay in
  file coordinates.
- **Layer state** persists in `localStorage` under `eisler.viewers.layers.v1:<entry.path>` (visibility, opacity,
  colour, flip, active layer). Storage failures are ignored (the defaults are a complete state).
- **Gerbers**: files are fetched as text; each file's place in the stackup comes from its X2 `TF.FileFunction`
  (never from the name); `pcb-stackup` renders top and bottom SVGs, shown through blob URLs in `<img>`. Files with
  other functions (fab/assembly drawings, courtyards) are listed as "not in preview". If rendering throws, the
  viewer shows the per-file table (name with download link, file function, generator) under "Graphical gerber
  preview unavailable: <reason>".
- **3D** (`src/model/scene.ts`, lazy chunk with three.js): `RoomEnvironment` studio lighting plus a key light on the
  camera, render on demand only (no animation loop), pixel ratio capped at 2, everything disposed on unmount
  including `forceContextLoss()`. The board normal is the shortest bounding-box axis, so Top/Bottom/Iso are right
  for a KiCad GLB (Y up) without hard-coding it. Checked: Top matches the 2D top view, not mirrored.
- **Markdown**: `marked` with the `html` renderer replaced by escaping; links limited to http(s)/mailto; images
  only from the page's own origin (others become "[image not loaded: url]"), so a document cannot make the browser
  call another host. Fenced ```` ```mermaid ```` blocks are rendered as diagrams.
- **Mermaid**: lazy, `securityLevel: "strict"`, `theme: "base"` coloured from the `--ev-*` variables at render time
  (a diagram does not recolour if the theme is switched while it is open). Mermaid renders in a scratch element it
  appends to `<body>` (`#d<id>`) and, on a parse error, leaves its own error graphic there;
  `suppressErrorRendering: true` plus removing that element after every render keeps the host page clean.
- **Text limits**: plain text shows 5 000 lines, tables 2 000 rows, JSON 200 children per node ("show more"),
  each with a notice and a download link. Closed JSON branches are not rendered.
- **Failure states**: every fetch goes through `shared/load.ts`; errors are `LoadError` with the URL, shown as
  "Could not load <url>: HTTP 404 Not Found" plus a link to open the file. PDFs are probed with `HEAD` first
  (an iframe gives no error event); 405/501 are treated as "HEAD unsupported", not as missing. `HtmlViewer` uses
  the same probe (`probeUrl` in `shared/load.ts`), so the server must answer `HEAD` for HTML artifacts too.
- **Reloading**: a viewer fetches when its URL changes, and `ArtifactViewer` remounts on `entry.path` + `view.kind`
  only. It does not notice that a file was rewritten at the same URL (see "Issues for other owners → web").

## Where this differs from the spec

- **pcb-stackup is vendored, not imported from the package.** Its CommonJS entry needs Node's `stream`, `buffer`
  and `process`, which are not installed for the browser; its prebuilt browser bundle only declares
  `var pcbStackup = …` (not UMD), which no bundler can import. `scripts/vendor-pcb-stackup.mjs`
  (`npm run vendor -w @eisler/viewers`) copies that bundle from `node_modules/pcb-stackup/dist/` into
  `src/gerber/vendor/pcb-stackup.js` and appends `export default`. Rerun it if the package version changes. No
  dependency was added.
- **`fixtures/records.ts` instead of JSON** for analysis/check/review/decision fixtures, so the compiler validates
  them against the contract types.
- **`ViewerProps`** gained `onOpenSource`, `focusToken` and the loader's optional `fileUrl` override (above). `ImageViewer`, `HtmlViewer`,
  `DownloadView` are extra exports.
- **Tint** uses CSS masks rather than `filter`/blend alone (above).
- **No dependency was installed.** Nothing was added to any `package.json` beyond scripts, the `./viewers.css`
  export and `sideEffects`.

## Facts discovered

### `sym export svg` and `fp export svg` (acceptance 4) — KiCad 10.0.5

Measured on `pic_programmer.kicad_sym` symbol `R` and footprint `TO-92`:

| | Scale | Y axis | Frame |
|---|---|---|---|
| `sym export svg` | 1 SVG unit = 1 mm (`width="5.9944mm" viewBox="0 0 5.9944 10.0584"`) | **flipped**: file Y up, SVG Y down | viewBox fitted to the symbol's bounding box (body, pins, fields) plus a margin. `R`: file (−1.016, 2.54) → SVG (1.427, 2.4892), i.e. `svg = (x + 2.443, 5.0292 − y)` |
| `fp export svg` | 1 SVG unit = 1 mm (`viewBox="0 0 5.4864 8.0264"`) | same direction as the file (Y down) | viewBox fitted to the footprint's bounding box including reference/value text. `TO-92`: pad 2 at file (1.27, −1.27) → SVG (2.755, 3.13825), i.e. `svg = (x + 1.485, y + 4.40825)` |

- With `--layers <one layer>` the footprint frame is **identical for every layer** (fitted to the whole
  footprint), so per-layer footprint SVGs overlay correctly. Drill holes are drawn in every layer's file.
- The origin offset depends on the item's extents and is **not recoverable from the SVG**.
- **Point anchors on symbols and footprints work when the descriptor carries `unitsPerMm: 1` and `frame`**
  (contract rev 3; see "Coordinates and `frame`"). With the values measured above — `R`: `{ originX: 2.443,
  originY: 5.0292, yUp: true }`, `TO-92`: `{ originX: 1.485, originY: 4.40825 }` — anchors are exact file
  coordinates; the gallery's footprint fixture uses the TO-92 frame and its marker at file (1.27, −1.27) sits on
  pad 2. A descriptor that has `unitsPerMm` but no `frame` for such an item would give bounding-box coordinates, so
  the server must send both or neither.

### pcb-stackup 4.2.8 with KiCad 10 X2 gerbers (the spec's "not verified" item)

- It renders the demo board's gerbers and Excellon drill file correctly: 160.02 × 99.06 mm, copper, mask,
  silkscreen, outline and drill holes (top picture looked at; both sides kept as a test on the real files).
- Its own file-type detection goes by file name and gets KiCad's names wrong (`…-F_Fab.gbr` was taken for a drill
  file). The viewer therefore always passes `type` and `side` itself, from `TF.FileFunction`:
  `Copper,L1,Top` → copper/top, `Copper,Ln,Bot` → copper/bottom, `Copper,Ln,Inr` → copper/inner,
  `Soldermask` / `Legend` / `Paste` + `Top|Bot`, `Profile,NP` → outline, `Plated|NonPlated|MixedPlating` or
  descriptor role `drill` → drill. Excellon attributes are comment lines: `; #@! TF.FileFunction,MixedPlating,1,2`.
- `pcb export drill` without options writes one `<name>.drl` (mixed plating); kicad-runner's release writes
  separate `-PTH.drl` / `-NPTH.drl`. Both forms work.
- The `.gbrjob` is JSON; the text viewer shows it as a tree if the server describes it as `json`.

### Tooling

- **Node 26 + happy-dom**: Node's experimental global `localStorage` shadows happy-dom's, so `window.localStorage`
  is `undefined` in tests (with a warning about `--localstorage-file`). Tests that need storage define their own
  (see `test/viewers.test.tsx`). The web package will meet the same thing.
- **`@vitejs/plugin-react` under vitest**: with `NODE_ENV=test` it emits `react/jsx-dev-runtime`. A library build
  started from inside a test therefore bundled React unless the externals cover every `react/*` subpath (they do
  now, as regular expressions) — and the bundle test runs `vite build` in a child process with
  `NODE_ENV=production` so it checks the same output as `npm run build`.
- **Vite's dev server answers unknown paths with `index.html` and status 200** (SPA fallback), so the gallery's
  "Missing file" fixture reports "no `<svg>` root element" there; against a server that returns 404 the message is
  "HTTP 404 Not Found" (covered by a test).
- happy-dom logs a `NotSupportedError` to stderr when an `<iframe>` is rendered (page loading is disabled); it is
  noise from the `html` descriptor in the dispatcher test, not a failure.
- Mermaid 12 pulls in ELK (2.6 MB), cytoscape and KaTeX as lazy chunks; `dist/` is 9.4 MB in 63 chunks, of which a
  page that never opens a diagram, a model or a gerber set loads only `index.js` (158 kB, 41 kB gzipped) and the
  CSS. None of the chunks contains a fetchable remote URL (below).

## Verification

- `npx tsc -b packages/viewers` and `npm run typecheck -w @eisler/viewers`: clean.
- `npx vitest run packages/viewers`: 24 passed. They cover: `anchorLabel` for every kind; dispatcher for all 13
  descriptor kinds; failing URL shown; comment-mode click → `{point, x: 100, y: 50, sheet}` for a
  `viewBox="0 0 297 210"` page in an 800 × 600 stage at a window offset, drag → region, `unitsPerMm: 2` halves
  the result; unplaceable markers listed; layer toggles and their persistence; markdown HTML/script/off-site image
  blocking; check grouping and issue links; analysis stale badge, command and two-run diff; X2 roles and a full
  stackup render of the real KiCad 10 gerbers; no-WebGL fallback; the production bundle is ESM + one CSS with
  React external and **no URL that could be fetched** (every host in the bundle is on a reviewed list of
  namespaces and documentation links; a new host fails the test; `url(http…)`, `@import`, `fetch("http…")`,
  `import("http…")` and `src=/href=` to http are rejected outright).
- **Gallery in a real browser (acceptance 3)**: Chromium 158.0.8127.88 (Linux Mint), headless with SwiftShader
  WebGL, 1280 × 720, through `dev/check-gallery.mjs`. All 20 fixtures (17 viewer fixtures including the gerber set
  and the GLB, plus check, review, decision log) rendered with **no console errors, warnings or uncaught
  exceptions, in both themes**; the only failed request is the deliberate one in the "Missing file" fixture.
  Screenshots were looked at one by one (light) and as contact sheets (dark).
- Interactions driven through the DevTools protocol in the same browser (not kept as a test): 18 wheel steps to
  1579 % on the schematic stay sharp; comment click and drag produce point and region anchors; a marker on another
  sheet switches the sheet; Back preset flips the board, and a pick 40 px below pin `drc-1` (101.6, 78.7) returned
  `x: 101.6` exactly, i.e. flipped views still give file coordinates; model Top view matches the 2D top view.
- After the review (fixer pass), in the same Chromium against a consumer app built on `dist/`
  (`.tmp/fixer/verify.mjs`): same anchor + new `focusToken` returns a dragged-away pin from (804, 583) to
  (504, 383), as does clearing and re-setting `focus`, also from another sheet; an equal anchor without a token
  leaves the view alone; `C` and `c` both toggle comment mode; a failed mermaid render (file and fenced block)
  leaves `<body>` with only the app root and the page 720 px high; a 404 HTML artifact shows "Could not load
  /fixtures/docs/nope.html: HTTP 404 Not Found" and no iframe; focus on `layer: "B.Cu"` shows and activates B.Cu.
  Gallery check: 20/20. Tests added for the focus, shortcut, HTML failure and layer cases.
- After plan revision 3 (wave-2 follow-ups): three tests added — on a page with `frame` + `yUp` a click and a drag
  come out in file coordinates and a marker given in file coordinates is drawn at the right SVG position; the
  analysis viewer takes chart URLs from `filesUrl` and the host's `fileUrl` still wins; the no-WebGL test now uses
  `previewUrl` with a non-image `downloadUrl`. Gallery check in headless Chromium after regenerating the board
  layers: 20/20 light, and board, footprint, model, analysis in dark, no console errors; the footprint pin was
  looked at and sits on pad 2.
- Not done: Firefox, a physical tablet, and a Raspberry Pi. Pan/zoom smoothness on a Pi is designed for (images,
  one transform, render-on-demand 3D) but **not measured**.

## Unfinished and known limits

- Symbol and footprint point anchors depend on the server sending `unitsPerMm` and `frame` (server follow-up 4);
  the gallery's symbol fixture (LT1373) has no measured frame and stays whole-artifact only.
- The PDF viewer cannot know which page the user is reading (the browser's viewer does not report it); the user
  types the page. "Go" reloads the iframe at `#page=N` (the standard PDF open parameter; the jump itself was not
  checked by eye in either browser).
- Without WebGL the model viewer shows `previewUrl`; a descriptor without one gets the notice and the download
  button only. A `downloadUrl` that happens to be an image is no longer used as the still (it is the download).
- Text anchors found by quote use the first occurrence; in pretty-printed JSON the `line` is usually absent
  because the displayed text is not the file's text.
- Board layers with a very large zone fill cost one mask per visible layer; ten visible layers on a Pi is untested.
- `HtmlViewer` uses `sandbox="allow-scripts"` without `allow-same-origin`: the report's scripts run, its images
  and stylesheets load, but `fetch`/XHR from inside it to the Eisler server is cross-origin. If the report needs
  to fetch data at run time, the report owner and web owner must decide whether to relax this.
- A mermaid diagram keeps the colours of the theme it was rendered in until reopened.
- **Drill holes look like filled discs on copper layers.** KiCad plots each hole as a white fill on top of the
  pad, and a CSS mask goes by alpha, so the hole takes the layer's tint instead of showing the backdrop. Cosmetic.
  Since revision 3 the server exports every non-copper layer without drill marks (`--drill-shape-opt 0`), so the
  discs no longer appear on silkscreen, mask, fab, courtyard and outline layers; no viewer code was needed. The
  board fixtures were regenerated the same way (`fixtures/README.md`): the eight non-copper files shrank by
  about 12 kB each (28 kB for the masks), same viewBox. They were exported with `kicad-cli` directly, before the
  server change landed; if the server ends up using different flags, regenerate them again.
- **No stage-status display exists in this package.** The record views are `CheckResultView` (`CheckStatus`),
  `ReviewView` (verdict) and `DecisionLogView`; none labels or colours a `StageStatus` or a metrics outcome, so
  `accepted` and `stopped` needed no change here. Whoever adds such a view: `accepted` = "accepted by owner",
  neutral-positive (`Tone` `"ok"` or `"info"`), `stopped` = neutral.
- Focus on a back-side layer shows the layer but does not flip the view; the user presses Flip or Back.
- Running `npx vite build` from anywhere under `packages/viewers/` (including `.tmp/`) runs in the package
  directory and rebuilds `dist/` with the library config. For a scratch app call
  `node <repo>/node_modules/vite/bin/vite.js build -c <config>` from the scratch directory.
- Layer tint colours are not theme-aware (the board backdrop is dark in both themes on purpose).
- Ideas not built (not in the spec): measuring tool, net highlighting, cross-probing schematic ↔ board, per-layer
  gerber toggles, thumbnails for sheet tabs.

## Issues for other owners

- **server**: list `svg-layers` layers top-most first; use `id: "Edge.Cuts"` for the outline layer (the fit box
  depends on it); page `id`s of `svg-pages` should be the sheet names used in `Anchor.sheet` (ERC issues, feedback)
  — the viewer matches `anchor.sheet` against page `id` or `title`. On symbol and footprint descriptors send
  `unitsPerMm` and `frame` together or neither. Send `previewUrl` on `model` (an image `downloadUrl` is no longer
  shown as the still) and `filesUrl` on `analysis`. Serve missing files with 404 (not an HTML fallback) so the viewers can report them. `.jsonl` and
  `.mmd` files can be described as `json`/`text`; the viewer recognises them by extension.
- **web**: import `@eisler/viewers/viewers.css` once; give each viewer a sized container; supply
  `loaders.analysis` (`summary` and `runs`; `fileUrl` only to override the descriptor's `filesUrl`); run `npm run build -w @eisler/viewers` before building web.
  **Remount the viewer when the artifact's content changes**: plain files (`.md`, `.json`, `.csv`, `.pdf`, `.glb`,
  HTML, analysis bundles) keep their URL when a stage rewrites them and the viewer will keep showing the old
  content — render `<ArtifactViewer key={entry.path + entry.updatedAt} … />` (or put a version in the URL).
  **Pass a `focusToken` that changes on every "open this finding" click**, otherwise clicking the same item
  twice after panning does nothing. Set
  `data-theme` on `<html>` for an explicit theme. Node 26's `localStorage` global breaks `window.localStorage` in
  happy-dom tests (see "Tooling").
- **report**: see the `HtmlViewer` sandbox limit above.
- **integrator**: the three contract requests in `docs/contract-requests/viewers.md` were granted in rev 3; add `packages/viewers` to the
  root `tsconfig.json` references if not already there (it emits declarations only).

## Touch (mobile builder, 2026-11-28)

- `Stage` (`src/stage/Stage.tsx`): one finger pans (after a 10-px slop, so a tap does not jitter the view), two
  fingers pinch-zoom about their midpoint and pan with it (`pinchStep` in `view.ts`), **double-tap zooms ×2**
  at the finger (`isDoubleTap`: ≤ 320 ms, ≤ 32 px), **press and hold (550 ms) on the drawing places a comment
  point** without entering comment mode (the browser's long-press menu is suppressed for touch); comment mode
  still works by tap (point) or drag (region). "Fit" is the reset control. A finger on a pin still counts for a
  pinch; a tap on a pin opens it (touch pointer-down on a pin is no longer stopped; mouse behaviour unchanged).
- Pure gesture maths in `view.ts`: `pinchStep(view, previous, next, limits)`, `isDoubleTap(previous, next)`,
  types `Pair`, `Tap`. Tests: `test/viewers.test.tsx` "touch gesture math" (pinch keeps the drawing under the
  fingers, stops at the zoom limit; double-tap window) and "turns a touch press-and-hold into a point anchor".
- CSS (end of `viewers.css`): `(pointer: coarse)` gives pins a 44-px hit area (`::after`), layer rows a
  44-px visibility toggle (the checkbox is now wrapped in `label.ev-layer-row__toggle`, `display: contents` on
  desktop so nothing moved there), 22-px checkboxes, 28-px swatches, wider opacity sliders; below 1024 px
  toolbars wrap with the title on its own row (except in landscape), the stacked side panel takes at most
  34 % of the viewer; `.ev-narrow-only` shows the PDF viewer's "Open the PDF at page n" link.
- Review fixes (fixer, 2026-11-28), all `(pointer: coarse)` only, desktop untouched:
  - **A press beside a pin is the drawing's.** Chromium's touch adjustment hands a press near the pin's
    enlarged target to the pin. `Stage` now treats a touch press as the pin's only within 22 px of its centre
    (`withinPinTarget`, `PIN_TARGET_RADIUS_PX` = half the `::after` target); a hold 23 px away places a comment.
    A tap on the pin still opens it.
  - `--ev-side-width` is 320 px (was 272), so layer names fit beside 44-px controls when the panel sits next to
    the drawing (tablet, phone sideways); names wrap instead of being cut, and the name button is the row's full
    44-px height. Toggle 44 × 44, swatch a 44-px target around a 28-px swatch, opacity slider 80 × 44.
  - `label.ev-hit` (`display: contents` on desktop, 44 × 44 on touch) wraps the analysis run radio and compare
    checkbox. `.ev-details` and JSON-tree summaries are 44 px tall (with their own ▸/▾ marker, since `display:
    flex` drops the native one). `button.ev-link.ev-ref` (inline references) gets an invisible `::after` target
    44 px tall instead of a taller line.
- 3D (`scene.ts`): OrbitControls already handled touch (one finger orbits, two pinch/pan); only its label says so.
- Verified in headless Chromium with touch emulation through the app (see `web.md`, "Phones and tablets").
