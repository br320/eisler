import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { statusRank } from "@eisler/contracts";
import type { RunState, StatusReport } from "@eisler/contracts";
import { api, ApiError, onUnauthorized } from "./api.js";
import { routes } from "./links.js";
import { CommandPalette, PaletteButton } from "./palette.js";
import { Link, matchRoute, useLocation } from "./router.js";
import { ProjectStore, ProjectStoreContext, useProjectLive } from "./store.js";
import { nextTheme, useTheme } from "./theme.js";
import { Button, ErrorPanel, Icon, Loading, RELEASE_STATUS, RUN_STATUS, StatusBadge, cx, formatMoney, useAsync, type IconName } from "./ui.js";
import { usesLibrary } from "./unsettled.js";

const Projects = lazy(() => import("./screens/Projects.js"));
const Home = lazy(() => import("./screens/Home.js"));
const Run = lazy(() => import("./screens/Run.js"));
const Gate = lazy(() => import("./screens/Gate.js"));
const Artifacts = lazy(() => import("./screens/Artifacts.js"));
const Reviews = lazy(() => import("./screens/Reviews.js"));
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
	readonly attention?: boolean;
	/** Only this exact path, not the paths below it (the project home is the prefix of every project screen). */
	readonly exact?: boolean;
}

function NavLink({ item, pathname }: { item: NavItem; pathname: string }): ReactNode {
	const current = pathname === item.to || (item.exact !== true && item.prefix === true && pathname.startsWith(`${item.to}/`));
	return (
		<Link to={item.to} className="rail__link" aria-current={current ? "page" : undefined} title={item.label}>
			<Icon name={item.icon} />
			<span className="rail__label">{item.label}</span>
			{item.attention ? <span className="rail__attention" aria-label="needs you" /> : null}
		</Link>
	);
}

const THEME_LOOK = { system: { icon: "auto", label: "Theme: system" }, light: { icon: "sun", label: "Theme: light" }, dark: { icon: "moon", label: "Theme: dark" } } as const;

interface RailProject {
	readonly slug: string;
	readonly name: string;
	readonly gateOpen: boolean;
	/** Something waits for the owner: the gate or an escalation. */
	readonly needsYou: boolean;
	readonly run?: RunState | undefined;
}

function Rail({ pathname, project, open }: { pathname: string; project?: RailProject | undefined; open: boolean }): ReactNode {
	const [theme, setTheme] = useTheme();
	const top: NavItem[] = [
		{ to: routes.projects(), label: "Projects", icon: "projects" },
		{ to: routes.library(), label: "Library", icon: "library", prefix: true },
		{ to: routes.models(), label: "Models", icon: "wrench" },
	];
	const slug = project?.slug;
	const inProject: NavItem[] =
		slug === undefined
			? []
			: [
					{ to: routes.home(slug), label: "What needs you", icon: "inbox", attention: project?.needsYou, exact: true },
					{ to: routes.gate(slug), label: "Gate", icon: "gate", attention: project?.gateOpen },
					{ to: routes.run(slug), label: "Run timeline", icon: "run" },
					{ to: routes.artifacts(slug), label: "Artifacts", icon: "files", prefix: true },
					{ to: routes.reviews(slug), label: "Checks and reviews", icon: "review" },
					{ to: routes.decisions(slug), label: "Decision log", icon: "log" },
					{ to: routes.analyses(slug), label: "Analyses", icon: "chart", prefix: true },
					{ to: routes.metrics(slug), label: "Capability", icon: "gauge" },
					{ to: routes.feedback(slug), label: "Feedback", icon: "comment" },
					{ to: routes.report(slug), label: "Report", icon: "slides" },
				];
	return (
		<nav id="app-nav" className={cx("rail", open && "rail--open")} aria-label="Main">
			<Link to={routes.projects()} className="rail__brand" title="Eisler">
				<span className="rail__mark" aria-hidden="true">
					E
				</span>
				<span className="rail__label">Eisler</span>
			</Link>
			<PaletteButton className="rail__search" />
			<div className="rail__group">
				{top.map((item) => (
					<NavLink key={item.to} item={item} pathname={pathname} />
				))}
			</div>
			{project ? (
				<div className="rail__group">
					<div className="rail__heading rail__label" title={project.name}>
						{project.name}
					</div>
					{inProject.map((item) => (
						<NavLink key={item.to} item={item} pathname={pathname} />
					))}
				</div>
			) : null}
			<div className="rail__foot">
				<button type="button" className="rail__link" onClick={() => setTheme(nextTheme(theme))} title={`${THEME_LOOK[theme].label} (click to change)`}>
					<Icon name={THEME_LOOK[theme].icon} />
					<span className="rail__label">{THEME_LOOK[theme].label}</span>
				</button>
			</div>
		</nav>
	);
}

/** Narrow screens (below 1024 px) only: the bar that holds the menu button. On wider screens CSS hides it. */
function MobileBar({ title, to, project, navOpen, onMenu }: { title: string; to: string; project?: RailProject | undefined; navOpen: boolean; onMenu: () => void }): ReactNode {
	return (
		<header className="mobilebar">
			<button type="button" className="mobilebar__menu" aria-label="Menu" aria-expanded={navOpen} aria-controls="app-nav" onClick={onMenu}>
				<Icon name="menu" />
			</button>
			<Link to={to} className="mobilebar__title">
				{title}
			</Link>
			<PaletteButton compact className="mobilebar__search" />
			{project?.gateOpen ? (
				<Link to={routes.gate(project.slug)} className="mobilebar__gate">
					<Icon name="gate" /> Gate
				</Link>
			) : null}
		</header>
	);
}

/**
 * Rail, main column and (narrow screens) the menu bar. Below 1024 px the rail is a drawer the menu button opens;
 * it closes when the address changes, on Escape and on a tap outside it.
 */
function Frame({ pathname, project, header, children }: { pathname: string; project?: RailProject; header?: ReactNode; children: ReactNode }): ReactNode {
	const [navOpen, setNavOpen] = useState(false);
	const { search } = useLocation();
	useEffect(() => setNavOpen(false), [pathname]);
	// One scroll area per page: a new page (or a new stage, round or filter in its query) starts at the top, unless the
	// address names a place on the page (`#…`), which the screen scrolls to itself.
	useEffect(() => {
		if (window.location.hash === "") document.querySelector(".content")?.scrollTo({ top: 0 });
	}, [pathname, search]);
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
			<CommandPalette slug={project?.slug} run={project?.run} />
			<MobileBar title={project?.name ?? "Eisler"} to={project ? routes.home(project.slug) : routes.projects()} project={project} navOpen={navOpen} onMenu={() => setNavOpen((open) => !open)} />
			<Rail pathname={pathname} project={project} open={navOpen} />
			{navOpen ? <div className="nav-scrim" aria-hidden="true" onClick={() => setNavOpen(false)} /> : null}
			<div className="app__main">
				{header}
				<main className="content">{children}</main>
			</div>
		</>
	);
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
	return (
		<header className="topbar">
			<Link to={routes.home(slug)} className="topbar__name">
				{live.project?.name ?? slug}
			</Link>
			{run ? <StatusBadge table={RUN_STATUS} status={run.status} /> : null}
			{run?.currentStage ? <span className="ev-muted">Stage: {run.stages.find((stage) => stage.key === run.currentStage)?.title ?? run.currentStage}</span> : null}
			<span className="ev-spacer" />
			{live.connection === "reconnecting" ? (
				<span className="topbar__offline" role="status">
					<Icon name="alert" /> Connection lost — reconnecting
				</span>
			) : null}
			{showLibrary ? <LibraryStatus slug={slug} from={live.versions.records} /> : null}
			{run ? (
				<span className="topbar__cost" title="Model cost of this run so far">
					Cost {formatMoney(run.costUsd)}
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
				<strong>The concept is ready for your decision.</strong> The run waits at the gate until you approve it or send it back.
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
			return <Home slug={slug} />;
		case "run":
			return <Run slug={slug} />;
		case "gate":
			return <Gate slug={slug} />;
		case "artifacts":
			return <Artifacts slug={slug} path={sub} search={search} openCount={count} />;
		case "reviews":
			return <Reviews slug={slug} />;
		case "decisions":
			return <Decisions slug={slug} />;
		case "analyses":
			return <Analyses slug={slug} id={sub === "" ? undefined : sub} />;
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
			project={{ slug, name: live.project?.name ?? slug, gateOpen: live.run?.status === "awaiting-gate", needsYou: live.run?.status === "awaiting-gate" || live.run?.escalation !== undefined, run: live.run }}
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
