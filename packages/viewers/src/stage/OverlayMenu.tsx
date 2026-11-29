import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { NumberedMarker } from "../shared/markers.js";
import { countOverlays, OVERLAY_CLASSES, overlayLabel, type OverlayClass, type OverlayScope, type OverlaySettings } from "../shared/overlays.js";
import { Button } from "../shared/ui.js";

interface OverlayMenuProps {
	scope: OverlayScope;
	/** The markers placed on this view (what the toggles act on). */
	markers: readonly NumberedMarker[];
	/** How many of them are drawn now; shown on the toggle. */
	drawn: number;
	settings: OverlaySettings;
	onChange: (next: (current: OverlaySettings) => OverlaySettings) => void;
	onToggleAll: () => void;
}

/**
 * One button hides or shows every marker on the drawing; the chevron beside it opens a menu with a switch per
 * class (comments, ERC/DRC, findings) and an errors-only filter. A menu, not a row of toggles, so it fits a phone.
 */
export function OverlayMenu({ scope, markers, drawn, settings, onChange, onToggleAll }: OverlayMenuProps): ReactNode {
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	const menuId = useId();
	const counts = countOverlays(markers);

	useEffect(() => {
		if (!open) return;
		const closeOutside = (event: Event): void => {
			if (!(event.target instanceof Node) || !root.current?.contains(event.target)) setOpen(false);
		};
		const closeOnEscape = (event: KeyboardEvent): void => {
			if (event.key === "Escape") setOpen(false);
		};
		document.addEventListener("pointerdown", closeOutside);
		document.addEventListener("keydown", closeOnEscape);
		return () => {
			document.removeEventListener("pointerdown", closeOutside);
			document.removeEventListener("keydown", closeOnEscape);
		};
	}, [open]);

	// Asking for one class means wanting to see markers, so it also lifts "hide all".
	const setClass = (kind: OverlayClass, on: boolean): void => onChange((current) => ({ ...current, shown: current.shown || on, classes: { ...current.classes, [kind]: on } }));
	const present = OVERLAY_CLASSES.filter((kind) => counts.byClass[kind] > 0);
	const canFilterChecks = counts.byClass.check > 0 && counts.checkErrors < counts.byClass.check;

	return (
		<div className="ev-overlays" ref={root}>
			<Button pressed={settings.shown} onClick={onToggleAll} title={settings.shown ? "Hide all markers (H)" : "Show the markers (H)"} data-testid="overlays-toggle">
				Overlays <span className="ev-count">{drawn}</span>
			</Button>
			<Button
				aria-label="Choose which markers to show"
				title="Choose which markers to show"
				aria-expanded={open}
				aria-controls={menuId}
				onClick={() => setOpen((value) => !value)}
				data-testid="overlays-menu"
			>
				▾
			</Button>
			{open ? (
				<div className="ev-overlays__menu" id={menuId} role="group" aria-label="Markers on the drawing">
					<OverlayRow label="All markers" count={markers.length} checked={settings.shown} onChange={(on) => onChange((current) => ({ ...current, shown: on }))} strong />
					{present.map((kind) => (
						<OverlayRow
							key={kind}
							label={overlayLabel(kind, scope)}
							count={counts.byClass[kind]}
							checked={settings.classes[kind]}
							dimmed={!settings.shown}
							onChange={(on) => setClass(kind, on)}
						/>
					))}
					{canFilterChecks ? (
						<OverlayRow
							label={`${overlayLabel("check", scope)} errors only`}
							count={counts.checkErrors}
							checked={settings.errorsOnly}
							dimmed={!settings.shown || !settings.classes.check}
							onChange={(on) => onChange((current) => ({ ...current, errorsOnly: on }))}
						/>
					) : null}
				</div>
			) : null}
		</div>
	);
}

interface OverlayRowProps {
	label: string;
	count: number;
	checked: boolean;
	onChange: (on: boolean) => void;
	dimmed?: boolean;
	strong?: boolean;
}

function OverlayRow({ label, count, checked, onChange, dimmed, strong }: OverlayRowProps): ReactNode {
	return (
		<label className={`ev-overlays__row${dimmed ? " ev-overlays__row--dimmed" : ""}${strong ? " ev-overlays__row--strong" : ""}`}>
			<span className="ev-hit">
				<input type="checkbox" className="ev-checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
			</span>
			<span className="ev-overlays__label">{label}</span>
			<span className="ev-count">{count}</span>
		</label>
	);
}
