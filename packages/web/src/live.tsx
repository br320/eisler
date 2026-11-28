import { useEffect, useState, type ReactNode } from "react";
import type { AgentLive, AgentRole, ModelLimitWait, RunState } from "@eisler/contracts";
import { routes } from "./links.js";
import { Link } from "./router.js";
import { Icon, cx, formatDuration, formatTime } from "./ui.js";

export const ROLE_LABELS: Readonly<Record<AgentRole, string>> = {
	generator: "Generator",
	"blind-critic": "Blind critic",
	"design-review-critic": "Design-review critic",
	"library-verifier": "Library verifier",
	"report-critic": "Report critic",
};

/** A model answer that has produced nothing for this long is shown as silent rather than busy. */
export const SILENT_AFTER_MS = 180_000;

/** The current time, refreshed every second while `ticking`: elapsed times count without any event arriving. */
export function useNow(ticking: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!ticking) return undefined;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [ticking]);
	return now;
}

const elapsed = (iso: string | undefined, now: number): number => {
	const then = iso === undefined ? Number.NaN : Date.parse(iso);
	return Number.isNaN(then) ? 0 : Math.max(0, now - then);
};

export interface AgentStatus {
	/** "Thinking", "Running write_file", … */
	readonly label: string;
	/** `busy`: output is arriving or a tool runs. `waiting`: nothing is expected yet. `silent`: output is overdue. */
	readonly tone: "busy" | "waiting" | "silent";
	readonly detail?: string;
}

/** One line a person can read for what an agent is doing; `waits` are the requests a provider limit holds back. */
export function agentStatus(agent: AgentLive, now: number, waits: readonly ModelLimitWait[] = []): AgentStatus {
	const quiet = elapsed(agent.lastActivityAt, now);
	const names = (agent.tools ?? []).map((tool) => tool.name).join(", ");
	switch (agent.phase) {
		case "tool": {
			const parked = (agent.tools ?? []).length > 0 && (agent.tools ?? []).every((tool) => tool.status === "parked");
			return { label: `${parked ? "Waiting for" : "Running"} ${names || "a tool"}`, tone: parked ? "waiting" : "busy" };
		}
		case "retrying":
			return { label: "Retrying after a failed request", tone: "waiting", detail: `${agent.retry?.error ?? ""}${agent.retry ? ` — next attempt at ${formatTime(agent.retry.at)}` : ""}` };
		case "compacting":
			return { label: "Summarising the conversation so far", tone: "busy" };
		case "waiting":
			return { label: "Answer is being checked and reviewed", tone: "waiting" };
		case "requesting": {
			const wait = waits[0];
			if (wait !== undefined) {
				const until = wait.resetAt !== undefined ? `resets at ${formatTime(wait.resetAt)}` : `next try at ${formatTime(wait.nextAttemptAt)}`;
				return { label: "Waiting for the subscription limit to reset", tone: "waiting", detail: `${until} — ${wait.message}` };
			}
			if (quiet > SILENT_AFTER_MS) return { label: "Waiting for the model", tone: "silent", detail: `Nothing has arrived for ${formatDuration(quiet)}.` };
			return { label: "Waiting for the model to start answering", tone: "busy" };
		}
		case "thinking":
		case "writing": {
			const label = agent.phase === "thinking" ? "Thinking" : names ? `Writing a call of ${names}` : "Writing";
			if (quiet > SILENT_AFTER_MS) return { label, tone: "silent", detail: `Nothing has arrived for ${formatDuration(quiet)}.` };
			return { label, tone: "busy" };
		}
		default:
			return { label: "Idle", tone: "waiting" };
	}
}

/** The end of what the answer in flight holds so far. The newest lines stay in view; the rest is the transcript's. */
export function LivePartial({ agent }: { agent: AgentLive }): ReactNode {
	const showText = agent.text !== undefined && (agent.phase !== "thinking" || agent.thinking === undefined);
	const content = showText ? agent.text : agent.thinking;
	if (content === undefined) return null;
	const total = (showText ? agent.textChars : agent.thinkingChars) ?? content.length;
	const what = showText ? "Answer" : "Reasoning";
	return (
		<figure className="live__partial" data-live-partial={showText ? "text" : "thinking"}>
			<figcaption className="ev-muted">
				{what} in progress — {total.toLocaleString()} characters so far{total > content.length ? ", the end shown" : ""}
			</figcaption>
			<div className="live__tail">
				<pre>{content}</pre>
			</div>
		</figure>
	);
}

export function AgentLiveCard({ slug, agent, now, waits, linked = true }: { slug: string; agent: AgentLive; now: number; waits?: readonly ModelLimitWait[]; linked?: boolean }): ReactNode {
	const status = agentStatus(agent, now, waits);
	return (
		<div className={cx("live__agent", `live__agent--${status.tone}`)} data-live-phase={agent.phase} data-live-tone={status.tone}>
			<div className="live__head">
				{status.tone === "busy" ? <span className="ev-spinner live__spinner" aria-hidden="true" /> : <Icon name={status.tone === "silent" ? "alert" : "clock"} />}
				<strong>{ROLE_LABELS[agent.role] ?? agent.role}</strong>
				<span className="live__status">{status.label}</span>
				<span className="live__times">
					for {formatDuration(elapsed(agent.since, now))} · last output {formatDuration(elapsed(agent.lastActivityAt, now))} ago
				</span>
				{linked ? (
					<Link className="ev-link live__link" to={routes.transcript(slug, agent.conversationId)}>
						conversation #{agent.conversationId}
					</Link>
				) : null}
			</div>
			{status.detail ? <p className="live__detail">{status.detail}</p> : null}
			<LivePartial agent={agent} />
		</div>
	);
}

/**
 * What is happening right now, from the live state of the agents: it stays true while no event arrives, after a
 * reload and after the service restarted. Says so plainly when a running run has shown no sign of life for a while.
 */
export function LiveAgents({ slug, run, agents, lastActivityAt, waits }: { slug: string; run: RunState; agents: readonly AgentLive[]; lastActivityAt?: string; waits?: readonly ModelLimitWait[] }): ReactNode {
	const running = run.status === "running";
	const now = useNow(running);
	if (!running) return null;
	const quiet = elapsed(lastActivityAt ?? run.updatedAt, now);
	return (
		<div className="live" role="status" aria-label="What the agents are doing now">
			{agents.length === 0 ? (
				<div className={cx("live__agent", quiet > SILENT_AFTER_MS ? "live__agent--silent" : "live__agent--waiting")} data-live-phase="none">
					<div className="live__head">
						<Icon name={quiet > SILENT_AFTER_MS ? "alert" : "clock"} />
						<span className="live__status">{quiet > SILENT_AFTER_MS ? "The run is running, but nothing has happened for a while" : "No model request or tool is running at the moment"}</span>
						<span className="live__times">last activity {formatDuration(quiet)} ago</span>
					</div>
				</div>
			) : (
				agents.map((agent) => <AgentLiveCard key={agent.conversationId} slug={slug} agent={agent} now={now} waits={waits} />)
			)}
		</div>
	);
}
