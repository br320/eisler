import { useState, type ReactNode } from "react";
import type { AnalysesResponse, ChecksResponse, FeatureEntry, MetricsResponse, ReviewsResponse, StageRequirement } from "@eisler/contracts";
import { api } from "./api.js";
import { Link } from "./router.js";
import { useProjectLive, useProjectStore } from "./store.js";
import { Icon, cx, useAsync, type AsyncState } from "./ui.js";

/*
 * Building blocks of the "overview and drill-down" pages: breadcrumbs, link tabs, a round picker, a stat that is a
 * link, and one loader for the project's records that every page shares (so moving between tabs does not refetch).
 */

/** Everything the overview and the stage pages read besides the live run state. */
export interface ProjectRecords {
	readonly checks: ChecksResponse["results"];
	readonly reviews: ReviewsResponse;
	readonly metrics: MetricsResponse | undefined;
	readonly analyses: AnalysesResponse["analyses"];
	readonly requirements: readonly StageRequirement[];
	readonly features: readonly FeatureEntry[];
}

/** One cache per open project (per store), so a project opened again, or a fresh store in a test, starts empty. */
const caches = new WeakMap<object, Map<string, Promise<ProjectRecords>>>();

/** Optional extras (metrics, features) must not take the whole page down when they are missing. */
async function optional<T>(load: Promise<T>): Promise<T | undefined> {
	try {
		return await load;
	} catch {
		return undefined;
	}
}

async function loadRecords(slug: string): Promise<ProjectRecords> {
	const [checks, reviews, metrics, analyses, stages, features] = await Promise.all([
		api.checks(slug, true),
		api.reviews(slug),
		optional(api.metrics(slug)),
		api.analyses(slug),
		api.stages(),
		optional(api.projectFile<readonly FeatureEntry[]>(slug, "spec/features.json")),
	]);
	return { checks: checks.results, reviews, metrics, analyses: analyses.analyses, requirements: stages.stages, features: Array.isArray(features) ? features : [] };
}

/** The project's records, refetched when the event stream says checks, reviews, metrics or artifacts moved. */
export function useProjectRecords(slug: string): AsyncState<ProjectRecords> {
	const { versions } = useProjectLive();
	const store = useProjectStore();
	const key = `${slug}|${versions.records}|${versions.metrics}|${versions.artifacts}`;
	return useAsync(() => {
		let cache = caches.get(store);
		if (!cache) {
			cache = new Map();
			caches.set(store, cache);
		}
		let pending = cache.get(key);
		if (!pending) {
			pending = loadRecords(slug);
			const owner = cache;
			pending.catch(() => owner.delete(key));
			cache.set(key, pending);
		}
		return pending;
	}, [store, key]);
}

export interface Crumb {
	readonly label: string;
	readonly to?: string;
}

/** Where the page sits; every step but the last is a link back. */
export function Breadcrumbs({ items }: { items: readonly Crumb[] }): ReactNode {
	return (
		<nav className="crumbs" aria-label="Breadcrumbs">
			<ol>
				{items.map((item, index) => (
					<li key={`${index}-${item.label}`}>
						{item.to && index < items.length - 1 ? (
							<Link className="ev-link" to={item.to}>
								{item.label}
							</Link>
						) : (
							<span aria-current={index === items.length - 1 ? "page" : undefined}>{item.label}</span>
						)}
					</li>
				))}
			</ol>
		</nav>
	);
}

export interface TabLink {
	readonly id: string;
	readonly label: string;
	readonly to: string;
	/** A small count after the label; `alert` draws it as needing attention. */
	readonly count?: number;
	readonly alert?: boolean;
}

/** Tabs that are links: each tab has an address, so the back button and a shared link land on the same tab. */
export function LinkTabs({ tabs, current, label }: { tabs: readonly TabLink[]; current: string; label: string }): ReactNode {
	return (
		<nav className="linktabs" aria-label={label}>
			{tabs.map((tab) => (
				<Link key={tab.id} to={tab.to} className="linktabs__tab" aria-current={tab.id === current ? "page" : undefined}>
					{tab.label}
					{tab.count !== undefined ? <span className={cx("linktabs__count", tab.alert && "linktabs__count--alert")}>{tab.count}</span> : null}
				</Link>
			))}
		</nav>
	);
}

/** Round chips, newest last; each is a link. `marks` flags rounds that had something failing. */
export function RoundPicker({ rounds, current, to, marks }: { rounds: readonly number[]; current: number; to: (round: number) => string; marks?: ReadonlySet<number> }): ReactNode {
	if (rounds.length === 0) return null;
	return (
		<nav className="rounds" aria-label="Round">
			<span className="ev-label">Round</span>
			{rounds.map((round) => (
				<Link key={round} to={to(round)} className={cx("rounds__chip", marks?.has(round) && "rounds__chip--bad")} aria-current={round === current ? "page" : undefined} title={marks?.has(round) ? `Round ${round}: something failed or was blocking` : `Round ${round}: clean`}>
					{round}
				</Link>
			))}
		</nav>
	);
}

/** A number with its label that opens the page behind it. Zero is shown quietly; `tone` marks a number to act on. */
export function StatLink({ to, value, label, tone, title, note }: { to: string; value: ReactNode; label: string; tone?: "bad" | "warn"; title?: string; note?: string }): ReactNode {
	return (
		<Link to={to} className={cx("stat", tone && `stat--${tone}`, value === 0 && "stat--zero")} title={title}>
			<span className="stat__value">{value}</span>
			<span className="stat__label">{label}</span>
			{note ? <span className="stat__note">{note}</span> : null}
		</Link>
	);
}

/** A one-line summary that opens in place. Collapsed by default; nothing inside it scrolls by itself. */
export function Fold({ summary, children, open, id, className }: { summary: ReactNode; children: ReactNode; open?: boolean; id?: string; className?: string }): ReactNode {
	return (
		<details className={cx("fold2", className)} open={open} id={id}>
			<summary className="fold2__summary">
				<Icon name="chevron" className="fold2__chevron" />
				<span className="fold2__text">{summary}</span>
			</summary>
			<div className="fold2__body">{children}</div>
		</details>
	);
}

/** Section links at the top of a long page; on a phone they wrap rather than scroll sideways. */
export function JumpBar({ items }: { items: readonly { id: string; label: string; count?: number }[] }): ReactNode {
	return (
		<nav className="jumpbar" aria-label="On this page">
			{items.map((item) => (
				<a key={item.id} className="jumpbar__link" href={`#${item.id}`} onClick={(event) => {
					const target = document.getElementById(item.id);
					if (!target) return;
					event.preventDefault();
					target.scrollIntoView({ block: "start" });
				}}>
					{item.label}
					{item.count !== undefined ? <span className="ev-count">{item.count}</span> : null}
				</a>
			))}
		</nav>
	);
}

/** Text that shows its first lines and opens in place; nothing scrolls inside it. */
export function Clamp({ text, lines = 3 }: { text: string; lines?: 2 | 3 | 5 }): ReactNode {
	const [open, setOpen] = useState(false);
	const long = text.length > 280;
	return (
		<div className="clamp">
			<p className={cx("prose", long && !open && `clamp__text clamp__text--${lines}`)}>{text}</p>
			{long ? (
				<button type="button" className="ev-link clamp__more" onClick={() => setOpen(!open)} aria-expanded={open}>
					{open ? "Show less" : "Read more"}
				</button>
			) : null}
		</div>
	);
}

