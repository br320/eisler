import { Component, type ButtonHTMLAttributes, type ErrorInfo, type ReactNode } from "react";
import type { Anchor } from "@eisler/contracts";
import { LoadError } from "./load.js";

export function cx(...names: (string | false | null | undefined)[]): string {
	return names.filter(Boolean).join(" ");
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	/** Toggle state; renders `aria-pressed`. */
	pressed?: boolean;
	variant?: "default" | "primary" | "quiet";
}

export function Button({ pressed, variant = "default", className, type = "button", ...rest }: ButtonProps): ReactNode {
	return (
		<button
			type={type}
			aria-pressed={pressed}
			className={cx("ev-button", variant !== "default" && `ev-button--${variant}`, className)}
			{...rest}
		/>
	);
}

/** The outer shell every viewer shares: toolbar, main pane, optional side panel. */
export function Frame(props: { kind: string; label: string; toolbar?: ReactNode; side?: ReactNode; children: ReactNode }): ReactNode {
	return (
		<section className="ev-root ev-viewer" data-viewer={props.kind} aria-label={props.label}>
			{props.toolbar ? <header className="ev-toolbar">{props.toolbar}</header> : null}
			<div className="ev-body">
				<div className="ev-main">{props.children}</div>
				{props.side ? <aside className="ev-side">{props.side}</aside> : null}
			</div>
		</section>
	);
}

export function ToolbarTitle({ title, detail }: { title: string; detail?: string }): ReactNode {
	return (
		<div className="ev-toolbar__title">
			<span className="ev-toolbar__name">{title}</span>
			{detail ? <span className="ev-toolbar__detail">{detail}</span> : null}
		</div>
	);
}

export function Spacer(): ReactNode {
	return <span className="ev-spacer" />;
}

export function Loading({ what }: { what: string }): ReactNode {
	return (
		<div className="ev-message" role="status">
			<span className="ev-spinner" aria-hidden="true" />
			<span>Loading {what}…</span>
		</div>
	);
}

/** A failure the user can act on: what failed, and the URL when a fetch was involved. */
export function ErrorMessage({ title, error, children }: { title: string; error?: Error | string; children?: ReactNode }): ReactNode {
	const url = error instanceof LoadError ? error.url : undefined;
	const detail = error instanceof Error ? error.message : error;
	return (
		<div className="ev-message ev-message--error" role="alert">
			<strong className="ev-message__title">{title}</strong>
			{detail ? <span className="ev-message__detail">{detail}</span> : null}
			{url ? (
				<a className="ev-link" href={url} target="_blank" rel="noreferrer">
					Open the file directly
				</a>
			) : null}
			{children}
		</div>
	);
}

export function Notice({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "warning" }): ReactNode {
	return <div className={cx("ev-notice", tone === "warning" && "ev-notice--warning")}>{children}</div>;
}

export type Tone = "error" | "warning" | "ok" | "info" | "neutral" | "accent";

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }): ReactNode {
	return <span className={`ev-badge ev-badge--${tone}`}>{children}</span>;
}

export function DownloadLink({ url, children }: { url: string; children?: ReactNode }): ReactNode {
	return (
		<a className="ev-button" href={url} download>
			{children ?? "Download"}
		</a>
	);
}

/** Toolbar button for viewers whose only anchor is the whole artifact. */
export function CommentOnArtifact({ onAnchor, label = "Comment" }: { onAnchor?: (anchor: Anchor) => void; label?: string }): ReactNode {
	if (!onAnchor) return null;
	return (
		<Button variant="primary" onClick={() => onAnchor({ kind: "artifact" })} title="Leave feedback on this artifact as a whole">
			{label}
		</Button>
	);
}

interface BoundaryProps {
	what: string;
	children: ReactNode;
}

/** Keeps a viewer that throws while rendering from blanking the pane. */
export class ViewerBoundary extends Component<BoundaryProps, { error: Error | null }> {
	override state: { error: Error | null } = { error: null };

	static getDerivedStateFromError(error: unknown): { error: Error } {
		return { error: error instanceof Error ? error : new Error(String(error)) };
	}

	override componentDidCatch(error: Error, info: ErrorInfo): void {
		console.error(`[eisler viewers] ${this.props.what} failed to render`, error, info.componentStack);
	}

	override render(): ReactNode {
		if (!this.state.error) return this.props.children;
		return (
			<section className="ev-root ev-viewer" data-viewer="error">
				<ErrorMessage title={`${this.props.what} could not be displayed`} error={this.state.error} />
			</section>
		);
	}
}
