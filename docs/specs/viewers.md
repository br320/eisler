# Spec: viewers

Wave 2 · owns `packages/viewers/` · package `@eisler/viewers` · depends on `@eisler/contracts` (types only).

Third-party dependencies (installed by the integrator; do not add others): runtime `three@0.187.0`,
`marked@18.3.0`, `mermaid@12.4.0`, `pcb-stackup@4.2.8`; peers `react@19.3.1`, `react-dom@19.3.1`; dev
`vite@7.3.8`, `@vitejs/plugin-react@5.2.0`, `@types/react@19.3.3`, `@types/react-dom@19.3.0`,
`@types/three@0.187.0`, `happy-dom@21.0.4`, `@testing-library/react@16.3.3`, `@testing-library/dom@10.4.2`.
Tests: vitest with the happy-dom environment selected per file (`// @vitest-environment happy-dom`), named
`test/**/*.test.tsx`. `tsconfig.json`: `"jsx": "react-jsx"`, `"lib": ["ES2023", "DOM", "DOM.Iterable"]`,
`emitDeclarationOnly` (Vite builds the JavaScript).

## Purpose

The artifact viewers: browser components that display every artifact type Eisler produces — schematic, PCB, symbol,
footprint, gerbers, drawings/PDF, STEP/3D, simulation results, check results, reviews, decisions, text/markdown/JSON
— and let the owner **point at something and leave feedback on it**. They render `ViewDescriptor`s (contracts)
produced by the server; they do not talk to the API themselves except to fetch the URLs inside a descriptor.

Built a wave before the application shell so the riskiest frontend parts (large SVGs, gerbers, 3D on a Raspberry
Pi's browser, offline) are proven against fixtures early.

## Stack

- React 19 + TypeScript, built with Vite 7 in **library mode** to ESM + CSS (`dist/`), consumed by `packages/web`.
  `react`/`react-dom` are peer dependencies.
- Every runtime dependency is an npm package bundled at build time. **No CDN, no remote fonts, no network requests
  other than to the URLs in the descriptor** — the Pi may have no internet.
- 3D: `three` (GLTFLoader, OrbitControls), loaded lazily so it costs nothing until a model is opened.
- Gerbers: `pcb-stackup@4.2.8` (pure JS, gerber → SVG; brings `gerber-to-svg`) bundled into a lazy chunk. **Not
  verified** — the first task is to render the gerber and drill set produced from the demo board (below) with it.
  The tracespace v5 packages are alpha and are not used. If it cannot render KiCad 10 X2 gerbers correctly, do not
  install anything else: show a per-file text view with the X2 attributes (`TF.FileFunction` etc.) parsed from
  each file, a download link, and the note "graphical gerber preview unavailable", and record what failed.
- PDF: the browser's built-in viewer in an `<iframe>` (Chromium and Firefox both have one); no pdf.js.
- Markdown: `marked@18.3.0` with raw HTML escaped; mermaid block diagrams (`*.mmd`) rendered with
  `mermaid@12.4.0`, lazily.
- Charts: analysis charts are SVG files already rendered by `sim`; show them as images. No chart library.

## Public API

```ts
import type { Anchor, ArtifactEntry, ViewDescriptor, AnalysisSummary, AnalysisRun, CheckResult, Review, DecisionEntry, Feedback } from "@eisler/contracts";

export interface ViewerProps {
  entry: ArtifactEntry;
  view: ViewDescriptor;
  /** Existing feedback, findings and check issues to pin onto the artifact. */
  markers?: Marker[];
  /** Called when the user picks a location to comment on. Absent → read-only. */
  onAnchor?: (anchor: Anchor) => void;
  /** Scroll/zoom to this anchor (opening a finding or a feedback item). */
  focus?: Anchor;
  /** Loads auxiliary data the viewer needs (analysis summaries). */
  loaders?: { analysis?: (analysisId: string) => Promise<{ summary: AnalysisSummary; runs: AnalysisRun[] }> };
}
export interface Marker { id: string; anchor: Anchor; kind: "feedback" | "finding" | "check"; severity?: string; label: string; onOpen?: () => void }

export function ArtifactViewer(props: ViewerProps): JSX.Element;          // picks the viewer by view.kind
export function SvgPagesViewer(props: ViewerProps): JSX.Element;          // schematics, symbols
export function SvgLayersViewer(props: ViewerProps): JSX.Element;         // boards, footprints
export function GerberViewer(props: ViewerProps): JSX.Element;
export function ModelViewer(props: ViewerProps): JSX.Element;             // GLB
export function PdfViewer(props: ViewerProps): JSX.Element;
export function TextViewer(props: ViewerProps): JSX.Element;              // markdown, text, json, csv (table), mermaid
export function AnalysisViewer(props: ViewerProps): JSX.Element;
export function CheckResultView(props: { result: CheckResult; onOpenIssue?: (at: import("@eisler/contracts").ArtifactRef) => void }): JSX.Element;
export function ReviewView(props: { review: Review; onOpenFinding?: (at: import("@eisler/contracts").ArtifactRef) => void }): JSX.Element;
export function DecisionLogView(props: { entries: DecisionEntry[] }): JSX.Element;
export function anchorLabel(anchor: Anchor): string;                       // "sheet power, (102.4, 55.9) mm", "U3 pin 7", "page 4"
```

## Behaviour that matters

- **Pan and zoom** (wheel, drag, pinch, fit, 1:1) on SVG viewers must stay smooth with the demo schematic SVG
  (2.9 MB) and a full board on a Raspberry Pi 4/5 Chromium: load SVGs as `<img>`/`<object>` layers inside a CSS
  transform rather than inlining megabytes of DOM; never re-parse on zoom.
- **Layers** (`svg-layers`): a layer list with visibility toggles, opacity, per-layer colour tint (CSS filter or
  `mix-blend-mode`), "front / back / all" presets, and a flip (mirror) button for the bottom side. Layer state
  persists per artifact in `localStorage`.
- **Anchoring.** With `onAnchor` set, a "comment" mode lets the user click a point or drag a region; the viewer
  converts screen → SVG user units → mm using `unitsPerMm` and emits `{ kind: "point" | "region", x, y, sheet |
  layer }`. Schematic and board views are in KiCad file coordinates at 1 unit = 1 mm (confirmed: full-page
  `viewBox="0 0 297.0022 210.0072"`, path data at file coordinates; board views are never fitted to the board —
  PLAN §2.2), so the anchor is simply the SVG coordinate. Because the page is much larger than the board, the
  layers viewer's initial view and "fit" zoom to the union bounding box of the `Edge.Cuts` layer's drawn content
  (measure it once with `getBBox()` on an inline copy of that one small layer), not to the page. A descriptor
  without `unitsPerMm` (symbols, footprints until their frame is confirmed) gets whole-artifact anchors only. Other viewers emit their natural anchor: PDF →
  `page` (the user types or the viewer tracks the page), text → `text` with the selected quote and line, model and
  gerber → `artifact` (whole artifact) in this version, analysis → `text` with the output/assertion name.
- **Markers** are drawn as numbered pins at their anchors (`point`/`region`; a `point` may also carry the `uuid` of
  the design item, shown in the marker's tooltip); anchors the viewer cannot place (`ref`, `net`, `uuid`) are
  listed in a side strip so nothing is silently dropped.
- **Analysis viewer**: purpose, inputs table with units and sources (datasheet page links), outputs, assertions
  with pass/fail, charts, the exact command, run history with a stale badge, and a two-run diff.
- **Check and review views**: grouped by severity; each issue/finding links to its artifact anchor via the callbacks.
- **Text viewer**: JSON pretty-printed and collapsible; `.jsonl` as a table; CSV as a table (first 2 000 rows, then
  a download link); markdown with HTML disabled.
- **3D**: orbit controls, top/bottom/iso buttons, fit, a neutral studio light; dispose GPU resources on unmount.
  If WebGL is unavailable, show the PNG render when the descriptor offers a `downloadUrl` sibling and say why.
- **Failure states**: every viewer shows a clear message with the failing URL when a fetch fails; never a blank pane.
- **Accessibility and polish**: keyboard zoom/pan, visible focus, works at 1280×720 and on a tablet, dark and light
  themes via CSS variables supplied by the host app (define and document the variable names).

## Fixtures and dev harness

- `fixtures/` holds a small set of real files generated once with the commands in `specs/kicad-runner.md` from a
  copy of `$KICAD_APP/demos/pic_programmer` (schematic SVG pages, board layer SVGs, one footprint SVG, a GLB, a
  gerber + drill set, a PDF), plus hand-written JSON fixtures for analysis, check, review and decisions that
  validate against the contract types. Keep the total under ~10 MB; include a `fixtures/README.md` with the exact
  commands so they can be regenerated.
- `npm run dev -w @eisler/viewers` opens a gallery page (Vite dev server) showing every viewer on its fixture; this
  is also the manual test surface.

## Contracts used

`ViewDescriptor` (the `gerber` kind lists gerber and drill files with a `role`), `ArtifactEntry`, `Anchor`, `ArtifactRef`, `AnalysisSummary`, `AnalysisRun`, `CheckResult`,
`Review`, `Finding`, `DecisionEntry`, `Feedback`.

## Acceptance

1. `npm run build -w @eisler/viewers` produces ESM + CSS with no external URL in the output (a test greps the
   bundle for `http://` / `https://` outside licence comments and SVG/XML namespace strings).
2. Component tests (vitest with `// @vitest-environment happy-dom`, files `test/**/*.test.tsx`,
   `@testing-library/react`): `ArtifactViewer` picks the right viewer for each `ViewDescriptor`
   kind; clicking in comment mode on an SVG viewer at a known screen position yields the expected mm anchor for a
   fixture with a known `viewBox`; layer toggles change visibility; `anchorLabel` formats each anchor kind.
3. The gallery renders every fixture without console errors in a real browser (run it once; record browser and
   result in the notes), including the gerber set and the GLB — or the documented fallback for gerbers.
4. The scale and frame of `sym export svg` and `fp export svg` are measured and written into the notes (board and
   schematic are already confirmed), with a statement of whether footprint/symbol point anchors can be enabled.

## Out of scope

Application shell, routing, API client, feedback form UI and submission (web); producing descriptors or renders
(server); the report slideshow (report); editing artifacts in the browser; a native KiCad file renderer.
