import type { TranscriptItem } from "@eisler/contracts";

/**
 * A conversation read as a document. Each message from the harness (`user`) opens a round: the stage brief, then one
 * "not accepted yet — round N" message per gate round with the checks and findings. Inside a round the agent's turns
 * are steps: its answer text, and each tool call it made folded together with that call's result.
 */
export interface ReaderRound {
	/** 1-based position in the conversation (a stable anchor even when the harness names no round). */
	readonly index: number;
	/** The gate round the harness's message names, when it names one. */
	readonly gateRound?: number;
	readonly title: string;
	readonly kind: "brief" | "feedback" | "message" | "start";
	/** The harness's message that opened it; absent for entries before the first harness message. */
	readonly opening?: TranscriptItem;
	readonly steps: readonly ReaderStep[];
	/** When the round's opening message was written. */
	readonly at?: string;
}

export interface ToolCall {
	readonly name: string;
	/** The call's arguments as the transcript shows them (JSON text), possibly empty. */
	readonly args: string;
	/** The tool's answer, matched by order within the step; absent while it has not answered. */
	readonly result?: TranscriptItem;
}

export type ReaderStep =
	| { readonly kind: "answer"; readonly item: TranscriptItem; readonly prose: string; readonly calls: readonly ToolCall[] }
	| { readonly kind: "compaction"; readonly item: TranscriptItem }
	| { readonly kind: "system"; readonly item: TranscriptItem }
	/** A tool result whose call is not in the loaded part of the conversation. */
	| { readonly kind: "orphan"; readonly item: TranscriptItem };

const CALL_LINE = /^\[tool call ([A-Za-z0-9_.-]+)(?: (.*))?\]$/;
const COMPACTED = /^The conversation history before this point was compacted/;
const NOT_ACCEPTED = /is not accepted yet — round (\d+)/;
const BRIEF = /^# Stage brief/;

/** The answer's own words, and its tool calls, from an assistant entry's text (`[tool call name {json}]` lines). */
export function splitAnswer(text: string): { prose: string; calls: { name: string; args: string }[] } {
	const prose: string[] = [];
	const calls: { name: string; args: string }[] = [];
	for (const line of text.split("\n")) {
		const match = CALL_LINE.exec(line.trim());
		if (match) calls.push({ name: match[1] ?? "", args: match[2] ?? "" });
		else prose.push(line);
	}
	return { prose: prose.join("\n").trim(), calls };
}

function firstLine(text: string): string {
	return (text.split("\n").find((line) => line.trim() !== "") ?? "").replace(/^#+\s*/, "").trim();
}

function roundTitle(item: TranscriptItem): Pick<ReaderRound, "title" | "kind" | "gateRound"> {
	const line = firstLine(item.text);
	const gate = NOT_ACCEPTED.exec(line);
	if (gate) return { kind: "feedback", gateRound: Number(gate[1]), title: `Round ${gate[1]}: not accepted yet` };
	if (BRIEF.test(item.text.trim())) return { kind: "brief", title: "The task" };
	return { kind: "message", title: line.length > 90 ? `${line.slice(0, 87)}…` : line || "Message from the harness" };
}

/** Folds a conversation's entries, oldest first, into rounds and steps. */
export function readerRounds(items: readonly TranscriptItem[]): ReaderRound[] {
	const rounds: { round: Omit<ReaderRound, "steps">; steps: ReaderStep[] }[] = [];
	let pending: { name: string; args: string; result?: TranscriptItem }[] = [];

	const current = (): ReaderStep[] => {
		if (rounds.length === 0) rounds.push({ round: { index: 1, kind: "start", title: "Before the first message" }, steps: [] });
		return (rounds.at(-1) as { steps: ReaderStep[] }).steps;
	};

	for (const item of items) {
		if (item.role === "user" && !COMPACTED.test(item.text)) {
			pending = [];
			rounds.push({ round: { index: rounds.length + 1, opening: item, ...(item.at ? { at: item.at } : {}), ...roundTitle(item) }, steps: [] });
		} else if (item.role === "user") {
			current().push({ kind: "compaction", item });
		} else if (item.role === "system") {
			current().push({ kind: "system", item });
		} else if (item.role === "assistant") {
			const { prose, calls } = splitAnswer(item.text);
			pending = calls.map((call) => ({ ...call }));
			current().push({ kind: "answer", item, prose, calls: pending });
		} else {
			// A tool result answers the oldest call of the same name that has none yet.
			const call = pending.find((candidate) => candidate.result === undefined && candidate.name === item.tool?.name) ?? pending.find((candidate) => candidate.result === undefined);
			if (call) call.result = item;
			else current().push({ kind: "orphan", item });
		}
	}
	return rounds.map(({ round, steps }) => ({ ...round, steps }));
}

/** What the reader can show. `checks`: the harness's round messages and the results of check tools. */
export type ReaderFilter = "all" | "answers" | "tools" | "checks" | "errors";

const CHECK_TOOLS = /^(run_checks|stage_status|run_analysis|check_|.*_check)/;

export function isCheckTool(name: string): boolean {
	return CHECK_TOOLS.test(name);
}

export function callFailed(call: ToolCall): boolean {
	return call.result?.tool?.isError === true;
}

export function stepFailed(step: ReaderStep): boolean {
	if (step.kind === "answer") return step.item.error !== undefined || step.item.interrupted === true || step.calls.some(callFailed);
	if (step.kind === "orphan") return step.item.tool?.isError === true;
	return false;
}

/** Counts per filter for one round, shown on the filter buttons and in the round index. */
export function roundCounts(round: ReaderRound): Record<Exclude<ReaderFilter, "all">, number> {
	let answers = 0;
	let tools = 0;
	let checks = round.kind === "feedback" ? 1 : 0;
	let errors = 0;
	for (const step of round.steps) {
		if (step.kind === "answer") {
			if (step.prose !== "") answers += 1;
			tools += step.calls.length;
			checks += step.calls.filter((call) => isCheckTool(call.name)).length;
			errors += step.calls.filter(callFailed).length + (step.item.error !== undefined ? 1 : 0);
		} else if (step.kind === "orphan") {
			tools += 1;
			if (step.item.tool?.isError) errors += 1;
		}
	}
	return { answers, tools, checks, errors };
}

/** A one-line summary of a call's arguments: the path or the first short string value, else the JSON cut short. */
export function argsSummary(args: string): string {
	if (args === "" || args === "{}") return "";
	try {
		const value = JSON.parse(args) as unknown;
		if (typeof value === "object" && value !== null && !Array.isArray(value)) {
			const record = value as Record<string, unknown>;
			for (const key of ["path", "file", "id", "query", "ipn", "analysis", "url", "name", "checks"]) {
				const field = record[key];
				if (typeof field === "string" && field !== "") return field.length > 80 ? `${field.slice(0, 77)}…` : field;
				if (Array.isArray(field) && field.length > 0) return field.map(String).join(", ").slice(0, 80);
			}
		}
	} catch {
		// not JSON: shown cut short below
	}
	return args.length > 80 ? `${args.slice(0, 77)}…` : args;
}
