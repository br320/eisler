// The real `@eisler/server` in front of the built site, over a COPY of a real workspace, with no harness: the run
// state, gate, metrics and conversations are read from the copied files, nothing is ever started, and no model
// sign-in is loaded. For looking at the app with a real run's data without touching that run.
//   cp -r ~/eisler-data/... packages/web/.tmp/workspace   (a copy; the Flatpak KiCad cannot read /tmp)
//   node packages/web/dev/serve-snapshot.ts [--workspace packages/web/.tmp/workspace] [--port 8093] [--gate-open]
// `--gate-open` shows the run as waiting at its gate (round from the run state), so the gate's undecided state
// can be looked at; a decision is refused (the snapshot is read-only).
// Node runs this file directly (type stripping), so it uses erasable TypeScript only.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryPaths, projectPaths, workspacePaths } from "@eisler/contracts";
import type { Feedback, GatePackage, ProjectSummary, RunController, RunState, StageMetrics, TranscriptItem } from "@eisler/contracts";
import { DEFAULT_STAGES, owningStage } from "@eisler/harness";
import { createKicadRunner } from "@eisler/kicad-runner";
import * as partsPackage from "@eisler/parts";
import { startServer } from "@eisler/server";
import { createSim } from "@eisler/sim";
import { LIBRARY_GITIGNORE, PROJECT_GITIGNORE, openVersionStore } from "@eisler/store";
import { createVerification } from "@eisler/verification";

const here = dirname(fileURLToPath(import.meta.url));
const option = (name: string, fallback: string): string => {
	const index = process.argv.indexOf(`--${name}`);
	return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
};
const workspace = workspacePaths(resolve(option("workspace", join(here, "..", ".tmp", "workspace"))));
const port = Number(option("port", "8093"));
const gateOpen = process.argv.includes("--gate-open");
if (!existsSync(workspace.projects)) throw new Error(`${workspace.projects} does not exist: copy a workspace there first`);

const readJson = <T>(path: string): T | undefined => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : undefined);
const readJsonl = <T>(path: string): T[] =>
	existsSync(path)
		? readFileSync(path, "utf8")
				.split("\n")
				.filter((line) => line.trim() !== "")
				.map((line) => JSON.parse(line) as T)
		: [];

const slugs = readdirSync(workspace.projects).filter((slug) => existsSync(join(workspace.projects, slug, "project.json")));

function runOf(slug: string): RunState {
	const run = readJson<RunState>(join(projectPaths(workspace, slug).root, ".eisler", "run-state.json"));
	if (!run) throw new Error(`${slug} has no .eisler/run-state.json`);
	if (!gateOpen || !run.gate) return run;
	return { ...run, status: "awaiting-gate", currentStage: "gate", gate: { ...run.gate, open: true } };
}

interface ContentPart {
	readonly type: string;
	readonly text?: string;
	readonly thinking?: string;
	readonly name?: string;
	readonly arguments?: unknown;
}
interface ModelMessage {
	readonly role: string;
	readonly content?: unknown;
	readonly timestamp?: number;
	readonly toolName?: string;
	readonly isError?: boolean;
	readonly stopReason?: string;
	readonly errorMessage?: string;
}

/** Same text as the harness's `entryText` (packages/harness/src/project.ts), read from the copied pi durable store. */
function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return (content as readonly ContentPart[])
		.map((part) => (part.type === "text" ? (part.text ?? "") : part.type === "toolCall" ? `[tool call ${part.name} ${JSON.stringify(part.arguments)}]` : part.type === "image" ? "[image]" : ""))
		.filter((text) => text !== "")
		.join("\n");
}
function entryText(entryId: number, record: { kind?: string; model?: readonly ModelMessage[] }): TranscriptItem {
	const message = record.model?.[0];
	if (message === undefined) return { entryId, role: "system", text: record.kind ?? "" };
	const at = typeof message.timestamp === "number" ? { at: new Date(message.timestamp).toISOString() } : {};
	if (message.role === "user") return { entryId, role: "user", text: contentText(message.content), ...at };
	if (message.role === "assistant") {
		const parts = Array.isArray(message.content) ? (message.content as readonly ContentPart[]) : [];
		const thinking = parts
			.filter((part) => part.type === "thinking" && (part.thinking ?? "") !== "")
			.map((part) => part.thinking)
			.join("\n\n");
		return {
			entryId,
			role: "assistant",
			text: contentText(message.content),
			...at,
			...(thinking === "" ? {} : { thinking }),
			...(message.stopReason === "aborted" ? { interrupted: true } : {}),
			...(message.stopReason === "error" ? { error: message.errorMessage ?? "The model request failed" } : {}),
		};
	}
	if (message.role === "toolResult") return { entryId, role: "tool", text: contentText(message.content), tool: { name: message.toolName ?? "tool", isError: message.isError === true }, ...at };
	return { entryId, role: "system", text: contentText(message.content) || (record.kind ?? "") };
}

const databases = new Map<string, DatabaseSync>();
function database(slug: string): DatabaseSync {
	let db = databases.get(slug);
	if (!db) {
		db = new DatabaseSync(join(projectPaths(workspace, slug).root, ".eisler", "run.sqlite"), { readOnly: true });
		databases.set(slug, db);
	}
	return db;
}

const refuse = (what: string): Promise<never> => Promise.reject(new Error(`The snapshot server is read-only: it cannot ${what}`));

const controller: RunController = {
	async listProjects() {
		return slugs.map((slug): ProjectSummary => {
			const project = readJson<{ name: string; createdAt: string }>(join(workspace.projects, slug, "project.json"));
			const run = runOf(slug);
			return { schema: 1, slug, name: project?.name ?? slug, createdAt: project?.createdAt ?? run.updatedAt, status: run.status, currentStage: run.currentStage, updatedAt: run.updatedAt };
		});
	},
	createProject: () => refuse("create a project"),
	getRun: async (slug) => runOf(slug),
	startRun: () => refuse("start a run"),
	stopRun: () => refuse("stop a run"),
	async getGate(slug) {
		const paths = projectPaths(workspace, slug);
		const gatePackage = readJson<GatePackage>(join(paths.gate, "package.json"));
		if (!gatePackage) return undefined;
		const round = runOf(slug).gate?.round;
		const feedback = existsSync(paths.feedback)
			? readdirSync(paths.feedback)
					.filter((name) => name.endsWith(".json"))
					.map((name) => readJson<Feedback>(join(paths.feedback, name)))
					.filter((item): item is Feedback => item?.status === "open")
			: [];
		return { ...gatePackage, ...(round === undefined ? {} : { round }), feedback };
	},
	decideGate: async () => ({ accepted: false, reason: "The snapshot server is read-only: decisions are not stored" }),
	resolveEscalation: async () => ({ accepted: false, reason: "The snapshot server is read-only" }),
	submitFeedback: () => refuse("store feedback"),
	listStageMetrics: async (slug) => readJsonl<StageMetrics>(projectPaths(workspace, slug).metrics),
	stageRequirements: () => DEFAULT_STAGES,
	async transcript(slug, conversationId, options = {}) {
		const rows = database(slug)
			.prepare("SELECT id, record FROM entries WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?")
			.all(conversationId, options.before ?? Number.MAX_SAFE_INTEGER, options.limit ?? 50) as { id: number; record: string }[];
		return rows.reverse().map((row) => entryText(row.id, JSON.parse(row.record)));
	},
	subscribe: () => () => undefined,
};

const library = libraryPaths(workspace);
const kicad = createKicadRunner();
const parts = await partsPackage.openParts({ library, versions: openVersionStore(library.root, { gitignore: [...LIBRARY_GITIGNORE] }), kicad });
const verification = createVerification({ library, parts, kicad });
const analyses = createSim({ versions: (project) => openVersionStore(project.root, { gitignore: [...PROJECT_GITIGNORE] }) });

const server = await startServer({
	workspace,
	controller,
	library: partsPackage.libraryService(parts, verification.statusReport, verification.attest),
	analyses,
	kicad,
	staticDir: join(here, "..", "dist-static"),
	port,
	stageOf: (project, path) => owningStage(DEFAULT_STAGES, project, path),
	health: async () => ({ kicad: { available: true }, ngspice: { available: false }, models: "faux" }),
	log: (line) => console.log(line),
});
console.log(`snapshot: ${server.url}${gateOpen ? " (gate shown open)" : ""}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void server.close().then(() => process.exit(0)));
