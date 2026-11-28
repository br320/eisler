import { StrictMode, useEffect, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Anchor, ArtifactRef } from "@eisler/contracts";
import { checkResult, decisions, review } from "../fixtures/records.js";
import { anchorLabel, ArtifactViewer, CheckResultView, DecisionLogView, ReviewView, type Marker } from "../src/index.js";
import { fixtures, loadAnalysis, type ViewerFixture } from "./fixtures.js";
import "./gallery.css";

type Theme = "system" | "light" | "dark";

const RECORD_VIEWS = [
	{ id: "check", group: "Eisler records", label: "Check result" },
	{ id: "review", group: "Eisler records", label: "Review" },
	{ id: "decisions", group: "Eisler records", label: "Decision log" },
] as const;

const NAV = [...fixtures.map(({ id, group, label }) => ({ id, group, label })), ...RECORD_VIEWS];
const GROUPS = [...new Set(NAV.map((item) => item.group))];

function useHash(): [string, (id: string) => void] {
	const read = (): string => window.location.hash.slice(1) || (NAV[0]?.id ?? "");
	const [id, setId] = useState(read);
	useEffect(() => {
		const onChange = (): void => setId(read());
		window.addEventListener("hashchange", onChange);
		return () => window.removeEventListener("hashchange", onChange);
	}, []);
	return [id, (next) => (window.location.hash = next)];
}

function initialTheme(): Theme {
	const requested = new URLSearchParams(window.location.search).get("theme");
	return requested === "light" || requested === "dark" ? requested : "system";
}

function Gallery(): ReactNode {
	const [id, select] = useHash();
	const [theme, setTheme] = useState<Theme>(initialTheme);
	const [readOnly, setReadOnly] = useState(false);
	const [log, setLog] = useState<string[]>([]);
	const [focus, setFocus] = useState<Anchor | undefined>(undefined);

	useEffect(() => {
		if (theme === "system") delete document.documentElement.dataset.theme;
		else document.documentElement.dataset.theme = theme;
	}, [theme]);
	useEffect(() => setFocus(undefined), [id]);

	const note = (line: string): void => setLog((lines) => [line, ...lines].slice(0, 6));
	const openRef = (at: ArtifactRef): void => note(`open ${at.path}${at.anchor ? ` → ${anchorLabel(at.anchor)}` : ""}`);

	return (
		<div className="gallery">
			<nav className="gallery__nav" aria-label="Fixtures">
				<h1 className="gallery__brand">Eisler viewers</h1>
				{GROUPS.map((group) => (
					<div key={group} className="gallery__group">
						<h2>{group}</h2>
						{NAV.filter((item) => item.group === group).map((item) => (
							<a key={item.id} href={`#${item.id}`} aria-current={item.id === id ? "page" : undefined}>
								{item.label}
							</a>
						))}
					</div>
				))}
				<div className="gallery__group gallery__settings">
					<h2>Settings</h2>
					<label>
						Theme{" "}
						<select value={theme} onChange={(event) => setTheme(event.currentTarget.value as Theme)}>
							<option value="system">System</option>
							<option value="light">Light</option>
							<option value="dark">Dark</option>
						</select>
					</label>
					<label>
						<input type="checkbox" checked={readOnly} onChange={(event) => setReadOnly(event.currentTarget.checked)} /> Read-only (no onAnchor)
					</label>
				</div>
			</nav>
			<main className="gallery__main">
				<div className="gallery__pane" data-fixture={id}>
					<Pane id={id} readOnly={readOnly} focus={focus} onFocus={setFocus} note={note} openRef={openRef} select={select} />
				</div>
				<output className="gallery__log" aria-label="Events from the viewer">
					{log.length === 0 ? <span>Events from the viewer (anchors picked, markers opened) appear here.</span> : log.map((line, index) => <span key={index}>{line}</span>)}
				</output>
			</main>
		</div>
	);
}

interface PaneProps {
	id: string;
	readOnly: boolean;
	focus: Anchor | undefined;
	onFocus: (anchor: Anchor) => void;
	note: (line: string) => void;
	openRef: (at: ArtifactRef) => void;
	select: (id: string) => void;
}

function Pane({ id, readOnly, focus, onFocus, note, openRef }: PaneProps): ReactNode {
	const fixture = fixtures.find((candidate) => candidate.id === id);
	if (id === "check") return <Scroll>{<CheckResultView result={checkResult} onOpenIssue={openRef} />}</Scroll>;
	if (id === "review") return <Scroll>{<ReviewView review={review} onOpenFinding={openRef} />}</Scroll>;
	if (id === "decisions") return <Scroll>{<DecisionLogView entries={decisions} />}</Scroll>;
	if (!fixture) return <p className="gallery__empty">No fixture named “{id}”.</p>;
	return <FixtureViewer fixture={fixture} readOnly={readOnly} focus={focus} onFocus={onFocus} note={note} />;
}

function Scroll({ children }: { children: ReactNode }): ReactNode {
	return <div className="gallery__scroll">{children}</div>;
}

function FixtureViewer({ fixture, readOnly, focus, onFocus, note }: { fixture: ViewerFixture } & Pick<PaneProps, "readOnly" | "focus" | "onFocus" | "note">): ReactNode {
	const markers = useMemo<Marker[] | undefined>(
		() =>
			fixture.markers?.map((marker) => ({
				...marker,
				onOpen: () => {
					note(`marker ${marker.id} opened → focus ${anchorLabel(marker.anchor)}`);
					onFocus(marker.anchor);
				},
			})),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[fixture],
	);
	return (
		<ArtifactViewer
			entry={fixture.entry}
			view={fixture.view}
			markers={markers}
			focus={focus}
			onAnchor={readOnly ? undefined : (anchor) => note(`anchor ${JSON.stringify(anchor)} — ${anchorLabel(anchor)}`)}
			loaders={{ analysis: loadAnalysis }}
			onOpenSource={(source) => note(`open source ${source.document}${source.page ? ` p. ${source.page}` : ""}`)}
		/>
	);
}

const host = document.getElementById("gallery");
if (!host) throw new Error("index.html has no #gallery element");
createRoot(host).render(
	<StrictMode>
		<Gallery />
	</StrictMode>,
);
