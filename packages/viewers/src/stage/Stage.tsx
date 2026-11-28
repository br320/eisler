import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import type { SvgFrame } from "@eisler/contracts";
import { svgToFile } from "../shared/frame.js";
import { markerTitle, markerTone, type NumberedMarker } from "../shared/markers.js";
import { Button, cx } from "../shared/ui.js";
import {
	boxFromCorners,
	boxToScreen,
	expand,
	fitView,
	panBy,
	toScreen,
	toUser,
	zoomAt,
	type Box,
	type Point,
	type Size,
	type View,
} from "./view.js";

/** A location the user picked in comment mode, in the drawing's user units. */
export type Pick = ({ kind: "point" } & Point) | ({ kind: "region" } & Box);

export interface PlacedMarker extends NumberedMarker {
	/** Where to draw it, in user units: a point, or a box for a region. */
	at: Point | Box;
}

export interface StageFocus {
	/** Changes whenever the host asks for a focus, including a repeat of the previous one. */
	key: string;
	target: Point | Box;
}

export interface StageProps {
	label: string;
	/** Full extent of the drawing in user units. */
	content: Box;
	/** What "fit" shows; defaults to `content`. */
	fit?: Box;
	/** User units per millimetre. Enables the mm read-out and the 1:1 zoom. */
	unitsPerMm?: number | undefined;
	/** Where the file's origin sits in the drawing; the mm read-out then shows file coordinates. */
	frame?: SvgFrame | undefined;
	/** Flip left-to-right about this user-space x (bottom-side view). */
	mirrorAxis?: number | null;
	surface?: "paper" | "board" | "plain";
	markers?: readonly PlacedMarker[];
	focus?: StageFocus;
	/** Enables comment mode. */
	onPick?: (pick: Pick) => void;
	children: ReactNode;
}

const CSS_PX_PER_MM = 96 / 25.4;
const DRAG_THRESHOLD_PX = 4;
const KEY_PAN_PX = 64;
const KEY_ZOOM = 1.25;
const WHEEL_ZOOM_RATE = 0.0015;
const PINCH_WHEEL_ZOOM_RATE = 0.01;

type Gesture =
	| { mode: "pan"; last: Point }
	| { mode: "pick"; start: Point; moved: boolean }
	| { mode: "pinch"; distance: number; centre: Point };

function isBox(target: Point | Box): target is Box {
	return "width" in target;
}

function distance(a: Point, b: Point): number {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

function midpoint(a: Point, b: Point): Point {
	return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function boxKey(box: Box): string {
	return `${box.x},${box.y},${box.width},${box.height}`;
}

function useViewportSize(): [(element: HTMLDivElement | null) => void, RefObject<HTMLDivElement | null>, Size | null] {
	const ref = useRef<HTMLDivElement | null>(null);
	const [element, setElement] = useState<HTMLDivElement | null>(null);
	const [size, setSize] = useState<Size | null>(null);
	const attach = useCallback((node: HTMLDivElement | null) => {
		ref.current = node;
		setElement(node);
	}, []);

	useEffect(() => {
		if (!element) return;
		const measure = (): void => {
			const rect = element.getBoundingClientRect();
			setSize((previous) => (previous && previous.width === rect.width && previous.height === rect.height ? previous : { width: rect.width, height: rect.height }));
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [element]);

	return [attach, ref, size && size.width > 0 && size.height > 0 ? size : null];
}

function Readout({ at }: { at: Point }): ReactNode {
	return (
		<div className="ev-stage__readout" aria-hidden="true">
			{at.x.toFixed(2)}, {at.y.toFixed(2)} mm
		</div>
	);
}

/**
 * A pan/zoom surface. Children are laid out in the drawing's user units inside one CSS transform, so zooming
 * never re-parses or re-lays-out the drawing; pins, the draft selection and the controls sit in screen space above it.
 */
export function Stage(props: StageProps): ReactNode {
	const { content, unitsPerMm, onPick } = props;
	const mirrorAxis = props.mirrorAxis ?? null;
	const fitBox = props.fit ?? content;
	const [attach, stageRef, viewport] = useViewportSize();
	const [view, setView] = useState<View | null>(null);
	const [commenting, setCommenting] = useState(false);
	const [draft, setDraft] = useState<Pick | null>(null);
	const [cursor, setCursor] = useState<Point | null>(null);
	const [highlight, setHighlight] = useState<Point | Box | null>(null);

	const touched = useRef(false);
	const appliedFit = useRef("");
	const appliedFocus = useRef("");
	const pointers = useRef(new Map<number, Point>());
	const gesture = useRef<Gesture | null>(null);

	const fitKey = `${boxKey(fitBox)}|${mirrorAxis}`;
	const limits = useMemo(() => {
		const base = viewport ? fitView(content, viewport).scale : 1;
		return { min: base * 0.1, max: base * 400 };
	}, [content, viewport]);

	useEffect(() => {
		if (!viewport) return;
		if (appliedFit.current === fitKey && touched.current) return;
		appliedFit.current = fitKey;
		touched.current = false;
		setView(fitView(fitBox, viewport, mirrorAxis));
		// fitBox is represented by fitKey.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [viewport, fitKey]);

	const focusKey = props.focus?.key ?? "";
	useEffect(() => {
		// Forgetting a withdrawn focus lets the same key be applied again later.
		if (!props.focus) appliedFocus.current = "";
		if (!viewport || !props.focus || appliedFocus.current === focusKey) return;
		appliedFocus.current = focusKey;
		const target = props.focus.target;
		const around = Math.max(fitBox.width, fitBox.height) * 0.12;
		const box = isBox(target) ? expand(target, Math.max(target.width, target.height) * 0.75) : expand({ ...target, width: 0, height: 0 }, around);
		touched.current = true;
		setView(fitView(box, viewport, mirrorAxis));
		setHighlight(target);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [viewport, focusKey]);

	const markerCount = props.markers?.length ?? 0;
	useEffect(() => setDraft(null), [markerCount]);

	const change = useCallback((next: (current: View) => View) => {
		touched.current = true;
		setView((current) => (current ? next(current) : current));
	}, []);

	const local = useCallback(
		(event: { clientX: number; clientY: number }): Point => {
			const rect = stageRef.current?.getBoundingClientRect();
			return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
		},
		[stageRef],
	);

	// React attaches wheel listeners as passive; zooming must prevent the page from scrolling.
	useEffect(() => {
		const element = stageRef.current;
		if (!element) return;
		const onWheel = (event: WheelEvent): void => {
			event.preventDefault();
			const pixels = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
			const factor = Math.exp(-pixels * (event.ctrlKey ? PINCH_WHEEL_ZOOM_RATE : WHEEL_ZOOM_RATE));
			const at = local(event);
			change((current) => zoomAt(current, at, factor, limits));
		};
		element.addEventListener("wheel", onWheel, { passive: false });
		return () => element.removeEventListener("wheel", onWheel);
	}, [stageRef, local, change, limits, viewport]);

	const centre = (): Point => ({ x: (viewport?.width ?? 0) / 2, y: (viewport?.height ?? 0) / 2 });
	const zoomBy = (factor: number): void => change((current) => zoomAt(current, centre(), factor, limits));
	const fit = (): void => {
		if (!viewport) return;
		touched.current = false;
		setView(fitView(fitBox, viewport, mirrorAxis));
	};
	const actualSizeScale = unitsPerMm ? CSS_PX_PER_MM / unitsPerMm : undefined;
	const actualSize = (): void => {
		if (actualSizeScale) change((current) => zoomAt(current, centre(), actualSizeScale / current.scale, { min: 0, max: Infinity }));
	};
	const toggleCommenting = (): void => {
		setDraft(null);
		setCommenting((on) => !on);
	};

	const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
		if (!view || (event.button !== 0 && event.button !== 1)) return;
		const at = local(event);
		pointers.current.set(event.pointerId, at);
		event.currentTarget.setPointerCapture?.(event.pointerId);
		event.currentTarget.focus({ preventScroll: true });
		const all = [...pointers.current.values()];
		if (all.length === 2 && all[0] && all[1]) {
			gesture.current = { mode: "pinch", distance: distance(all[0], all[1]), centre: midpoint(all[0], all[1]) };
		} else if (commenting && onPick && event.button === 0) {
			gesture.current = { mode: "pick", start: at, moved: false };
			setDraft(null);
		} else {
			gesture.current = { mode: "pan", last: at };
		}
	};

	const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
		if (!view) return;
		const at = local(event);
		if (event.pointerType !== "touch") setCursor(toUser(view, at, mirrorAxis));
		const active = gesture.current;
		if (!active || !pointers.current.has(event.pointerId)) return;
		pointers.current.set(event.pointerId, at);
		if (active.mode === "pan") {
			const dx = at.x - active.last.x;
			const dy = at.y - active.last.y;
			active.last = at;
			change((current) => panBy(current, dx, dy));
		} else if (active.mode === "pinch") {
			const all = [...pointers.current.values()];
			if (!all[0] || !all[1]) return;
			const nextDistance = distance(all[0], all[1]);
			const nextCentre = midpoint(all[0], all[1]);
			const factor = active.distance > 0 ? nextDistance / active.distance : 1;
			const previousCentre = active.centre;
			active.distance = nextDistance;
			active.centre = nextCentre;
			change((current) => panBy(zoomAt(current, previousCentre, factor, limits), nextCentre.x - previousCentre.x, nextCentre.y - previousCentre.y));
		} else {
			if (!active.moved && distance(at, active.start) < DRAG_THRESHOLD_PX) return;
			active.moved = true;
			setDraft({ kind: "region", ...boxFromCorners(toUser(view, active.start, mirrorAxis), toUser(view, at, mirrorAxis)) });
		}
	};

	const onPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
		const active = gesture.current;
		const at = pointers.current.get(event.pointerId) ?? local(event);
		pointers.current.delete(event.pointerId);
		event.currentTarget.releasePointerCapture?.(event.pointerId);
		const remaining = [...pointers.current.values()];
		gesture.current = remaining[0] ? { mode: "pan", last: remaining[0] } : null;
		if (!view || !onPick || active?.mode !== "pick" || event.type === "pointercancel") return;
		const pick: Pick = active.moved
			? { kind: "region", ...boxFromCorners(toUser(view, active.start, mirrorAxis), toUser(view, at, mirrorAxis)) }
			: { kind: "point", ...toUser(view, active.start, mirrorAxis) };
		setDraft(pick);
		setCommenting(false);
		onPick(pick);
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
		if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
		const actions: Record<string, () => void> = {
			"+": () => zoomBy(KEY_ZOOM),
			"=": () => zoomBy(KEY_ZOOM),
			"-": () => zoomBy(1 / KEY_ZOOM),
			"0": fit,
			"1": actualSize,
			ArrowLeft: () => change((current) => panBy(current, KEY_PAN_PX, 0)),
			ArrowRight: () => change((current) => panBy(current, -KEY_PAN_PX, 0)),
			ArrowUp: () => change((current) => panBy(current, 0, KEY_PAN_PX)),
			ArrowDown: () => change((current) => panBy(current, 0, -KEY_PAN_PX)),
			c: () => onPick && toggleCommenting(),
			Escape: () => setCommenting(false),
		};
		// Letters are matched in either case: Shift or Caps Lock must not disable a shortcut.
		const action = actions[event.key.length === 1 ? event.key.toLowerCase() : event.key];
		if (!action) return;
		event.preventDefault();
		action();
	};

	const zoomPercent = view ? Math.round((view.scale / (actualSizeScale ?? (viewport ? fitView(fitBox, viewport).scale : 1))) * 100) : 100;

	return (
		<div
			ref={attach}
			className={cx("ev-stage", `ev-stage--${props.surface ?? "paper"}`, commenting && "ev-stage--commenting")}
			data-testid="stage"
			role="group"
			aria-label={`${props.label}. Drag to pan, scroll to zoom; plus and minus zoom, arrow keys pan, 0 fits${onPick ? ", C toggles comment mode" : ""}.`}
			tabIndex={0}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={onPointerUp}
			onPointerCancel={onPointerUp}
			onPointerLeave={() => setCursor(null)}
			onKeyDown={onKeyDown}
		>
			{view ? (
				<div className="ev-stage__content" style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})` }}>
					<div className="ev-stage__mirror" style={mirrorAxis === null ? undefined : { transform: `matrix(-1, 0, 0, 1, ${2 * mirrorAxis}, 0)` }}>
						<div className="ev-stage__sheet" style={{ left: content.x, top: content.y, width: content.width, height: content.height }} />
						{props.children}
					</div>
				</div>
			) : null}

			{view ? (
				<div className="ev-stage__overlay">
					{highlight ? <Highlight view={view} target={highlight} mirrorAxis={mirrorAxis} focusKey={focusKey} /> : null}
					{(props.markers ?? []).map((placed) => (
						<PlacedPin key={placed.marker.id} placed={placed} view={view} mirrorAxis={mirrorAxis} />
					))}
					{draft ? <Draft view={view} pick={draft} mirrorAxis={mirrorAxis} /> : null}
				</div>
			) : null}

			{onPick ? (
				<div className="ev-stage__mode" onPointerDown={(event) => event.stopPropagation()}>
					<Button variant="primary" pressed={commenting} onClick={toggleCommenting} title="Pick a point or a region to comment on (C)">
						{commenting ? "Cancel" : "Comment"}
					</Button>
					{commenting ? <span className="ev-stage__hint">Click a point or drag a region</span> : null}
				</div>
			) : null}

			<div className="ev-stage__controls" onPointerDown={(event) => event.stopPropagation()}>
				<Button onClick={() => zoomBy(1 / KEY_ZOOM)} aria-label="Zoom out" title="Zoom out (−)">
					−
				</Button>
				<span className="ev-stage__zoom" aria-live="off">
					{zoomPercent}%
				</span>
				<Button onClick={() => zoomBy(KEY_ZOOM)} aria-label="Zoom in" title="Zoom in (+)">
					+
				</Button>
				<Button onClick={fit} title="Fit to view (0)">
					Fit
				</Button>
				{actualSizeScale ? (
					<Button onClick={actualSize} title="Actual size (1)">
						1:1
					</Button>
				) : null}
			</div>

			{cursor && unitsPerMm ? <Readout at={svgToFile(cursor, { unitsPerMm, frame: props.frame })} /> : null}
		</div>
	);
}

interface OverlayProps {
	view: View;
	mirrorAxis: number | null;
}

function PlacedPin({ placed, view, mirrorAxis }: OverlayProps & { placed: PlacedMarker }): ReactNode {
	const tone = markerTone(placed.marker);
	const region = isBox(placed.at) ? boxToScreen(view, placed.at, mirrorAxis) : null;
	const point = region ?? toScreen(view, placed.at, mirrorAxis);
	return (
		<>
			{region ? (
				<div className={`ev-stage__region ev-stage__region--${tone}`} style={{ left: region.x, top: region.y, width: region.width, height: region.height }} />
			) : null}
			<button
				type="button"
				className={`ev-pin ev-pin--${tone} ev-stage__pin`}
				style={{ left: point.x, top: point.y }}
				title={markerTitle(placed.marker)}
				aria-label={markerTitle(placed.marker)}
				data-marker={placed.marker.id}
				onPointerDown={(event) => event.stopPropagation()}
				onClick={() => placed.marker.onOpen?.()}
			>
				{placed.number}
			</button>
		</>
	);
}

function Draft({ view, pick, mirrorAxis }: OverlayProps & { pick: Pick }): ReactNode {
	if (pick.kind === "region") {
		const box = boxToScreen(view, pick, mirrorAxis);
		return <div className="ev-stage__region ev-stage__region--draft" style={{ left: box.x, top: box.y, width: box.width, height: box.height }} />;
	}
	const point = toScreen(view, pick, mirrorAxis);
	return <div className="ev-stage__draft-point" style={{ left: point.x, top: point.y }} />;
}

function Highlight({ view, target, mirrorAxis, focusKey }: OverlayProps & { target: Point | Box; focusKey: string }): ReactNode {
	if (isBox(target)) {
		const box = boxToScreen(view, target, mirrorAxis);
		return <div key={focusKey} className="ev-stage__focus ev-stage__focus--box" style={{ left: box.x, top: box.y, width: box.width, height: box.height }} />;
	}
	const point = toScreen(view, target, mirrorAxis);
	return <div key={focusKey} className="ev-stage__focus" style={{ left: point.x, top: point.y }} />;
}
