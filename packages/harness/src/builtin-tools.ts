import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, posix, relative as relativeTo, sep } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { defineTool } from "@earendil-works/pi-durable";
import type { ToolExecutionApi, ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import { arr, int, num, obj, oneOf, opt, str, unknown } from "@earendil-works/pi-schema";
import type { AgentRole, DecisionEntry, Finding, Review, StageId } from "@eisler/contracts";
import { WAIVER_KEY_PREFIX } from "@eisler/contracts";
import { resolveInside, writeFileAtomic, writeJson } from "@eisler/store";
import { loadToolImage } from "./adapter.js";
import { runStageChecks, stageCheckIds } from "./checks.js";
import { EislerAgentDoc } from "./docs.js";
import type { EislerAgentState } from "./docs.js";
import { checksRel, listFeedback, logDecision, reviewPath, reviewsRel, updateFeedback } from "./project-files.js";
import { agentDoc, identityOf } from "./runtime.js";
import type { ProjectContext } from "./runtime.js";
import { artifactPresence, hasPassed, isUnder, itemArtifactRoots, iterationName, matchesPattern } from "./stages.js";

const LIBRARY_PREFIX = "library:";
const MAX_TEXT_BYTES = 60_000;
const CRITIC_ROLES: readonly AgentRole[] = ["blind-critic", "design-review-critic", "report-critic"];
const ALL_ROLES: readonly AgentRole[] = ["generator", "blind-critic", "design-review-critic", "library-verifier", "report-critic"];

/** Paths the blind critic may not open: the generator's reasoning lives there. */
const BLIND_DENIED = ["reviews/**", "decisions/**"];
const IMAGE_TYPES: Record<string, "image/png" | "image/jpeg"> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };
const BINARY_HINTS: Record<string, string> = {
	pdf: "PDFs are read with the datasheet tools (kb/parts/verification packages), not read_file.",
	png: "Use view_image to look at an image.",
	jpg: "Use view_image to look at an image.",
	jpeg: "Use view_image to look at an image.",
	step: "STEP models are inspected with the library and PCB render tools.",
	glb: "3D models are inspected with the PCB render tools.",
	zip: "Archives are not readable; read the files they were built from.",
	sqlite: "Databases are queried through the parts tools.",
};

/** Where `write_file` may write, and which tool family owns everything else. */
const FOREIGN_AREAS: readonly (readonly [string, string])[] = [
	["kicad/", "the schematic, PCB and library tools (sch_*, pcb_*, lib_*)"],
	["analysis/", "the analysis tools (sim_*)"],
	["checks/", "nothing: check results are written by the harness (use run_checks)"],
	["decisions/", "log_decision"],
	["release/", "the release tools"],
	["report/", "the report tools"],
	["sources/", "the fetch tools of the parts and knowledge packages"],
	["feedback/", "resolve_feedback"],
	["metrics/", "nothing: metrics are written by the harness"],
];

function text(message: string, isError = false): ToolExecutionResult {
	return { output: [{ type: "text", text: message }], isError };
}

function extension(path: string): string {
	return /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
}

/** Tools every stage needs, defined directly on pi durable because they use run state the contract tools cannot see. */
export function createBuiltinTools(project: ProjectContext): { readonly tools: readonly ToolRegistration[]; rolesOf(name: string): readonly AgentRole[] } {
	async function caller(api: ToolExecutionApi, context: Context): Promise<Readonly<EislerAgentState>> {
		const agent = await api.snapshot(EislerAgentDoc, api.conversationId, context);
		if (agent === undefined || agent.role === "") throw new Error("This conversation is not an Eisler agent");
		return agent;
	}

	async function count(api: ToolExecutionApi, context: Context, result: ToolExecutionResult): Promise<ToolExecutionResult> {
		await api.commit(async (tx) => {
			const doc = await agentDoc(tx, api.conversationId);
			doc.toolCalls += 1;
			if (result.isError === true) doc.toolErrors += 1;
		}, context);
		return result;
	}

	/** Real path of `absolute` with symlinks followed in the part of it that exists. */
	async function followLinks(absolute: string): Promise<string> {
		try {
			return await realpath(absolute);
		} catch (error) {
			const parent = dirname(absolute);
			if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === absolute) throw error;
			return join(await followLinks(parent), basename(absolute));
		}
	}

	/** Throws when the project-relative path is closed to the calling agent. `shown` is the path as the model wrote it. */
	function refuseClosed(agent: Readonly<EislerAgentState>, relative: string, shown: string): void {
		if (agent.critic === "blind" && BLIND_DENIED.some((pattern) => matchesPattern(pattern, relative) || matchesPattern(pattern.replace("/**", ""), relative))) {
			throw new Error(`"${shown}" is closed to the blind critic (reviews and the decision log hold the generator's reasoning)`);
		}
		if (agent.critic === "design-review" && matchesPattern("reviews/**/blind.json", relative)) {
			throw new Error(`"${shown}" is closed to the design-review critic (the two reviews are independent)`);
		}
		if (relative === ".eisler" || relative.startsWith(".eisler/") || relative === ".git" || relative.startsWith(".git/")) {
			throw new Error(`"${shown}" is internal state, not a project file`);
		}
		const sibling = agent.critic === undefined ? undefined : siblingInProgress(agent, relative);
		if (sibling !== undefined) {
			throw new Error(`"${shown}" belongs to ${sibling}, which is still being worked on; review ${agent.stageKey} on its own artifacts`);
		}
	}

	/** The key of another feature's instance of the caller's per-feature stage that owns `relative` and has not passed. */
	function siblingInProgress(agent: Readonly<EislerAgentState>, relative: string): string | undefined {
		if (agent.item === undefined || agent.stage === "") return undefined;
		const requirement = project.stages.find((s) => s.stage === agent.stage);
		if (requirement?.perFeature !== true) return undefined;
		for (const stage of project.latestRun()?.stages ?? []) {
			if (stage.stage !== agent.stage || stage.item === undefined || stage.item === agent.item || hasPassed(stage.status)) continue;
			if (itemArtifactRoots(requirement, project.project.slug, stage.item).some((root) => isUnder(root, relative))) return stage.key;
		}
		return undefined;
	}

	/**
	 * Resolves a model-given path inside the project or (with `library:`) the library. Throws with a clear message.
	 * `relative` is the path the file really has below the root: normalised (no `.`, `..`, doubled or trailing
	 * slashes) and with symlinks followed. Every access rule, here and in the tools, is applied to it and never to
	 * the spelling the model chose.
	 */
	async function locate(agent: Readonly<EislerAgentState>, path: string): Promise<{ absolute: string; relative: string; inLibrary: boolean }> {
		const inLibrary = path.startsWith(LIBRARY_PREFIX);
		const given = inLibrary ? path.slice(LIBRARY_PREFIX.length) : path;
		const where = inLibrary ? "library" : "project";
		const normalised = posix.normalize(given).replace(/\/+$/, "");
		if (given.includes("\0") || posix.isAbsolute(given) || normalised === ".." || normalised.startsWith("../")) {
			throw new Error(`"${path}" must be a relative path inside the ${where}`);
		}
		const root = inLibrary ? project.library.root : project.project.root;
		const absolute = resolveInside(root, normalised);
		const real = relativeTo(await followLinks(root), await followLinks(absolute)).split(sep).join("/");
		if (real === ".." || real.startsWith("../")) throw new Error(`"${path}" leaves the ${where} through a symlink`);
		if (!inLibrary) {
			refuseClosed(agent, normalised === "." ? "" : normalised, path);
			refuseClosed(agent, real, path);
		}
		return { absolute, relative: real, inLibrary };
	}

	type Body<A> = (args: A, agent: Readonly<EislerAgentState>, api: ToolExecutionApi, context: Context) => Promise<ToolExecutionResult>;

	const roles = new Map<string, readonly AgentRole[]>();

	/** Wraps a tool body with the role check, error-to-result conversion and call counting. */
	function builtin<P extends object, A>(spec: { name: string; description: string; parameters: P; roles: readonly AgentRole[]; write?: boolean }, body: Body<A>): ToolRegistration {
		roles.set(spec.name, spec.roles);
		return defineTool({
			name: spec.name,
			description: spec.description,
			parameters: spec.parameters,
			replay: "safe",
			executionMode: spec.write === true ? "sequential" : "parallel",
			execute: async (args, api, context) => {
				let result: ToolExecutionResult;
				try {
					const agent = await caller(api, context);
					if (!spec.roles.includes(agent.role as AgentRole)) throw new Error(`Tool ${spec.name} is not available to role ${agent.role}`);
					result = await body(args as A, agent, api, context);
				} catch (error) {
					result = text(`${spec.name}: ${(error as Error).message}`, true);
				}
				return count(api, context, result);
			},
		}) as unknown as ToolRegistration;
	}

	const readFileTool = builtin<object, { path: string; offset?: number; limit?: number }>(
		{
			name: "read_file",
			description: "Read a text file of the project (path relative to the project root) or of the library (prefix `library:`). Long files are truncated; use offset/limit (lines) to page.",
			parameters: obj({ path: str(), offset: opt(int({ minimum: 0 })), limit: opt(int({ minimum: 1 })) }),
			roles: ALL_ROLES,
		},
		async (args, agent) => {
			const target = await locate(agent, args.path);
			const hint = BINARY_HINTS[extension(target.relative)];
			if (hint !== undefined) return text(`read_file does not read .${extension(target.relative)} files. ${hint}`, true);
			const content = await readFile(target.absolute, "utf8");
			const lines = content.split("\n");
			const offset = args.offset ?? 0;
			let body = lines.slice(offset, args.limit === undefined ? undefined : offset + args.limit).join("\n");
			let note = "";
			if (body.length > MAX_TEXT_BYTES) {
				body = body.slice(0, MAX_TEXT_BYTES);
				note = `\n[truncated at ${MAX_TEXT_BYTES} characters of ${content.length}; the file has ${lines.length} lines — page with offset/limit]`;
			}
			return text(body + note);
		},
	);

	const listFilesTool = builtin<object, { path?: string }>(
		{
			name: "list_files",
			description: "List a directory of the project (relative path, default the root) or of the library (prefix `library:`).",
			parameters: obj({ path: opt(str()) }),
			roles: ALL_ROLES,
		},
		async (args, agent) => {
			const target = await locate(agent, args.path ?? "");
			const entries = await readdir(target.absolute, { withFileTypes: true });
			const lines: string[] = [];
			for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
				if (!target.inLibrary && target.relative === "" && (entry.name === ".git" || entry.name === ".eisler")) continue;
				if (entry.isDirectory()) lines.push(`${entry.name}/`);
				else lines.push(`${entry.name}  ${(await stat(`${target.absolute}/${entry.name}`)).size} bytes`);
			}
			return text(lines.length === 0 ? "(empty)" : lines.join("\n"));
		},
	);

	const viewImageTool = builtin<object, { path: string }>(
		{
			name: "view_image",
			description: "Look at a PNG or JPEG file of the project or (prefix `library:`) the library.",
			parameters: obj({ path: str() }),
			roles: ALL_ROLES,
		},
		async (args, agent) => {
			const target = await locate(agent, args.path);
			const mimeType = IMAGE_TYPES[extension(target.relative)];
			if (mimeType === undefined) return text(`view_image shows .png and .jpg files; "${args.path}" is neither`, true);
			const image = await loadToolImage({ path: target.absolute, mimeType });
			return { output: [{ type: "text", text: args.path }, image], isError: image.type === "text" };
		},
	);

	function writableReason(agent: Readonly<EislerAgentState>, relative: string): string | undefined {
		const own = [reviewsRel(agent.stageKey, "package.md"), reviewsRel(agent.stageKey, "responses.json")];
		const allowed = ["spec/**", "concept/**", "gate/package.json", "pcb/*.md", ...own];
		if (allowed.some((pattern) => matchesPattern(pattern, relative))) return undefined;
		const foreign = FOREIGN_AREAS.find(([prefix]) => relative.startsWith(prefix));
		if (foreign !== undefined) return `"${relative}" is not written with write_file; use ${foreign[1]}`;
		if (relative.startsWith("reviews/")) return `Only ${own.join(" and ")} may be written under reviews/ in this stage; iteration directories are written by the review gate`;
		return `write_file writes text artifacts under spec/, concept/, gate/package.json, pcb/*.md and ${own.join(", ")}; "${relative}" is none of these`;
	}

	const writeFileTool = builtin<object, { path: string; content: string }>(
		{
			name: "write_file",
			description:
				"Write a text artifact of the project: spec/**, concept/**, gate/package.json, pcb/*.md, and this stage's reviews/<stage>/package.md and responses.json. KiCad, analysis, release and report files have their own tools.",
			parameters: obj({ path: str(), content: str() }),
			roles: ["generator"],
			write: true,
		},
		async (args, agent) => {
			const target = await locate(agent, args.path);
			if (target.inLibrary) return text("write_file does not write to the library; use the library tools", true);
			const reason = writableReason(agent, target.relative);
			if (reason !== undefined) return text(reason, true);
			await writeFileAtomic(target.absolute, args.content);
			project.emit({ type: "artifacts", changed: [{ path: target.relative }] });
			return { ...text(`Wrote ${target.relative} (${Buffer.byteLength(args.content)} bytes)`), details: { changed: [{ path: target.relative }] } };
		},
	);

	const logDecisionTool = builtin<object, { key: string; kind?: DecisionEntry["kind"]; title: string; decision: string; rationale: string; alternatives?: { option: string; rejectedBecause: string }[]; evidence?: unknown[]; supersedes?: string }>(
		{
			name: "log_decision",
			description:
				"Record a design decision in decisions/log.jsonl and get its id (D-nnnn). `key` is your own stable name for it: logging the same key again returns the first entry. Kinds: decision, assumption, exclusion (a waived check issue), deviation (a finding you do not follow). An exclusion you log does not accept a library item below the minimum release status: only the owner can, from the web UI, so write what the owner must decide in your review package instead.",
			parameters: obj({
				key: str({ minLength: 1 }),
				kind: opt(oneOf(["decision", "assumption", "exclusion", "deviation"])),
				title: str({ minLength: 1 }),
				decision: str({ minLength: 1 }),
				rationale: str({ minLength: 1 }),
				alternatives: opt(arr(obj({ option: str(), rejectedBecause: str() }))),
				evidence: opt(arr(unknown())),
				supersedes: opt(str()),
			}),
			roles: ["generator"],
			write: true,
		},
		async (args, agent, api) => {
			if (args.key.startsWith(WAIVER_KEY_PREFIX)) return text(`log_decision refused: keys starting "${WAIVER_KEY_PREFIX}" are the owner's library waivers, which only a person can give (web UI, Checks page). Write what the owner must decide in your review package.`, true);
			const { entry, created } = await logDecision(
				project.project,
				{
					key: args.key,
					kind: args.kind ?? "decision",
					stageKey: agent.stageKey,
					title: args.title,
					decision: args.decision,
					rationale: args.rationale,
					...(args.alternatives === undefined ? {} : { alternatives: args.alternatives }),
					...(args.evidence === undefined ? {} : { evidence: args.evidence as NonNullable<DecisionEntry["evidence"]> }),
					...(args.supersedes === undefined ? {} : { supersedes: args.supersedes }),
					author: identityOf(agent, api.conversationId),
				},
				project.iso(),
			);
			if (created) project.emit({ type: "decision", entry });
			return text(created ? `Logged ${entry.id} (${entry.kind}): ${entry.title}` : `Key "${args.key}" is already logged as ${entry.id}: ${entry.title}`);
		},
	);

	const resolveFeedbackTool = builtin<object, { id: string; status: "addressed" | "declined"; note: string; decisionId?: string }>(
		{
			name: "resolve_feedback",
			description: "Close an owner feedback item routed to you: `addressed` (you acted on it) or `declined` (you did not, and why), with a note.",
			parameters: obj({ id: str(), status: oneOf(["addressed", "declined"]), note: str({ minLength: 1 }), decisionId: opt(str()) }),
			roles: ["generator"],
			write: true,
		},
		async (args) => {
			const resolution = { note: args.note, at: project.iso(), ...(args.decisionId === undefined ? {} : { decisionId: args.decisionId }) };
			const item = await updateFeedback(project.project, args.id, (f) => (f.status === "addressed" || f.status === "declined" ? f : { ...f, status: args.status, resolution }));
			if (item === undefined) return text(`No feedback item ${args.id}`, true);
			project.emit({ type: "feedback", feedback: item });
			return text(`Feedback ${item.id} is ${item.status}`);
		},
	);

	async function stageSummary(agent: Readonly<EislerAgentState>): Promise<string[]> {
		const requirement = project.requirement(agent.stage as StageId);
		const lines = [`Stage ${agent.stageKey}, iteration ${agent.iteration} / ${agent.maxIterations}`, "Required artifacts:"];
		for (const artifact of await artifactPresence(project.project, requirement, agent.item)) {
			lines.push(`- ${artifact.files.length > 0 ? "present" : "MISSING"}: ${artifact.pattern} — ${artifact.description}`);
		}
		return lines;
	}

	const stageStatusTool = builtin<object, Record<string, never>>(
		{
			name: "stage_status",
			description: "What the review gate will require of this stage: each required artifact (present or missing), each check with its last result, and open owner feedback.",
			parameters: obj({}),
			roles: ["generator"],
		},
		async (_args, agent) => {
			const requirement = project.requirement(agent.stage as StageId);
			const lines = await stageSummary(agent);
			lines.push("Checks (last result):");
			for (const id of stageCheckIds(requirement)) {
				let last = "not run yet";
				for (let iteration = agent.iteration; iteration >= 1 && last === "not run yet"; iteration--) {
					const stored = await readFile(`${project.project.root}/${checksRel(agent.stageKey, iteration, `${id}.json`)}`, "utf8").catch(() => undefined);
					if (stored !== undefined) {
						const parsed = JSON.parse(stored) as { status: string; summary: string };
						last = `${parsed.status} in iteration ${iteration} — ${parsed.summary}`;
					}
				}
				lines.push(`- ${id}: ${last}`);
			}
			const open = (await listFeedback(project.project)).filter((item) => item.status === "delivered" && item.deliveredTo === agent.stageKey);
			if (open.length > 0) lines.push("Open owner feedback:", ...open.map((item) => `- ${item.id} on ${item.target.path}: ${item.text}`));
			return text(lines.join("\n"));
		},
	);

	const runChecksTool = builtin<object, Record<string, never>>(
		{
			name: "run_checks",
			description: "Run this stage's deterministic checks now and return their summaries. Does not advance the iteration and stores nothing.",
			parameters: obj({}),
			roles: ["generator"],
			write: true,
		},
		async (_args, agent, _api, context) => {
			const requirement = project.requirement(agent.stage as StageId);
			const { results } = await runStageChecks(project.checks, requirement, {
				project: project.project,
				library: project.library,
				stageKey: agent.stageKey,
				iteration: agent.iteration,
				signal: context.abortSignal ?? new AbortController().signal,
			});
			const lines: string[] = [];
			for (const result of results) {
				lines.push(`${result.checkId}: ${result.status} — ${result.summary}`);
				const errors = result.issues.filter((issue) => issue.severity === "error" && issue.excluded !== true);
				for (const issue of errors.slice(0, 10)) lines.push(`  - ${issue.code}: ${issue.message}`);
				if (errors.length > 10) lines.push(`  - … ${errors.length - 10} more`);
			}
			return text(lines.join("\n"), results.some((result) => result.status === "error"));
		},
	);

	const findingSchema = obj({
		id: str({ minLength: 1 }),
		severity: oneOf(["blocker", "major", "minor", "note"]),
		title: str({ minLength: 1 }),
		detail: str({ minLength: 1 }),
		recommendation: opt(str()),
		at: opt(arr(obj({ path: str(), anchor: opt(unknown()) }))),
		evidence: opt(arr(obj({ document: str(), sha256: opt(str()), page: opt(num()), locator: opt(str()), quote: opt(str()) }))),
		relatesTo: opt(arr(str())),
	});

	const submitReviewTool = builtin<object, { verdict: "accept" | "revise"; summary: string; findings: Finding[] }>(
		{
			name: "submit_review",
			description: "Submit your review and finish. `blocker` and `major` findings send the work back; `minor` and `note` are recorded. Calling it again replaces your review.",
			parameters: obj({ verdict: oneOf(["accept", "revise"]), summary: str({ minLength: 1 }), findings: arr(findingSchema) }),
			roles: CRITIC_ROLES,
			write: true,
		},
		async (args, agent, api) => {
			if (agent.critic === undefined) return text("This conversation is not a critic of a review round", true);
			const ids = new Set(args.findings.map((finding) => finding.id));
			if (ids.size !== args.findings.length) return text("Finding ids must be unique within the review", true);
			// A per-feature stage's review binds to that feature's own files, not to the other features in progress.
			const scope = await project.stageScope(agent.stageKey);
			const revision = await project.versions.revision(scope?.inputs ?? ["."]).catch(() => undefined);
			const review: Review = {
				schema: 1,
				stageKey: agent.stageKey,
				iteration: agent.iteration,
				critic: agent.critic,
				verdict: args.verdict,
				summary: args.summary,
				findings: args.findings,
				inputs: agent.inputs ?? [],
				reviewer: identityOf(agent, api.conversationId),
				createdAt: project.iso(),
				...(revision === undefined ? {} : { revision }),
			};
			await writeJson(reviewPath(project.project, agent.stageKey, agent.iteration, agent.critic), review);
			const relative = reviewsRel(agent.stageKey, iterationName(agent.iteration), `${agent.critic}.json`);
			project.emit({ type: "artifacts", changed: [{ path: relative }] });
			return { ...text(`Review recorded at ${relative} (${args.findings.length} finding(s), verdict ${args.verdict}).`), control: { terminate: true } };
		},
	);

	const tools = [readFileTool, listFilesTool, viewImageTool, writeFileTool, logDecisionTool, resolveFeedbackTool, stageStatusTool, runChecksTool, submitReviewTool];
	return { tools, rolesOf: (name) => roles.get(name) ?? [] };
}
