import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Anchor } from "@eisler/contracts";
import { useFocusRequest } from "../shared/focus.js";
import { useText } from "../shared/load.js";
import { MarkerList, numberMarkers, type ListedMarker } from "../shared/markers.js";
import { Button, CommentOnArtifact, DownloadLink, ErrorMessage, Frame, Loading, Notice, Spacer, ToolbarTitle } from "../shared/ui.js";
import { csvTable, jsonlTable } from "../text/csv.js";
import { DataTable } from "../text/DataTable.js";
import { JsonTree } from "../text/JsonTree.js";
import { renderMarkdown } from "../text/markdown.js";
import { renderMermaid } from "../text/mermaid.js";
import type { ViewerProps, ViewOf } from "../types.js";

type TextView = ViewOf<"markdown" | "text" | "json" | "csv">;
type Format = "markdown" | "mermaid" | "json" | "jsonl" | "csv" | "text";
type TextAnchor = Extract<Anchor, { kind: "text" }>;

const LINE_LIMIT = 5000;
const QUOTE_LIMIT = 500;
/** How much of a quote is used to find it again in the rendered text (rendering may reflow the rest). */
const QUOTE_SEARCH_LENGTH = 48;

const FORMAT_NAMES: Readonly<Record<Format, string>> = { markdown: "Markdown", mermaid: "Diagram", json: "JSON", jsonl: "JSON Lines", csv: "CSV", text: "Text" };

function extensionOf(path: string): string {
	const clean = path.split(/[?#]/)[0] ?? "";
	return (/\.([a-z0-9]+)$/i.exec(clean)?.[1] ?? "").toLowerCase();
}

/** The descriptor kind decides the format, except for file types the contract has no kind for. */
export function formatOf(view: TextView, path: string): Format {
	const extension = extensionOf(path) || extensionOf(view.url);
	if (extension === "mmd" || extension === "mermaid") return "mermaid";
	if (extension === "jsonl" || extension === "ndjson") return "jsonl";
	return view.kind;
}

/** 1-based line of the first occurrence of `quote` (or of its first line) in `source`. */
export function lineOfQuote(source: string, quote: string): number | undefined {
	const firstLine = quote.split("\n")[0] ?? "";
	const exact = source.indexOf(quote);
	const index = exact >= 0 ? exact : firstLine.trim() === "" ? -1 : source.indexOf(firstLine);
	if (index < 0) return undefined;
	let line = 1;
	for (let position = source.indexOf("\n"); position >= 0 && position < index; position = source.indexOf("\n", position + 1)) line += 1;
	return line;
}

function selectionWithin(container: HTMLElement | null): string {
	const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
	if (!container || !selection || selection.isCollapsed || !selection.anchorNode || !container.contains(selection.anchorNode)) return "";
	return selection.toString().trim().slice(0, QUOTE_LIMIT);
}

function elementForAnchor(container: HTMLElement, anchor: TextAnchor): Element | null {
	if (anchor.line !== undefined) {
		const line = container.querySelector(`[data-line="${anchor.line}"]`);
		if (line) return line;
	}
	const needle = anchor.quote?.replace(/\s+/g, " ").trim().slice(0, QUOTE_SEARCH_LENGTH);
	if (!needle) return null;
	const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if ((node.textContent ?? "").replace(/\s+/g, " ").includes(needle)) return node.parentElement;
	}
	return null;
}

/** Markdown, plain text, JSON, JSON Lines, CSV and mermaid diagrams. Select text to comment on it. */
export function TextViewer(props: ViewerProps): ReactNode {
	const view = props.view as TextView;
	const format = formatOf(view, props.entry.path);
	const text = useText(view.url);
	const content = useRef<HTMLDivElement | null>(null);
	const [selected, setSelected] = useState("");
	const [located, setLocated] = useState<TextAnchor | undefined>(undefined);
	const numbered = useMemo(() => numberMarkers(props.markers), [props.markers]);

	const focusKey = useFocusRequest(props.focus, props.focusToken);
	useEffect(() => {
		// A copy, so a repeated request for the same anchor scrolls to it again.
		if (props.focus?.kind === "text") setLocated({ ...props.focus });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [focusKey]);

	const ready = text.status === "ready";
	useEffect(() => {
		if (!located || !ready || !content.current) return;
		const element = elementForAnchor(content.current, located);
		if (!element) return;
		element.scrollIntoView?.({ block: "center" });
		element.classList.add("ev-located");
		return () => element.classList.remove("ev-located");
	}, [located, ready]);

	const listed: ListedMarker[] = numbered.map((item) => {
		const anchor = item.marker.anchor;
		return anchor.kind === "text" ? { ...item, onLocate: () => setLocated({ ...anchor }) } : item;
	});

	const noteSelection = (): void => setSelected(selectionWithin(content.current));
	const commentOnSelection = (): void => {
		if (!props.onAnchor || !selected || text.status !== "ready") return;
		const line = lineOfQuote(text.value, selected);
		props.onAnchor({ kind: "text", quote: selected, ...(line === undefined ? {} : { line }) });
	};

	const toolbar = (
		<>
			<ToolbarTitle title={props.entry.title} detail={FORMAT_NAMES[format]} />
			<Spacer />
			{props.onAnchor ? (
				<Button variant="primary" disabled={!selected} onClick={commentOnSelection} title="Select text in the document, then comment on it">
					Comment on selection
				</Button>
			) : null}
			<CommentOnArtifact onAnchor={props.onAnchor} label="Comment on document" />
			<DownloadLink url={view.url} />
		</>
	);

	return (
		<Frame kind="text" label={props.entry.title} toolbar={toolbar} side={listed.length > 0 ? <MarkerList items={listed} title="Comments and findings" /> : undefined}>
			{text.status === "loading" ? <Loading what="document" /> : null}
			{text.status === "error" ? <ErrorMessage title="The document could not be loaded" error={text.error} /> : null}
			{text.status === "ready" ? (
				<div className="ev-scroll" ref={content} data-format={format} onMouseUp={noteSelection} onKeyUp={noteSelection} onTouchEnd={noteSelection}>
					<Body format={format} source={text.value} url={view.url} />
				</div>
			) : null}
		</Frame>
	);
}

function Body({ format, source, url }: { format: Format; source: string; url: string }): ReactNode {
	switch (format) {
		case "markdown":
			return <Markdown source={source} url={url} />;
		case "mermaid":
			return <Mermaid source={source} />;
		case "json":
			return <JsonBody source={source} />;
		case "jsonl":
			return <JsonLines source={source} url={url} />;
		case "csv":
			return <DataTable table={csvTable(source)} downloadUrl={url} />;
		case "text":
			return <PlainText source={source} url={url} />;
	}
}

function PlainText({ source, url }: { source: string; url?: string }): ReactNode {
	const lines = useMemo(() => source.replace(/\n$/, "").split("\n"), [source]);
	return (
		<>
			{lines.length > LINE_LIMIT ? (
				<Notice>
					Showing the first {LINE_LIMIT.toLocaleString("en")} of {lines.length.toLocaleString("en")} lines.
					{url ? (
						<>
							{" "}
							<a className="ev-link" href={url} download>
								Download the full file
							</a>
						</>
					) : null}
				</Notice>
			) : null}
			<pre className="ev-code">
				{lines.slice(0, LINE_LIMIT).map((line, index) => (
					<span key={index} className="ev-code__line" data-line={index + 1}>
						{line}
						{"\n"}
					</span>
				))}
			</pre>
		</>
	);
}

function Markdown({ source, url }: { source: string; url: string }): ReactNode {
	const host = useRef<HTMLDivElement | null>(null);
	const html = useMemo(() => renderMarkdown(source, url), [source, url]);

	// Fenced ```mermaid blocks are placeholders in the HTML; fill each with its rendered diagram.
	useEffect(() => {
		const container = host.current;
		if (!container) return;
		let cancelled = false;
		for (const block of container.querySelectorAll<HTMLElement>("[data-mermaid]")) {
			const diagram = block.dataset.mermaid ?? "";
			renderMermaid(diagram, container).then(
				(svg) => {
					if (!cancelled) block.innerHTML = svg;
				},
				(error: unknown) => {
					if (!cancelled) block.textContent = `Diagram could not be rendered (${error instanceof Error ? error.message : String(error)}):\n${diagram}`;
				},
			);
		}
		return () => {
			cancelled = true;
		};
	}, [html]);

	return <div className="ev-md" ref={host} dangerouslySetInnerHTML={{ __html: html }} />;
}

function Mermaid({ source }: { source: string }): ReactNode {
	const host = useRef<HTMLDivElement | null>(null);
	const [error, setError] = useState<Error | null>(null);

	useEffect(() => {
		const container = host.current;
		if (!container) return;
		let cancelled = false;
		setError(null);
		renderMermaid(source, container).then(
			(svg) => {
				if (!cancelled) container.innerHTML = svg;
			},
			(failure: unknown) => {
				if (!cancelled) setError(failure instanceof Error ? failure : new Error(String(failure)));
			},
		);
		return () => {
			cancelled = true;
		};
	}, [source]);

	return (
		<>
			{error ? <ErrorMessage title="The diagram could not be rendered" error={error} /> : null}
			<div className="ev-mermaid" ref={host} hidden={error !== null} />
			{error ? <PlainText source={source} /> : null}
		</>
	);
}

function JsonBody({ source }: { source: string }): ReactNode {
	const parsed = useMemo((): { ok: true; value: unknown } | { ok: false; reason: string } => {
		try {
			return { ok: true, value: JSON.parse(source) as unknown };
		} catch (error) {
			return { ok: false, reason: error instanceof Error ? error.message : String(error) };
		}
	}, [source]);
	if (parsed.ok) return <JsonTree value={parsed.value} />;
	return (
		<>
			<Notice tone="warning">This file is not valid JSON ({parsed.reason}). Showing it as text.</Notice>
			<PlainText source={source} />
		</>
	);
}

function JsonLines({ source, url }: { source: string; url: string }): ReactNode {
	const table = useMemo(() => jsonlTable(source), [source]);
	return (
		<>
			{table.invalidLines.length > 0 ? (
				<Notice tone="warning">
					{table.invalidLines.length} line{table.invalidLines.length === 1 ? " is" : "s are"} not valid JSON and {table.invalidLines.length === 1 ? "is" : "are"} not shown (first: line{" "}
					{table.invalidLines[0]}).
				</Notice>
			) : null}
			<DataTable table={table} downloadUrl={url} />
		</>
	);
}
