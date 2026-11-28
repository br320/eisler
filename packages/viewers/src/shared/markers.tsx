import type { ReactNode } from "react";
import { anchorLabel } from "../anchor.js";
import type { Marker } from "../types.js";
import { cx, type Tone } from "./ui.js";

/** A marker with the number shown on its pin and in lists (its position in `ViewerProps.markers`). */
export interface NumberedMarker {
	marker: Marker;
	number: number;
}

export function numberMarkers(markers: readonly Marker[] | undefined): NumberedMarker[] {
	return (markers ?? []).map((marker, index) => ({ marker, number: index + 1 }));
}

const SEVERITY_TONES: Readonly<Record<string, Tone>> = {
	error: "error",
	blocker: "error",
	major: "error",
	warning: "warning",
	minor: "warning",
	info: "info",
	note: "info",
};

export function markerTone(marker: Marker): Tone {
	if (marker.kind === "feedback") return "accent";
	return SEVERITY_TONES[marker.severity ?? ""] ?? "neutral";
}

const KIND_NAMES: Readonly<Record<Marker["kind"], string>> = { feedback: "Feedback", finding: "Finding", check: "Check issue" };

export function markerTitle(marker: Marker): string {
	const severity = marker.severity ? ` (${marker.severity})` : "";
	const item = marker.anchor.kind === "point" && marker.anchor.uuid ? ` · item ${marker.anchor.uuid}` : "";
	return `${KIND_NAMES[marker.kind]}${severity}: ${marker.label} — ${anchorLabel(marker.anchor)}${item}`;
}

export function Pin({ item, className }: { item: NumberedMarker; className?: string }): ReactNode {
	return <span className={cx("ev-pin", `ev-pin--${markerTone(item.marker)}`, className)}>{item.number}</span>;
}

export interface ListedMarker extends NumberedMarker {
	/** Why it is in the list rather than on the drawing, e.g. "on sheet power". */
	note?: string;
	/** Brings the marker into view (another sheet). Without it the row opens the marker. */
	onLocate?: () => void;
}

/**
 * Markers the viewer cannot draw at a position (references, nets, items on another sheet, text anchors in a
 * graphical viewer). Listing them guarantees nothing a reviewer raised is silently dropped.
 */
export function MarkerList({ items, title = "Not placed on this view" }: { items: readonly ListedMarker[]; title?: string }): ReactNode {
	if (items.length === 0) return null;
	return (
		<div className="ev-panel" data-testid="marker-list">
			<h3 className="ev-panel__title">
				{title} <span className="ev-count">{items.length}</span>
			</h3>
			<ul className="ev-marker-list">
				{items.map((item) => {
					const act = item.onLocate ?? item.marker.onOpen;
					const body = (
						<>
							<Pin item={item} />
							<span className="ev-marker-list__text">
								<span className="ev-marker-list__label">{item.marker.label}</span>
								<span className="ev-marker-list__where">{item.note ?? anchorLabel(item.marker.anchor)}</span>
							</span>
						</>
					);
					return (
						<li key={item.marker.id}>
							{act ? (
								<button type="button" className="ev-marker-list__row" onClick={act} title={markerTitle(item.marker)}>
									{body}
								</button>
							) : (
								<div className="ev-marker-list__row" title={markerTitle(item.marker)}>
									{body}
								</div>
							)}
						</li>
					);
				})}
			</ul>
		</div>
	);
}
