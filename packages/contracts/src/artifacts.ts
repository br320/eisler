import type { IsoTime, Sha256 } from "./json.js";

/** What an artifact is, which decides how the UI opens it and which stage owns it. */
export const ARTIFACT_KINDS = [
	"brief",
	"spec",
	"proposal",
	"block-diagram",
	"bom",
	"budget",
	"gate-package",
	"schematic",
	"board",
	"symbol",
	"footprint",
	"model3d",
	"datasheet",
	"analysis",
	"check-result",
	"review",
	"review-package",
	"decision-log",
	"gerber-set",
	"drill",
	"position",
	"drawing",
	"step",
	"netlist",
	"release-manifest",
	"report",
	"metrics",
	"other",
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export interface ArtifactEntry {
	/** Path relative to the project root (POSIX). For a set (gerbers, report) this is the directory. */
	readonly path: string;
	readonly kind: ArtifactKind;
	readonly title: string;
	/** Stage key that produced or last changed it. */
	readonly stage?: string;
	readonly updatedAt: IsoTime;
	readonly sha256?: Sha256;
	readonly bytes?: number;
	/** Paths (relative to the project root) this artifact was derived from: script, inputs, datasheet. */
	readonly sources?: readonly string[];
}

/** `artifacts.json`: the index the UI and the report use. Regenerated from the tree; never hand-edited. */
export interface ArtifactManifest {
	readonly schema: 1;
	readonly project: string;
	readonly generatedAt: IsoTime;
	readonly entries: readonly ArtifactEntry[];
}

/** Where inside an artifact a comment, finding or check issue points. Coordinates are KiCad file coordinates in mm. */
export type Anchor =
	| { readonly kind: "artifact" }
	/** `uuid` names the design item at the point when one is known (KiCad ERC/DRC items), so tools can act on it. */
	| { readonly kind: "point"; readonly x: number; readonly y: number; readonly sheet?: string; readonly layer?: string; readonly uuid?: string }
	| { readonly kind: "region"; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly sheet?: string; readonly layer?: string }
	/** A reference designator, optionally a pin or pad: `U3`, `U3.7`. */
	| { readonly kind: "ref"; readonly ref: string }
	| { readonly kind: "net"; readonly net: string }
	| { readonly kind: "uuid"; readonly uuid: string }
	| { readonly kind: "page"; readonly page: number }
	| { readonly kind: "text"; readonly line?: number; readonly quote?: string }
	| { readonly kind: "slide"; readonly slide: string };

export interface ArtifactRef {
	/** Path relative to the project root, or `library:<path>` for a file in the library repository. */
	readonly path: string;
	readonly anchor?: Anchor;
}

/** A citation into a datasheet or other source document. */
export interface SourceRef {
	/** Path relative to the library or project root, or a URL. */
	readonly document: string;
	readonly sha256?: Sha256;
	readonly page?: number;
	/** Figure / table / section label as printed. */
	readonly locator?: string;
	readonly quote?: string;
}

/**
 * How the UI can display an artifact. The server derives these (KiCad renders are produced by `bin/kicad-cli`);
 * viewers only render them. URLs are absolute paths on the Eisler server.
 */
/**
 * Where a file's origin sits in an SVG whose viewBox is fitted to the item (symbol and footprint exports):
 * file = (svg − origin) / unitsPerMm, with Y negated when `yUp`. Absent for schematic and board views, which are
 * already in file coordinates.
 */
export interface SvgFrame {
	/** SVG user-unit position of the file's (0, 0). */
	readonly originX: number;
	readonly originY: number;
	/** True when the file's Y axis points up (library symbols). */
	readonly yUp?: boolean;
}

/**
 * SVG views of KiCad files are plotted in **file coordinates** (the page origin, not the board's corner), so an
 * `Anchor` in mm maps to SVG user units by `unitsPerMm` alone (1 for kicad-cli exports, verified on 10.0.5).
 */
export type ViewDescriptor =
	| { readonly kind: "svg-pages"; readonly pages: readonly { readonly id: string; readonly title: string; readonly url: string }[]; readonly unitsPerMm?: number; readonly frame?: SvgFrame }
	| {
			readonly kind: "svg-layers";
			readonly layers: readonly { readonly id: string; readonly title: string; readonly url: string; readonly defaultVisible: boolean }[];
			readonly unitsPerMm?: number;
			readonly frame?: SvgFrame;
	  }
	/** A release's gerber files and its drill files together. */
	| { readonly kind: "gerber"; readonly files: readonly { readonly name: string; readonly url: string; readonly role: "gerber" | "drill" }[] }
	/** `previewUrl`: a PNG render shown when WebGL is unavailable. */
	| { readonly kind: "model"; readonly glbUrl: string; readonly downloadUrl?: string; readonly previewUrl?: string }
	| { readonly kind: "pdf"; readonly url: string }
	| { readonly kind: "image"; readonly url: string }
	| { readonly kind: "markdown" | "text" | "json" | "csv"; readonly url: string }
	/** `filesUrl`: base URL of the analysis directory; a run's file is `<filesUrl>/runs/<runId>/<relative path>`. */
	| { readonly kind: "analysis"; readonly analysisId: string; readonly filesUrl?: string }
	| { readonly kind: "html"; readonly url: string }
	| { readonly kind: "download"; readonly url: string };
