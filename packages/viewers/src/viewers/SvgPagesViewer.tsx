import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useFocusRequest } from "../shared/focus.js";
import { useDrawingScale, type DrawingScale } from "../shared/frame.js";
import { LoadError, useLoaded } from "../shared/load.js";
import { MarkerList, numberMarkers } from "../shared/markers.js";
import { markersAt } from "../shared/overlays.js";
import { anchorTarget, isPositioned, pickToAnchor, placeMarkers } from "../shared/placement.js";
import { fetchSvgFrame } from "../shared/svg.js";
import { Button, CommentOnArtifact, ErrorMessage, Frame, Loading, Notice, Spacer, ToolbarTitle } from "../shared/ui.js";
import { Stage, type StageFocus } from "../stage/Stage.js";
import type { ViewerProps, ViewOf } from "../types.js";

type Page = ViewOf<"svg-pages">["pages"][number];

function pageForSheet(pages: readonly Page[], sheet: string | undefined): Page | undefined {
	return sheet === undefined ? undefined : pages.find((page) => page.id === sheet || page.title === sheet);
}

/** Schematic sheets and symbol units: one SVG per page, shown as an image on a pan/zoom surface. */
export function SvgPagesViewer(props: ViewerProps): ReactNode {
	const view = props.view as ViewOf<"svg-pages">;
	const { pages } = view;
	const scale = useDrawingScale(view);
	const [pageId, setPageId] = useState(pages[0]?.id ?? "");
	const page = pages.find((candidate) => candidate.id === pageId) ?? pages[0];

	const focusKey = useFocusRequest(props.focus, props.focusToken);
	useEffect(() => {
		const target = isPositioned(props.focus) ? pageForSheet(pages, props.focus.sheet) : undefined;
		if (target) setPageId(target.id);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [focusKey]);

	const numbered = useMemo(() => numberMarkers(props.markers), [props.markers]);
	const placement = useMemo(
		() =>
			placeMarkers(numbered, scale, (anchor) => {
				if (anchor.sheet === undefined || !page) return undefined;
				const home = pageForSheet(pages, anchor.sheet);
				if (!home) return { note: `on sheet ${anchor.sheet} (not in this view)` };
				return home.id === page.id ? undefined : { note: `on sheet ${home.title}`, onLocate: () => setPageId(home.id) };
			}),
		[numbered, scale, pages, page],
	);

	if (!page) {
		return (
			<Frame kind="svg-pages" label={props.entry.title}>
				<ErrorMessage title="Nothing to show" error={`${props.entry.path} has no rendered pages.`} />
			</Frame>
		);
	}

	const focus: StageFocus | undefined =
		isPositioned(props.focus) && scale !== undefined && (pageForSheet(pages, props.focus.sheet) ?? page).id === page.id
			? { key: `${focusKey}@${page.id}`, target: anchorTarget(props.focus, scale), reveal: markersAt(numbered, props.focus) }
			: undefined;

	const toolbar = (
		<>
			<ToolbarTitle title={props.entry.title} detail={pages.length > 1 ? `${pages.length} sheets` : undefined} />
			{pages.length > 1 ? (
				<div className="ev-tabs" role="tablist" aria-label="Sheets">
					{pages.map((candidate) => (
						<button
							key={candidate.id}
							type="button"
							role="tab"
							className="ev-tab"
							aria-selected={candidate.id === page.id}
							onClick={() => setPageId(candidate.id)}
						>
							{candidate.title}
						</button>
					))}
				</div>
			) : null}
			<Spacer />
			{scale === undefined ? <CommentOnArtifact onAnchor={props.onAnchor} /> : null}
			<a className="ev-button" href={page.url} target="_blank" rel="noreferrer">
				Open SVG
			</a>
		</>
	);

	return (
		<Frame kind="svg-pages" label={props.entry.title} toolbar={toolbar} side={placement.listed.length > 0 ? <MarkerList items={placement.listed} /> : undefined}>
			<PageStage
				key={page.url}
				page={page}
				scale={scale}
				placed={placement.placed}
				focus={focus}
				onPick={props.onAnchor && scale !== undefined ? (pick) => props.onAnchor?.(pickToAnchor(pick, scale, { sheet: page.id })) : undefined}
			/>
			{scale === undefined && props.onAnchor ? (
				<Notice>The scale of this drawing is not known, so comments attach to the whole artifact rather than a point.</Notice>
			) : null}
		</Frame>
	);
}

interface PageStageProps {
	page: Page;
	scale: DrawingScale | undefined;
	placed: Parameters<typeof Stage>[0]["markers"];
	focus: StageFocus | undefined;
	onPick: Parameters<typeof Stage>[0]["onPick"];
}

function PageStage({ page, scale, placed, focus, onPick }: PageStageProps): ReactNode {
	const frame = useLoaded(page.url, (signal) => fetchSvgFrame(page.url, signal));
	const [imageFailed, setImageFailed] = useState(false);

	if (frame.status === "loading") return <Loading what={page.title} />;
	if (frame.status === "error") return <ErrorMessage title={`${page.title} could not be loaded`} error={frame.error} />;
	if (imageFailed) {
		return <ErrorMessage title={`${page.title} could not be displayed`} error={new LoadError(page.url, "the browser could not render this SVG")} />;
	}
	const box = frame.value;
	return (
		<Stage label={page.title} content={box} unitsPerMm={scale?.unitsPerMm} frame={scale?.frame} surface="paper" markers={placed} focus={focus} overlays="schematic" onPick={onPick}>
			<img
				className="ev-stage__image"
				src={page.url}
				alt={page.title}
				draggable={false}
				decoding="async"
				style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
				onError={() => setImageFailed(true)}
			/>
		</Stage>
	);
}
