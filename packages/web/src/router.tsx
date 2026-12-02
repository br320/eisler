import { useEffect, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent, type ReactNode, type Ref } from "react";

/** A small history router: the app has a dozen routes and needs nothing a library would add. */
export interface AppLocation {
	readonly pathname: string;
	readonly search: string;
	/** Without the `#`, URI-decoded; empty when absent. */
	readonly hash: string;
	/** Increases on every navigation made through `navigate` or the back/forward buttons. */
	readonly count: number;
}

const listeners = new Set<() => void>();
function hashOf(): string {
	return safeDecode(window.location.hash.replace(/^#/, ""));
}

let current: AppLocation = { pathname: window.location.pathname, search: window.location.search, hash: hashOf(), count: 0 };

function refresh(): void {
	current = { pathname: window.location.pathname, search: window.location.search, hash: hashOf(), count: current.count + 1 };
	for (const listener of listeners) listener();
}

window.addEventListener("popstate", refresh);

export function navigate(to: string, options: { replace?: boolean } = {}): void {
	if (options.replace) window.history.replaceState(null, "", to);
	else window.history.pushState(null, "", to);
	refresh();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useLocation(): AppLocation {
	return useSyncExternalStore(subscribe, () => current);
}

/**
 * Matches `/projects/:slug/artifacts/*path` against a pathname. `:name` takes one segment, a trailing `*name`
 * takes the rest (possibly empty). Values are URI-decoded.
 */
export function matchRoute(pattern: string, pathname: string): Record<string, string> | undefined {
	const want = pattern.split("/").filter(Boolean);
	const have = pathname.split("/").filter(Boolean);
	const params: Record<string, string> = {};
	for (const [index, part] of want.entries()) {
		if (part.startsWith("*")) {
			params[part.slice(1)] = have.slice(index).map(safeDecode).join("/");
			return params;
		}
		const segment = have[index];
		if (segment === undefined) return undefined;
		if (part.startsWith(":")) params[part.slice(1)] = safeDecode(segment);
		else if (part !== segment) return undefined;
	}
	return have.length === want.length ? params : undefined;
}

function safeDecode(segment: string): string {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
}

function isPlainLeftClick(event: MouseEvent): boolean {
	return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
	to: string;
	children: ReactNode;
	ref?: Ref<HTMLAnchorElement>;
}

/** An ordinary `<a href>` (open in new tab, copy link work) that navigates in place on a plain click. */
export function Link({ to, onClick, children, ...rest }: LinkProps): ReactNode {
	return (
		<a
			href={to}
			onClick={(event) => {
				onClick?.(event);
				if (event.defaultPrevented || !isPlainLeftClick(event) || rest.target) return;
				event.preventDefault();
				navigate(to);
			}}
			{...rest}
		>
			{children}
		</a>
	);
}

/**
 * Scrolls the element named by the address's `#hash` into view once `ready` (its content has loaded), and again on
 * every navigation to it. A link from the review queue or the palette lands on the exact item this way.
 */
export function useScrollToHash(ready: boolean): void {
	const { hash, count } = useLocation();
	useEffect(() => {
		if (!ready || hash === "") return;
		const target = document.getElementById(hash);
		if (!target) return;
		if (target instanceof HTMLDetailsElement) target.open = true;
		scrollToElement(target);
		target.classList.add("is-target");
		const timer = window.setTimeout(() => target.classList.remove("is-target"), 2400);
		return () => window.clearTimeout(timer);
	}, [ready, hash, count]);
}

/** A query parameter of the current address. */
export function useSearchParam(name: string): string | undefined {
	const { search } = useLocation();
	return new URLSearchParams(search).get(name) ?? undefined;
}

/**
 * Scrolls the page's one scroll area (`.content`) so `target` is at its top. Unlike `scrollIntoView`, it never
 * scrolls the frame around it (rail, top bar) when the target is too near the end of the page to reach the top.
 */
export function scrollToElement(target: Element, options: { smooth?: boolean } = {}): void {
	const scroller = target.closest(".content") ?? document.scrollingElement;
	if (!scroller) return;
	const offset = target.getBoundingClientRect().top - (scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top);
	// The target's own `scroll-margin-top` keeps it clear of sticky bars (the reader's round bar).
	const margin = Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 12;
	scroller.scrollTo({ top: scroller.scrollTop + offset - margin, behavior: options.smooth ? "smooth" : "auto" });
}
