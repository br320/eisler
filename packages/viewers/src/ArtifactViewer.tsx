import type { ComponentType, ReactNode } from "react";
import type { ViewDescriptor } from "@eisler/contracts";
import { ViewerBoundary } from "./shared/ui.js";
import type { ViewerProps } from "./types.js";
import { AnalysisViewer } from "./viewers/AnalysisViewer.js";
import { GerberViewer } from "./viewers/GerberViewer.js";
import { ModelViewer } from "./viewers/ModelViewer.js";
import { PdfViewer } from "./viewers/PdfViewer.js";
import { DownloadView, HtmlViewer, ImageViewer } from "./viewers/SimpleViewers.js";
import { SvgLayersViewer } from "./viewers/SvgLayersViewer.js";
import { SvgPagesViewer } from "./viewers/SvgPagesViewer.js";
import { TextViewer } from "./viewers/TextViewer.js";

const VIEWERS: Readonly<Record<ViewDescriptor["kind"], ComponentType<ViewerProps>>> = {
	"svg-pages": SvgPagesViewer,
	"svg-layers": SvgLayersViewer,
	gerber: GerberViewer,
	model: ModelViewer,
	pdf: PdfViewer,
	image: ImageViewer,
	markdown: TextViewer,
	text: TextViewer,
	json: TextViewer,
	csv: TextViewer,
	analysis: AnalysisViewer,
	html: HtmlViewer,
	download: DownloadView,
};

/** Shows any artifact: picks the viewer for the descriptor's kind and contains its failures. */
export function ArtifactViewer(props: ViewerProps): ReactNode {
	const Viewer = VIEWERS[props.view.kind];
	// Keyed by artifact so one artifact's zoom, page and selection never leak into the next.
	return (
		<ViewerBoundary key={`${props.entry.path}|${props.view.kind}`} what={props.entry.title}>
			<Viewer {...props} />
		</ViewerBoundary>
	);
}
