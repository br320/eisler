import { useMemo, useState, type ReactNode } from "react";
import { LoadError, probeUrl, useLoaded } from "../shared/load.js";
import { MarkerList, numberMarkers } from "../shared/markers.js";
import { CommentOnArtifact, DownloadLink, ErrorMessage, Frame, Loading, Spacer, ToolbarTitle } from "../shared/ui.js";
import { Stage } from "../stage/Stage.js";
import type { Box } from "../stage/view.js";
import type { ViewerProps, ViewOf } from "../types.js";

function Markers({ props }: { props: ViewerProps }): ReactNode {
	const markers = useMemo(() => numberMarkers(props.markers), [props.markers]);
	return <MarkerList items={markers} title="Comments and findings" />;
}

function sideFor(props: ViewerProps): ReactNode {
	return props.markers && props.markers.length > 0 ? <Markers props={props} /> : undefined;
}

/** Raster or vector images (renders, charts): pan and zoom, comments on the whole artifact. */
export function ImageViewer(props: ViewerProps): ReactNode {
	const view = props.view as ViewOf<"image">;
	const [size, setSize] = useState<Box | null>(null);
	const [failed, setFailed] = useState(false);
	const toolbar = (
		<>
			<ToolbarTitle title={props.entry.title} detail="Image" />
			<Spacer />
			<DownloadLink url={view.url} />
			<CommentOnArtifact onAnchor={props.onAnchor} />
		</>
	);
	return (
		<Frame kind="image" label={props.entry.title} toolbar={toolbar} side={sideFor(props)}>
			{failed ? <ErrorMessage title="The image could not be loaded" error={new LoadError(view.url, "the browser could not load or decode it")} /> : null}
			{!failed && !size ? (
				// Measured off-stage first: the stage needs the image's natural size to lay it out.
				<img
					className="ev-probe"
					src={view.url}
					alt=""
					onLoad={(event) => setSize({ x: 0, y: 0, width: event.currentTarget.naturalWidth || 1, height: event.currentTarget.naturalHeight || 1 })}
					onError={() => setFailed(true)}
				/>
			) : null}
			{!failed && size ? (
				<Stage label={props.entry.title} content={size} surface="plain">
					<img className="ev-stage__image" src={view.url} alt={props.entry.title} draggable={false} style={{ left: 0, top: 0, width: size.width, height: size.height }} />
				</Stage>
			) : null}
		</Frame>
	);
}

/** Self-contained HTML artifacts (the report). Sandboxed: scripts run, but without access to the Eisler origin. */
export function HtmlViewer(props: ViewerProps): ReactNode {
	const view = props.view as ViewOf<"html">;
	const reachable = useLoaded(view.url, (signal) => probeUrl(view.url, signal));
	const toolbar = (
		<>
			<ToolbarTitle title={props.entry.title} detail="HTML" />
			<Spacer />
			<a className="ev-button" href={view.url} target="_blank" rel="noreferrer">
				Open in new tab
			</a>
			<CommentOnArtifact onAnchor={props.onAnchor} />
		</>
	);
	return (
		<Frame kind="html" label={props.entry.title} toolbar={toolbar} side={sideFor(props)}>
			{reachable.status === "loading" ? <Loading what="page" /> : null}
			{reachable.status === "error" ? <ErrorMessage title="The page could not be loaded" error={reachable.error} /> : null}
			{reachable.status === "ready" ? <iframe className="ev-embed" title={props.entry.title} src={view.url} sandbox="allow-scripts" /> : null}
		</Frame>
	);
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Artifacts with no in-browser view (STEP, archives): say what the file is and offer it. */
export function DownloadView(props: ViewerProps): ReactNode {
	const view = props.view as ViewOf<"download">;
	const { entry } = props;
	const toolbar = (
		<>
			<ToolbarTitle title={entry.title} detail="File" />
			<Spacer />
			<CommentOnArtifact onAnchor={props.onAnchor} />
		</>
	);
	return (
		<Frame kind="download" label={entry.title} toolbar={toolbar} side={sideFor(props)}>
			<div className="ev-message">
				<strong className="ev-message__title">{entry.title}</strong>
				<span className="ev-message__detail">
					{entry.path}
					{entry.bytes !== undefined ? ` · ${formatBytes(entry.bytes)}` : ""} · no in-browser preview for this file type
				</span>
				<DownloadLink url={view.url}>Download file</DownloadLink>
			</div>
		</Frame>
	);
}
