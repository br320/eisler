import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent, type ReactNode, type Ref } from "react";

/** A small history router: the app has a dozen routes and needs nothing a library would add. */
export interface AppLocation {
	readonly pathname: string;
	readonly search: string;
	/** Increases on every navigation made through `navigate` or the back/forward buttons. */
	readonly count: number;
}

const listeners = new Set<() => void>();
let current: AppLocation = { pathname: window.location.pathname, search: window.location.search, count: 0 };

function refresh(): void {
	current = { pathname: window.location.pathname, search: window.location.search, count: current.count + 1 };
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
