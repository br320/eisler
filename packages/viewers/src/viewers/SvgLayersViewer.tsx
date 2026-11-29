import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useFocusRequest } from "../shared/focus.js";
import { useDrawingScale } from "../shared/frame.js";
import { fetchText, useLoaded } from "../shared/load.js";
import { MarkerList, numberMarkers } from "../shared/markers.js";
import { markersAt } from "../shared/overlays.js";
import { anchorTarget, isPositioned, pickToAnchor, placeMarkers } from "../shared/placement.js";
import { fetchSvgFrame, measureSvgContent } from "../shared/svg.js";
import { Button, CommentOnArtifact, cx, ErrorMessage, Frame, Loading, Notice, Spacer, ToolbarTitle } from "../shared/ui.js";
import { Stage, type StageFocus } from "../stage/Stage.js";
import { expand, type Box } from "../stage/view.js";
import type { ViewerProps, ViewOf } from "../types.js";

type Layer = ViewOf<"svg-layers">["layers"][number];

interface LayerState {
	visible: boolean;
	opacity: number;
	color: string;
}

interface LayersState {
	layers: Record<string, LayerState>;
	flipped: boolean;
	active: string | null;
}

const OUTLINE_LAYER = "Edge.Cuts";
const STORAGE_PREFIX = "eisler.viewers.layers.v1:";
const FIT_MARGIN = 0.04;

/** Tints for KiCad's layer names; anything else takes the next colour in `FALLBACK_COLORS`. */
const LAYER_COLORS: Readonly<Record<string, string>> = {
	"F.Cu": "#e2574c",
	"B.Cu": "#4c8fe2",
	"F.SilkS": "#ece6cf",
	"B.SilkS": "#b9a3e3",
	"F.Mask": "#c0569b",
	"B.Mask": "#35a79c",
	"F.Paste": "#c9c9c9",
	"B.Paste": "#8bb7c9",
	"F.Fab": "#c9c36a",
	"B.Fab": "#7d95bd",
	"F.CrtYd": "#e879c9",
	"B.CrtYd": "#58c4d6",
	"Edge.Cuts": "#f1d33c",
	"Dwgs.User": "#b5b5b5",
	"Cmts.User": "#6f9be0",
};
const FALLBACK_COLORS = ["#d9a441", "#7fc97f", "#c58af9", "#f08a5d", "#5cc8c0", "#d6d36a"];

function defaultColor(layer: Layer, index: number): string {
	return LAYER_COLORS[layer.id] ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length] ?? "#cccccc";
}

function defaults(layers: readonly Layer[]): LayersState {
	const state: Record<string, LayerState> = {};
	layers.forEach((layer, index) => {
		state[layer.id] = { visible: layer.defaultVisible, opacity: 1, color: defaultColor(layer, index) };
	});
	return { layers: state, flipped: false, active: layers.find((layer) => layer.defaultVisible)?.id ?? layers[0]?.id ?? null };
}

function isLayerState(value: unknown): value is LayerState {
	const candidate = value as Partial<LayerState> | null;
	return typeof candidate?.visible === "boolean" && typeof candidate.opacity === "number" && typeof candidate.color === "string";
}

/** Saved state merged over the defaults; layers the descriptor no longer lists are dropped. */
function restore(storageKey: string, layers: readonly Layer[]): LayersState {
	const state = defaults(layers);
	try {
		const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? "null") as Partial<LayersState> | null;
		if (!saved || typeof saved !== "object") return state;
		for (const layer of layers) {
			const candidate = saved.layers?.[layer.id];
			if (isLayerState(candidate)) state.layers[layer.id] = candidate;
		}
		state.flipped = saved.flipped === true;
		if (typeof saved.active === "string" && state.layers[saved.active]) state.active = saved.active;
	} catch {
		// Storage unavailable or corrupt: the defaults are a complete state.
	}
	return state;
}

function persist(storageKey: string, state: LayersState): void {
	try {
		window.localStorage.setItem(storageKey, JSON.stringify(state));
	} catch {
		// Private browsing or a full quota only costs the convenience of remembered layers.
	}
}

type Side = "front" | "back" | "none";

function sideOf(layerId: string): Side {
	if (layerId.startsWith("F.")) return "front";
	if (layerId.startsWith("B.")) return "back";
	return "none";
}

function maskStyle(url: string): CSSProperties {
	const image = `url(${JSON.stringify(url)})`;
	return { maskImage: image, WebkitMaskImage: image };
}

/** Reports which of the given URLs fail to load as images (a CSS mask gives no error event of its own). */
function useFailedImages(urls: readonly string[]): ReadonlySet<string> {
	const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
	const key = urls.join("\n");
	useEffect(() => {
		if (typeof Image === "undefined") return;
		const probes = urls.map((url) => {
			const probe = new Image();
			probe.onerror = () => setFailed((current) => new Set(current).add(url));
			probe.src = url;
			return probe;
		});
		return () => {
			for (const probe of probes) probe.onerror = null;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [key]);
	return failed;
}

/**
 * Boards and footprints: one SVG per KiCad layer, stacked, each tinted with its own colour.
 * The first layer in the descriptor is drawn on top, as in KiCad's layer list.
 */
export function SvgLayersViewer(props: ViewerProps): ReactNode {
	const view = props.view as ViewOf<"svg-layers">;
	const { layers } = view;
	const scale = useDrawingScale(view);
	const storageKey = STORAGE_PREFIX + props.entry.path;
	const layerIds = layers.map((layer) => layer.id).join("|");
	const [state, setState] = useState<LayersState>(() => restore(storageKey, layers));

	useEffect(() => {
		setState(restore(storageKey, layers));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [storageKey, layerIds]);

	const update = (next: (current: LayersState) => LayersState): void => {
		setState((current) => {
			const updated = next(current);
			persist(storageKey, updated);
			return updated;
		});
	};
	const patchLayer = (id: string, patch: Partial<LayerState>): void =>
		update((current) => {
			const existing = current.layers[id];
			return existing ? { ...current, layers: { ...current.layers, [id]: { ...existing, ...patch } } } : current;
		});
	const applyPreset = (preset: "front" | "back" | "all"): void =>
		update((current) => {
			const next: Record<string, LayerState> = {};
			for (const [id, layer] of Object.entries(current.layers)) {
				next[id] = { ...layer, visible: preset === "all" || id === OUTLINE_LAYER || sideOf(id) === preset };
			}
			const active = layers.find((layer) => next[layer.id]?.visible && layer.id !== OUTLINE_LAYER)?.id ?? current.active;
			return { layers: next, flipped: preset === "back", active };
		});

	// A focused anchor names its layer: show that layer, or the view would point at something invisible.
	const focusKey = useFocusRequest(props.focus, props.focusToken);
	const focusLayer = isPositioned(props.focus) ? props.focus.layer : undefined;
	useEffect(() => {
		if (focusLayer === undefined) return;
		update((current) => {
			const layer = current.layers[focusLayer];
			if (!layer || (layer.visible && current.active === focusLayer)) return current;
			return { ...current, active: focusLayer, layers: { ...current.layers, [focusLayer]: { ...layer, visible: true } } };
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [focusKey]);

	const first = layers[0];
	const outline = layers.find((layer) => layer.id === OUTLINE_LAYER);
	const frame = useLoaded(first?.url ?? "", async (signal) => {
		if (!first) throw new Error(`${props.entry.path} has no rendered layers.`);
		return fetchSvgFrame(first.url, signal);
	});
	// Only the board outline is small enough to inline; its drawn extent is what "fit" should show, not the A4 page.
	const outlineBox = useLoaded(outline?.url ?? "", async (signal) => (outline ? measureSvgContent(await fetchText(outline.url, signal)) : undefined));

	const visible = layers.filter((layer) => state.layers[layer.id]?.visible);
	const failed = useFailedImages(visible.map((layer) => layer.url));

	const numbered = useMemo(() => numberMarkers(props.markers), [props.markers]);
	const placement = useMemo(() => placeMarkers(numbered, scale), [numbered, scale]);

	if (frame.status === "error") {
		return (
			<Frame kind="svg-layers" label={props.entry.title} toolbar={<ToolbarTitle title={props.entry.title} />}>
				<ErrorMessage title="The layers could not be loaded" error={frame.error} />
			</Frame>
		);
	}
	if (frame.status === "loading" || outlineBox.status === "loading") {
		return (
			<Frame kind="svg-layers" label={props.entry.title} toolbar={<ToolbarTitle title={props.entry.title} />}>
				<Loading what="layers" />
			</Frame>
		);
	}

	const page = frame.value;
	const measured = outlineBox.status === "ready" ? outlineBox.value : undefined;
	const fit: Box = measured ? expand(measured, Math.max(measured.width, measured.height) * FIT_MARGIN) : page;
	const mirrorAxis = state.flipped ? fit.x + fit.width / 2 : null;
	const activeLayer = state.active && state.layers[state.active]?.visible ? state.active : visible[0]?.id;

	const focus: StageFocus | undefined =
		isPositioned(props.focus) && scale !== undefined ? { key: focusKey, target: anchorTarget(props.focus, scale), reveal: markersAt(numbered, props.focus) } : undefined;
	const onPick =
		props.onAnchor && scale !== undefined
			? (pick: Parameters<typeof pickToAnchor>[0]) => props.onAnchor?.(pickToAnchor(pick, scale, activeLayer ? { layer: activeLayer } : {}))
			: undefined;

	const toolbar = (
		<>
			<ToolbarTitle title={props.entry.title} detail={`${visible.length} of ${layers.length} layers`} />
			<Spacer />
			<div className="ev-segmented" role="group" aria-label="Layer presets">
				<Button onClick={() => applyPreset("front")}>Front</Button>
				<Button onClick={() => applyPreset("back")}>Back</Button>
				<Button onClick={() => applyPreset("all")}>All</Button>
			</div>
			<Button pressed={state.flipped} onClick={() => update((current) => ({ ...current, flipped: !current.flipped }))} title="Mirror the view, as seen from the bottom side">
				Flip
			</Button>
			{scale === undefined ? <CommentOnArtifact onAnchor={props.onAnchor} /> : null}
		</>
	);

	const side = (
		<>
			<div className="ev-panel">
				<h3 className="ev-panel__title">Layers</h3>
				<ul className="ev-layer-list">
					{layers.map((layer) => {
						const layerState = state.layers[layer.id];
						if (!layerState) return null;
						return (
							<LayerRow
								key={layer.id}
								layer={layer}
								state={layerState}
								active={layer.id === activeLayer}
								failed={failed.has(layer.url)}
								onChange={(patch) => patchLayer(layer.id, patch)}
								onActivate={() => update((current) => ({ ...current, active: layer.id }))}
							/>
						);
					})}
				</ul>
			</div>
			<MarkerList items={placement.listed} />
		</>
	);

	return (
		<Frame kind="svg-layers" label={props.entry.title} toolbar={toolbar} side={side}>
			<Stage
				label={props.entry.title}
				content={page}
				fit={fit}
				unitsPerMm={scale?.unitsPerMm}
				frame={scale?.frame}
				mirrorAxis={mirrorAxis}
				surface="board"
				markers={placement.placed}
				focus={focus}
				overlays="board"
				onPick={onPick}
			>
				{[...layers].reverse().map((layer) => {
					const layerState = state.layers[layer.id];
					if (!layerState) return null;
					return (
						<div
							key={layer.id}
							className="ev-layer"
							data-layer={layer.id}
							hidden={!layerState.visible}
							style={{
								left: page.x,
								top: page.y,
								width: page.width,
								height: page.height,
								backgroundColor: layerState.color,
								opacity: layerState.opacity,
								// A hidden layer keeps no mask so its SVG is not fetched until it is first shown.
								...(layerState.visible ? maskStyle(layer.url) : {}),
							}}
						/>
					);
				})}
			</Stage>
			{failed.size > 0 ? (
				<Notice tone="warning">
					Could not load {failed.size === 1 ? "a layer" : `${failed.size} layers`}: {[...failed].join(", ")}
				</Notice>
			) : null}
			{scale === undefined && props.onAnchor ? (
				<Notice>The scale of this drawing is not known, so comments attach to the whole artifact rather than a point.</Notice>
			) : null}
		</Frame>
	);
}

interface LayerRowProps {
	layer: Layer;
	state: LayerState;
	active: boolean;
	failed: boolean;
	onChange: (patch: Partial<LayerState>) => void;
	onActivate: () => void;
}

function LayerRow({ layer, state, active, failed, onChange, onActivate }: LayerRowProps): ReactNode {
	return (
		<li className={cx("ev-layer-row", active && "ev-layer-row--active", failed && "ev-layer-row--failed")}>
			{/* The label is the finger-sized target on touch screens; elsewhere it has no box of its own. */}
			<label className="ev-layer-row__toggle">
				<input
					type="checkbox"
					className="ev-checkbox"
					checked={state.visible}
					aria-label={`Show ${layer.title}`}
					onChange={(event) => onChange({ visible: event.currentTarget.checked })}
				/>
			</label>
			<input
				type="color"
				className="ev-swatch"
				value={state.color}
				aria-label={`Colour of ${layer.title}`}
				onChange={(event) => onChange({ color: event.currentTarget.value })}
			/>
			<button
				type="button"
				className="ev-layer-row__name"
				aria-pressed={active}
				title={failed ? `Could not load ${layer.url}` : "Make this the layer comments refer to"}
				onClick={onActivate}
			>
				{layer.title}
			</button>
			<input
				type="range"
				className="ev-range"
				min={0.1}
				max={1}
				step={0.05}
				value={state.opacity}
				aria-label={`Opacity of ${layer.title}`}
				onChange={(event) => onChange({ opacity: Number(event.currentTarget.value) })}
			/>
		</li>
	);
}
