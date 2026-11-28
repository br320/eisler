import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ModelScene, ModelView } from "../model/scene.js";
import { fetchBytes } from "../shared/load.js";
import { MarkerList, numberMarkers } from "../shared/markers.js";
import { Button, CommentOnArtifact, DownloadLink, ErrorMessage, Frame, Loading, Notice, Spacer, ToolbarTitle } from "../shared/ui.js";
import type { ViewerProps, ViewOf } from "../types.js";

export function webglAvailable(): boolean {
	try {
		const canvas = document.createElement("canvas");
		return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
	} catch {
		return false;
	}
}

type Status = { phase: "loading" } | { phase: "ready" } | { phase: "error"; error: Error };

/** Interactive 3D view of a GLB model, with a still image when the browser has no WebGL. */
export function ModelViewer(props: ViewerProps): ReactNode {
	const view = props.view as ViewOf<"model">;
	const container = useRef<HTMLDivElement | null>(null);
	const scene = useRef<ModelScene | null>(null);
	const [status, setStatus] = useState<Status>({ phase: "loading" });
	const hasWebgl = useMemo(webglAvailable, []);
	const markers = useMemo(() => numberMarkers(props.markers), [props.markers]);
	const still = view.previewUrl;

	useEffect(() => {
		const host = container.current;
		if (!hasWebgl || !host) return;
		let cancelled = false;
		setStatus({ phase: "loading" });
		Promise.all([fetchBytes(view.glbUrl), import("../model/scene.js")])
			.then(([glb, module]) => (cancelled ? null : module.createModelScene(host, glb)))
			.then((created) => {
				if (!created) return;
				if (cancelled) {
					created.dispose();
					return;
				}
				scene.current = created;
				setStatus({ phase: "ready" });
			})
			.catch((error: unknown) => {
				if (!cancelled) setStatus({ phase: "error", error: error instanceof Error ? error : new Error(String(error)) });
			});
		return () => {
			cancelled = true;
			scene.current?.dispose();
			scene.current = null;
		};
	}, [view.glbUrl, hasWebgl]);

	const look = (direction: ModelView): void => scene.current?.lookFrom(direction);
	const ready = status.phase === "ready";

	const toolbar = (
		<>
			<ToolbarTitle title={props.entry.title} detail="3D model" />
			<Spacer />
			{hasWebgl ? (
				<div className="ev-segmented" role="group" aria-label="View direction">
					<Button disabled={!ready} onClick={() => look("top")}>
						Top
					</Button>
					<Button disabled={!ready} onClick={() => look("bottom")}>
						Bottom
					</Button>
					<Button disabled={!ready} onClick={() => look("iso")} title="Isometric view, fitted">
						Iso
					</Button>
				</div>
			) : null}
			{hasWebgl ? (
				<Button disabled={!ready} onClick={() => look("iso")} title="Reset and fit the model in view">
					Fit
				</Button>
			) : null}
			<DownloadLink url={view.downloadUrl ?? view.glbUrl} />
			<CommentOnArtifact onAnchor={props.onAnchor} />
		</>
	);

	const side = markers.length > 0 ? <MarkerList items={markers} title="Comments and findings" /> : undefined;

	if (!hasWebgl) {
		return (
			<Frame kind="model" label={props.entry.title} toolbar={toolbar} side={side}>
				<Notice tone="warning">
					This browser has no WebGL, so the interactive 3D view cannot be shown.
					{still ? " Showing the rendered image instead." : " No rendered image is available; download the model to open it elsewhere."}
				</Notice>
				{still ? (
					<div className="ev-scroll ev-scroll--centred">
						<img className="ev-still" src={still} alt={`${props.entry.title}, rendered image`} />
					</div>
				) : null}
			</Frame>
		);
	}

	return (
		<Frame kind="model" label={props.entry.title} toolbar={toolbar} side={side}>
			<div className="ev-model" ref={container}>
				{status.phase === "loading" ? <Loading what="3D model" /> : null}
				{status.phase === "error" ? <ErrorMessage title="The 3D model could not be shown" error={status.error} /> : null}
			</div>
		</Frame>
	);
}
