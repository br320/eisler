import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Anchor, ArtifactEntry, ArtifactKind, ArtifactRef, ChecksResponse, Feedback, ReviewsResponse } from "@eisler/contracts";
import { anchorLabel, type Marker } from "@eisler/viewers";
import { api, urls } from "../api.js";
import { ArtifactPane, FeedbackDialog, entryForPath } from "../components.js";
import { anchorFromSearch, artifactLink, isLibraryPath, routes } from "../links.js";
import { Link, navigate } from "../router.js";
import { useProjectLive, useProjectStore } from "../store.js";
import { Async, Button, Empty, FEEDBACK_STATUS, Icon, Loading, cx, formatTime, look, useAsync } from "../ui.js";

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

/**
 * What tells one entry from another with the same name: the folders between the top folder and the file
 * (`concept/mechanics-thermal/proposal.md` → "mechanics-thermal", `checks/routing/03/x.json` → "routing · round 3").
 * Falls back to the stage.
 */
export function entryContext(entry: ArtifactEntry): string | undefined {
	const segments = entry.path.replace(/^library:/, "").split("/").slice(1, -1);
	if (segments.length === 0) return entry.stage;
	return segments.map((segment) => (/^\d+$/.test(segment) ? `round ${Number(segment)}` : segment.replace(/_+/g, " ").trim())).join(" · ");
}

/** Groups longer than this start folded, unless they hold the open artifact or a filter is typed. */
const FOLD_AFTER = 8;

function Tree({ slug, entries, selected, changed }: { slug: string; entries: readonly ArtifactEntry[]; selected: string; changed: ReadonlyMap<string, number> }): ReactNode {
	const [filter, setFilter] = useState("");
	const needle = filter.trim().toLowerCase();
	const groups = useMemo(() => {
		const shown = needle === "" ? entries : entries.filter((entry) => `${entry.title} ${entry.path} ${entry.stage ?? ""}`.toLowerCase().includes(needle));
		return KIND_ORDER.map((kind) => ({
			kind,
			entries: shown.filter((entry) => entry.kind === kind).sort((a, b) => (a.stage ?? "").localeCompare(b.stage ?? "") || a.path.localeCompare(b.path)),
		})).filter((group) => group.entries.length > 0);
	}, [entries, needle]);
	const current = useRef<HTMLAnchorElement>(null);
	// Braces matter: newer browsers return a promise from scrollIntoView, and an effect may only return a clean-up.
	useEffect(() => {
		current.current?.scrollIntoView?.({ block: "nearest" });
	}, [selected]);

	return (
		<nav className="tree" aria-label="Artifacts">
			<div className="tree__head">
				<h1 className="tree__heading">
					Artifacts <span className="ev-count">{entries.length}</span>
				</h1>
				<input className="ev-input tree__filter" type="search" placeholder="Filter by name, folder or stage" aria-label="Filter artifacts" value={filter} onChange={(event) => setFilter(event.target.value)} />
			</div>
			<div className="tree__scroll">
				{groups.length === 0 ? <p className="ev-muted tree__none">No artifact matches “{filter}”.</p> : null}
				{groups.map((group) => {
					const open = needle !== "" || group.entries.length <= FOLD_AFTER || group.entries.some((entry) => entry.path === selected);
					return (
						<details key={`${group.kind}-${open}`} className="tree__group" open={open}>
							<summary className="tree__kind">
								<Icon name="chevron" className="tree__chevron" />
								<span className="tree__kindname">{KIND_LABELS[group.kind]}</span>
								<span className="ev-count">{group.entries.length}</span>
							</summary>
							{group.entries.map((entry) => {
								const context = entryContext(entry);
								return (
									<Link key={entry.path} ref={entry.path === selected ? current : undefined} to={artifactLink(slug, { path: entry.path })} className="tree__entry" aria-current={entry.path === selected ? "page" : undefined} title={entry.path}>
										<span className="tree__text">
											<span className="tree__title">{entry.title}</span>
											{context ? <span className="tree__context">{context}</span> : null}
										</span>
										{changed.has(entry.path) ? <span className="tree__changed" title="Changed during this session" aria-label="changed" /> : null}
									</Link>
								);
							})}
						</details>
					);
				})}
			</div>
		</nav>
	);
}

/** The kinds a reader most often wants first, in that order: offered as shortcuts while nothing is open. */
const START_KINDS: readonly ArtifactKind[] = ["schematic", "board", "model3d", "spec", "proposal", "block-diagram", "bom", "budget", "gate-package", "gerber-set", "report"];

function Start({ slug, entries }: { slug: string; entries: readonly ArtifactEntry[] }): ReactNode {
	const picks = START_KINDS.flatMap((kind) => {
		const first = entries.filter((entry) => entry.kind === kind).sort((a, b) => a.path.localeCompare(b.path))[0];
		return first ? [{ kind, entry: first, count: entries.filter((entry) => entry.kind === kind).length }] : [];
	});
	return (
		<div className="artifacts__start">
			<header className="page-header">
				<div className="page-header__text">
					<h2 className="page-header__title">Everything the run has produced</h2>
					<p className="page-header__lead">
						{entries.length} files, grouped by what they are. Schematics, boards, 3D models, gerbers, datasheets and documents all open here, with the comments and
						findings that point into them.
					</p>
				</div>
			</header>
			{picks.length > 0 ? (
				<section className="section" aria-labelledby="artifacts-start">
					<h3 id="artifacts-start" className="section__title">
						Start with
					</h3>
					<ul className="start-list">
						{picks.map(({ kind, entry, count }) => (
							<li key={kind}>
								<Link className="start-list__item" to={artifactLink(slug, { path: entry.path })}>
									<span className="start-list__icon" aria-hidden="true">
										<Icon name="files" />
									</span>
									<span className="start-list__text">
										<span className="start-list__kind">{KIND_LABELS[kind]}</span>
										<span className="start-list__name">
											{entry.title}
											{count > 1 ? ` and ${count - 1} more` : ""}
										</span>
									</span>
									<Icon name="chevron" className="start-list__go" />
								</Link>
							</li>
						))}
					</ul>
				</section>
			) : null}
		</div>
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
			<section className="section details__card">
				<h2 className="section__title">
					Comments and findings <span className="ev-count">{notes.length}</span>
				</h2>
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
				<div className="details__actions">
					<Button onClick={props.onComment}>
						<Icon name="comment" /> Comment on the whole artifact
					</Button>
				</div>
			</section>
			<section className="section details__card">
				<h2 className="section__title">Provenance</h2>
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
					<div className="details__actions">
						<a className="ev-button details__download" href={urls.file(slug, entry.path)} download>
							<Icon name="download" /> Download the raw file
						</a>
					</div>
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
							<Empty icon="files" title="No artifacts yet">Files appear here as each stage produces them, starting with the specification derived from your brief.</Empty>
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
							<div className="artifacts__name">
								<h1 className="artifacts__title" title={entry.path}>
									{entry.title}
								</h1>
								<span className="ev-muted ev-ref artifacts__path">{entry.path}</span>
							</div>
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
						<Details slug={slug} entry={entry} notes={notes} openNote={openNote} onComment={() => setDraft({ path: entry.path, anchor: { kind: "artifact" } })} />
					</>
				) : path === "" ? (
					manifest.data && manifest.data.entries.length > 0 ? <Start slug={slug} entries={manifest.data.entries} /> : null
				) : (
					<Loading what={path} />
				)}
			</div>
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
