import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Anchor, ArtifactEntry, ArtifactKind, ArtifactRef, ChecksResponse, Feedback, ReviewsResponse } from "@eisler/contracts";
import { anchorLabel, type Marker } from "@eisler/viewers";
import { api, urls } from "../api.js";
import { ArtifactPane, FeedbackDialog, entryForPath } from "../components.js";
import { anchorFromSearch, artifactLink, isLibraryPath, routes } from "../links.js";
import { Link, navigate } from "../router.js";
import { useProjectLive, useProjectStore } from "../store.js";
import { Async, Button, Empty, FEEDBACK_STATUS, Icon, cx, formatTime, look, useAsync } from "../ui.js";

const KIND_LABELS: Readonly<Record<ArtifactKind, string>> = {
	brief: "Brief",
	spec: "Specification",
	proposal: "Proposals",
	"block-diagram": "Block diagrams",
	bom: "Bill of materials",
	budget: "Budgets",
	"gate-package": "Gate",
	schematic: "Schematic",
	board: "Board",
	symbol: "Symbols",
	footprint: "Footprints",
	model3d: "3D models",
	datasheet: "Datasheets",
	analysis: "Analyses",
	"check-result": "Check results",
	review: "Reviews",
	"review-package": "Review packages",
	"decision-log": "Decision log",
	"gerber-set": "Gerbers",
	drill: "Drill files",
	position: "Position files",
	drawing: "Drawings",
	step: "STEP",
	netlist: "Netlists",
	"release-manifest": "Release",
	report: "Report",
	metrics: "Metrics",
	other: "Other files",
};
const KIND_ORDER = Object.keys(KIND_LABELS) as ArtifactKind[];

/** One row of the side panel and one pin in the viewer; `markers[i]` and `notes[i]` are the same item. */
interface Note {
	readonly id: string;
	readonly kind: Marker["kind"];
	readonly severity?: string;
	readonly label: string;
	readonly anchor: Anchor;
	readonly detail?: string;
	readonly feedback?: Feedback;
}

const WHOLE: Anchor = { kind: "artifact" };

/** Everything that points at `path`: the owner's feedback, the latest round's findings, the latest check issues. */
export function notesFor(path: string, feedback: readonly Feedback[], reviews: ReviewsResponse | undefined, checks: ChecksResponse | undefined): Note[] {
	const notes: Note[] = [];
	for (const item of feedback) {
		if (item.target.path === path) notes.push({ id: item.id, kind: "feedback", label: item.text, anchor: item.target.anchor ?? WHOLE, feedback: item });
	}
	const latestRound = new Map<string, number>();
	for (const review of reviews?.reviews ?? []) latestRound.set(review.stageKey, Math.max(latestRound.get(review.stageKey) ?? 0, review.iteration));
	for (const review of reviews?.reviews ?? []) {
		if (review.iteration !== latestRound.get(review.stageKey)) continue;
		for (const finding of review.findings) {
			for (const [index, at] of (finding.at ?? []).entries()) {
				if (at.path !== path) continue;
				notes.push({ id: `${review.stageKey}/${review.critic}/${finding.id}/${index}`, kind: "finding", severity: finding.severity, label: `${finding.id} ${finding.title}`, anchor: at.anchor ?? WHOLE, detail: `${review.critic} critic · ${finding.severity}` });
			}
		}
	}
	for (const { stageKey, result } of checks?.results ?? []) {
		for (const [index, issue] of result.issues.entries()) {
			if (issue.at?.path !== path || issue.excluded) continue;
			// The same check runs in several stages: the stage keeps ids unique (React keys, the viewers' pins).
			notes.push({ id: `${stageKey}/${result.checkId}/${index}`, kind: "check", severity: issue.severity, label: issue.message, anchor: issue.at.anchor ?? WHOLE, detail: `${result.checkId} · ${issue.severity}` });
		}
	}
	return notes;
}

function Tree({ slug, entries, selected, changed }: { slug: string; entries: readonly ArtifactEntry[]; selected: string; changed: ReadonlyMap<string, number> }): ReactNode {
	const [filter, setFilter] = useState("");
	const groups = useMemo(() => {
		const needle = filter.trim().toLowerCase();
		const shown = needle === "" ? entries : entries.filter((entry) => `${entry.title} ${entry.path} ${entry.stage ?? ""}`.toLowerCase().includes(needle));
		return KIND_ORDER.map((kind) => ({
			kind,
			entries: shown.filter((entry) => entry.kind === kind).sort((a, b) => (a.stage ?? "").localeCompare(b.stage ?? "") || a.path.localeCompare(b.path)),
		})).filter((group) => group.entries.length > 0);
	}, [entries, filter]);
	const current = useRef<HTMLAnchorElement>(null);
	// Braces matter: newer browsers return a promise from scrollIntoView, and an effect may only return a clean-up.
	useEffect(() => {
		current.current?.scrollIntoView?.({ block: "nearest" });
	}, [selected]);

	return (
		<nav className="tree" aria-label="Artifacts">
			<input className="ev-input tree__filter" type="search" placeholder="Filter artifacts" aria-label="Filter artifacts" value={filter} onChange={(event) => setFilter(event.target.value)} />
			<div className="tree__scroll">
				{groups.length === 0 ? <p className="ev-muted tree__none">No artifact matches “{filter}”.</p> : null}
				{groups.map((group) => (
					<div key={group.kind} className="tree__group">
						<h3 className="ev-label tree__kind">
							{KIND_LABELS[group.kind]} <span className="ev-count">{group.entries.length}</span>
						</h3>
						{group.entries.map((entry) => (
							<Link key={entry.path} ref={entry.path === selected ? current : undefined} to={artifactLink(slug, { path: entry.path })} className="tree__entry" aria-current={entry.path === selected ? "page" : undefined} title={entry.path}>
								<span className="tree__title">{entry.title}</span>
								{entry.stage !== undefined ? <span className="tree__stage">{entry.stage}</span> : null}
								{changed.has(entry.path) ? <span className="tree__changed" title="Changed during this session" aria-label="changed" /> : null}
							</Link>
						))}
					</div>
				))}
			</div>
		</nav>
	);
}

function formatBytes(bytes: number | undefined): string | undefined {
	if (bytes === undefined) return undefined;
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function Details(props: { slug: string; entry: ArtifactEntry; notes: readonly Note[]; openNote: string | undefined; onComment: () => void }): ReactNode {
	const { slug, entry, notes } = props;
	const isFile = /\.[A-Za-z0-9_]+$/.test(entry.path);
	const open = useRef<HTMLLIElement>(null);
	useEffect(() => {
		open.current?.scrollIntoView?.({ block: "nearest" });
	}, [props.openNote]);
	return (
		<aside className="details" aria-label="About this artifact">
			<section className="ev-panel">
				<h3 className="ev-panel__title">
					Comments and findings <span className="ev-count">{notes.length}</span>
				</h3>
				{notes.length === 0 ? (
					<p className="ev-muted">Nothing points at this artifact. Press “Comment” in the viewer (or C) to leave feedback on a place in it.</p>
				) : (
					<ol className="ev-marker-list">
						{notes.map((note, index) => (
							<li key={note.id} ref={note.id === props.openNote ? open : undefined} className={cx("note", note.id === props.openNote && "note--open")}>
								<Link className="ev-marker-list__row" to={artifactLink(slug, { path: entry.path, anchor: note.anchor })}>
									<span className={cx("ev-pin", `ev-pin--${note.kind === "feedback" ? "accent" : note.severity === "error" || note.severity === "blocker" || note.severity === "major" ? "error" : note.severity === "warning" || note.severity === "minor" ? "warning" : "neutral"}`)}>{index + 1}</span>
									<span className="ev-marker-list__text">
										<span className="ev-marker-list__label">{note.label}</span>
										<span className="ev-marker-list__where">
											{note.feedback ? `${look(FEEDBACK_STATUS, note.feedback.status).label} · ` : note.detail ? `${note.detail} · ` : ""}
											{anchorLabel(note.anchor)}
										</span>
										{note.feedback?.resolution ? <span className="ev-marker-list__where">Agent: {note.feedback.resolution.note}</span> : null}
									</span>
								</Link>
							</li>
						))}
					</ol>
				)}
				<Button onClick={props.onComment}>
					<Icon name="comment" /> Comment on the whole artifact
				</Button>
			</section>
			<section className="ev-panel">
				<h3 className="ev-panel__title">Provenance</h3>
				<dl className="facts">
					<dt>Path</dt>
					<dd className="ev-ref">{entry.path}</dd>
					{entry.stage ? (
						<>
							<dt>Stage</dt>
							<dd>{entry.stage}</dd>
						</>
					) : null}
					{entry.updatedAt ? (
						<>
							<dt>Updated</dt>
							<dd>{formatTime(entry.updatedAt)}</dd>
						</>
					) : null}
					{entry.bytes !== undefined ? (
						<>
							<dt>Size</dt>
							<dd>{formatBytes(entry.bytes)}</dd>
						</>
					) : null}
					{entry.sha256 ? (
						<>
							<dt>SHA-256</dt>
							<dd className="ev-ref" title={entry.sha256}>
								{entry.sha256.slice(0, 16)}…
							</dd>
						</>
					) : null}
				</dl>
				{entry.sources && entry.sources.length > 0 ? (
					<>
						<h4 className="ev-label details__sub">Derived from</h4>
						<ul className="plain-list">
							{entry.sources.map((source) => (
								<li key={source}>
									<Link className="ev-link ev-ref" to={artifactLink(slug, { path: source })}>
										{source}
									</Link>
								</li>
							))}
						</ul>
					</>
				) : (
					<p className="ev-muted">No sources are recorded for this artifact.</p>
				)}
				{isFile ? (
					<a className="ev-button details__download" href={urls.file(slug, entry.path)} download>
						<Icon name="download" /> Download the raw file
					</a>
				) : null}
			</section>
		</aside>
	);
}

export default function Artifacts({ slug, path, search, openCount }: { slug: string; path: string; search: string; openCount: number }): ReactNode {
	const live = useProjectLive();
	const store = useProjectStore();
	const manifest = useAsync(() => api.artifacts(slug), [slug, live.versions.artifacts]);
	const reviews = useAsync(() => api.reviews(slug), [slug, live.versions.records]);
	const checks = useAsync(() => api.checks(slug), [slug, live.versions.records]);
	const [variant, setVariant] = useState<"2d" | "3d">("2d");
	const [draft, setDraft] = useState<ArtifactRef>();
	const [openNote, setOpenNote] = useState<string>();
	useEffect(() => {
		setVariant("2d");
		setOpenNote(undefined);
	}, [path]);

	const focus = useMemo(() => anchorFromSearch(search), [search]);
	const entry = useMemo(() => {
		if (path === "") return undefined;
		return manifest.data?.entries.find((candidate) => candidate.path === path) ?? (manifest.data || isLibraryPath(path) ? entryForPath(path) : undefined);
	}, [manifest.data, path]);
	const notes = useMemo(() => (path === "" ? [] : notesFor(path, live.feedback, reviews.data, checks.data)), [path, live.feedback, reviews.data, checks.data]);
	const markers = useMemo<Marker[]>(() => notes.map((note) => ({ id: note.id, anchor: note.anchor, kind: note.kind, severity: note.severity, label: note.label, onOpen: () => setOpenNote(note.id) })), [notes]);
	const isBoard = entry?.kind === "board" || path.endsWith(".kicad_pcb");

	return (
		<div className={cx("artifacts", path !== "" && "artifacts--open")}>
			<div className="artifacts__left">
				<Async state={manifest} what="the artifact list">
					{(data) =>
						data.entries.length === 0 ? (
							<Empty title="No artifacts yet">Files appear here as each stage produces them, starting with the specification derived from your brief.</Empty>
						) : (
							<Tree slug={slug} entries={data.entries} selected={path} changed={live.changed} />
						)
					}
				</Async>
			</div>
			<div className="artifacts__main">
				{entry ? (
					<>
						<div className="artifacts__bar">
							<Link to={routes.artifacts(slug)} className="ev-button artifacts__back" aria-label="All artifacts">
								<Icon name="chevron" className="icon--back" /> All
							</Link>
							<h1 className="artifacts__title" title={entry.path}>
								{entry.title}
							</h1>
							<span className="ev-muted ev-ref artifacts__path">{entry.path}</span>
							<span className="ev-spacer" />
							{isBoard ? (
								<div className="ev-segmented" role="group" aria-label="View">
									<Button pressed={variant === "2d"} onClick={() => setVariant("2d")}>
										2D layers
									</Button>
									<Button pressed={variant === "3d"} onClick={() => setVariant("3d")}>
										3D
									</Button>
								</div>
							) : null}
						</div>
						<ArtifactPane
							slug={slug}
							entry={entry}
							version={live.changed.get(path)}
							variant={isBoard && variant === "3d" ? "3d" : undefined}
							markers={markers}
							focus={focus}
							focusToken={openCount}
							onAnchor={(anchor) => setDraft({ path: entry.path, anchor })}
						/>
					</>
				) : path === "" ? (
					<Empty title="Choose an artifact">Everything the run has produced is listed on the left, grouped by what it is. Schematics, boards, 3D models, gerbers, analyses and documents all open here.</Empty>
				) : (
					<div className="ev-message">Looking up {path}…</div>
				)}
			</div>
			{entry ? <Details slug={slug} entry={entry} notes={notes} openNote={openNote} onComment={() => setDraft({ path: entry.path, anchor: { kind: "artifact" } })} /> : null}
			{draft ? (
				<FeedbackDialog
					slug={slug}
					target={draft}
					onClose={() => setDraft(undefined)}
					onPosted={(item) => {
						store.addFeedback(item);
						setOpenNote(item.id);
						navigate(artifactLink(slug, item.target), { replace: true });
					}}
				/>
			) : null}
		</div>
	);
}
