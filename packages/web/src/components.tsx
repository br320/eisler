import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Anchor, ArtifactEntry, ArtifactRef, Feedback, ModelLimitWait, SourceRef, ViewResponse } from "@eisler/contracts";
import { ArtifactViewer, anchorLabel, type Marker, type ViewerLoaders } from "@eisler/viewers";
import { api, ApiError } from "./api.js";
import { artifactLink, routes } from "./links.js";
import { Link, navigate } from "./router.js";
import { Button, ErrorPanel, Field, Icon, Modal, cx, formatTime, useAsync, useOwnerName } from "./ui.js";

/* ---------- Feedback ---------- */

/** The small form every comment goes through: where it points, the text, who says it. */
export function FeedbackDialog(props: { slug: string; target: ArtifactRef; onClose: () => void; onPosted: (item: Feedback) => void }): ReactNode {
	const { slug, target } = props;
	const [text, setText] = useState("");
	const [author, setAuthor] = useOwnerName();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();

	async function submit(): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			const name = author.trim();
			const item = await api.createFeedback(slug, { target, text: text.trim(), ...(name ? { author: name } : {}) });
			props.onPosted(item);
			props.onClose();
		} catch (failure) {
			setError(failure);
			setBusy(false);
		}
	}

	return (
		<Modal
			title="Leave feedback"
			onClose={props.onClose}
			footer={
				<>
					<Button onClick={props.onClose}>Cancel</Button>
					<Button variant="primary" busy={busy} disabled={text.trim() === ""} onClick={() => void submit()}>
						Send feedback
					</Button>
				</>
			}
		>
			<form
				className="stack"
				onSubmit={(event) => {
					event.preventDefault();
					if (text.trim() !== "") void submit();
				}}
			>
				<p className="ev-muted">
					On <span className="ev-ref">{target.path}</span> · {anchorLabel(target.anchor ?? { kind: "artifact" })}
				</p>
				<Field label="Your comment" hint="It goes to the agent working on the stage that owns this artifact. Nothing else needs clicking.">
					<textarea
						className="ev-input textarea"
						rows={5}
						value={text}
						data-autofocus
						onChange={(event) => setText(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && text.trim() !== "") void submit();
						}}
					/>
				</Field>
				<Field label="Your name (optional)">
					<input className="ev-input" value={author} onChange={(event) => setAuthor(event.target.value)} />
				</Field>
				{error ? <ErrorPanel compact title="The feedback was not saved" error={error} /> : null}
			</form>
		</Modal>
	);
}

/** A link to an artifact, optionally at a place inside it. */
export function RefLink({ slug, at, children }: { slug: string; at: ArtifactRef | string; children?: ReactNode }): ReactNode {
	// Agents sometimes cite with a plain sentence instead of a reference object: a bare project path still links,
	// anything else is shown as written.
	if (typeof at === "string") {
		if (/^[\w.@:-]+(\/[\w.@-]+)+$/.test(at)) at = { path: at };
		else return <span className="ev-ref">{children ?? at}</span>;
	}
	if (typeof at !== "object" || at === null || typeof at.path !== "string") return <span className="ev-ref">{children ?? String(at)}</span>;
	return (
		<Link className="ev-link ev-ref" to={artifactLink(slug, at)}>
			{children ?? (at.anchor && at.anchor.kind !== "artifact" ? `${at.path} · ${anchorLabel(at.anchor)}` : at.path)}
		</Link>
	);
}

/* ---------- Viewer with its descriptor ---------- */

const LIBRARY_DIRECTORIES = ["datasheets/", "evidence/", "symbols/", "footprints/", "models/", "parts/", "verification/"];
const KICAD_RENDERED = /\.(kicad_pcb|kicad_sch|kicad_sym|kicad_mod|step|stp)$/i;

/** Where a cited source lives in this app; undefined for something that is not a stored file. */
export function sourceLink(slug: string, source: SourceRef): string | undefined {
	if (/^https?:/i.test(source.document)) return undefined;
	const inLibrary = LIBRARY_DIRECTORIES.some((directory) => source.document.startsWith(directory));
	const path = inLibrary ? `library:${source.document}` : source.document;
	return artifactLink(slug, { path, anchor: source.page === undefined ? undefined : { kind: "page", page: source.page } });
}

function useElapsedSeconds(active: boolean): number {
	const [seconds, setSeconds] = useState(0);
	useEffect(() => {
		setSeconds(0);
		if (!active) return;
		const started = Date.now();
		const timer = setInterval(() => setSeconds(Math.round((Date.now() - started) / 1000)), 1000);
		return () => clearInterval(timer);
	}, [active]);
	return seconds;
}

function ViewProgress({ title, rendered }: { title: string; rendered: boolean }): ReactNode {
	const seconds = useElapsedSeconds(true);
	return (
		<div className="ev-message" role="status">
			<span className="ev-spinner" aria-hidden="true" />
			<strong>
				{rendered ? "KiCad is drawing" : "Opening"} {title}
				{seconds >= 2 ? ` — ${seconds} s` : "…"}
			</strong>
			{rendered ? (
				<span className="ev-muted">
					The first view of a design file is drawn by KiCad on the server, every sheet or layer once. A board takes about ten seconds on a desktop and longer on a
					Raspberry Pi; after that it opens at once.
				</span>
			) : null}
		</div>
	);
}

/** KiCad missing on the server (503): say so, and try again after the delay the server gave. */
function Unavailable({ error, onRetry }: { error: ApiError; onRetry: () => void }): ReactNode {
	const [left, setLeft] = useState(error.retryAfterSeconds ?? 30);
	useEffect(() => {
		if (left <= 0) {
			onRetry();
			return;
		}
		const timer = setTimeout(() => setLeft((value) => value - 1), 1000);
		return () => clearTimeout(timer);
	}, [left, onRetry]);
	return (
		<div className="ev-message ev-message--error" role="alert">
			<strong className="ev-message__title">KiCad is not available on the server</strong>
			<span className="ev-message__detail">{error.message}</span>
			<span className="ev-muted">Design files cannot be drawn until it is. Trying again in {Math.max(left, 0)} s.</span>
			<Button onClick={onRetry}>Retry now</Button>
		</div>
	);
}

export interface ArtifactPaneProps {
	/** The project the artifact belongs to; absent on library screens. */
	slug?: string;
	entry: ArtifactEntry;
	/** Changes when the artifact's content changed: the descriptor is fetched again and the viewer remounts. */
	version?: string | number;
	variant?: "3d";
	/** A descriptor the screen already has (analyses); skips the request. */
	view?: ViewResponse["view"];
	markers?: Marker[];
	focus?: Anchor;
	focusToken?: string | number;
	onAnchor?: (anchor: Anchor) => void;
	/**
	 * A document (an analysis): the viewer takes the height of its content and the page scrolls, instead of a
	 * box of fixed height with its own scroll bar inside the page's.
	 */
	flow?: boolean;
}

/** Fetches an artifact's `ViewDescriptor` and renders the matching viewer in a sized box. */
export function ArtifactPane(props: ArtifactPaneProps): ReactNode {
	const { slug, entry, variant, version } = props;
	const path = entry.path;
	const wanted = `${slug ?? ""}|${path}|${variant ?? ""}`;
	const state = useAsync(async () => {
		if (props.view) return { wanted, view: props.view };
		if (slug !== undefined) return { wanted, view: (await api.view(slug, path, variant)).view };
		return { wanted, view: (await api.libraryView(path.replace(/^library:/, ""))).view };
	}, [wanted, version, props.view]);
	// A descriptor that belongs to the artifact shown before this one must never be rendered with this entry.
	const view = state.data?.wanted === wanted ? state.data.view : undefined;

	const loaders = useMemo<ViewerLoaders | undefined>(() => {
		if (slug === undefined) return undefined;
		return {
			analysis: async (id) => {
				const [list, runs] = await Promise.all([api.analyses(slug), api.analysisRuns(slug, id)]);
				const summary = list.analyses.find((candidate) => candidate.definition.id === id);
				if (!summary) throw new Error(`The project has no analysis "${id}"`);
				return { summary, runs: [...runs.runs] };
			},
		};
	}, [slug]);

	let body: ReactNode;
	if (state.loading && (view === undefined || state.error)) body = <ViewProgress title={entry.title} rendered={KICAD_RENDERED.test(path)} />;
	else if (state.error instanceof ApiError && state.error.code === "unavailable") body = <Unavailable error={state.error} onRetry={state.reload} />;
	else if (state.error) body = <ErrorPanel title={`Could not open ${entry.title}`} error={state.error} onRetry={state.reload} />;
	else if (view) {
		body = (
			<ArtifactViewer
				key={`${path}|${variant ?? ""}|${entry.updatedAt}|${version ?? ""}`}
				entry={entry}
				view={view}
				markers={props.markers}
				focus={props.focus}
				focusToken={props.focusToken}
				onAnchor={props.onAnchor}
				loaders={loaders}
				onOpenSource={
					slug === undefined
						? undefined
						: (source) => {
								const to = sourceLink(slug, source);
								if (to) navigate(to);
								else window.open(source.document, "_blank", "noopener");
							}
				}
			/>
		);
	}
	return <div className={cx("artifact-pane", props.flow && "artifact-pane--flow")}>{body}</div>;
}

/** An entry for a path the manifest does not list (library files, a link into a directory). */
export function entryForPath(path: string): ArtifactEntry {
	return { path, kind: "other", title: path.split("/").pop() || path, updatedAt: "" };
}

/* ---------- Provider limits ---------- */

/** What a request held back by a provider limit is waiting for, in one sentence. */
export function limitWaitText(wait: ModelLimitWait): string {
	const until = wait.resetAt !== undefined ? `The provider says the limit resets at ${formatTime(wait.resetAt)}` : `The provider gave no reset time; the next try is at ${formatTime(wait.nextAttemptAt)}`;
	return `${until}. The run continues by itself when the request is accepted.`;
}

/**
 * A request held back by a provider limit: which model is limited, when it is tried again, and (outside the
 * Models page) a link to switch models, which moves held and future requests to the new model at once.
 */
export function LimitWaitBanner({ waits, offerSwitch = true }: { waits: readonly ModelLimitWait[]; offerSwitch?: boolean }): ReactNode {
	const first = waits[0];
	if (first === undefined) return null;
	const limited = [...new Set(waits.map((wait) => `${wait.provider}/${wait.modelId}`))].join(", ");
	return (
		<div className="banner banner--warning" role="status">
			<Icon name="clock" />
			<span>
				<strong>Waiting for the subscription limit of {limited} to reset.</strong> {limitWaitText(first)}
				{waits.length > 1 ? ` (${waits.length} requests are waiting.)` : ""}{" "}
				{offerSwitch ? (
					<>
						To go on now, <Link to={routes.models()}>switch the roles to another model</Link>; waiting requests move to it at once.
					</>
				) : (
					"To go on now, pick another model for the roles below; waiting requests move to it at once."
				)}{" "}
				<span className="ev-muted">{first.message}</span>
			</span>
		</div>
	);
}
