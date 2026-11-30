import { readFile } from "node:fs/promises";
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-durable";
import type { ToolExecutionApi, ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import type { AgentRole, AnyEislerTool, ArtifactRef, EislerTool, StageId, ToolContext, ToolImage, ToolResult } from "@eisler/contracts";

/** Limits of the README's image handling: 2000 x 2000 pixels and 4.5 MB of base64. */
const MAX_IMAGE_BASE64_BYTES = 4_500_000;
const MAX_IMAGE_SIDE = 2000;

/** What the adapter needs for one call: the contract context (minus what the call itself supplies) and a result sink. */
export interface ResolvedToolCall {
	readonly context: Omit<ToolContext, "signal" | "progress">;
	/** Called once per finished call: counts it for metrics and announces changed artifacts. */
	onResult?(outcome: { readonly tool: string; readonly isError: boolean; readonly message?: string; readonly changed: readonly ArtifactRef[] }): void | Promise<void>;
}

/** Resolves the calling conversation to its Eisler identity (role, stage) and the project paths. */
export type ToolContextResolver = (api: ToolExecutionApi, context: Context) => Promise<ResolvedToolCall>;

/** `effect: "read"` tools go to every role, `effect: "write"` tools to the generator, unless `roles` says otherwise. */
export function defaultToolPolicy(role: AgentRole, _stage: StageId, tool: AnyEislerTool): boolean {
	if (tool.roles !== undefined) return tool.roles.includes(role);
	return tool.effect === "read" || role === "generator";
}

function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
	if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return undefined;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Reads a tool image as pi-ai image content, or explains why it cannot be shown. */
export async function loadToolImage(image: ToolImage): Promise<ImageContent | TextContent> {
	let bytes: Buffer;
	try {
		bytes = await readFile(image.path);
	} catch (error) {
		return { type: "text", text: `[image ${image.path} could not be read: ${(error as Error).message}]` };
	}
	const size = image.mimeType === "image/png" ? pngSize(bytes) : undefined;
	if (size !== undefined && (size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE)) {
		return { type: "text", text: `[image ${image.path} is ${size.width}x${size.height}, over the ${MAX_IMAGE_SIDE}x${MAX_IMAGE_SIDE} limit; render it smaller]` };
	}
	const data = bytes.toString("base64");
	if (data.length > MAX_IMAGE_BASE64_BYTES) {
		return { type: "text", text: `[image ${image.path} is ${data.length} bytes of base64, over the ${MAX_IMAGE_BASE64_BYTES} limit; render it smaller]` };
	}
	return { type: "image", data, mimeType: image.mimeType };
}

/**
 * Converts a contract `ToolResult` to what pi durable stores and shows the model. `structured` is set for a tool
 * that declares `dataSchema`: its `data` is then also returned as `structuredOutput` (pi durable validates it).
 */
export async function toPiResult(result: ToolResult, options: { readonly structured?: boolean } = {}): Promise<ToolExecutionResult> {
	const output: (TextContent | ImageContent)[] = [{ type: "text", text: result.text }];
	for (const image of result.images ?? []) output.push(await loadToolImage(image));
	return {
		output,
		isError: result.isError === true,
		details: { changed: (result.changed ?? []) as unknown as JsonValue, ...(result.data === undefined ? {} : { data: result.data }) },
		...(options.structured === true && result.data !== undefined ? { structuredOutput: result.data } : {}),
	};
}

/**
 * Adapts a contract tool to pi durable. Every tool is `replay: "safe"` (write tools are idempotent by contract);
 * write tools run one at a time, because they load, modify and save one file.
 */
export function toPiTool(tool: AnyEislerTool, resolve: ToolContextResolver): ToolRegistration {
	const eislerTool = tool as unknown as EislerTool<unknown>;
	const structured = tool.dataSchema !== undefined;
	return defineTool({
		name: tool.name,
		description: tool.description,
		parameters: tool.parameters as object,
		...(structured ? { structuredOutputSchema: tool.dataSchema as object } : {}),
		replay: "safe",
		executionMode: tool.effect === "write" ? "sequential" : "parallel",
		execute: async (args, api, context) => {
			const call = await resolve(api, context);
			let result: ToolResult;
			try {
				result = await eislerTool.execute(args, {
					...call.context,
					signal: context.abortSignal ?? new AbortController().signal,
					progress: (text) => api.output(text.endsWith("\n") ? text : `${text}\n`),
				});
			} catch (error) {
				result = { text: `Tool ${tool.name} failed: ${(error as Error).message}`, isError: true };
			}
			// pi durable requires structured output from a successful call of a tool that declares a schema.
			if (structured && result.isError !== true && result.data === undefined) {
				result = { ...result, text: `Tool ${tool.name} declares dataSchema but returned no data.\n${result.text}`, isError: true };
			}
			await call.onResult?.({ tool: tool.name, isError: result.isError === true, ...(result.isError === true ? { message: result.text.slice(0, 400) } : {}), changed: result.changed ?? [] });
			return toPiResult(result, { structured });
		},
	}) as ToolRegistration;
}
