import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useFocusRequest } from "../shared/focus.js";
import { probeUrl, useLoaded } from "../shared/load.js";
import { MarkerList, numberMarkers, type ListedMarker } from "../shared/markers.js";
import { Button, CommentOnArtifact, DownloadLink, ErrorMessage, Frame, Loading, Spacer, ToolbarTitle } from "../shared/ui.js";
import type { ViewerProps, ViewOf } from "../types.js";

/**
 * PDFs open in the browser's built-in viewer. That viewer does not report the page being read, so the user
 * states the page a comment refers to; "Go" also moves the document there.
 */
export function PdfViewer(props: ViewerProps): ReactNode {
	const view = props.view as ViewOf<"pdf">;
	const [page, setPage] = useState(1);
	// `visit` remounts the iframe on every jump, so going to the page already shown still scrolls back to it.
	const [shown, setShown] = useState({ page: 1, visit: 0 });
	const reachable = useLoaded(view.url, (signal) => probeUrl(view.url, signal));
	const numbered = useMemo(() => numberMarkers(props.markers), [props.markers]);

	const goTo = (target: number): void => {
		const valid = Math.max(1, Math.floor(target) || 1);
		setPage(valid);
		setShown((current) => ({ page: valid, visit: current.visit + 1 }));
	};

	const focusKey = useFocusRequest(props.focus, props.focusToken);
	useEffect(() => {
		if (props.focus?.kind === "page") goTo(props.focus.page);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [focusKey]);

	const listed: ListedMarker[] = numbered.map((item) => {
		const anchor = item.marker.anchor;
		return anchor.kind === "page" ? { ...item, onLocate: () => goTo(anchor.page) } : item;
	});

	const toolbar = (
		<>
			<ToolbarTitle title={props.entry.title} detail="PDF" />
			<Spacer />
			<form
				className="ev-inline-form"
				onSubmit={(event) => {
					event.preventDefault();
					goTo(page);
				}}
			>
				<label className="ev-field">
					<span>Page</span>
					<input className="ev-input ev-input--number" type="number" min={1} value={page} onChange={(event) => setPage(Number(event.currentTarget.value))} />
				</label>
				<Button type="submit">Go</Button>
			</form>
			{props.onAnchor ? (
				<Button variant="primary" onClick={() => props.onAnchor?.({ kind: "page", page: Math.max(1, Math.floor(page) || 1) })}>
					Comment on page {Math.max(1, Math.floor(page) || 1)}
				</Button>
			) : null}
			<CommentOnArtifact onAnchor={props.onAnchor} label="Comment on document" />
			<DownloadLink url={view.url} />
		</>
	);

	return (
		<Frame kind="pdf" label={props.entry.title} toolbar={toolbar} side={listed.length > 0 ? <MarkerList items={listed} title="Comments and findings" /> : undefined}>
			{reachable.status === "loading" ? <Loading what="document" /> : null}
			{reachable.status === "error" ? <ErrorMessage title="The PDF could not be loaded" error={reachable.error} /> : null}
			{reachable.status === "ready" ? (
				<p className="ev-narrow-only ev-embed-note">
					Phone browsers often show only the first page here, or nothing.{" "}
					<a className="ev-link" href={`${view.url}#page=${shown.page}`} target="_blank" rel="noopener">
						Open the PDF at page {shown.page}
					</a>
				</p>
			) : null}
			{reachable.status === "ready" ? <iframe key={shown.visit} className="ev-embed" title={props.entry.title} src={`${view.url}#page=${shown.page}`} /> : null}
		</Frame>
	);
}
