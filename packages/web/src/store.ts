import { createContext, useContext, useSyncExternalStore } from "react";
import type { AgentActivity, AgentLive, Feedback, ProgressRecord, ProjectSummary, RunState, ServerEvent, StageProgress, StageState, StallAction, UpstreamChange } from "@eisler/contracts";
import { api, ApiError, urls } from "./api.js";

export interface ActivityItem extends AgentActivity {
	readonly seq: number;
	readonly at: string;
}

/** Something the harness did by itself, listed in the activity feed between the agents' steps. */
export type HarnessItem =
	/** A stage asked for an earlier stage to change, and the run went back to it. */
	| { readonly kind: "upstream"; readonly seq: number; readonly at: string; readonly change: UpstreamChange }
	/** A round ended in a stall and the harness answered it (`record.action`). */
	| { readonly kind: "stall"; readonly seq: number; readonly at: string; readonly record: ProgressRecord };

export type FeedItem = ActivityItem | HarnessItem;

/** The actions that answer a stall with new information; the others only continue or pass. */
export const STALL_ACTIONS: readonly StallAction[] = ["critics", "change-method", "effort", "arbitrate", "upstream"];

/** Counters that change when a kind of stored record may have changed; screens refetch when theirs moves. */
export interface Versions {
	readonly artifacts: number;
	/** Checks and reviews (a stage moved on). */
	readonly records: number;
	readonly decisions: number;
	readonly metrics: number;
	readonly gate: number;
}

export interface ProjectLive {
	readonly slug: string;
	readonly project?: ProjectSummary;
	readonly run?: RunState;
	readonly connection: "connecting" | "live" | "reconnecting";
	/** The most recent agent activity and harness actions, oldest first (a ring of `ACTIVITY_LIMIT`). */
	readonly activity: readonly FeedItem[];
	/**
	 * Upstream changes requested while this page was open, oldest first. The run state does not carry them: after a
	 * reload only the decision log has them.
	 */
	readonly upstream: readonly UpstreamChange[];
	/**
	 * What each working agent is doing now. A state, not a log: replaced as a whole by every run snapshot (first
	 * message of each connection, every REST answer) and per conversation by `live` events.
	 */
	readonly agents: readonly AgentLive[];
	/** ISO time of the last sign of life of the run: a state change, or a piece of a model answer or tool output. */
	readonly lastActivityAt?: string;
	readonly feedback: readonly Feedback[];
	/** Artifact path → the `versions.artifacts` value at its last change. */
	readonly changed: ReadonlyMap<string, number>;
	readonly versions: Versions;
}

export const ACTIVITY_LIMIT = 500;
const ACTIVITY_NOTIFY_MS = 80;
/** Wait before reopening a stream the browser gave up on; doubles per failed attempt up to the maximum. */
const REOPEN_MIN_MS = 2_000;
const REOPEN_MAX_MS = 30_000;
const UPSTREAM_LIMIT = 50;
const EVENT_TYPES = ["run", "stage", "activity", "live", "artifacts", "decision", "feedback", "gate", "escalation", "metrics", "progress", "upstream"] as const;

/** The stage's progress as a progress record states it (the record also carries what only the log needs). */
export function progressOf(record: ProgressRecord): StageProgress {
	const { kind, defects, best, bestIteration, history, class: roundClass, flatRounds, injections, action } = record;
	return { kind, defects, best, bestIteration, history, class: roundClass, flatRounds, injections, action };
}

function patchProgress(stages: readonly StageState[], record: ProgressRecord): StageState[] {
	return stages.map((stage) => (stage.key === record.stageKey ? { ...stage, progress: progressOf(record) } : stage));
}

function upsertStage(stages: readonly StageState[], stage: StageState): StageState[] {
	const index = stages.findIndex((entry) => entry.key === stage.key);
	return index === -1 ? [...stages, stage] : stages.map((entry, at) => (at === index ? stage : entry));
}

function upsertAgent(agents: readonly AgentLive[], agent: AgentLive): AgentLive[] {
	const others = agents.filter((entry) => entry.conversationId !== agent.conversationId);
	return agent.phase === "idle" ? others : [...others, agent];
}

const later = (a: string | undefined, b: string | undefined): string | undefined => (a === undefined ? b : b === undefined || a >= b ? a : b);

function upsertFeedback(items: readonly Feedback[], item: Feedback): Feedback[] {
	return items.some((entry) => entry.id === item.id) ? items.map((entry) => (entry.id === item.id ? item : entry)) : [...items, item];
}

/**
 * Live state of one open project: one `EventSource`, folded into an immutable snapshot. The first message after
 * every (re)connect is a `run` snapshot, which replaces the stored run state; nothing else is assumed to be current.
 */
export class ProjectStore {
	private state: ProjectLive;
	private readonly listeners = new Set<() => void>();
	private source: EventSource | undefined;
	private pendingNotify: ReturnType<typeof setTimeout> | undefined;
	private pendingReopen: ReturnType<typeof setTimeout> | undefined;
	private reopenDelay = REOPEN_MIN_MS;
	private closed = false;

	constructor(readonly slug: string) {
		this.state = {
			slug,
			connection: "connecting",
			activity: [],
			upstream: [],
			agents: [],
			feedback: [],
			changed: new Map(),
			versions: { artifacts: 0, records: 0, decisions: 0, metrics: 0, gate: 0 },
		};
	}

	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	readonly getSnapshot = (): ProjectLive => this.state;

	open(): void {
		if (this.source) return;
		this.closed = false;
		const source = new EventSource(urls.events(this.slug));
		this.source = source;
		source.onopen = () => {
			this.reopenDelay = REOPEN_MIN_MS;
			this.set({ connection: "live" });
		};
		source.onerror = () => {
			this.set({ connection: "reconnecting" });
			// After a dropped connection the browser reconnects by itself and resumes with Last-Event-ID. After an
			// HTTP error answer (401, 404, 5xx) it closes the stream for good, so reopening is up to us.
			if (source.readyState === source.CLOSED) this.reopenLater();
		};
		for (const type of EVENT_TYPES) {
			source.addEventListener(type, (message) => this.receive(JSON.parse((message as MessageEvent<string>).data) as ServerEvent));
		}
	}

	close(): void {
		this.closed = true;
		this.source?.close();
		this.source = undefined;
		clearTimeout(this.pendingNotify);
		this.pendingNotify = undefined;
		clearTimeout(this.pendingReopen);
		this.pendingReopen = undefined;
	}

	private reopenLater(): void {
		this.source?.close();
		this.source = undefined;
		if (this.closed || this.pendingReopen !== undefined) return;
		this.pendingReopen = setTimeout(() => {
			this.pendingReopen = undefined;
			void this.reopen();
		}, this.reopenDelay);
		this.reopenDelay = Math.min(this.reopenDelay * 2, REOPEN_MAX_MS);
	}

	/**
	 * A new stream has no Last-Event-ID, so whatever happened meanwhile is not replayed: the project and feedback
	 * are fetched again and every screen is told to refetch. The REST call also says why the stream failed; on a
	 * 401 the app shows where the access token goes (`onUnauthorized`) and retrying would change nothing.
	 */
	private async reopen(): Promise<void> {
		try {
			const [response, feedback] = await Promise.all([api.getProject(this.slug), api.listFeedback(this.slug)]);
			if (this.closed) return;
			const { versions } = this.state;
			this.set({
				project: response.project,
				...this.runPatch(response.run),
				feedback: feedback.feedback,
				versions: { artifacts: versions.artifacts + 1, records: versions.records + 1, decisions: versions.decisions + 1, metrics: versions.metrics + 1, gate: versions.gate + 1 },
			});
			this.open();
		} catch (failure) {
			if (this.closed || (failure instanceof ApiError && failure.code === "unauthorized")) return;
			this.reopenLater();
		}
	}

	/** What a REST call returned (initial load, start, stop). */
	setProject(project: ProjectSummary, run: RunState): void {
		this.set({ project, ...this.runPatch(run) });
	}

	/**
	 * A whole run state. When it says what the agents are doing (`live`), that replaces what the store held: after
	 * a reconnect or a restart of the service nothing older is assumed to be still true.
	 */
	private runPatch(run: RunState): Partial<ProjectLive> {
		return {
			run,
			...(run.live === undefined ? {} : { agents: run.live }),
			// The run state carries the reopenings, so their reasons survive a reload of the page.
			...(run.upstream === undefined || run.upstream.length <= this.state.upstream.length ? {} : { upstream: run.upstream }),
			lastActivityAt: later(run.lastActivityAt ?? run.updatedAt, run.live === undefined ? this.state.lastActivityAt : undefined),
		};
	}

	setFeedback(feedback: readonly Feedback[]): void {
		this.set({ feedback });
	}

	/** A feedback item the owner just posted: shown at once, before its event arrives. */
	addFeedback(item: Feedback): void {
		this.set({ feedback: upsertFeedback(this.state.feedback, item) });
	}

	receive(event: ServerEvent): void {
		const { state } = this;
		const bump = (key: keyof Versions): Versions => ({ ...state.versions, [key]: state.versions[key] + 1 });
		switch (event.type) {
			case "run":
				this.set({ ...this.runPatch(event.state), connection: "live" });
				break;
			case "live":
				this.set({ agents: upsertAgent(state.agents, event.live), lastActivityAt: later(state.lastActivityAt, event.live.lastActivityAt) });
				break;
			case "stage":
				if (state.run) this.set({ run: { ...state.run, stages: upsertStage(state.run.stages, event.stage) }, versions: bump("records") });
				break;
			case "activity": {
				const item: ActivityItem = { ...event.activity, seq: event.seq, at: event.at };
				this.state = { ...state, activity: [...state.activity, item].slice(-ACTIVITY_LIMIT), lastActivityAt: later(state.lastActivityAt, event.at) };
				this.notifySoon();
				break;
			}
			case "artifacts": {
				const versions = bump("artifacts");
				const changed = new Map(state.changed);
				for (const ref of event.changed) changed.set(ref.path, versions.artifacts);
				this.set({ changed, versions });
				break;
			}
			case "decision":
				this.set({ versions: bump("decisions") });
				break;
			case "feedback":
				this.set({ feedback: upsertFeedback(state.feedback, event.feedback) });
				break;
			case "gate":
				this.set({ run: state.run ? { ...state.run, gate: { open: event.open, round: event.round } } : state.run, versions: bump("gate") });
				break;
			case "escalation":
				if (state.run) this.set({ run: { ...state.run, escalation: event.escalation } });
				break;
			case "metrics":
				this.set({ versions: bump("metrics") });
				break;
			case "progress": {
				// The round's figures replace the stage's at once; a `stage` event that follows says the same.
				const { record } = event;
				const run = state.run ? { ...state.run, stages: patchProgress(state.run.stages, record) } : state.run;
				// An upstream action is listed by its own event, which says what was asked.
				const listed = STALL_ACTIONS.includes(record.action) && record.action !== "upstream";
				this.set({ run, ...(listed ? { activity: this.withItem({ kind: "stall", seq: event.seq, at: event.at, record }) } : {}) });
				break;
			}
			case "upstream":
				this.set({
					activity: this.withItem({ kind: "upstream", seq: event.seq, at: event.at, change: event.change }),
					upstream: [...state.upstream, event.change].slice(-UPSTREAM_LIMIT),
				});
				break;
		}
	}

	private withItem(item: HarnessItem): FeedItem[] {
		return [...this.state.activity, item].slice(-ACTIVITY_LIMIT);
	}

	private set(patch: Partial<ProjectLive>): void {
		this.state = { ...this.state, ...patch };
		this.notify();
	}

	private notify(): void {
		clearTimeout(this.pendingNotify);
		this.pendingNotify = undefined;
		for (const listener of this.listeners) listener();
	}

	/** Activity can arrive in bursts; one render per burst is enough. */
	private notifySoon(): void {
		this.pendingNotify ??= setTimeout(() => this.notify(), ACTIVITY_NOTIFY_MS);
	}
}

export const ProjectStoreContext = createContext<ProjectStore | undefined>(undefined);

export function useProjectStore(): ProjectStore {
	const store = useContext(ProjectStoreContext);
	if (!store) throw new Error("useProjectStore must be used inside a project route");
	return store;
}

export function useProjectLive(): ProjectLive {
	const store = useProjectStore();
	return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

const ACTIVE_STATUSES: readonly RunState["status"][] = ["running", "awaiting-gate", "awaiting-human"];

/** True while the harness holds the run (working, or waiting for the owner). */
export function isRunActive(run: RunState | undefined): boolean {
	return run !== undefined && ACTIVE_STATUSES.includes(run.status);
}
