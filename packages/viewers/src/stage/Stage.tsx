import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import type { SvgFrame } from "@eisler/contracts";
import { svgToFile } from "../shared/frame.js";
import { markerTitle, markerTone, type NumberedMarker } from "../shared/markers.js";
import { overlayShows, useOverlaySettings, type OverlayScope, type OverlaySettings } from "../shared/overlays.js";
import { Button, cx } from "../shared/ui.js";
import { OverlayMenu } from "./OverlayMenu.js";
import {
	boxFromCorners,
	boxToScreen,
	expand,
	fitView,
	isDoubleTap,
	panBy,
	pinchStep,
	toScreen,
	toUser,
	zoomAt,
	type Box,
	type Pair,
	type Point,
	type Size,
	type Tap,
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
	/** Markers this focus is about: drawn even when their overlay class is hidden, until the next focus or toggle. */
	reveal?: readonly string[];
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
	/** Enables the overlay toggles; settings are remembered per scope. Absent → every marker is drawn. */
	overlays?: OverlayScope;
	/** Enables comment mode. */
	onPick?: (pick: Pick) => void;
	children: ReactNode;
}

const CSS_PX_PER_MM = 96 / 25.4;
const DRAG_THRESHOLD_PX = 4;
/** A finger wobbles more than a mouse: below this a touch is still a tap or a press. */
const TOUCH_SLOP_PX = 10;
const TAP_MAX_MS = 300;
const LONG_PRESS_MS = 550;
const DOUBLE_TAP_ZOOM = 2;
const KEY_PAN_PX = 64;
const KEY_ZOOM = 1.25;
const WHEEL_ZOOM_RATE = 0.0015;
const PINCH_WHEEL_ZOOM_RATE = 0.01;

type Gesture =
	| { mode: "pan"; last: Point; start: Point; startedAt: number; moved: boolean; touch: boolean }
	| { mode: "pick"; start: Point; moved: boolean }
	| { mode: "pinch"; pair: Pair };

function isBox(target: Point | Box): target is Box {
	return "width" in target;
}

function distance(a: Point, b: Point): number {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

const NOTHING_REVEALED: ReadonlySet<string> = new Set();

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
	const [overlays, updateOverlays] = useOverlaySettings(props.overlays ?? "schematic");
	const [revealed, setRevealed] = useState<ReadonlySet<string>>(NOTHING_REVEALED);
	/** Marker ids present when the user picked a spot to comment on; the first new comment after it is revealed. */
	const awaitingPin = useRef<ReadonlySet<string> | null>(null);

	const touched = useRef(false);
	const appliedFit = useRef("");
	const appliedFocus = useRef("");
	const pointers = useRef(new Map<number, Point>());
	const gesture = useRef<Gesture | null>(null);
	const lastTap = useRef<Tap | null>(null);
	const pressTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const lastPointerType = useRef("mouse");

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
		if (!props.focus) {
			appliedFocus.current = "";
			setRevealed(NOTHING_REVEALED);
		}
		if (!viewport || !props.focus || appliedFocus.current === focusKey) return;
		appliedFocus.current = focusKey;
		const target = props.focus.target;
		const around = Math.max(fitBox.width, fitBox.height) * 0.12;
		const box = isBox(target) ? expand(target, Math.max(target.width, target.height) * 0.75) : expand({ ...target, width: 0, height: 0 }, around);
		touched.current = true;
		setView(fitView(box, viewport, mirrorAxis));
		setHighlight(target);
		setRevealed(new Set(props.focus.reveal ?? []));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [viewport, focusKey]);

	const markers = props.markers ?? [];
	const markerCount = markers.length;
	useEffect(() => setDraft(null), [markerCount]);
	useEffect(() => {
		const before = awaitingPin.current;
		if (!before) return;
		const added = markers.filter((placed) => placed.marker.kind === "feedback" && !before.has(placed.marker.id)).map((placed) => placed.marker.id);
		if (added.length === 0) return;
		awaitingPin.current = null;
		setRevealed((current) => new Set([...current, ...added]));
		// Only a change in the set of markers can bring the new comment.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [props.markers]);

	const changeOverlays = (next: (current: OverlaySettings) => OverlaySettings): void => {
		// A deliberate toggle ends every temporary reveal: the user now sees exactly what they chose.
		awaitingPin.current = null;
		setRevealed(NOTHING_REVEALED);
		updateOverlays(next);
	};
	const toggleAllOverlays = (): void => changeOverlays((current) => ({ ...current, shown: !current.shown }));
	const drawn = props.overlays ? markers.filter((placed) => overlayShows(overlays, placed.marker, revealed)) : markers;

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

	const cancelPress = (): void => {
		clearTimeout(pressTimer.current);
		pressTimer.current = undefined;
	};
	useEffect(() => cancelPress, []);

	const pick = (chosen: Pick): void => {
		setDraft(chosen);
		setCommenting(false);
		awaitingPin.current = new Set(markers.map((placed) => placed.marker.id));
		onPick?.(chosen);
	};

	/** Press and hold with one finger: a comment on that point, without entering comment mode first. */
	const startPress = (at: Point): void => {
		cancelPress();
		if (!onPick) return;
		pressTimer.current = setTimeout(() => {
			pressTimer.current = undefined;
			const active = gesture.current;
			if (!view || active?.mode !== "pan" || active.moved || pointers.current.size !== 1) return;
			gesture.current = null;
			lastTap.current = null;
			pick({ kind: "point", ...toUser(view, at, mirrorAxis) });
		}, LONG_PRESS_MS);
	};

	const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
		if (!view || (event.button !== 0 && event.button !== 1)) return;
		const at = local(event);
		const touch = event.pointerType === "touch";
		// A finger on a pin still counts for a pinch; a tap on it stays the pin's (no capture, no comment). Chromium's
		// touch adjustment also hands the pin a press just beside its finger-sized target; that press is the drawing's,
		// so a hold next to a pin comments there instead of opening the pin.
		const pin = event.target instanceof Element ? event.target.closest(".ev-stage__pin") : null;
		const onPin = pin !== null && (!touch || withinPinTarget(pin, event.clientX, event.clientY));
		lastPointerType.current = event.pointerType;
		pointers.current.set(event.pointerId, at);
		if (!onPin) {
			event.currentTarget.setPointerCapture?.(event.pointerId);
			event.currentTarget.focus({ preventScroll: true });
		}
		const all = [...pointers.current.values()];
		cancelPress();
		if (all.length === 2 && all[0] && all[1]) {
			gesture.current = { mode: "pinch", pair: { a: all[0], b: all[1] } };
		} else if (commenting && onPick && event.button === 0 && !onPin) {
			gesture.current = { mode: "pick", start: at, moved: false };
			setDraft(null);
		} else {
			gesture.current = { mode: "pan", last: at, start: at, startedAt: event.timeStamp, moved: all.length > 1, touch };
			if (touch && all.length === 1 && !onPin) startPress(at);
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
			// A finger is still a tap until it leaves the slop circle; the view does not jitter under it.
			if (!active.moved && distance(at, active.start) < (active.touch ? TOUCH_SLOP_PX : 0)) return;
			if (!active.moved) cancelPress();
			active.moved = true;
			const dx = at.x - active.last.x;
			const dy = at.y - active.last.y;
			active.last = at;
			change((current) => panBy(current, dx, dy));
		} else if (active.mode === "pinch") {
			const all = [...pointers.current.values()];
			if (!all[0] || !all[1]) return;
			const previous = active.pair;
			const next = { a: all[0], b: all[1] };
			active.pair = next;
			change((current) => pinchStep(current, previous, next, limits));
		} else {
			const slop = event.pointerType === "touch" ? TOUCH_SLOP_PX : DRAG_THRESHOLD_PX;
			if (!active.moved && distance(at, active.start) < slop) return;
			active.moved = true;
			setDraft({ kind: "region", ...boxFromCorners(toUser(view, active.start, mirrorAxis), toUser(view, at, mirrorAxis)) });
		}
	};

	const onPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
		const active = gesture.current;
		const at = pointers.current.get(event.pointerId) ?? local(event);
		pointers.current.delete(event.pointerId);
		event.currentTarget.releasePointerCapture?.(event.pointerId);
		cancelPress();
		const remaining = [...pointers.current.values()];
		// The finger left after a pinch pans, but never counts as a tap or a press.
		gesture.current = remaining[0] ? { mode: "pan", last: remaining[0], start: remaining[0], startedAt: event.timeStamp, moved: true, touch: true } : null;
		if (!view || !active || event.type === "pointercancel") return;
		if (active.mode === "pan" && active.touch && !active.moved && event.timeStamp - active.startedAt <= TAP_MAX_MS) {
			const tap: Tap = { ...at, at: event.timeStamp };
			if (isDoubleTap(lastTap.current, tap)) {
				lastTap.current = null;
				change((current) => zoomAt(current, at, DOUBLE_TAP_ZOOM, limits));
			} else {
				lastTap.current = tap;
			}
			return;
		}
		if (!onPick || active.mode !== "pick") return;
		pick(
			active.moved
				? { kind: "region", ...boxFromCorners(toUser(view, active.start, mirrorAxis), toUser(view, at, mirrorAxis)) }
				: { kind: "point", ...toUser(view, active.start, mirrorAxis) },
		);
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
			h: () => props.overlays && markerCount > 0 && toggleAllOverlays(),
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
			aria-label={`${props.label}. Drag to pan, scroll or pinch to zoom, double-tap to zoom in; plus and minus zoom, arrow keys pan, 0 fits${onPick ? ", C toggles comment mode; press and hold to comment on a point" : ""}${props.overlays ? ", H hides or shows the markers" : ""}.`}
			tabIndex={0}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={onPointerUp}
			onPointerCancel={onPointerUp}
			onPointerLeave={() => setCursor(null)}
			onContextMenu={(event) => {
				// A long press is a comment here, not the browser's menu.
				if (lastPointerType.current === "touch") event.preventDefault();
			}}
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
					{drawn.map((placed) => (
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
					{commenting ? <span className="ev-stage__hint">Tap or click a point, or drag a region</span> : null}
				</div>
			) : null}

			<div className="ev-stage__controls" onPointerDown={(event) => event.stopPropagation()}>
				{props.overlays && markerCount > 0 ? (
					<OverlayMenu scope={props.overlays} markers={markers} drawn={drawn.length} settings={overlays} onChange={changeOverlays} onToggleAll={toggleAllOverlays} />
				) : null}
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

/** Half the side of a pin's finger-sized target (`.ev-stage__pin::after` in `viewers.css`: the 22-px pin plus 11 px around). */
const PIN_TARGET_RADIUS_PX = 22;

function withinPinTarget(pin: Element, x: number, y: number): boolean {
	const box = pin.getBoundingClientRect();
	return Math.hypot(x - (box.left + box.width / 2), y - (box.top + box.height / 2)) <= PIN_TARGET_RADIUS_PX;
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
				onPointerDown={(event) => {
					// Touch reaches the stage so that a pinch may start on a pin; a mouse press on a pin never pans.
					if (event.pointerType !== "touch") event.stopPropagation();
				}}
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
