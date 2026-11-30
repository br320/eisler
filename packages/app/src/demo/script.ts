import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { FauxBrain, FauxTurn } from "../models.js";

/**
 * Scripted agents for the demo. A script is data: a list of turns, each a list of tool calls with concrete
 * arguments. A brain keeps no state of its own — where it is in its script is read from the transcript of the
 * request — so a process killed in the middle of a stage continues at the right turn when it starts again.
 */
export type Call = readonly [tool: string, args: Record<string, unknown>];

/** What a turn that depends on earlier results can look at. */
export interface TranscriptView {
	/** Text of the message that started this phase (the stage brief or the gate's "not accepted yet" message). */
	readonly phaseText: string;
	/** Text of the first user message of the conversation. */
	readonly briefText: string;
	/** Texts of every result of that tool in the conversation, oldest first. */
	results(tool: string): string[];
	/** First capture group (or whole match) of the first tool result or user message that matches. */
	find(pattern: RegExp): string | undefined;
}

/** One turn: tool calls, or a function of the transcript that returns them. */
export type Turn = readonly Call[] | ((view: TranscriptView) => readonly Call[]);

export function say(text: string): AssistantMessage {
	return fauxAssistantMessage([fauxText(text)]);
}

export function callTools(calls: readonly Call[]): AssistantMessage {
	return fauxAssistantMessage(
		calls.map(([name, args]) => fauxToolCall(name, args as never)),
		{ stopReason: "toolUse" },
	);
}

export function messageText(message: Message): string {
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((part: { type?: string; text?: string }) => (part.type === "text" ? (part.text ?? "") : "")).join("\n");
}

interface ToolResultMessage {
	role: "toolResult";
	toolName: string;
	isError?: boolean;
}

function isToolResult(message: Message): message is Message & ToolResultMessage {
	return (message as { role?: string }).role === "toolResult";
}

/** The tool calls an assistant message made, as `[name, arguments]`. */
function toolCallsOf(message: Message): Call[] {
	const content = (message as { content?: unknown }).content;
	if ((message as { role?: string }).role !== "assistant" || !Array.isArray(content)) return [];
	return content.filter((part: { type?: string }) => part.type === "toolCall").map((part: { name: string; arguments: Record<string, unknown> }) => [part.name, part.arguments] as const);
}

function viewOf(messages: readonly Message[], phaseText: string, briefText: string): TranscriptView {
	const texts = (): string[] => messages.filter((message) => (message as { role?: string }).role !== "assistant" && (message as { role?: string }).role !== "system").map(messageText);
	return {
		phaseText,
		briefText,
		results: (tool) => messages.filter((message) => isToolResult(message) && message.toolName === tool).map(messageText),
		find: (pattern) => {
			for (const text of texts()) {
				const match = pattern.exec(text);
				if (match !== null) return match[1] ?? match[0];
			}
			return undefined;
		},
	};
}

const userMessages = (messages: readonly Message[]): { index: number; text: string }[] =>
	messages.flatMap((message, index) => ((message as { role?: string }).role === "user" ? [{ index, text: messageText(message) }] : []));

export interface StageScript {
	/** The turns of the first attempt. */
	readonly work: readonly Turn[];
	/** The turns after the gate sent the work back; `round` is 1 for the first send-back. */
	readonly rework?: (view: TranscriptView, round: number) => readonly Turn[];
	/** Extra calls made when the owner's feedback arrives, before it is closed with `resolve_feedback`. */
	readonly onFeedback?: (feedbackId: string, text: string) => readonly Call[];
}

/** Optional trace of every request, for developing the scripts (`EISLER_DEMO_TRACE=1`). */
function trace(turn: FauxTurn, what: string): void {
	if (process.env.EISLER_DEMO_TRACE !== "1") return;
	const lastAssistant = turn.messages.findLastIndex((message) => (message as { role?: string }).role === "assistant");
	for (const message of turn.messages.slice(lastAssistant + 1)) {
		if (!isToolResult(message)) continue;
		const text = messageText(message);
		console.error(`[demo ${turn.role}] ${message.isError === true ? "ERROR " : ""}${message.toolName} -> ${message.isError === true ? text.slice(0, 1500) : text.slice(0, 300).replace(/\n/g, " | ")}`);
	}
	console.error(`[demo ${turn.role}] ${what}`);
}

const describeCalls = (calls: readonly Call[]): string => `calls ${calls.map(([name]) => name).join(", ")}`;

const BRIEF_MARK = /## What the gate will require \(([a-z-]+(?::[a-z0-9-]+)?), starting at round/;
const CONTINUE_MARK = /^# Stage "[^"]*" \(([a-z-]+(?::[a-z0-9-]+)?)\) is not accepted yet/;
const FEEDBACK_ID = /\bF-\d{4}\b/g;

/**
 * The generator: finds its stage from the brief, plays that stage's turns, acts on owner feedback it was sent,
 * then answers (which starts the review gate).
 */
export function generatorBrain(scriptFor: (stage: string, item: string | undefined) => StageScript | undefined): FauxBrain {
	return (turn) => {
		const users = userMessages(turn.messages);
		const brief = users.find((user) => BRIEF_MARK.test(user.text));
		if (brief === undefined) return say("No stage brief was given; nothing to do.");
		const stageKey = (BRIEF_MARK.exec(brief.text) as RegExpExecArray)[1] as string;
		const [stage, item] = stageKey.split(":") as [string, string | undefined];
		const script = scriptFor(stage, item);
		if (script === undefined) return say(`The demo has no script for stage ${stageKey}.`);

		const phases = users.filter((user) => user === brief || CONTINUE_MARK.test(user.text));
		const phase = phases.at(-1) as { index: number; text: string };
		const round = phases.length - 1;
		const view = viewOf(turn.messages, phase.text, brief.text);
		const turns = round === 0 ? script.work : (script.rework?.(view, round) ?? []);
		const made = turn.messages.slice(phase.index + 1).flatMap(toolCallsOf);
		const requests = turn.messages.slice(phase.index + 1).filter((message) => (message as { role?: string }).role === "assistant").length;

		// Feedback turns come after the scripted ones, so they are not counted against the script.
		const allCalls = turn.messages.flatMap(toolCallsOf);
		const resolved = new Set(allCalls.filter(([name]) => name === "resolve_feedback").map(([, args]) => String(args.id)));
		const feedbackTurnsMade = made.filter(([name]) => name === "resolve_feedback").length;
		const scripted = requests - feedbackTurnsMade;
		if (scripted < turns.length) {
			const next = turns[scripted] as Turn;
			const calls = typeof next === "function" ? next(view) : next;
			trace(turn, `${stageKey} round ${round} turn ${scripted + 1}/${turns.length}: ${describeCalls(calls)}`);
			return callTools(calls);
		}
		for (const user of users) {
			for (const id of user.text.match(FEEDBACK_ID) ?? []) {
				if (resolved.has(id)) continue;
				const calls: Call[] = [...(script.onFeedback?.(id, user.text) ?? []), ["resolve_feedback", { id, status: "addressed", note: "Acted on in this stage as asked." }]];
				trace(turn, `${stageKey}: feedback ${id}: ${describeCalls(calls)}`);
				return callTools(calls);
			}
		}
		// Every round ends with the progress note the gate requires (harness.progress-note): what was done this round.
		const notePath = `reviews/${stageKey.replace(/[^a-z0-9._-]+/gi, "_")}/progress.md`;
		if (!made.some(([name, args]) => name === "write_file" && args.path === notePath)) {
			const done = [...new Set(made.map(([name]) => name))].join(", ") || "no tool calls";
			const content = `# Progress: ${stageKey}\n\n## Now\nRound ${round + 1}: the scripted work of this round is done (${done}).\n\n## Tried and abandoned\nNothing.\n\n## Next\nFinish and let the checks and critics judge the round.\n\n## For the critics\nThe demo follows its script; see the review package.\n`;
			trace(turn, `${stageKey} round ${round}: progress note`);
			return callTools([["write_file", { path: notePath, content }]]);
		}
		trace(turn, `${stageKey} round ${round}: answers`);
		return say(`Stage ${stageKey}: the work for this round is complete.`);
	};
}

/** A critic or verifier: plays its turns for the brief it was given, then stops. The last turn must end the run. */
export function scriptedBrain(turnsFor: (view: TranscriptView) => readonly Turn[]): FauxBrain {
	return (turn) => {
		const users = userMessages(turn.messages);
		const first = users[0];
		if (first === undefined) return say("No brief was given.");
		const view = viewOf(turn.messages, first.text, first.text);
		const turns = turnsFor(view);
		const requests = turn.messages.filter((message) => (message as { role?: string }).role === "assistant").length;
		const next = turns[requests];
		if (next === undefined) {
			trace(turn, "done");
			return say("Done.");
		}
		const calls = typeof next === "function" ? next(view) : next;
		trace(turn, `turn ${requests + 1}/${turns.length}: ${describeCalls(calls)}`);
		return callTools(calls);
	};
}
