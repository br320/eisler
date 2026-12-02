import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { ApiError } from "./api.js";

export function cx(...names: (string | false | null | undefined)[]): string {
	return names.filter(Boolean).join(" ");
}

/* ---------- Icons: 16 px, stroke only, drawn in currentColor ---------- */

const ICON_PATHS = {
	check: "M3.5 8.5l3 3 6-7",
	cross: "M4 4l8 8M12 4l-8 8",
	dot: "M8 8h.01",
	circle: "M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z",
	progress: "M8 2.5a5.5 5.5 0 1 1-5.5 5.5",
	person: "M8 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 13.5c.6-2.3 2.5-3.5 5-3.5s4.4 1.2 5 3.5",
	alert: "M8 2.5l6 10.5H2L8 2.5zM8 6.5v3M8 11.2v.3",
	skip: "M3 8h10M9.5 4.5L13 8l-3.5 3.5",
	stop: "M4.5 4.5h7v7h-7z",
	play: "M5 3.5l7 4.5-7 4.5z",
	clock: "M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 5v3.2l2 1.3",
	wrench: "M10.5 2.5a3 3 0 0 0-2.8 4.1L2.5 11.8l1.7 1.7 5.2-5.2a3 3 0 0 0 4.1-2.8l-1.8 1.3-1.5-1.5 1.3-1.8a3 3 0 0 0-1-.2z",
	comment: "M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z",
	external: "M6.5 3.5h-3v9h9v-3M9 2.5h4.5V7M13.5 2.5L7.5 8.5",
	download: "M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10",
	chevron: "M6 3.5L10.5 8 6 12.5",
	sun: "M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1",
	moon: "M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z",
	auto: "M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 2.5v11",
	run: "M2.5 8h3l1.5-4 2 8 1.5-4h3",
	gate: "M3 13.5v-9l5-2 5 2v9M3 8h10",
	files: "M4 2.5h5l3 3v8H4zM9 2.5v3h3",
	review: "M2.5 3.5h11M2.5 8h7M2.5 12.5h5M11 10.5l1.5 1.5 2.5-3",
	log: "M3 3.5h10M3 6.5h10M3 9.5h10M3 12.5h6",
	chart: "M2.5 13.5h11M4.5 11V7.5M8 11V3.5M11.5 11V6",
	gauge: "M2.5 11.5a5.5 5.5 0 1 1 11 0M8 11.5l2.5-4",
	slides: "M2.5 3.5h11v7h-11zM6 13.5h4M8 10.5v3",
	library: "M3 2.5v11M6 2.5v11M9 3l3.5 10.2",
	projects: "M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z",
	menu: "M2.5 4h11M2.5 8h11M2.5 12h11",
	overview: "M2.5 2.5h4.5v4.5h-4.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5h-4.5zM9 9h4.5v4.5H9z",
	/* Progress of a stage: fewer items (down), more (up), unchanged (equal), fixed-and-broken (cycle). */
	down: "M8 3v9.5M4.5 9L8 12.5 11.5 9",
	up: "M8 13V3.5M4.5 7L8 3.5 11.5 7",
	equal: "M3.5 6.5h9M3.5 9.5h9",
	cycle: "M13 8a5 5 0 0 1-8.6 3.5M3 8a5 5 0 0 1 8.6-3.5M11.8 2v2.6H9.2M4.2 14v-2.6h2.6",
	back: "M13 8H3.5M7 4.5L3.5 8 7 11.5",
	scale: "M8 3v10.5M5.5 13.5h5M3 4.5h10M3 4.5L1.5 8.5h3zM13 4.5l-1.5 4h3z",
} as const;
export type IconName = keyof typeof ICON_PATHS;

export function Icon({ name, className }: { name: IconName; className?: string }): ReactNode {
	return (
		<svg className={cx("icon", className)} viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
			<path d={ICON_PATHS[name]} fill="none" stroke="currentColor" strokeWidth={name === "dot" ? 4 : 1.5} strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	);
}

/* ---------- Status: always an icon and a word, never colour alone ---------- */

export type Tone = "error" | "warning" | "ok" | "accent" | "neutral";

export interface StatusLook {
	readonly tone: Tone;
	readonly icon: IconName;
	readonly label: string;
}

const UNKNOWN_STATUS: StatusLook = { tone: "neutral", icon: "dot", label: "unknown" };

export const STAGE_STATUS: Readonly<Record<string, StatusLook>> = {
	pending: { tone: "neutral", icon: "circle", label: "Pending" },
	generating: { tone: "accent", icon: "progress", label: "Generating" },
	checking: { tone: "accent", icon: "progress", label: "Checking" },
	reviewing: { tone: "accent", icon: "progress", label: "Reviewing" },
	"awaiting-human": { tone: "warning", icon: "person", label: "Needs you" },
	passed: { tone: "ok", icon: "check", label: "Passed" },
	accepted: { tone: "neutral", icon: "person", label: "Accepted by owner" },
	escalated: { tone: "warning", icon: "alert", label: "Escalated" },
	failed: { tone: "error", icon: "cross", label: "Failed" },
	skipped: { tone: "neutral", icon: "skip", label: "Skipped" },
	stopped: { tone: "neutral", icon: "stop", label: "Stopped" },
};

export const RUN_STATUS: Readonly<Record<string, StatusLook>> = {
	idle: { tone: "neutral", icon: "circle", label: "Not started" },
	running: { tone: "accent", icon: "progress", label: "Running" },
	"awaiting-gate": { tone: "warning", icon: "person", label: "Waiting at the gate" },
	"awaiting-human": { tone: "warning", icon: "person", label: "Needs you" },
	completed: { tone: "ok", icon: "check", label: "Completed" },
	stopped: { tone: "neutral", icon: "stop", label: "Stopped" },
	failed: { tone: "error", icon: "cross", label: "Failed" },
};

export const CHECK_STATUS: Readonly<Record<string, StatusLook>> = {
	pass: { tone: "ok", icon: "check", label: "pass" },
	fail: { tone: "error", icon: "cross", label: "fail" },
	error: { tone: "error", icon: "alert", label: "could not run" },
	pending: { tone: "neutral", icon: "circle", label: "pending" },
};

export const VERDICT_STATUS: Readonly<Record<string, StatusLook>> = {
	accept: { tone: "ok", icon: "check", label: "accept" },
	revise: { tone: "warning", icon: "alert", label: "revise" },
	pending: { tone: "neutral", icon: "circle", label: "pending" },
};

export const RELEASE_STATUS: Readonly<Record<string, StatusLook>> = {
	draft: { tone: "warning", icon: "alert", label: "Draft" },
	"datasheet-verified": { tone: "neutral", icon: "check", label: "Datasheet-verified" },
	"prototype-proven": { tone: "ok", icon: "check", label: "Prototype-proven" },
	production: { tone: "ok", icon: "check", label: "Production" },
};

export const FEEDBACK_STATUS: Readonly<Record<string, StatusLook>> = {
	open: { tone: "accent", icon: "comment", label: "Open" },
	delivered: { tone: "accent", icon: "progress", label: "Delivered" },
	addressed: { tone: "ok", icon: "check", label: "Addressed" },
	declined: { tone: "neutral", icon: "cross", label: "Declined" },
};

export function look(table: Readonly<Record<string, StatusLook>>, status: string): StatusLook {
	return table[status] ?? { ...UNKNOWN_STATUS, label: status };
}

export function Badge({ tone = "neutral", icon, children, title }: { tone?: Tone; icon?: IconName; children: ReactNode; title?: string }): ReactNode {
	return (
		<span className={cx("ev-badge", tone !== "neutral" && `ev-badge--${tone}`, "badge")} title={title}>
			{icon ? <Icon name={icon} /> : null}
			{children}
		</span>
	);
}

export function StatusBadge({ table, status, prefix, title }: { table: Readonly<Record<string, StatusLook>>; status: string; prefix?: string; title?: string }): ReactNode {
	const { tone, icon, label } = look(table, status);
	return (
		<Badge tone={tone} icon={icon} title={title}>
			{prefix ? `${prefix} ${label.toLowerCase()}` : label}
		</Badge>
	);
}

/* ---------- Controls ---------- */

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: "default" | "primary" | "quiet";
	pressed?: boolean;
	busy?: boolean;
}

export function Button({ variant = "default", pressed, busy, className, type = "button", disabled, children, ...rest }: ButtonProps): ReactNode {
	return (
		<button type={type} aria-pressed={pressed} aria-busy={busy || undefined} disabled={disabled || busy} className={cx("ev-button", variant !== "default" && `ev-button--${variant}`, className)} {...rest}>
			{children}
		</button>
	);
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): ReactNode {
	return (
		<label className="field">
			<span className="field__label">{label}</span>
			{children}
			{hint ? <span className="ev-muted">{hint}</span> : null}
		</label>
	);
}

/* ---------- Messages ---------- */

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** An error the owner can act on: the server's own message and a way to try again. */
export function ErrorPanel({ title = "That did not work", error, onRetry, compact }: { title?: string; error: unknown; onRetry?: () => void; compact?: boolean }): ReactNode {
	return (
		<div className={cx("error-panel", compact && "error-panel--compact")} role="alert">
			<Icon name="alert" />
			<div className="error-panel__text">
				<strong>{title}</strong>
				<span>{errorMessage(error)}</span>
			</div>
			{onRetry ? <Button onClick={onRetry}>Retry</Button> : null}
		</div>
	);
}

/** Says what will appear here, and when. */
export function Empty({ title, children, icon = "circle" }: { title: string; children?: ReactNode; icon?: IconName }): ReactNode {
	return (
		<div className="empty">
			<span className="empty__icon" aria-hidden="true">
				<Icon name={icon} />
			</span>
			<strong className="empty__title">{title}</strong>
			{children ? <p className="empty__text">{children}</p> : null}
		</div>
	);
}

export function Loading({ what, detail }: { what: string; detail?: string }): ReactNode {
	return (
		<div className="ev-message loading" role="status">
			<span className="ev-spinner" aria-hidden="true" />
			<span>Loading {what}…</span>
			{detail ? <span className="ev-muted">{detail}</span> : null}
		</div>
	);
}

/**
 * The top of every page: breadcrumbs (hidden on phones, where the app bar's back arrow does their work), the
 * title, a one-line lead, facts about the thing (`meta`) and the page's actions, primary one last.
 */
export function PageHeader({ title, lead, actions, crumbs, meta }: { title: ReactNode; lead?: ReactNode; actions?: ReactNode; crumbs?: ReactNode; meta?: ReactNode }): ReactNode {
	return (
		<header className="page-header">
			<div className="page-header__text">
				{crumbs}
				<h1 className="page-header__title">{title}</h1>
				{lead ? <p className="page-header__lead">{lead}</p> : null}
				{meta ? <div className="page-header__meta">{meta}</div> : null}
			</div>
			{actions ? <div className="page-header__actions">{actions}</div> : null}
		</header>
	);
}

/* ---------- Modal ---------- */

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose?: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }): ReactNode {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
		const dialog = ref.current;
		(dialog?.querySelector<HTMLElement>("[data-autofocus]") ?? dialog)?.focus();
		return () => previous?.focus();
	}, []);
	return (
		<div className="modal" onMouseDown={(event) => event.target === event.currentTarget && onClose?.()}>
			<div
				ref={ref}
				className={cx("modal__dialog", wide && "modal__dialog--wide")}
				role="dialog"
				aria-modal="true"
				aria-label={title}
				tabIndex={-1}
				onKeyDown={(event) => {
					if (event.key === "Escape" && onClose) {
						event.stopPropagation();
						onClose();
					}
				}}
			>
				<header className="modal__header">
					<h2 className="modal__title">{title}</h2>
					{onClose ? (
						<Button variant="quiet" onClick={onClose} aria-label="Close">
							<Icon name="cross" />
						</Button>
					) : null}
				</header>
				<div className="modal__body">{children}</div>
				{footer ? <footer className="modal__footer">{footer}</footer> : null}
			</div>
		</div>
	);
}

/* ---------- Data loading ---------- */

export interface AsyncState<T> {
	readonly data: T | undefined;
	readonly error: unknown;
	readonly loading: boolean;
	readonly reload: () => void;
}

/**
 * Runs `load` when a dependency changes and on `reload()`. Data from the previous run stays visible while the
 * next one is in flight (live refetches must not blank the screen); an answer that arrives late is dropped.
 */
export function useAsync<T>(load: () => Promise<T>, deps: readonly unknown[]): AsyncState<T> {
	const [state, setState] = useState<{ data: T | undefined; error: unknown; loading: boolean }>({ data: undefined, error: undefined, loading: true });
	const [attempt, setAttempt] = useState(0);
	const loadRef = useRef(load);
	loadRef.current = load;
	useEffect(() => {
		let current = true;
		setState((previous) => ({ ...previous, loading: true }));
		loadRef.current().then(
			(data) => current && setState({ data, error: undefined, loading: false }),
			(error: unknown) => current && setState((previous) => ({ data: previous.data, error, loading: false })),
		);
		return () => {
			current = false;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [...deps, attempt]);
	const reload = useCallback(() => setAttempt((value) => value + 1), []);
	return { ...state, reload };
}

/** Renders the usual three states of a fetch around its content. */
export function Async<T>({ state, what, children }: { state: AsyncState<T>; what: string; children: (data: T) => ReactNode }): ReactNode {
	if (state.data !== undefined) {
		return (
			<>
				{state.error ? <ErrorPanel compact title={`Could not refresh ${what}`} error={state.error} onRetry={state.reload} /> : null}
				{children(state.data)}
			</>
		);
	}
	if (state.error) return <ErrorPanel title={`Could not load ${what}`} error={state.error} onRetry={state.reload} />;
	return <Loading what={what} />;
}

/** True when the failure is the server's 409: the screen's data is out of date and should be reloaded. */
export function isConflict(error: unknown): boolean {
	return error instanceof ApiError && error.code === "conflict";
}

/* ---------- Virtual list ---------- */

const FALLBACK_VIEWPORT = 480;

/**
 * A windowed list of fixed-height rows: only the rows in view (plus a margin) are in the DOM. With `stickToEnd`
 * the list follows new rows while the reader is at the bottom and stays put once they scroll up.
 */
export function VirtualList<T>(props: { items: readonly T[]; rowHeight: number; render: (item: T, index: number) => ReactNode; stickToEnd?: boolean; className?: string; label: string }): ReactNode {
	const { items, rowHeight, render, stickToEnd } = props;
	const ref = useRef<HTMLDivElement>(null);
	const atEnd = useRef(true);
	const [scrollTop, setScrollTop] = useState(0);
	const [height, setHeight] = useState(FALLBACK_VIEWPORT);

	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		const measure = (): void => setHeight(element.clientHeight || FALLBACK_VIEWPORT);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	useLayoutEffect(() => {
		const element = ref.current;
		if (element && stickToEnd && atEnd.current) element.scrollTop = element.scrollHeight;
	}, [items.length, stickToEnd, height]);

	const margin = 8;
	const visible = Math.ceil(height / rowHeight);
	// While following the end the window is the tail, whatever the last scroll event said.
	const following = Boolean(stickToEnd) && atEnd.current;
	const top = following ? Math.max(0, items.length - visible) : Math.floor(scrollTop / rowHeight);
	const from = Math.max(0, top - margin);
	const to = Math.min(items.length, top + visible + margin);

	return (
		<div
			ref={ref}
			className={cx("virtual", props.className)}
			role="log"
			aria-label={props.label}
			tabIndex={0}
			onScroll={(event) => {
				const element = event.currentTarget;
				atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < rowHeight;
				setScrollTop(element.scrollTop);
			}}
		>
			<div style={{ height: items.length * rowHeight, position: "relative" }}>
				<div style={{ position: "absolute", top: from * rowHeight, left: 0, right: 0 }}>
					{items.slice(from, to).map((item, offset) => render(item, from + offset))}
				</div>
			</div>
		</div>
	);
}

/* ---------- Formatting ---------- */

export function formatMoney(value: number | undefined, currency = "USD"): string {
	if (value === undefined || !Number.isFinite(value)) return "—";
	const digits = Math.abs(value) < 1 && value !== 0 ? 4 : 2;
	return `${currency === "USD" ? "$" : `${currency} `}${value.toFixed(digits)}`;
}

export function formatDuration(ms: number | undefined): string {
	if (ms === undefined || !Number.isFinite(ms)) return "—";
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) return `${seconds} s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes} min ${String(seconds % 60).padStart(2, "0")} s`;
	return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

export function formatTime(iso: string | undefined): string {
	if (!iso) return "—";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	return date.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function formatAge(iso: string | undefined, now = Date.now()): string {
	if (!iso) return "—";
	const then = new Date(iso).getTime();
	if (Number.isNaN(then)) return iso;
	const minutes = Math.max(0, Math.round((now - then) / 60_000));
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours} h ago`;
	return `${Math.round(hours / 24)} days ago`;
}

/* ---------- Owner's name (remembered for feedback, the gate and attestations) ---------- */

const OWNER_KEY = "eisler.owner";

export function readStored(key: string): string | undefined {
	try {
		return window.localStorage?.getItem(key) ?? undefined;
	} catch {
		return undefined;
	}
}

export function writeStored(key: string, value: string | undefined): void {
	try {
		if (value === undefined || value === "") window.localStorage?.removeItem(key);
		else window.localStorage?.setItem(key, value);
	} catch {
		// Storage can be unavailable (private mode); the value then lasts for this page only.
	}
}

export function useOwnerName(): [string, (name: string) => void] {
	const [name, setName] = useState(() => readStored(OWNER_KEY) ?? "");
	const update = useCallback((value: string) => {
		setName(value);
		writeStored(OWNER_KEY, value.trim());
	}, []);
	return [name, update];
}
