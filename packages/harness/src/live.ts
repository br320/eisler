import type { LiveState } from "@earendil-works/pi-durable";
import type { AgentActivity, AgentLive, AgentLivePhase, AgentRole } from "@eisler/contracts";
import { isoTime } from "./runtime.js";

/** A working conversation is announced at most this often, apart from changes of phase. */
export const LIVE_INTERVAL_MS = 1000;
/** Characters of streamed reasoning and text carried in one live state: the end of each. */
export const LIVE_TAIL_CHARS = 1500;
const ACTIVITY_TEXT_CHARS = 500;

type LiveTool = NonNullable<AgentLive["tools"]>[number];

/** The parts of a conversation's live state that describe it to a person, without identity and times. */
export interface LiveSummary {
	readonly phase: AgentLivePhase;
	readonly tools?: readonly LiveTool[];
	readonly thinking?: string;
	readonly thinkingChars?: number;
	readonly text?: string;
	readonly textChars?: number;
	readonly retry?: { readonly at: number; readonly error: string };
}

interface Part {
	readonly type?: string;
	readonly text?: string;
	readonly thinking?: string;
	readonly name?: string;
}

const tail = (text: string): string => (text.length > LIVE_TAIL_CHARS ? text.slice(-LIVE_TAIL_CHARS) : text);

/** What the answer in flight holds so far: bounded ends of its reasoning and text, and what its newest part is. */
function partial(live: LiveState): Pick<LiveSummary, "thinking" | "thinkingChars" | "text" | "textChars"> & { newest?: Part; fullText: string } {
	const parts = (live.generation?.message?.content ?? []) as readonly Part[];
	const join = (type: string, field: "text" | "thinking"): string => parts.filter((part) => part.type === type).map((part) => part[field] ?? "").join("\n\n");
	const thinking = join("thinking", "thinking");
	const text = join("text", "text");
	const newest = parts.at(-1);
	return {
		...(thinking === "" ? {} : { thinking: tail(thinking), thinkingChars: thinking.length }),
		...(text === "" ? {} : { text: tail(text), textChars: text.length }),
		...(newest === undefined ? {} : { newest }),
		fullText: text,
	};
}

/** Reads the phase and the bounded content out of a conversation's `pi.live` document. */
export function summarizeLive(live: LiveState | undefined): LiveSummary & { readonly fullText: string } {
	if (live?.run === undefined) return { phase: "idle", fullText: "" };
	const open = (live.tools ?? []).filter((slot) => slot.status !== "done");
	if (open.length > 0) {
		const tools = open.map((slot): LiveTool => ({ name: slot.name, status: slot.status === "sleeping" || slot.status === "waiting" ? "parked" : slot.status === "running" ? "running" : "pending" }));
		return { phase: "tool", tools, fullText: "" };
	}
	const { newest, fullText, ...content } = partial(live);
	const retry = live.generation?.retry;
	if (retry !== undefined) return { phase: "retrying", retry: { at: retry.at, error: retry.error.slice(0, 300) }, fullText };
	if (newest !== undefined) {
		if (newest.type === "thinking") return { phase: "thinking", ...content, fullText };
		const tools: LiveTool[] = newest.type === "toolCall" ? [{ name: newest.name ?? "", status: "pending" }] : [];
		return { phase: "writing", ...content, ...(tools.length === 0 ? {} : { tools }), fullText };
	}
	if (live.run.yield !== undefined || live.run.afterRun !== undefined) return { phase: "waiting", fullText };
	if ((live.compactions ?? []).some((compaction) => compaction.blocking)) return { phase: "compacting", fullText };
	return { phase: "requesting", fullText };
}

export interface LiveTrackerOptions {
	readonly conversationId: number;
	readonly role: AgentRole;
	readonly stageKey: string;
	readonly now: () => number;
	readonly onLive: (live: AgentLive) => void;
	readonly onActivity: (activity: AgentActivity) => void;
}

/**
 * Follows one conversation's `pi.live` document. `update` is called from pi durable's commit path, so it only
 * records; the summary is built when it is sent: at once when the phase changes, otherwise at most once per
 * {@link LIVE_INTERVAL_MS}, however often the partial answer is committed.
 */
export class LiveTracker {
	readonly #options: LiveTrackerOptions;
	#doc: LiveState | undefined;
	#phase: AgentLivePhase = "idle";
	#since: number;
	#lastActivityAt: number;
	#sentAt = 0;
	#timer: NodeJS.Timeout | undefined;
	#stopped = false;
	readonly #tools = new Map<string, string>();
	#answerText = "";

	constructor(options: LiveTrackerOptions) {
		this.#options = options;
		this.#since = options.now();
		this.#lastActivityAt = this.#since;
	}

	get lastActivityAt(): number {
		return this.#lastActivityAt;
	}

	/** The state as of the newest document; `undefined` while idle. */
	get current(): AgentLive | undefined {
		const live = this.#describe();
		return live.phase === "idle" ? undefined : live;
	}

	/** `initial`: the document as found when the watch attached, which is not itself a sign of activity. */
	update(doc: LiveState | undefined, initial = false): void {
		if (this.#stopped) return;
		const now = this.#options.now();
		this.#doc = doc;
		if (!initial) this.#lastActivityAt = now;
		const { phase, fullText } = summarizeLive(doc);
		this.#toolActivity(doc);
		this.#textActivity(doc, fullText);
		if (phase !== this.#phase) {
			this.#phase = phase;
			this.#since = now;
			this.#send();
		} else if (phase !== "idle") this.#sendSoon(now);
	}

	/** Ends the tracking; a conversation that was working is announced idle once, unless the process is closing. */
	stop(announce = true): void {
		if (this.#stopped) return;
		this.#stopped = true;
		clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#doc = undefined;
		if (this.#phase === "idle" || !announce) return;
		this.#phase = "idle";
		this.#since = this.#options.now();
		this.#emitLive(this.#describe());
	}

	#describe(): AgentLive {
		const { conversationId, role, stageKey } = this.#options;
		const { fullText: _full, retry, ...summary } = summarizeLive(this.#doc);
		return {
			conversationId,
			role,
			stageKey,
			...summary,
			since: isoTime(this.#since),
			lastActivityAt: isoTime(this.#lastActivityAt),
			...(retry === undefined ? {} : { retry: { at: isoTime(retry.at), error: retry.error } }),
		};
	}

	#send(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#sentAt = this.#options.now();
		this.#emitLive(this.#describe());
	}

	#sendSoon(now: number): void {
		if (this.#timer !== undefined) return;
		const wait = this.#sentAt + LIVE_INTERVAL_MS - now;
		if (wait <= 0) return this.#send();
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			if (!this.#stopped) this.#send();
		}, wait);
		this.#timer.unref();
	}

	// Listeners run outside pi durable's commit: `update` must stay quick and must not throw.
	#emitLive(live: AgentLive): void {
		queueMicrotask(() => this.#options.onLive(live));
	}

	#emitActivity(activity: Pick<AgentActivity, "kind" | "text" | "tool">): void {
		const { conversationId, role, stageKey } = this.#options;
		queueMicrotask(() => this.#options.onActivity({ conversationId, role, stageKey, ...activity }));
	}

	/** One `tool-start` and one `tool-end` per call of the round. */
	#toolActivity(doc: LiveState | undefined): void {
		for (const slot of doc?.tools ?? []) {
			const before = this.#tools.get(slot.callId);
			if (before === undefined) this.#emitActivity({ kind: "tool-start", tool: { name: slot.name } });
			if (slot.status === "done" && before !== "done") this.#emitActivity({ kind: "tool-end", tool: { name: slot.name, summary: (slot.output ?? "").split("\n")[0]?.slice(0, 160) ?? "" } });
			this.#tools.set(slot.callId, slot.status);
		}
		if (doc?.tools === undefined) this.#tools.clear();
	}

	/** One `text` line per answer, when its text is complete; while it streams it is part of the live state. */
	#textActivity(doc: LiveState | undefined, fullText: string): void {
		if (doc?.generation?.message !== undefined) {
			this.#answerText = fullText;
			return;
		}
		if (this.#answerText === "") return;
		const text = this.#answerText;
		this.#answerText = "";
		this.#emitActivity({ kind: "text", text: text.length > ACTIVITY_TEXT_CHARS ? `${text.slice(0, ACTIVITY_TEXT_CHARS)} …` : text });
	}
}
