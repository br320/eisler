import type { ReactNode, RefObject } from "react";
import { routes } from "../links.js";
import { Link } from "../router.js";
import { Badge, Icon, cx, type StatusLook } from "../ui.js";
import type { ReviewNode } from "./model.js";

/* ---------- Layout ---------- */

/**
 * The middle and right panes of the workspace. The middle one is the only scroll area for the item; nothing inside
 * it scrolls on its own (viewers are unfolded to their full height, see `.ws-flow` in app.css).
 */
export function Panes({ crumbs, contentRef, content, context }: { crumbs: ReactNode; contentRef: RefObject<HTMLDivElement | null>; content: ReactNode; context?: ReactNode }): ReactNode {
	return (
		<>
			<div className="ws__content" ref={contentRef} tabIndex={-1}>
				<div className="ws__inner">
					{crumbs}
					{content}
				</div>
			</div>
			<aside className="ws__context" aria-label="Related to this item">
				{context ?? <p className="ev-muted">Nothing else relates to this item.</p>}
			</aside>
		</>
	);
}

export function Title({ children, status, meta }: { children: ReactNode; status?: StatusLook; meta?: ReactNode }): ReactNode {
	return (
		<header className="ws-title">
			<h1 className="ws-title__text">{children}</h1>
			<div className="ws-title__meta">
				{status ? (
					<Badge tone={status.tone} icon={status.icon}>
						{status.label}
					</Badge>
				) : null}
				{meta}
			</div>
		</header>
	);
}

export function Related({ title, count, children }: { title: string; count?: number; children: ReactNode }): ReactNode {
	return (
		<section className="related">
			<h2 className="related__title">
				{title}
				{count !== undefined ? <span className="ev-count">{count}</span> : null}
			</h2>
			{children}
		</section>
	);
}

/** One row per child node: what the drill-down shows on a phone, and the summary list on a desktop. */
export function NodeRows({ slug, nodes, empty }: { slug: string; nodes: readonly ReviewNode[]; empty?: string }): ReactNode {
	if (nodes.length === 0) return empty ? <p className="ev-muted">{empty}</p> : null;
	return (
		<ul className="node-rows">
			{nodes.map((node) => (
				<li key={node.id}>
					<Link to={routes.review(slug, node.id)} className="node-row">
						{node.status ? (
							<span className={cx("node-row__status", `tone-${node.status.tone}`)}>
								<Icon name={node.status.icon} />
								<span>{node.status.label}</span>
							</span>
						) : (
							<span className="node-row__status" />
						)}
						<span className="node-row__label">{node.label}</span>
						{node.detail ? <span className="node-row__detail">{node.detail}</span> : null}
						<Icon name="chevron" className="node-row__go" />
					</Link>
				</li>
			))}
		</ul>
	);
}

export function LinkList({ items }: { items: readonly { readonly key: string; readonly to: string; readonly label: ReactNode; readonly status?: StatusLook; readonly detail?: ReactNode }[] }): ReactNode {
	return (
		<ul className="link-list">
			{items.map((item) => (
				<li key={item.key}>
					{item.status ? (
						<span className={cx("link-list__status", `tone-${item.status.tone}`)} title={item.status.label}>
							<Icon name={item.status.icon} />
						</span>
					) : null}
					<span>
						<Link className="ev-link" to={item.to}>
							{item.label}
						</Link>
						{item.detail ? <span className="link-list__detail"> {item.detail}</span> : null}
					</span>
				</li>
			))}
		</ul>
	);
}


/** The nearest ancestor that scrolls vertically: the item pane on a desktop, the page's content area on a phone. */
function scroller(element: HTMLElement): HTMLElement | undefined {
	for (let parent = element.parentElement; parent; parent = parent.parentElement) {
		const overflow = getComputedStyle(parent).overflowY;
		if ((overflow === "auto" || overflow === "scroll") && parent.scrollHeight > parent.clientHeight) return parent;
	}
	return undefined;
}

/**
 * Scrolls only the pane that holds `element`. `scrollIntoView` would also scroll every ancestor, including ones
 * that clip (`overflow: hidden`), and so shift the whole app out of the window.
 * `start`: the element's top just below the sticky breadcrumbs; `nearest`: only as far as needed to show it.
 */
export function reveal(element: HTMLElement | null | undefined, block: "start" | "nearest" = "start"): void {
	if (!element) return;
	const pane = scroller(element);
	if (!pane) return;
	const box = element.getBoundingClientRect();
	const frame = pane.getBoundingClientRect();
	const crumbs = pane.querySelector<HTMLElement>(":scope > .ws__inner > .crumbs, :scope .crumbs")?.offsetHeight ?? 0;
	const offset = box.top - frame.top;
	if (block === "start") {
		pane.scrollTo({ top: pane.scrollTop + offset - crumbs - 8 });
		return;
	}
	if (offset < 0) pane.scrollTo({ top: pane.scrollTop + offset });
	else if (box.bottom > frame.bottom) pane.scrollTo({ top: pane.scrollTop + box.bottom - frame.bottom });
}
