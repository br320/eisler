import { useEffect, useRef, type ReactNode } from "react";
import { routes } from "../links.js";
import { Link } from "../router.js";
import { Icon, cx } from "../ui.js";
import { reveal } from "./layout.js";
import type { ReviewNode } from "./model.js";

/**
 * The run as a tree, always beside the content. Only the open branch is expanded (plus any the owner opened with
 * the chevron), so a long run stays short; the selected row scrolls into view when j / k move it.
 */
export function Navigator({ slug, tree, selected, expanded, onToggle }: { slug: string; tree: ReviewNode; selected: string; expanded: ReadonlySet<string>; onToggle: (id: string) => void }): ReactNode {
	return (
		<nav className="ws__nav" aria-label="Run contents">
			<Link to={routes.review(slug)} className={cx("nav-tree__root", selected === "" && "nav-tree__row--current")} aria-current={selected === "" ? "page" : undefined}>
				<Icon name="review" /> Overview
			</Link>
			<ul className="nav-tree" role="tree" aria-label="Stages, rounds and their results">
				{tree.children.map((node) => (
					<TreeRow key={node.id} slug={slug} node={node} depth={0} selected={selected} expanded={expanded} onToggle={onToggle} />
				))}
			</ul>
			<p className="nav-tree__keys ev-muted">
				<kbd>j</kbd> <kbd>k</kbd> next / previous · <kbd>[</kbd> <kbd>]</kbd> stage · <kbd>u</kbd> up · <kbd>?</kbd> all keys
			</p>
		</nav>
	);
}

function TreeRow({ slug, node, depth, selected, expanded, onToggle }: { slug: string; node: ReviewNode; depth: number; selected: string; expanded: ReadonlySet<string>; onToggle: (id: string) => void }): ReactNode {
	const open = expanded.has(node.id);
	const current = node.id === selected;
	const row = useRef<HTMLAnchorElement>(null);
	useEffect(() => {
		if (current) {
			reveal(row.current, "nearest");
		}
	}, [current]);
	const hasChildren = node.children.length > 0;
	return (
		<li role="treeitem" aria-expanded={hasChildren ? open : undefined} aria-selected={current} className={cx("nav-tree__item", `nav-tree__item--${node.kind}`)}>
			<div className={cx("nav-tree__row", current && "nav-tree__row--current")} style={{ paddingLeft: `calc(${depth} * var(--nav-indent))` }}>
				{hasChildren ? (
					<button type="button" className={cx("nav-tree__toggle", open && "nav-tree__toggle--open")} aria-label={open ? `Collapse ${node.label}` : `Expand ${node.label}`} onClick={() => onToggle(node.id)}>
						<Icon name="chevron" />
					</button>
				) : (
					<span className="nav-tree__toggle" aria-hidden="true" />
				)}
				<Link ref={row} to={routes.review(slug, node.id)} className="nav-tree__link" aria-current={current ? "page" : undefined} title={node.detail ? `${node.label} — ${node.detail}` : node.label}>
					{node.status ? (
						<span className={cx("nav-tree__status", `tone-${node.status.tone}`)} title={node.status.label}>
							<Icon name={node.status.icon} />
							<span className="visually-hidden">{node.status.label}</span>
						</span>
					) : null}
					<span className="nav-tree__label">{node.label}</span>
					{node.detail && (node.kind === "stage" || node.kind === "group" || node.kind === "gate") ? <span className="nav-tree__detail">{node.detail}</span> : null}
				</Link>
			</div>
			{hasChildren && open ? (
				<ul role="group" className="nav-tree">
					{node.children.map((child) => (
						<TreeRow key={child.id} slug={slug} node={child} depth={depth + 1} selected={selected} expanded={expanded} onToggle={onToggle} />
					))}
				</ul>
			) : null}
		</li>
	);
}

/** "Run › Concept: power input › Round 3 › Blind critic": every step a link, the last one the page itself. */
export function Breadcrumbs({ slug, path }: { slug: string; path: readonly ReviewNode[] }): ReactNode {
	const parent = path.length >= 2 ? path[path.length - 2] : undefined;
	return (
		<nav className="crumbs" aria-label="Where you are">
			{parent ? (
				<Link to={routes.review(slug, parent.id)} className="crumbs__up" aria-label={`Up to ${parent.id === "" ? "the overview" : parent.label}`}>
					<Icon name="back" />
				</Link>
			) : null}
			<ol className="crumbs__list">
				{path.map((node, index) => (
					<li key={node.id} className="crumbs__item">
						{index === path.length - 1 ? (
							<span aria-current="page">{node.id === "" ? "Overview" : node.label}</span>
						) : (
							<Link to={routes.review(slug, node.id)} className="ev-link">
								{node.id === "" ? "Overview" : node.label}
							</Link>
						)}
					</li>
				))}
			</ol>
		</nav>
	);
}
