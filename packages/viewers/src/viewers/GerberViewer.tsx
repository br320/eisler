import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { BoardFace, BoardPicture } from "../gerber/render.js";
import { describeFileFunction, layerRole, parseX2Attributes, type LayerRole, type X2Attributes } from "../gerber/x2.js";
import { fetchText, useLoaded } from "../shared/load.js";
import { MarkerList, numberMarkers } from "../shared/markers.js";
import { Button, CommentOnArtifact, ErrorMessage, Frame, Loading, Notice, Spacer, ToolbarTitle } from "../shared/ui.js";
import { Stage } from "../stage/Stage.js";
import type { ViewerProps, ViewOf } from "../types.js";

type GerberFile = ViewOf<"gerber">["files"][number];

interface LoadedFile {
	file: GerberFile;
	source: string;
	attributes: X2Attributes;
	role: LayerRole | undefined;
}

interface GerberSet {
	files: LoadedFile[];
	/** Undefined when the graphical preview failed; `previewError` says why. */
	picture?: BoardPicture;
	previewError?: string;
}

async function loadSet(files: readonly GerberFile[], signal: AbortSignal): Promise<GerberSet> {
	const loaded = await Promise.all(
		files.map(async (file): Promise<LoadedFile> => {
			const source = await fetchText(file.url, signal);
			const attributes = parseX2Attributes(source);
			return { file, source, attributes, role: layerRole(attributes, file.role) };
		}),
	);
	const drawable = loaded.flatMap((entry) => (entry.role ? [{ name: entry.file.name, source: entry.source, role: entry.role }] : []));
	if (drawable.length === 0) return { files: loaded, previewError: "none of the files declares a copper, mask, legend, paste, profile or drill function" };
	try {
		const { renderBoard } = await import("../gerber/render.js");
		return { files: loaded, picture: await renderBoard(drawable) };
	} catch (error) {
		return { files: loaded, previewError: error instanceof Error ? error.message : String(error) };
	}
}

/** A release's gerber and drill files: a rendered picture of both board sides plus the file list with X2 attributes. */
export function GerberViewer(props: ViewerProps): ReactNode {
	const view = props.view as ViewOf<"gerber">;
	const key = view.files.map((file) => file.url).join("\n");
	const set = useLoaded(key, (signal) => loadSet(view.files, signal));
	const [side, setSide] = useState<"top" | "bottom">("top");
	const markers = useMemo(() => numberMarkers(props.markers), [props.markers]);

	const picture = set.status === "ready" ? set.value.picture : undefined;
	const toolbar = (
		<>
			<ToolbarTitle title={props.entry.title} detail={`${view.files.length} files`} />
			<Spacer />
			{picture ? (
				<div className="ev-segmented" role="group" aria-label="Board side">
					<Button pressed={side === "top"} onClick={() => setSide("top")}>
						Top
					</Button>
					<Button pressed={side === "bottom"} onClick={() => setSide("bottom")}>
						Bottom
					</Button>
				</div>
			) : null}
			<CommentOnArtifact onAnchor={props.onAnchor} />
		</>
	);

	let body: ReactNode;
	if (set.status === "loading") body = <Loading what="gerber files" />;
	else if (set.status === "error") body = <ErrorMessage title="The gerber set could not be loaded" error={set.error} />;
	else if (picture) body = <BoardImage key={side} face={picture[side]} label={`${props.entry.title}, ${side} side`} />;
	else {
		body = (
			<div className="ev-scroll">
				<Notice tone="warning">Graphical gerber preview unavailable: {set.value.previewError}.</Notice>
				<FileTable files={set.value.files} />
			</div>
		);
	}

	const sidePanel = (
		<>
			{set.status === "ready" && picture ? (
				<div className="ev-panel">
					<h3 className="ev-panel__title">Files</h3>
					<FileList files={set.value.files} />
				</div>
			) : null}
			<MarkerList items={markers} title="Comments and findings" />
		</>
	);

	return (
		<Frame kind="gerber" label={props.entry.title} toolbar={toolbar} side={(set.status === "ready" && picture) || markers.length > 0 ? sidePanel : undefined}>
			{body}
		</Frame>
	);
}

/** The rendered SVG goes through a blob URL into an `<img>`, so hundreds of kilobytes of paths never enter the DOM. */
function BoardImage({ face, label }: { face: BoardFace; label: string }): ReactNode {
	const [url, setUrl] = useState<string | null>(null);
	useEffect(() => {
		const objectUrl = URL.createObjectURL(new Blob([face.svg], { type: "image/svg+xml" }));
		setUrl(objectUrl);
		return () => URL.revokeObjectURL(objectUrl);
	}, [face]);

	const box = { x: 0, y: 0, width: face.width, height: face.height };
	return (
		<Stage label={label} content={box} unitsPerMm={1} surface="plain">
			{url ? <img className="ev-stage__image" src={url} alt={label} draggable={false} style={{ left: 0, top: 0, width: box.width, height: box.height }} /> : null}
		</Stage>
	);
}

function roleLabel(entry: LoadedFile): string {
	if (!entry.role) return "not in preview";
	return entry.role.side === "all" ? entry.role.type : `${entry.role.type}, ${entry.role.side}`;
}

function FileList({ files }: { files: readonly LoadedFile[] }): ReactNode {
	return (
		<ul className="ev-file-list" data-testid="gerber-files">
			{files.map((entry) => (
				<li key={entry.file.url}>
					<a className="ev-link" href={entry.file.url} download={entry.file.name} title={entry.file.name}>
						{entry.file.name}
					</a>
					<span className="ev-muted">
						{describeFileFunction(entry.attributes)}
						{entry.role ? "" : " · not in preview"}
					</span>
				</li>
			))}
		</ul>
	);
}

function FileTable({ files }: { files: readonly LoadedFile[] }): ReactNode {
	return (
		<table className="ev-table" data-testid="gerber-files">
			<thead>
				<tr>
					<th>File</th>
					<th>File function (X2)</th>
					<th>Shown as</th>
					<th>Generated by</th>
				</tr>
			</thead>
			<tbody>
				{files.map((entry) => (
					<tr key={entry.file.url}>
						<td>
							<a className="ev-link" href={entry.file.url} download={entry.file.name}>
								{entry.file.name}
							</a>
						</td>
						<td>{describeFileFunction(entry.attributes)}</td>
						<td>{roleLabel(entry)}</td>
						<td>{(entry.attributes.GenerationSoftware ?? []).join(" ") || "—"}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}
