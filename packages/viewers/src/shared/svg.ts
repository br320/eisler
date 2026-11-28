import { fetchHead, LoadError } from "./load.js";
import type { Box } from "../stage/view.js";

const ROOT_TAG = /<svg\b[^>]*>/i;

function attribute(tag: string, name: string): string | undefined {
	return new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
}

/** Lengths in CSS pixels per SVG unit identifier. */
const PX_PER_UNIT: Readonly<Record<string, number>> = { "": 1, px: 1, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72, pc: 16 };

function lengthInPx(value: string | undefined): number | undefined {
	const match = /^\s*([-+]?[0-9]*\.?[0-9]+(?:e[-+]?[0-9]+)?)\s*([a-z]*)\s*$/i.exec(value ?? "");
	const factor = match ? PX_PER_UNIT[(match[2] ?? "").toLowerCase()] : undefined;
	if (!match || factor === undefined) return undefined;
	const number = Number.parseFloat(match[1] ?? "");
	return Number.isFinite(number) ? number * factor : undefined;
}

/** The user-space frame of an SVG: its `viewBox`, or failing that its width and height in pixels. */
export function parseSvgFrame(svgText: string): Box | undefined {
	const tag = ROOT_TAG.exec(svgText)?.[0];
	if (!tag) return undefined;
	const numbers = (attribute(tag, "viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
	const [x, y, width, height] = numbers;
	if (numbers.length === 4 && numbers.every(Number.isFinite) && width !== undefined && height !== undefined && width > 0 && height > 0) {
		return { x: x ?? 0, y: y ?? 0, width, height };
	}
	const pxWidth = lengthInPx(attribute(tag, "width"));
	const pxHeight = lengthInPx(attribute(tag, "height"));
	return pxWidth && pxHeight ? { x: 0, y: 0, width: pxWidth, height: pxHeight } : undefined;
}

export async function fetchSvgFrame(url: string, signal?: AbortSignal): Promise<Box> {
	const frame = parseSvgFrame(await fetchHead(url, ROOT_TAG, signal));
	if (!frame) throw new LoadError(url, "the file has no <svg> root element with a viewBox or a size");
	return frame;
}

/**
 * The bounding box of an SVG's drawn content in its own user units, measured by the browser on a hidden inline
 * copy. Returns undefined where the DOM cannot measure (no `getBBox`, or nothing drawn).
 */
export function measureSvgContent(svgText: string): Box | undefined {
	const host = document.createElement("div");
	host.style.cssText = "position:absolute;left:-10000px;top:0;width:0;height:0;overflow:hidden;visibility:hidden";
	try {
		const parsed = new DOMParser().parseFromString(svgText, "image/svg+xml");
		const root = parsed.documentElement;
		if (!root || root.nodeName.toLowerCase() !== "svg") return undefined;
		const svg = document.importNode(root, true) as unknown as SVGSVGElement;
		host.appendChild(svg);
		document.body.appendChild(host);
		if (typeof svg.getBBox !== "function") return undefined;
		const box = svg.getBBox();
		return box.width > 0 && box.height > 0 ? { x: box.x, y: box.y, width: box.width, height: box.height } : undefined;
	} catch {
		return undefined;
	} finally {
		host.remove();
	}
}
