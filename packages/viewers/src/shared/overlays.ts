import { useCallback, useState } from "react";
import type { Anchor } from "@eisler/contracts";
import type { Marker } from "../types.js";
import type { NumberedMarker } from "./markers.js";

/** Which drawing the overlay settings belong to; each keeps its own choice across artifacts and page loads. */
export type OverlayScope = "schematic" | "board";

export type OverlayClass = Marker["kind"];

export const OVERLAY_CLASSES: readonly OverlayClass[] = ["feedback", "check", "finding"];

export interface OverlaySettings {
	/** The one switch: false hides every marker drawn on the stage, whatever `classes` says. */
	shown: boolean;
	classes: Record<OverlayClass, boolean>;
	/** Check issues: draw only those with an error-level severity. */
	errorsOnly: boolean;
}

export const DEFAULT_OVERLAYS: OverlaySettings = { shown: true, classes: { feedback: true, finding: true, check: true }, errorsOnly: false };

const STORAGE_PREFIX = "eisler.viewers.overlays:";
const ERROR_SEVERITIES = new Set(["error", "blocker", "major", "critical"]);

export function isErrorSeverity(severity: string | undefined): boolean {
	return severity !== undefined && ERROR_SEVERITIES.has(severity);
}

export function overlayLabel(kind: OverlayClass, scope: OverlayScope): string {
	if (kind === "feedback") return "Comments";
	if (kind === "finding") return "Findings";
	return scope === "board" ? "DRC" : "ERC";
}

function isSettings(value: unknown): value is OverlaySettings {
	const candidate = value as Partial<OverlaySettings> | null;
	return (
		typeof candidate === "object" &&
		candidate !== null &&
		typeof candidate.shown === "boolean" &&
		typeof candidate.errorsOnly === "boolean" &&
		typeof candidate.classes === "object" &&
		candidate.classes !== null &&
		OVERLAY_CLASSES.every((kind) => typeof candidate.classes?.[kind] === "boolean")
	);
}

export function loadOverlays(scope: OverlayScope): OverlaySettings {
	try {
		const saved: unknown = JSON.parse(window.localStorage.getItem(STORAGE_PREFIX + scope) ?? "null");
		return isSettings(saved) ? saved : DEFAULT_OVERLAYS;
	} catch {
		// Storage blocked or a corrupt entry: the defaults are a correct view, just not the remembered one.
		return DEFAULT_OVERLAYS;
	}
}

export function saveOverlays(scope: OverlayScope, settings: OverlaySettings): void {
	try {
		window.localStorage.setItem(STORAGE_PREFIX + scope, JSON.stringify(settings));
	} catch {
		// Not remembering the choice is acceptable; the stage still honours it for this visit.
	}
}

export function useOverlaySettings(scope: OverlayScope): [OverlaySettings, (next: (current: OverlaySettings) => OverlaySettings) => void] {
	const [settings, setSettings] = useState(() => loadOverlays(scope));
	const update = useCallback(
		(next: (current: OverlaySettings) => OverlaySettings) =>
			setSettings((current) => {
				const updated = next(current);
				saveOverlays(scope, updated);
				return updated;
			}),
		[scope],
	);
	return [settings, update];
}

/** Whether a marker is drawn. `revealed` markers (just opened from a list, or just placed) show whatever the settings. */
export function overlayShows(settings: OverlaySettings, marker: Marker, revealed: ReadonlySet<string>): boolean {
	if (revealed.has(marker.id)) return true;
	if (!settings.shown || !settings.classes[marker.kind]) return false;
	return marker.kind !== "check" || !settings.errorsOnly || isErrorSeverity(marker.severity);
}

export interface OverlayCounts {
	byClass: Record<OverlayClass, number>;
	checkErrors: number;
}

export function countOverlays(markers: readonly NumberedMarker[]): OverlayCounts {
	const counts: OverlayCounts = { byClass: { feedback: 0, finding: 0, check: 0 }, checkErrors: 0 };
	for (const { marker } of markers) {
		counts.byClass[marker.kind] += 1;
		if (marker.kind === "check" && isErrorSeverity(marker.severity)) counts.checkErrors += 1;
	}
	return counts;
}

/** An anchor's identity regardless of key order: the host may rebuild it (from a URL) in another order. */
function canonicalKey(anchor: Anchor): string {
	return JSON.stringify(Object.fromEntries(Object.entries(anchor).sort(([a], [b]) => a.localeCompare(b))));
}

/** The markers a focus request is about: those anchored exactly where the host asked to look. */
export function markersAt(markers: readonly NumberedMarker[], focus: Anchor | undefined): string[] {
	if (focus === undefined) return [];
	const key = canonicalKey(focus);
	return markers.filter((item) => canonicalKey(item.marker.anchor) === key).map((item) => item.marker.id);
}
