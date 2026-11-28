import { useMemo } from "react";
import type { SvgFrame } from "@eisler/contracts";
import type { Point } from "../stage/view.js";

/** How a drawing's SVG user units relate to the file's millimetres. */
export interface DrawingScale {
	readonly unitsPerMm: number;
	/** Absent when the SVG is already in file coordinates (schematics, boards). */
	readonly frame?: SvgFrame | undefined;
}

/** File millimetres → SVG user units: svg = origin + file × unitsPerMm, with Y negated when the file's Y points up. */
export function fileToSvg(point: Point, scale: DrawingScale): Point {
	const y = scale.frame?.yUp ? -point.y : point.y;
	return { x: (scale.frame?.originX ?? 0) + point.x * scale.unitsPerMm, y: (scale.frame?.originY ?? 0) + y * scale.unitsPerMm };
}

/** SVG user units → file millimetres: file = (svg − origin) / unitsPerMm, with Y negated when the file's Y points up. */
export function svgToFile(point: Point, scale: DrawingScale): Point {
	const y = (point.y - (scale.frame?.originY ?? 0)) / scale.unitsPerMm;
	return { x: (point.x - (scale.frame?.originX ?? 0)) / scale.unitsPerMm, y: scale.frame?.yUp ? -y : y };
}

/** The scale of an SVG descriptor, or undefined when it has none (then only whole-artifact anchors are possible). */
export function useDrawingScale(view: { readonly unitsPerMm?: number; readonly frame?: SvgFrame }): DrawingScale | undefined {
	const { unitsPerMm, frame } = view;
	const originX = frame?.originX;
	const originY = frame?.originY;
	const yUp = frame?.yUp === true;
	return useMemo(() => {
		if (unitsPerMm === undefined) return undefined;
		if (originX === undefined || originY === undefined) return { unitsPerMm };
		return { unitsPerMm, frame: { originX, originY, yUp } };
	}, [unitsPerMm, originX, originY, yUp]);
}
