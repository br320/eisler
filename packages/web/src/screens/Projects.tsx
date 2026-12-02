import { useState, type ReactNode } from "react";
import type { HealthResponse, ProjectResponse, ProjectSummary } from "@eisler/contracts";
import { api } from "../api.js";
import { routes } from "../links.js";
import { Link, navigate } from "../router.js";
import { Async, Badge, Button, Empty, ErrorPanel, Field, Icon, PageHeader, RUN_STATUS, StatusBadge, formatAge, formatMoney, useAsync } from "../ui.js";

type Health = HealthResponse;

/** How the models in use are authorised, in the words the Models page uses. */
function modelsVia(health: Health): string {
	const via = health.modelsVia ?? [];
	if (via.length === 0) return "configured";
	return via.map((kind) => (kind === "subscription" ? "Claude subscription" : "API key from environment")).join(" + ");
}

const runBlockers = (health: Health | undefined): readonly string[] => health?.modelProblems ?? [];

function HealthStrip({ health }: { health: Health }): ReactNode {
	const blockers = runBlockers(health);
	return (
		<div className="health" aria-label="Server health">
			<Badge tone={health.kicad.available ? "ok" : "error"} icon={health.kicad.available ? "check" : "cross"}>
				KiCad {health.kicad.available ? (health.kicad.version ?? "available") : "not available"}
			</Badge>
			<Badge tone={health.ngspice.available ? "ok" : "warning"} icon={health.ngspice.available ? "check" : "alert"}>
				ngspice {health.ngspice.available ? (health.ngspice.version ?? "available") : "not available"}
			</Badge>
			<Link to={routes.models()} className="health__link" title={blockers.length > 0 ? `${blockers.join("\n")}\nOpen the Models page to sign in` : "Open the Models page"}>
				{blockers.length > 0 ? (
					<Badge tone="error" icon="cross">
						Models not configured
					</Badge>
				) : (
					<Badge
						tone={health.models === "configured" ? "ok" : "warning"}
						icon={health.models === "configured" ? "check" : "alert"}
						title={health.models === "faux" ? "Agents answer from a script: this is the demo, and its runs are rehearsals" : undefined}
					>
						Models: {health.models === "configured" ? modelsVia(health) : "scripted (demo)"}
					</Badge>
				)}
			</Link>
			<span className="ev-muted">Eisler {health.version}</span>
		</div>
	);
}

/** A project that exists but whose run did not start: say so and let the owner start it (which reports why). */
function NotStarted({ created }: { created: ProjectResponse }): ReactNode {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const slug = created.project.slug;

	async function start(): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			await api.startRun(slug);
			navigate(routes.run(slug));
		} catch (failure) {
			setError(failure);
			setBusy(false);
		}
	}

	return (
		<div className="notice-block" role="alert">
			<p>
				<strong>“{created.project.name}” was created, but its run did not start.</strong> The run is {created.run.status}
				{created.run.detail ? `: ${created.run.detail}` : "."}
			</p>
			{error ? <ErrorPanel compact title="The run could not be started" error={error} /> : null}
			<div className="row">
				<Button variant="primary" busy={busy} onClick={() => void start()}>
					Start
				</Button>
				<Link className="ev-link" to={routes.run(slug)}>
					Open the project
				</Link>
			</div>
		</div>
	);
}

/** Shown instead of a start that the server would refuse: what is missing, in the server's own words. */
function ModelsNotConfigured({ blockers }: { blockers: readonly string[] }): ReactNode {
	return (
		<div className="notice-block" role="alert">
			<p>
				<strong>Models are not configured, so a design run cannot start.</strong> Sign in with your Claude subscription on the Models page; nothing has to be restarted.
			</p>
			<ul>
				{blockers.map((blocker) => (
					<li key={blocker}>{blocker}</li>
				))}
			</ul>
			<div className="row">
				<Link className="ev-button ev-button--primary" to={routes.models()}>
					Set up models
				</Link>
			</div>
		</div>
	);
}

function NewProject({ onCreated, blockers }: { onCreated: () => void; blockers: readonly string[] }): ReactNode {
	const [name, setName] = useState("");
	const [brief, setBrief] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const [notStarted, setNotStarted] = useState<ProjectResponse>();
	const ready = name.trim() !== "" && brief.trim() !== "";

	async function create(): Promise<void> {
		setBusy(true);
		setError(undefined);
		setNotStarted(undefined);
		try {
			const created = await api.createProject({ name: name.trim(), brief, start: true });
			if (created.run.status === "running") {
				navigate(routes.run(created.project.slug));
				return;
			}
			setNotStarted(created);
			onCreated();
		} catch (failure) {
			setError(failure);
		}
		setBusy(false);
	}

	return (
		<section className="section new-project" aria-labelledby="new-project">
			<div className="new-project__head">
				<h2 id="new-project" className="section__title">
					New project
				</h2>
				<p className="ev-muted">Describe the board; Eisler takes it from there.</p>
			</div>
			<form
				className="stack"
				onSubmit={(event) => {
					event.preventDefault();
					if (ready) void create();
				}}
			>
				<Field label="Name">
					<input id="new-project-name" className="ev-input" value={name} onChange={(event) => setName(event.target.value)} placeholder="USB-PD source" />
				</Field>
				<Field label="Brief" hint="Loose is fine. Eisler derives the specification, marks every assumption, and asks you to confirm them once, at the gate.">
					<textarea
						className="ev-input textarea textarea--brief"
						rows={10}
						value={brief}
						onChange={(event) => setBrief(event.target.value)}
						placeholder="Describe what you want, as you would to a design engineer: what it does, what it connects to, what it may cost, where it has to fit."
					/>
				</Field>
				{blockers.length > 0 ? <ModelsNotConfigured blockers={blockers} /> : null}
				{error ? <ErrorPanel compact title="The project was not created" error={error} /> : null}
				{notStarted ? <NotStarted created={notStarted} /> : null}
				<div className="row">
					<Button type="submit" variant="primary" busy={busy} disabled={!ready || blockers.length > 0}>
						Create and start
					</Button>
				</div>
			</form>
		</section>
	);
}

/** What a project row shows beyond the summary: the current stage's title and the cost so far, when they load. */
interface RunFacts {
	readonly stageTitle?: string;
	readonly costUsd?: number;
}

async function runFacts(projects: readonly ProjectSummary[]): Promise<ReadonlyMap<string, RunFacts>> {
	const entries = await Promise.all(
		projects.map(async (project): Promise<[string, RunFacts]> => {
			try {
				const { run } = await api.getProject(project.slug);
				return [project.slug, { stageTitle: run.stages.find((stage) => stage.key === run.currentStage)?.title, costUsd: run.costUsd }];
			} catch {
				// The row still shows everything the list itself says; only these two extras are missing.
				return [project.slug, {}];
			}
		}),
	);
	return new Map(entries);
}

function ProjectCard({ project, facts }: { project: ProjectSummary; facts: RunFacts | undefined }): ReactNode {
	const waiting = project.status === "awaiting-gate";
	return (
		<li>
			<Link className={waiting ? "proj proj--attention" : "proj"} to={routes.run(project.slug)}>
				<span className="proj__main">
					<span className="proj__name">{project.name}</span>
					<span className="proj__stage">
						{facts?.stageTitle ?? project.currentStage ?? "Not started"}
					</span>
				</span>
				<span className="proj__side">
					<StatusBadge table={RUN_STATUS} status={project.status} />
					<span className="proj__facts">
						{facts?.costUsd !== undefined ? <span className="proj__cost">{formatMoney(facts.costUsd)}</span> : null}
						<span title={project.updatedAt}>{formatAge(project.updatedAt)}</span>
					</span>
				</span>
				<Icon name="chevron" className="proj__go" />
			</Link>
		</li>
	);
}

function ProjectList({ projects }: { projects: readonly ProjectSummary[] }): ReactNode {
	const sorted = [...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	const facts = useAsync(() => runFacts(sorted), [sorted.map((project) => `${project.slug}@${project.updatedAt}`).join("|")]);
	return (
		<ul className="proj-list" aria-label="Projects">
			{sorted.map((project) => (
				<ProjectCard key={project.slug} project={project} facts={facts.data?.get(project.slug)} />
			))}
		</ul>
	);
}

/** Takes the owner to the form (on a phone it sits below the list) and puts the cursor in its first field. */
function focusNewProject(): void {
	const field = document.getElementById("new-project-name");
	field?.scrollIntoView({ block: "center", behavior: "smooth" });
	field?.focus({ preventScroll: true });
}

export default function Projects(): ReactNode {
	const projects = useAsync(() => api.listProjects(), []);
	const health = useAsync(() => api.health(), []);
	const count = projects.data?.projects.length;
	return (
		<div className="page projects-page">
			<PageHeader
				title="Projects"
				lead="Each project runs from a brief to manufacturing files, and stops for you once: at the gate after the concept."
				meta={health.data ? <HealthStrip health={health.data} /> : undefined}
				actions={
					count !== undefined && count > 0 ? (
						<Button variant="primary" onClick={focusNewProject}>
							<Icon name="play" /> New project
						</Button>
					) : undefined
				}
			/>
			{health.error ? <ErrorPanel compact title="Server health is unknown" error={health.error} onRetry={health.reload} /> : null}
			<div className="projects">
				<section className="projects__list" aria-labelledby="project-list">
					<h2 id="project-list" className="projects__heading">
						Your projects {count ? <span className="ev-count">{count}</span> : null}
					</h2>
					<Async state={projects} what="the projects">
						{(data) =>
							data.projects.length === 0 ? (
								<Empty title="No projects yet" icon="projects">
									Write a brief in the form; the project appears here as soon as it is created, and its run starts right away.
								</Empty>
							) : (
								<ProjectList projects={data.projects} />
							)
						}
					</Async>
				</section>
				<div className="projects__new">
					<NewProject blockers={runBlockers(health.data)} onCreated={projects.reload} />
				</div>
			</div>
		</div>
	);
}
