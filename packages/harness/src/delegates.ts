import type { JsonValue } from "@earendil-works/chord/json";
import { SubmissionSettled, configure, defineTool } from "@earendil-works/pi-durable";
import type { ConversationId, ToolRegistration } from "@earendil-works/pi-durable";
import type { AgentDelegate, AnyAgentDelegate, StageId, ToolContext, ToolResult } from "@eisler/contracts";
import { toPiResult } from "./adapter.js";
import { EislerAgentDoc } from "./docs.js";
import { agentDoc, findStage, identityOf, runDoc } from "./runtime.js";
import type { ProjectContext } from "./runtime.js";

const SETTLED_KEY = "done";

/**
 * Adapts an `AgentDelegate` to a parking tool: the call creates a fresh conversation that sees only the brief,
 * sleeps on its settlement without holding a process, and returns what `collect` builds.
 */
export function toDelegateTool(delegate: AnyAgentDelegate, project: ProjectContext): ToolRegistration {
	const typed = delegate as unknown as AgentDelegate<unknown>;
	return defineTool<object, JsonValue, { conversationId: number }>({
		name: delegate.name,
		description: delegate.description,
		parameters: delegate.parameters as object,
		replay: "safe",
		executionMode: "sequential",
		execute: async (args, api, context) => {
			const caller = await api.snapshot(EislerAgentDoc, api.conversationId, context);
			if (caller === undefined || caller.role === "" || caller.stage === "") throw new Error(`Delegate ${delegate.name} was called outside an Eisler agent conversation`);
			const toolContext: ToolContext = {
				project: project.project,
				library: project.library,
				stageKey: caller.stageKey,
				caller: identityOf(caller, api.conversationId),
				signal: context.abortSignal ?? new AbortController().signal,
				progress: (text) => api.output(text.endsWith("\n") ? text : `${text}\n`),
			};
			const settled = await api.readSignal(SubmissionSettled, SETTLED_KEY, context);
			if (settled !== undefined) {
				const conversationId = api.checkpoint?.conversationId;
				if (conversationId === undefined) throw new Error(`Delegate ${delegate.name} woke without its conversation`);
				let result: ToolResult;
				if (settled.kind !== "value" || settled.value.status !== "done") {
					const why = settled.kind === "value" && settled.value.status === "unanswered" ? settled.value.reason : "expired";
					result = { text: `The ${delegate.role} agent did not finish (${why}).`, isError: true };
				} else {
					result = await typed.collect(args, toolContext, { role: delegate.role, model: project.modelOf(delegate.role), conversationId });
				}
				if (result.changed !== undefined && result.changed.length > 0) project.emit({ type: "artifacts", changed: result.changed });
				await api.commit(async (tx) => {
					const doc = await agentDoc(tx, api.conversationId);
					doc.toolCalls += 1;
					if (result.isError === true) doc.toolErrors += 1;
					const stage = findStage(await runDoc(tx, project), caller.stageKey);
					const listed = stage?.conversations.find((c) => c.conversationId === conversationId);
					if (listed !== undefined) listed.active = false;
				}, context);
				return toPiResult(result);
			}

			const generator = caller.generator ?? api.conversationId;
			const conversationId = await api.commit(async (tx) => {
				const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
				if (existing !== undefined) return existing.id;
				const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
				await configure(tx, created.id, project.agentChange(delegate.role, caller.stage as StageId, delegate.tools));
				const doc = await agentDoc(tx, created.id);
				Object.assign(doc, {
					role: delegate.role,
					model: project.modelOf(delegate.role),
					stage: caller.stage,
					stageKey: caller.stageKey,
					round: caller.round,
					iteration: caller.iteration,
					firstIteration: caller.firstIteration,
					maxIterations: caller.maxIterations,
					generator,
					delegatedBy: { role: caller.role, model: caller.model, conversationId: api.conversationId },
				});
				if (caller.item !== undefined) doc.item = caller.item;
				(await agentDoc(tx, generator)).conversations.push({ role: delegate.role, conversationId: created.id });
				findStage(await runDoc(tx, project), caller.stageKey)?.conversations.push({ role: delegate.role, conversationId: created.id, active: true });
				return created.id;
			}, context);
			await api.details({ conversationId }, context);
			const brief = await typed.brief(args, toolContext);
			const conversation = await api.conversation(conversationId as ConversationId, context);
			if (conversation === undefined) throw new Error(`Delegate conversation ${conversationId} does not exist`);
			await conversation.submit({ type: "input", content: brief, requestId: `delegate:${api.taskId}`, notify: { taskId: api.taskId, key: SETTLED_KEY } }, context);
			return { kind: "sleep", checkpoint: { conversationId }, signals: [SubmissionSettled.key(SETTLED_KEY)] };
		},
	}) as unknown as ToolRegistration;
}
