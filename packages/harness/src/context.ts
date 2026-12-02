import type { ImageContent, Message, TextContent } from "@earendil-works/pi-ai";

/**
 * Context policy for generator conversations (docs/reviews/context-and-progress-rules.md, Part A). The rule: mask
 * what can be fetched again; summarise (compact) only what cannot. Masking happens per request, in pi durable's
 * `beforeRequest` hook, and never changes the stored history.
 *
 * The masked set changes only at fixed ratchet points (context over 150k, then every further 100k), so between two
 * points every request has the same prefix and the provider's prompt cache keeps working.
 */

/** Below this estimated size nothing is masked. */
export const MASK_START_TOKENS = 150_000;
/** Each further step of this size masks a further part of the older context. */
export const MASK_STEP_TOKENS = 100_000;
/** The newest part of the context that is never masked. */
export const KEEP_RECENT_TOKENS = 60_000;
/** Conversation size compaction aims for on large-window models; the app can configure another. */
// 250k (the first v2 setting) made features that inherit much upstream work compact every ~28 calls and spend
// their time re-reading what they lost (2026-12-01, battery-monitor: 15 compactions in 421 calls, no file written).
export const DEFAULT_CONTEXT_TARGET_TOKENS = 600_000;

const IMAGE_TOKENS = 1_600;
const LARGE_RESULT_CHARS = 16_000;
const KEEP_CHARS = 2_000;

type Block = { readonly type: string; readonly text?: string; readonly thinking?: string; readonly name?: string; readonly arguments?: unknown; readonly id?: string };

/** A rough token estimate of one message: characters / 4, and a fixed cost per image. */
export function messageTokens(message: Message): number {
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return Math.ceil(content.length / 4);
	if (!Array.isArray(content)) return 0;
	let chars = 0;
	let images = 0;
	for (const block of content as readonly Block[]) {
		if (block.type === "image") images += 1;
		else if (block.type === "text") chars += block.text?.length ?? 0;
		else if (block.type === "thinking") chars += block.thinking?.length ?? 0;
		else if (block.type === "toolCall") chars += (block.name?.length ?? 0) + JSON.stringify(block.arguments ?? {}).length;
	}
	return Math.ceil(chars / 4) + images * IMAGE_TOKENS;
}

function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	if (value !== null && typeof value === "object") {
		return `{${Object.keys(value as Record<string, unknown>)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
			.join(",")}}`;
	}
	return JSON.stringify(value);
}

/** The index before which messages may be masked, for this size of conversation; 0 when nothing is. */
export function maskCut(sizes: readonly number[]): number {
	const total = sizes.reduce((sum, size) => sum + size, 0);
	if (total < MASK_START_TOKENS) return 0;
	const level = 1 + Math.floor((total - MASK_START_TOKENS) / MASK_STEP_TOKENS);
	const cutTokens = MASK_START_TOKENS + (level - 1) * MASK_STEP_TOKENS - KEEP_RECENT_TOKENS;
	let cumulative = 0;
	let cut = 0;
	for (; cut < sizes.length; cut++) {
		const size = sizes[cut] ?? 0;
		if (cumulative + size > cutTokens) break;
		cumulative += size;
	}
	return cut;
}

/**
 * The messages of one request with stale, re-fetchable tool output masked in the older part: images, results a later
 * call of the same tool with the same arguments replaced, and the tail of very large results. Error results, user
 * messages and the generator's own text are never touched. Returns the input itself when nothing changes.
 */
export function maskStaleContext(messages: readonly Message[]): readonly Message[] {
	const cut = maskCut(messages.map(messageTokens));
	if (cut === 0) return messages;
	// Supersession is judged among the masked part only, so a call made later does not change an earlier prefix.
	const signatureOf = new Map<string, string>();
	const lastCall = new Map<string, number>();
	for (let index = 0; index < cut; index++) {
		const message = messages[index];
		if (message?.role !== "assistant") continue;
		for (const block of message.content as readonly Block[]) {
			if (block.type !== "toolCall" || block.id === undefined) continue;
			const signature = `${block.name ?? ""}\u0000${stableJson(block.arguments ?? {})}`;
			signatureOf.set(block.id, signature);
			lastCall.set(signature, index);
		}
	}
	let changed = false;
	const out = messages.map((message, index): Message => {
		if (index >= cut || message.role !== "toolResult") return message;
		const signature = signatureOf.get(message.toolCallId);
		const superseded = signature !== undefined && (lastCall.get(signature) ?? -1) > index;
		let modified = false;
		const content = message.content.map((block): TextContent | ImageContent => {
			if (block.type === "image") {
				modified = true;
				return { type: "text", text: `[image masked by the harness to save context; call ${message.toolName} again to see it]` };
			}
			if (message.isError) return block;
			if (superseded) {
				modified = true;
				return { type: "text", text: `[superseded by a later ${message.toolName} call with the same arguments]` };
			}
			if (block.text.length > LARGE_RESULT_CHARS) {
				modified = true;
				return { type: "text", text: `${block.text.slice(0, KEEP_CHARS)}\n[… ${block.text.length - KEEP_CHARS} more characters masked by the harness; call ${message.toolName} again for the full result]` };
			}
			return block;
		});
		if (!modified) return message;
		changed = true;
		return { ...message, content };
	});
	return changed ? out : messages;
}
