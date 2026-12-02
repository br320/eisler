import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { statusRank } from "@eisler/contracts";
import type { StatusReport } from "@eisler/contracts";
import { api, ApiError, onUnauthorized } from "./api.js";
import { routes } from "./links.js";
import { Link, matchRoute, navigate, useLocation } from "./router.js";
import { ProjectStore, ProjectStoreContext, useProjectLive } from "./store.js";
import { nextTheme, useTheme } from "./theme.js";
import { Button, ErrorPanel, Icon, Loading, RELEASE_STATUS, RUN_STATUS, StatusBadge, cx, formatMoney, useAsync, type IconName } from "./ui.js";
import { usesLibrary } from "./unsettled.js";

const Projects = lazy(() => import("./screens/Projects.js"));
const Overview = lazy(() => import("./screens/Overview.js"));
const Stage = lazy(() => import("./screens/Stage.js"));
const AnalysisReader = lazy(() => import("./screens/AnalysisReader.js"));
const Run = lazy(() => import("./screens/Run.js"));
const Gate = lazy(() => import("./screens/Gate.js"));
const Artifacts = lazy(() => import("./screens/Artifacts.js"));
const Decisions = lazy(() => import("./screens/Decisions.js"));
const Analyses = lazy(() => import("./screens/Analyses.js"));
const Metrics = lazy(() => import("./screens/Metrics.js"));
const FeedbackScreen = lazy(() => import("./screens/Feedback.js"));
const Report = lazy(() => import("./screens/Report.js"));
const Transcript = lazy(() => import("./screens/Transcript.js"));
const Library = lazy(() => import("./screens/Library.js"));
const Models = lazy(() => import("./screens/Models.js"));

interface NavItem {
	readonly to: string;
	readonly label: string;
	readonly icon: IconName;
	/** Pathnames under `to` belong to this item too. */
	readonly prefix?: boolean;
	/** Other pathname prefixes that belong to this item (a stage page belongs to the overview). */
	readonly also?: readonly string[];
	readonly attention?: boolean;
}

function isCurrent(item: NavItem, pathname: string): boolean {
	if (pathname === item.to) return true;
	if (item.prefix === true && pathname.startsWith(`${item.to}/`)) return true;
	return (item.also ?? []).some((prefix) => pathname.startsWith(prefix));
}

function NavLink({ item, pathname }: { item: NavItem; pathname: string }): ReactNode {
	return (
		<Link to={item.to} className="rail__link" aria-current={isCurrent(item, pathname) ? "page" : undefined} title={item.label}>
			<Icon name={item.icon} />
			<span className="rail__label">{item.label}</span>
			{item.attention ? <span className="rail__attention" aria-label="needs you" /> : null}
		</Link>
	);
}

const THEME_LOOK = { system: { icon: "auto", label: "Theme: system" }, light: { icon: "sun", label: "Theme: light" }, dark: { icon: "moon", label: "Theme: dark" } } as const;

/** The Android app adds `EislerAndroid/<version>` to its WebView's user agent; it needs no download link. */
const inAndroidApp = (): boolean => typeof navigator !== "undefined" && navigator.userAgent.includes("EislerAndroid/");

interface RailProject {
	readonly slug: string;
	readonly name: string;
	readonly gateOpen: boolean;
}

function globalItems(): NavItem[] {
	return [
		{ to: routes.projects(), label: "Projects", icon: "projects" },
		{ to: routes.library(), label: "Library", icon: "library", prefix: true },
		{ to: routes.models(), label: "Models", icon: "wrench" },
	];
}

/**
 * One way to each thing. Checks, reviews and conversations live on the stage pages the overview opens, so the
 * project's navigation lists only the places that are not part of a stage.
 */
function projectItems(project: RailProject): NavItem[] {
	const slug = project.slug;
	const base = routes.overview(slug);
	return [
		{ to: base, label: "Overview", icon: "overview", also: [`${base}/stages/`] },
		{ to: routes.gate(slug), label: "Gate", icon: "gate", attention: project.gateOpen },
		{ to: routes.live(slug), label: "Live activity", icon: "run", also: [`${base}/agents/`] },
		{ to: routes.artifacts(slug), label: "Artifacts", icon: "files", prefix: true },
		{ to: routes.analyses(slug), label: "Analyses", icon: "chart", prefix: true },
		{ to: routes.decisions(slug), label: "Decision log", icon: "log" },
		{ to: routes.feedback(slug), label: "Feedback", icon: "comment" },
		{ to: routes.report(slug), label: "Report", icon: "slides" },
		{ to: routes.metrics(slug), label: "Cost and capability", icon: "gauge" },
	];
}

function Rail({ pathname, project, open, onClose }: { pathname: string; project?: RailProject | undefined; open: boolean; onClose: () => void }): ReactNode {
	const [theme, setTheme] = useTheme();
	return (
		<nav id="app-nav" className={cx("rail", open && "rail--open")} aria-label="Main">
			<div className="rail__top">
				<Link to={routes.projects()} className="rail__brand" title="Eisler">
					<span className="rail__mark" aria-hidden="true">
						E
					</span>
					<span className="rail__label">Eisler</span>
				</Link>
				<button type="button" className="rail__close" aria-label="Close the menu" onClick={onClose}>
					<Icon name="cross" />
				</button>
			</div>
			{project ? (
				<div className="rail__group">
					<div className="rail__heading rail__label" title={project.name}>
						{project.name}
					</div>
					{projectItems(project).map((item) => (
						<NavLink key={item.to} item={item} pathname={pathname} />
					))}
				</div>
			) : null}
			<div className="rail__group">
				{project ? <div className="rail__heading rail__label">Eisler</div> : null}
				{globalItems().map((item) => (
					<NavLink key={item.to} item={item} pathname={pathname} />
				))}
			</div>
			<div className="rail__foot">
				{inAndroidApp() ? null : (
					<a href="/eisler.apk" download="eisler.apk" className="rail__link" title="Get the Android app (needs Tailscale on the phone)">
						<Icon name="download" />
						<span className="rail__label">Get the Android app</span>
					</a>
				)}
				<button type="button" className="rail__link" onClick={() => setTheme(nextTheme(theme))} title={`${THEME_LOOK[theme].label} (click to change)`}>
					<Icon name={THEME_LOOK[theme].icon} />
					<span className="rail__label">{THEME_LOOK[theme].label}</span>
				</button>
			</div>
		</nav>
	);
}

/** Where the phone's back button goes: the page this one was opened from in the app's own hierarchy. */
export function parentOf(pathname: string): { to: string; label: string } | undefined {
	const library = matchRoute("/library/*rest", pathname);
	if (library?.rest) return { to: routes.library(), label: "Library" };
	const project = matchRoute("/projects/:slug/*rest", pathname);
	if (!project?.slug) return undefined;
	const slug = project.slug;
	const [section = "", next = ""] = (project.rest ?? "").split("/");
	if (section === "") return { to: routes.projects(), label: "Projects" };
	if (section === "analyses" && next !== "") return { to: routes.analyses(slug), label: "Analyses" };
	if (section === "artifacts" && next !== "") return { to: routes.artifacts(slug), label: "Artifacts" };
	if (section === "agents") return { to: routes.live(slug), label: "Live activity" };
	return { to: routes.overview(slug), label: "Overview" };
}

/** Narrow screens (below 1024 px) only: the app bar. A back arrow to the parent page, and the place's name. */
function MobileBar({ pathname, title }: { pathname: string; title: string }): ReactNode {
	const parent = parentOf(pathname);
	return (
		<header className="mobilebar">
			{parent ? (
				<Link to={parent.to} className="mobilebar__back" aria-label={`Back to ${parent.label}`}>
					<Icon name="back" />
				</Link>
			) : (
				<Link to={routes.projects()} className="mobilebar__brand" aria-label="Eisler: projects">
					<span className="rail__mark" aria-hidden="true">
						E
					</span>
				</Link>
			)}
			<span className="mobilebar__title">{title}</span>
		</header>
	);
}

/** Narrow screens only: the bottom navigation. Four places and More, which opens the full menu as a sheet. */
function TabBar({ pathname, project, moreOpen, onMore }: { pathname: string; project?: RailProject | undefined; moreOpen: boolean; onMore: () => void }): ReactNode {
	const items = project ? projectItems(project).slice(0, 4) : globalItems();
	const shortLabel: Readonly<Record<string, string>> = { "Live activity": "Live" };
	const anyCurrent = items.some((item) => isCurrent(item, pathname));
	return (
		<nav className="tabbar" aria-label="Sections">
			{items.map((item) => (
				<Link key={item.to} to={item.to} className="tabbar__item" aria-current={isCurrent(item, pathname) ? "page" : undefined}>
					<span className="tabbar__icon">
						<Icon name={item.icon} />
						{item.attention ? <span className="tabbar__dot" aria-label="needs you" /> : null}
					</span>
					<span className="tabbar__label">{shortLabel[item.label] ?? item.label}</span>
				</Link>
			))}
			<button type="button" className="tabbar__item" aria-expanded={moreOpen} aria-controls="app-nav" aria-current={!anyCurrent && !moreOpen ? "page" : undefined} onClick={onMore}>
				<span className="tabbar__icon">
					<Icon name="menu" />
				</span>
				<span className="tabbar__label">More</span>
			</button>
		</nav>
	);
}

/**
 * Rail, main column and, on narrow screens, the app bar and the bottom navigation. Below 1024 px the rail is a
 * sheet that More opens; it closes when the address changes, on Escape and on a tap outside it.
 */
function Frame({ pathname, project, header, children }: { pathname: string; project?: RailProject; header?: ReactNode; children: ReactNode }): ReactNode {
	const [navOpen, setNavOpen] = useState(false);
	useEffect(() => setNavOpen(false), [pathname]);
	useEffect(() => {
		if (!navOpen) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") setNavOpen(false);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [navOpen]);
	return (
		<>
			<MobileBar pathname={pathname} title={project?.name ?? "Eisler"} />
			<Rail pathname={pathname} project={project} open={navOpen} onClose={() => setNavOpen(false)} />
			{navOpen ? <div className="nav-scrim" aria-hidden="true" onClick={() => setNavOpen(false)} /> : null}
			<div className="app__main">
				{header}
				<main className="content">{children}</main>
			</div>
			<TabBar pathname={pathname} project={project} moreOpen={navOpen} onMore={() => setNavOpen((open) => !open)} />
		</>
	);
}

/** An old address whose screen another one replaced: goes there, without leaving the old one in the history. */
function Redirect({ to }: { to: string }): ReactNode {
	useEffect(() => navigate(to, { replace: true }), [to]);
	return null;
}

function TokenHint(): ReactNode {
	return (
		<div className="ev-message token-hint" role="alert">
			<strong className="ev-message__title">Open the link with your access token</strong>
			<span>
				This Eisler server only answers a browser that has opened its access link once. Open the address that ends in <code>?token=…</code> (it is printed when the
				server starts, and <code>eislerctl</code> shows it); after that this page works by itself.
			</span>
			<Button onClick={() => window.location.reload()}>Try again</Button>
		</div>
	);
}

/** What the library badge's tooltip says about the design's library items. */
function libraryTitle(report: StatusReport): string {
	const worst = report.parts.filter((part) => statusRank(part.lowest) === statusRank(report.overall)).length;
	const parts = [`Lowest release status of everything the design uses (${worst} part${worst === 1 ? "" : "s"} at this level)`];
	const unsettled = report.unsettled ?? [];
	if (unsettled.length > 0) parts.push(`${unsettled.length} item${unsettled.length === 1 ? " needs" : "s need"} an in-person check: ${unsettled.map((item) => item.name).join(", ")}`);
	if (report.waivers?.length) parts.push(`${report.waivers.length} item(s) accepted by the owner for this design: ${report.waivers.map((waiver) => `${waiver.name} (${waiver.reason})`).join("; ")}`);
	return parts.join("; ");
}

/** Lowest library status of the design, shown once the library stage has started. */
function LibraryStatus({ slug, from }: { slug: string; from: number }): ReactNode {
	const state = useAsync(() => api.statusReport(slug), [slug, from]);
	if (state.data) return <StatusBadge table={RELEASE_STATUS} status={state.data.overall} prefix="Library:" title={libraryTitle(state.data)} />;
	if (state.error) return <span className="ev-muted" title={state.error instanceof Error ? state.error.message : undefined}>Library status unavailable</span>;
	return null;
}

function TopBar({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const run = live.run;
	const showLibrary = usesLibrary(run);
	const stage = run?.stages.find((candidate) => candidate.key === run.currentStage);
	return (
		<header className="topbar">
			<Link to={routes.overview(slug)} className="topbar__name">
				{live.project?.name ?? slug}
			</Link>
			{run ? <StatusBadge table={RUN_STATUS} status={run.status} /> : null}
			{stage ? (
				<>
					<span className="topbar__sep" aria-hidden="true" />
					<span className="topbar__stage">
						<Link to={routes.stage(slug, stage.key)}>{stage.title}</Link>
					</span>
				</>
			) : null}
			<span className="ev-spacer" />
			{live.connection === "reconnecting" ? (
				<span className="topbar__offline" role="status">
					<Icon name="alert" /> Connection lost — reconnecting
				</span>
			) : null}
			{showLibrary ? <LibraryStatus slug={slug} from={live.versions.records} /> : null}
			{run ? (
				<span className="topbar__cost" title="Model cost of this run so far">
					Cost <strong>{formatMoney(run.costUsd)}</strong>
				</span>
			) : null}
		</header>
	);
}

function GateBanner({ slug }: { slug: string }): ReactNode {
	const { run } = useProjectLive();
	if (run?.status !== "awaiting-gate") return null;
	return (
		<div className="banner" role="status">
			<Icon name="person" />
			<span>
				<strong>The concept is ready for your decision.</strong>
				<span className="hide-phone"> The run waits at the gate until you approve it or send it back.</span>
			</span>
			<Link to={routes.gate(slug)} className="ev-button ev-button--primary">
				Open the gate
			</Link>
		</div>
	);
}

function ProjectScreen({ slug, rest, search, count }: { slug: string; rest: string; search: string; count: number }): ReactNode {
	const [section = "", ...tail] = rest.split("/");
	const sub = tail.join("/");
	switch (section) {
		case "":
			return <Overview slug={slug} />;
		case "live":
			return <Run slug={slug} />;
		case "stages":
			return <Stage slug={slug} rest={sub} search={search} />;
		case "gate":
			return <Gate slug={slug} />;
		case "artifacts":
			return <Artifacts slug={slug} path={sub} search={search} openCount={count} />;
		case "reviews":
			// Checks and reviews moved to each stage's page; the overview leads to them.
			return <Redirect to={routes.overview(slug)} />;
		case "decisions":
			return <Decisions slug={slug} />;
		case "analyses":
			return sub === "" ? <Analyses slug={slug} id={undefined} /> : <AnalysisReader slug={slug} id={sub} search={search} />;
		case "metrics":
			return <Metrics slug={slug} />;
		case "feedback":
			return <FeedbackScreen slug={slug} />;
		case "report":
			return <Report slug={slug} />;
		case "agents":
			return <Transcript slug={slug} conversation={Number.parseInt(sub, 10)} />;
		default:
			return <NotFound />;
	}
}

function NotFound(): ReactNode {
	return (
		<div className="ev-message">
			<strong className="ev-message__title">There is no page at this address</strong>
			<Link to={routes.projects()} className="ev-link">
				Go to the projects
			</Link>
		</div>
	);
}

function ProjectLayout({ slug, rest, search, count, pathname }: { slug: string; rest: string; search: string; count: number; pathname: string }): ReactNode {
	const store = useMemo(() => new ProjectStore(slug), [slug]);
	const [error, setError] = useState<unknown>();
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		let current = true;
		setError(undefined);
		Promise.all([api.getProject(slug), api.listFeedback(slug)]).then(
			([response, feedback]) => {
				if (!current) return;
				store.setProject(response.project, response.run);
				store.setFeedback(feedback.feedback);
				store.open();
			},
			(failure: unknown) => current && setError(failure),
		);
		return () => {
			current = false;
			store.close();
		};
	}, [slug, store, attempt]);

	// A project that does not exist has no screens: offering its navigation would only lead to more errors.
	if (error instanceof ApiError && error.code === "not_found") {
		return (
			<Frame pathname={pathname}>
				<ErrorPanel title={`There is no project "${slug}"`} error={error} onRetry={() => setAttempt((value) => value + 1)} />
			</Frame>
		);
	}

	return (
		<ProjectStoreContext.Provider value={store}>
			<ProjectFrame slug={slug} pathname={pathname}>
				{error ? (
					<ErrorPanel title="Could not load the project" error={error} onRetry={() => setAttempt((value) => value + 1)} />
				) : (
					<ProjectBody slug={slug} rest={rest} search={search} count={count} />
				)}
			</ProjectFrame>
		</ProjectStoreContext.Provider>
	);
}

function ProjectFrame({ slug, pathname, children }: { slug: string; pathname: string; children: ReactNode }): ReactNode {
	const live = useProjectLive();
	const onGate = pathname === routes.gate(slug);
	return (
		<Frame
			pathname={pathname}
			project={{ slug, name: live.project?.name ?? slug, gateOpen: live.run?.status === "awaiting-gate" }}
			header={
				<>
					<TopBar slug={slug} />
					{onGate ? null : <GateBanner slug={slug} />}
				</>
			}
		>
			{children}
		</Frame>
	);
}

function ProjectBody(props: { slug: string; rest: string; search: string; count: number }): ReactNode {
	const live = useProjectLive();
	if (!live.run) return <Loading what="the project" />;
	return (
		<Suspense fallback={<Loading what="the screen" />}>
			<ProjectScreen {...props} />
		</Suspense>
	);
}

export function App(): ReactNode {
	const { pathname, search, count } = useLocation();
	const [unauthorized, setUnauthorized] = useState(false);
	useEffect(() => onUnauthorized(() => setUnauthorized(true)), []);

	const project = matchRoute("/projects/:slug/*rest", pathname);
	let body: ReactNode;
	if (unauthorized) {
		body = (
			<Frame pathname={pathname}>
				<TokenHint />
			</Frame>
		);
	} else if (project?.slug !== undefined) {
		body = <ProjectLayout key={project.slug} slug={project.slug} rest={project.rest ?? ""} search={search} count={count} pathname={pathname} />;
	} else {
		const library = pathname === "/library" ? { rest: "" } : matchRoute("/library/*rest", pathname);
		body = (
			<Frame pathname={pathname}>
				<Suspense fallback={<Loading what="the screen" />}>{pathname === "/" ? <Projects /> : pathname === routes.models() ? <Models /> : library ? <Library rest={library.rest ?? ""} /> : <NotFound />}</Suspense>
			</Frame>
		);
	}
	return <div className={cx("ev-root", "app")}>{body}</div>;
}
