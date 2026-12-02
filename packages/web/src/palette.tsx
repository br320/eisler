import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { RunState } from "@eisler/contracts";
import { BLOCKING_SEVERITIES } from "@eisler/contracts";
import { api } from "./api.js";
import { gateCards } from "./gateCards.js";
import { artifactLink, routes } from "./links.js";
import { ROLE_LABELS } from "./live.js";
import { navigate } from "./router.js";
import { Icon, cx, type IconName } from "./ui.js";

/*
 * The command palette (Ctrl-K, or "/" outside a field): one search over everything the owner may want to open —
 * screens, stages, rounds, conversations, gate items, decision-log entries, checks, findings, analyses, artifacts
 * and library parts. The index is built from the same API the screens use, when the palette opens.
 */

export interface PaletteEntry {
	readonly kind: PaletteKind;
	readonly title: string;
	readonly detail?: string;
	/** An id the owner may type exactly: `D-0193`, `G-STACKUP`, `B3`, `kicad.erc`, an IPN. */
	readonly id?: string;
	readonly to: string;
}

export type PaletteKind = "screen" | "stage" | "round" | "conversation" | "gate" | "decision" | "check" | "finding" | "analysis" | "artifact" | "part";

const KIND_LOOK: Readonly<Record<PaletteKind, { readonly label: string; readonly icon: IconName }>> = {
	screen: { label: "Screens", icon: "chevron" },
	gate: { label: "Gate items", icon: "gate" },
	stage: { label: "Stages", icon: "run" },
	round: { label: "Rounds", icon: "cycle" },
	finding: { label: "Findings", icon: "review" },
	check: { label: "Checks", icon: "check" },
	decision: { label: "Decision log", icon: "log" },
	analysis: { label: "Analyses", icon: "chart" },
	conversation: { label: "Conversations", icon: "comment" },
	artifact: { label: "Files", icon: "files" },
	part: { label: "Library parts", icon: "library" },
};

const KIND_ORDER = Object.keys(KIND_LOOK) as PaletteKind[];

function screens(slug: string | undefined): PaletteEntry[] {
	const global: PaletteEntry[] = [
		{ kind: "screen", title: "Projects", to: routes.projects() },
		{ kind: "screen", title: "Library", to: routes.library() },
		{ kind: "screen", title: "Models", to: routes.models() },
	];
	if (slug === undefined) return global;
	return [
		{ kind: "screen", title: "What needs you", detail: "the project's review queue", to: routes.home(slug) },
		{ kind: "screen", title: "Run timeline", to: routes.run(slug) },
		{ kind: "screen", title: "Gate", to: routes.gate(slug) },
		{ kind: "screen", title: "Checks and reviews", to: routes.reviews(slug) },
		{ kind: "screen", title: "Decision log", to: routes.decisions(slug) },
		{ kind: "screen", title: "Analyses", to: routes.analyses(slug) },
		{ kind: "screen", title: "Artifacts", to: routes.artifacts(slug) },
		{ kind: "screen", title: "Capability", detail: "metrics", to: routes.metrics(slug) },
		{ kind: "screen", title: "Feedback", to: routes.feedback(slug) },
		{ kind: "screen", title: "Report", to: routes.report(slug) },
		...global,
	];
}

function fromRun(slug: string, run: RunState): PaletteEntry[] {
	const entries: PaletteEntry[] = [];
	for (const stage of run.stages) {
		entries.push({ kind: "stage", title: stage.title, detail: `${stage.key} · ${stage.status} · round ${stage.iteration}`, id: stage.key, to: routes.reviews(slug, stage.key) });
		for (let round = stage.iteration; round >= 1; round -= 1) entries.push({ kind: "round", title: `${stage.item ?? stage.title} round ${round}`, detail: stage.key, to: routes.reviews(slug, stage.key, round) });
		for (const conversation of stage.conversations) {
			entries.push({
				kind: "conversation",
				title: `${ROLE_LABELS[conversation.role] ?? conversation.role} #${conversation.conversationId}`,
				detail: `${stage.key}${conversation.active ? " · working" : ""}`,
				id: `#${conversation.conversationId}`,
				to: routes.transcript(slug, conversation.conversationId),
			});
		}
	}
	return entries;
}

/** Everything of one project, fetched in parallel; a source that fails is left out rather than failing the palette. */
async function projectEntries(slug: string): Promise<PaletteEntry[]> {
	const settle = async <T,>(promise: Promise<T>): Promise<T | undefined> => promise.catch(() => undefined);
	const [gate, decisions, checks, reviews, analyses, artifacts] = await Promise.all([
		settle(api.gate(slug)),
		settle(api.decisions(slug)),
		settle(api.checks(slug)),
		settle(api.reviews(slug)),
		settle(api.analyses(slug)),
		settle(api.artifacts(slug)),
	]);
	const entries: PaletteEntry[] = [];
	if (gate?.package) {
		for (const card of gateCards(gate.package.items)) {
			entries.push({ kind: "gate", title: card.lead.title, detail: `${card.lead.kind}${card.folded.length ? ` + ${card.folded.map((entry) => entry.item.id).join(", ")}` : ""}`, id: card.lead.id, to: routes.gate(slug, card.lead.id) });
			for (const { item } of card.folded) entries.push({ kind: "gate", title: item.title, detail: `${item.kind}, folded into ${card.lead.id}`, id: item.id, to: routes.gate(slug, card.lead.id) });
		}
	}
	for (const entry of decisions?.decisions ?? []) entries.push({ kind: "decision", title: entry.title, detail: `${entry.kind} · ${entry.stageKey}`, id: entry.id, to: routes.decisions(slug, entry.id) });
	for (const { stageKey, iteration, result } of checks?.results ?? []) {
		entries.push({ kind: "check", title: `${result.title} (${result.status})`, detail: `${stageKey} round ${iteration} · ${result.summary}`, id: result.checkId, to: `${routes.reviews(slug, stageKey, iteration)}#c-${result.checkId}` });
	}
	for (const review of reviews?.reviews ?? []) {
		for (const finding of review.findings) {
			if (!BLOCKING_SEVERITIES.includes(finding.severity)) continue;
			entries.push({
				kind: "finding",
				title: finding.title,
				detail: `${review.critic} ${finding.id} · ${finding.severity} · ${review.stageKey} round ${review.iteration}`,
				id: finding.id,
				to: `${routes.reviews(slug, review.stageKey, review.iteration)}#f-${review.critic}-${finding.id}`,
			});
		}
	}
	for (const summary of analyses?.analyses ?? []) entries.push({ kind: "analysis", title: summary.definition.title || summary.definition.id, detail: summary.definition.purpose, id: summary.definition.id, to: routes.analyses(slug, summary.definition.id) });
	for (const entry of artifacts?.entries ?? []) entries.push({ kind: "artifact", title: entry.title, detail: entry.path, id: entry.path, to: artifactLink(slug, { path: entry.path }) });
	return entries;
}

async function partEntries(): Promise<PaletteEntry[]> {
	const parts = await api.listParts().catch(() => undefined);
	return (parts?.parts ?? []).map((part) => ({ kind: "part" as const, title: `${part.value} — ${part.description}`, detail: part.status, id: part.ipn, to: routes.part(part.ipn) }));
}

/**
 * Every word of the query must appear in the title, detail or id. Ranks an exact id first, then an id that starts with
 * the query, then title matches, then the rest; within a rank the index order (screens first, newest rounds first).
 */
export function searchPalette(entries: readonly PaletteEntry[], query: string, limit = 60): PaletteEntry[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (words.length === 0) return entries.filter((entry) => entry.kind === "screen" || entry.kind === "stage").slice(0, limit);
	const whole = query.trim().toLowerCase();
	const scored: { entry: PaletteEntry; score: number; index: number }[] = [];
	entries.forEach((entry, index) => {
		const id = entry.id?.toLowerCase() ?? "";
		const title = entry.title.toLowerCase();
		const haystack = `${title} ${id} ${entry.detail?.toLowerCase() ?? ""} ${KIND_LOOK[entry.kind].label.toLowerCase()}`;
		if (!words.every((word) => haystack.includes(word))) return;
		const score = id === whole ? 0 : id.startsWith(whole) ? 1 : title.startsWith(whole) ? 2 : words.every((word) => title.includes(word)) ? 3 : 4;
		scored.push({ entry, score, index });
	});
	return scored
		.sort((a, b) => a.score - b.score || a.index - b.index)
		.slice(0, limit)
		.map((item) => item.entry);
}

/** Opens on Ctrl-K / Cmd-K anywhere, and on "/" when no field has focus. */
function usePaletteShortcut(open: () => void): void {
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			const target = event.target as HTMLElement | null;
			const typing = target !== null && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
			if ((event.key === "k" || event.key === "K") && (event.ctrlKey || event.metaKey)) {
				event.preventDefault();
				open();
			} else if (event.key === "/" && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
				event.preventDefault();
				open();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open]);
}

const OPEN_EVENT = "eisler:palette";

/** A button that opens the palette (there may be several: rail, top bar, phone menu bar). */
export function PaletteButton({ className, compact }: { className?: string; compact?: boolean }): ReactNode {
	return (
		<button type="button" className={cx("palette-trigger", compact && "palette-trigger--compact", className)} onClick={() => window.dispatchEvent(new Event(OPEN_EVENT))} aria-keyshortcuts="Control+K" aria-label="Search and jump (Ctrl K)" title="Search and jump (Ctrl K)">
			<Icon name="search" />
			{compact ? null : (
				<>
					<span className="palette-trigger__text">Search or jump to…</span>
					<kbd className="palette-trigger__key">Ctrl K</kbd>
				</>
			)}
		</button>
	);
}

/** The palette itself: mounted once per page frame, opened by the shortcut or any {@link PaletteButton}. */
export function CommandPalette({ slug, run }: { slug?: string | undefined; run?: RunState | undefined }): ReactNode {
	const [open, setOpen] = useState(false);
	const show = useMemo(() => () => setOpen(true), []);
	usePaletteShortcut(show);
	useEffect(() => {
		window.addEventListener(OPEN_EVENT, show);
		return () => window.removeEventListener(OPEN_EVENT, show);
	}, [show]);
	return open ? <PaletteDialog slug={slug} run={run} onClose={() => setOpen(false)} /> : null;
}

function PaletteDialog({ slug, run, onClose }: { slug?: string | undefined; run?: RunState | undefined; onClose: () => void }): ReactNode {
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const [loaded, setLoaded] = useState<readonly PaletteEntry[]>([]);
	const [loading, setLoading] = useState(true);
	const list = useRef<HTMLUListElement>(null);
	const previous = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : undefined);

	useEffect(() => {
		let current = true;
		void Promise.all([slug === undefined ? Promise.resolve([]) : projectEntries(slug), partEntries()]).then(([project, parts]) => {
			if (!current) return;
			setLoaded([...project, ...parts]);
			setLoading(false);
		});
		return () => {
			current = false;
			previous.current?.focus();
		};
	}, [slug]);

	const entries = useMemo(() => [...screens(slug), ...(slug !== undefined && run ? fromRun(slug, run) : []), ...loaded], [slug, run, loaded]);
	const results = useMemo(() => searchPalette(entries, query), [entries, query]);
	useEffect(() => setActive(0), [query]);
	useEffect(() => {
		list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
	}, [active]);

	const go = (entry: PaletteEntry | undefined): void => {
		if (!entry) return;
		onClose();
		navigate(entry.to);
	};

	// Results stay in rank order; a kind's label is shown where a run of that kind starts.
	let lastKind: PaletteKind | undefined;
	return (
		<div className="modal palette" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
			<div className="palette__dialog" role="dialog" aria-modal="true" aria-label="Search and jump">
				<div className="palette__field">
					<Icon name="search" />
					<input
						autoFocus
						className="palette__input"
						role="combobox"
						aria-expanded="true"
						aria-controls="palette-results"
						aria-activedescendant={results[active] ? `palette-${active}` : undefined}
						placeholder="Stage, round, finding, D-0193, check, analysis, file, part…"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "ArrowDown") {
								event.preventDefault();
								setActive((value) => Math.min(value + 1, results.length - 1));
							} else if (event.key === "ArrowUp") {
								event.preventDefault();
								setActive((value) => Math.max(value - 1, 0));
							} else if (event.key === "Enter") {
								event.preventDefault();
								go(results[active]);
							} else if (event.key === "Escape") {
								event.preventDefault();
								onClose();
							}
						}}
					/>
					<kbd className="palette-trigger__key">Esc</kbd>
				</div>
				<ul className="palette__results" id="palette-results" role="listbox" ref={list} aria-label="Results">
					{results.map((entry, index) => {
						const heading = entry.kind !== lastKind ? KIND_LOOK[entry.kind].label : undefined;
						lastKind = entry.kind;
						return (
							<li key={`${entry.kind}|${entry.to}|${entry.title}|${index}`} role="presentation">
								{heading ? <p className="palette__group">{heading}</p> : null}
								<a
									id={`palette-${index}`}
									role="option"
									aria-selected={index === active}
									data-index={index}
									className={cx("palette__row", index === active && "palette__row--active")}
									href={entry.to}
									onMouseMove={() => setActive(index)}
									onClick={(event) => {
										if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
										event.preventDefault();
										go(entry);
									}}
								>
									<Icon name={KIND_LOOK[entry.kind].icon} />
									<span className="palette__title">{entry.title}</span>
									{entry.id && entry.id !== entry.title ? <span className="ev-ref palette__id">{entry.id}</span> : null}
									{entry.detail ? <span className="ev-muted palette__detail">{entry.detail}</span> : null}
								</a>
							</li>
						);
					})}
					{results.length === 0 ? <li className="ev-muted palette__empty">{loading ? "Loading the index…" : "Nothing matches. Try fewer words, or an id such as D-0193."}</li> : null}
				</ul>
				<p className="palette__foot ev-muted">
					<kbd>↑</kbd> <kbd>↓</kbd> to move, <kbd>Enter</kbd> to open, <kbd>Esc</kbd> to close{loading ? " · loading the index…" : ` · ${entries.length.toLocaleString()} things indexed`}
				</p>
			</div>
		</div>
	);
}
