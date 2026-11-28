import type { Anchor } from "@eisler/contracts";
import type { Pick, PlacedMarker } from "../stage/Stage.js";
import { boxFromCorners, type Box, type Point } from "../stage/view.js";
import { fileToSvg, svgToFile, type DrawingScale } from "./frame.js";
import type { ListedMarker, NumberedMarker } from "./markers.js";

export type PositionedAnchor = Extract<Anchor, { kind: "point" | "region" }>;

export function isPositioned(anchor: Anchor | undefined): anchor is PositionedAnchor {
	return anchor?.kind === "point" || anchor?.kind === "region";
}

function oppositeCorner(box: Box): Point {
	return { x: box.x + box.width, y: box.y + box.height };
}

/** Anchor in file millimetres → drawing user units. */
export function anchorTarget(anchor: PositionedAnchor, scale: DrawingScale): Point | Box {
	const corner = fileToSvg(anchor, scale);
	return anchor.kind === "region" ? boxFromCorners(corner, fileToSvg(oppositeCorner(anchor), scale)) : corner;
}

/** Rounds to 1 µm; adding 0 turns the −0 a negated Y can produce into 0. */
function micrometres(value: number): number {
	return Math.round(value * 1000) / 1000 + 0;
}

/**
 * A pick in user units → an anchor in file millimetres (rounded to 1 µm), tagged with its sheet or layer.
 * A region's (x, y) is its corner with the smallest file coordinates, whichever way the file's Y runs.
 */
export function pickToAnchor(pick: Pick, scale: DrawingScale, where: { sheet?: string; layer?: string }): PositionedAnchor {
	const corner = svgToFile(pick, scale);
	if (pick.kind === "point") return { kind: "point", x: micrometres(corner.x), y: micrometres(corner.y), ...where };
	const box = boxFromCorners(corner, svgToFile(oppositeCorner(pick), scale));
	return { kind: "region", x: micrometres(box.x), y: micrometres(box.y), width: micrometres(box.width), height: micrometres(box.height), ...where };
}

export interface Placement {
	placed: PlacedMarker[];
	listed: ListedMarker[];
}

/**
 * Splits markers into those drawn on the current view and those listed beside it.
 * `elsewhere` reports a positioned marker that belongs to another sheet (with a way to go there).
 */
export function placeMarkers(
	markers: readonly NumberedMarker[],
	scale: DrawingScale | undefined,
	elsewhere?: (anchor: PositionedAnchor) => { note: string; onLocate?: () => void } | undefined,
): Placement {
	const placement: Placement = { placed: [], listed: [] };
	for (const item of markers) {
		const anchor = item.marker.anchor;
		if (!isPositioned(anchor) || scale === undefined) {
			placement.listed.push(item);
			continue;
		}
		const other = elsewhere?.(anchor);
		if (other) placement.listed.push({ ...item, ...other });
		else placement.placed.push({ ...item, at: anchorTarget(anchor, scale) });
	}
	return placement;
}
