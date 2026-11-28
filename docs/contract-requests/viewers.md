# Contract requests from viewers

**Status: all three granted in plan revision 3** and in use. `model.previewUrl`, `SvgFrame` + `frame` on
`svg-pages` / `svg-layers`, and `analysis.filesUrl` (`<filesUrl>/runs/<runId>/<relative path>`) are in
`packages/contracts/src/artifacts.ts`; the viewers read them and the local adapters described under "Meanwhile"
below have been removed. The text below is kept as the record of what was asked and why.

All three are additive (optional fields).

## 1. `ViewDescriptor` kind `model`: a still image for browsers without WebGL — granted (rev 3)

**What.** `readonly previewUrl?: string` on the `model` descriptor.

**Why.** The spec asks the 3D viewer to "show the PNG render when the descriptor offers a `downloadUrl` sibling"
if WebGL is unavailable, but the descriptor has no field for an image: `downloadUrl` is the file to download
(STEP or GLB). The release already contains `3d/<slug>-top.png`.

**Proposed type.**
```ts
| { readonly kind: "model"; readonly glbUrl: string; readonly downloadUrl?: string; /** PNG render shown when WebGL is unavailable. */ readonly previewUrl?: string }
```

**Meanwhile (until rev 3; adapter now removed).** `ModelViewer` read `previewUrl` if the server sends it (local type `ModelDescriptor` in
`packages/viewers/src/viewers/ModelViewer.tsx`) and also accepts a `downloadUrl` that ends in `.png/.jpg/.webp`.
Without either it shows the "no WebGL" notice and the download button only.

## 2. `svg-pages` / `svg-layers`: the frame of symbol and footprint renders — granted (rev 3)

**What.** An optional frame on both descriptors saying where the file's origin sits in the SVG and which way Y runs.

**Why.** Measured on KiCad 10.0.5 (details in `docs/notes/viewers.md`): `sym export svg` and `fp export svg` are
1 SVG unit = 1 mm, but the viewBox is fitted to the item, so SVG (0, 0) is the top-left of the item's bounding box,
not the symbol/footprint origin; symbols are also Y-flipped (file Y up, SVG Y down). The offset is not recoverable
from the SVG. `unitsPerMm: 1` alone would therefore produce anchors in "bounding-box millimetres", which no tool
can map back to the file. With the frame, point anchors on symbols and footprints become exact file coordinates.

**Proposed type.**
```ts
/** Maps SVG user units to file coordinates: file = ((svg - origin) / unitsPerMm), with Y negated when `yUp`. */
export interface SvgFrame {
	/** SVG user-unit position of the file's (0, 0). */
	readonly originX: number;
	readonly originY: number;
	/** True when the file's Y axis points up (library symbols). */
	readonly yUp?: boolean;
}
// on both svg-pages and svg-layers:
readonly frame?: SvgFrame;
```
The server can compute the origin from the item's bounding box (kicad-lib knows the geometry) or by exporting a
copy with a marker at (0, 0).

**Meanwhile (until rev 3).** Symbol and footprint descriptors had to leave `unitsPerMm` unset; the viewers then offer
whole-artifact comments only and say so. Schematic and board views are unaffected (file coordinates already).

## 3. `analysis` descriptor: where a run's files are served — granted (rev 3, as `filesUrl`)

**What.** Nothing in contracts strictly needs to change, but the integrator should decide where this lives.

**Why.** `{ kind: "analysis"; analysisId }` carries no URL, and `AnalysisSeries.plot` / `.data` are paths relative
to the run directory. The viewer cannot show a chart without a way to turn (runId, relative path) into a URL.

**Proposed.** Either add `readonly filesUrl?: string` to the descriptor (base URL under which
`<runId>/<relative path>` is served), or keep it out of contracts and let the web app supply it.

**Meanwhile (until rev 3; still supported as an override).** `ViewerProps.loaders.analysis` may return `fileUrl(runId, relativePath)` next to `summary` and
`runs` (type `AnalysisBundle`, exported by `@eisler/viewers`). Without it charts are listed by file name with a
note that no way to fetch run files was supplied.
