import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { CredentialStore, Models, Provider } from "@earendil-works/pi-ai";
import { ModelsServiceError, libraryPaths, workspacePaths } from "@eisler/contracts";
import type { AgentRole, ModelsStatus, AnalysisService, CheckDefinition, LibraryPaths, LibraryService, ToolPackage, WorkspacePaths } from "@eisler/contracts";
import { DEFAULT_STAGES, createHarness, harnessChecks, owningStage } from "@eisler/harness";
import type { EislerHarness, RoleConfig } from "@eisler/harness";
import * as kicadLib from "@eisler/kicad-lib";
import * as kicadPcb from "@eisler/kicad-pcb";
import * as kicadRunner from "@eisler/kicad-runner";
import type { KicadRunner } from "@eisler/kicad-runner";
import * as kicadSch from "@eisler/kicad-sch";
import * as knowledge from "@eisler/knowledge";
import * as partsPackage from "@eisler/parts";
import type { Parts } from "@eisler/parts";
import * as report from "@eisler/report";
import { createTailnetIdentity, startServer } from "@eisler/server";
import type { EislerServer } from "@eisler/server";
import * as sim from "@eisler/sim";
import { LIBRARY_GITIGNORE, PROJECT_GITIGNORE, initWorkspace, openVersionStore, sha256File } from "@eisler/store";
import * as verificationPackage from "@eisler/verification";
import type { Verification } from "@eisler/verification";
import { planBind, tailnetSignInEnabled, tailscaleAddress } from "./bind.js";
import type { BindPlan } from "./bind.js";
import { DEFAULT_PORT, defaultWorkspace, saveMaxParallelAgents, saveModelRoles } from "./config.js";
import type { EislerConfig } from "./config.js";
import { lockWorkspace } from "./lock.js";
import { createModelSetup } from "./models.js";
import type { FauxBrain, ModelSetup } from "./models.js";
import { withParallelSetting } from "./parallel.js";
import type { ParallelSetting } from "./parallel.js";
import { toolPolicy } from "./policy.js";

const TAILSCALE_RETRY_MS = 15_000;
/** Names the harness registers itself; a domain tool must not reuse one. */
const HARNESS_TOOL_NAMES = ["read_file", "list_files", "view_image", "write_file", "log_decision", "resolve_feedback", "stage_status", "run_checks", "submit_review"];

export interface ComposeOptions {
	/** Start the HTTP server (default true). */
	serve?: boolean;
	/** Replaces the model collection built from the config (tests). Roles then need `roles` too. */
	models?: Models;
	roles?: Record<AgentRole, RoleConfig>;
	/**
	 * Faux mode only: scripted agents, installed before the harness exists. The harness resumes interrupted runs
	 * the moment it is created, so a script installed afterwards could miss the first model request.
	 */
	fauxBrains?: Partial<Record<AgentRole, FauxBrain>>;
	/**
	 * Where subscription sign-ins are stored. Absent: in memory only — `serve` passes the file store; tests and
	 * the demo must never read or write the owner's credentials.
	 */
	credentials?: CredentialStore;
	/** The config file roles chosen in the web UI are written to. Absent: they last until the process ends. */
	configFile?: string;
	/** Extra model providers to register (tests: a stand-in with a subscription sign-in). */
	modelProviders?: readonly Provider[];
	/** Overrides `config.server.port`; 0 picks a free port. */
	port?: number;
	log?: (line: string) => void;
}

export interface Composition {
	readonly harness: EislerHarness;
	readonly servers: EislerServer[];
	/** One URL per bound address. */
	readonly urls: string[];
	readonly workspace: WorkspacePaths;
	readonly library: LibraryPaths;
	readonly kicad: KicadRunner;
	readonly parts: Parts;
	readonly verification: Verification;
	readonly libraryService: LibraryService;
	readonly analyses: AnalysisService;
	readonly modelSetup: ModelSetup;
	/** Why no design run can start (the server refuses them with this), as last checked; empty when the models are usable. */
	readonly modelProblems: readonly string[];
	readonly toolPackages: readonly ToolPackage[];
	readonly checks: readonly CheckDefinition[];
	close(): Promise<void>;
}

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The built frontend, when `npm run build:web` has been run. */
export const STATIC_DIR = resolve(packageRoot, "..", "web", "dist-static");
/** The signed Android app, when `deploy/build-apk.sh` has been run; served at `/eisler.apk`. */
export const ANDROID_APK = resolve(packageRoot, "..", "..", "android", "dist", "eisler.apk");

function isInside(root: string, path: string): boolean {
	return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** The Flatpak KiCad sees only `$HOME` (or `kicad.sandboxRoot`); a workspace elsewhere cannot be checked or rendered. */
export function workspaceProblem(config: EislerConfig, workspaceRoot: string): string | undefined {
	const sandbox = config.kicad?.sandboxRoot === undefined ? homedir() : config.kicad.sandboxRoot;
	if (sandbox === null || isInside(resolve(sandbox), workspaceRoot)) return undefined;
	return `The workspace ${workspaceRoot} is outside ${sandbox}, which is all the Flatpak KiCad can see. Move it under ${sandbox}, or set "kicad.sandboxRoot" (null for a native KiCad).`;
}

/** Fails fast, naming the tool or check, when the composition is inconsistent. */
export function assertComposition(toolPackages: readonly ToolPackage[], checks: readonly CheckDefinition[]): void {
	const seen = new Map<string, string>(HARNESS_TOOL_NAMES.map((name) => [name, "harness"]));
	for (const pkg of toolPackages) {
		for (const tool of [...pkg.tools, ...(pkg.delegates ?? [])]) {
			const other = seen.get(tool.name);
			if (other !== undefined) throw new Error(`Tool "${tool.name}" is provided by both ${other} and ${pkg.name}; tool names must be unique`);
			seen.set(tool.name, pkg.name);
		}
	}
	const registered = new Set([...harnessChecks, ...checks].map((check) => check.id));
	if (registered.size !== harnessChecks.length + checks.length) {
		const ids = [...harnessChecks, ...checks].map((check) => check.id);
		throw new Error(`Check "${ids.find((id, index) => ids.indexOf(id) !== index)}" is registered twice`);
	}
	for (const stage of DEFAULT_STAGES) {
		for (const id of stage.checks) {
			if (!registered.has(id)) throw new Error(`Stage "${stage.stage}" names the check "${id}", which no package registers`);
		}
	}
}

/** GLB of a library STEP model on its footprint, rendered once per content of the STEP file. */
function modelGlbRenderer(library: LibraryPaths, kicad: KicadRunner): (stepPath: string) => Promise<string> {
	return async (stepPath) => {
		const name = basename(stepPath, ".step");
		const outDir = join(library.root, ".cache", "glb", `${name}-${(await sha256File(stepPath)).slice(0, 16)}`);
		const glb = join(outDir, `${name}.glb`);
		if (existsSync(glb)) return glb;
		await mkdir(outDir, { recursive: true });
		return kicadLib.renderModelGlb({ library, name, kicad, outDir });
	};
}

/**
 * Builds the whole application from a config: storage, KiCad runner, every tool and check package, the harness
 * (which resumes interrupted runs by itself) and, unless `serve: false`, the HTTP server.
 *
 * One process per workspace: the workspace is locked before anything in it is opened, and a second `compose` on
 * it throws `WorkspaceLockedError`. When a later step throws, everything opened so far is closed again.
 */
export async function compose(config: EislerConfig, options: ComposeOptions = {}): Promise<Composition> {
	const log = options.log ?? ((line: string) => console.log(line));
	const workspace = workspacePaths(resolve(config.workspace ?? defaultWorkspace()));
	const blocked = workspaceProblem(config, workspace.root);
	if (blocked !== undefined) throw new Error(blocked);
	const token = process.env.EISLER_TOKEN === "" ? undefined : process.env.EISLER_TOKEN;
	const serve = options.serve !== false;
	// Decided before anything is created, so a refused start leaves nothing behind.
	const bind = serve ? await planBind(config.server?.bind, token) : undefined;
	if (config.fetch?.allowLocal === true) process.env.EISLER_ALLOW_LOCAL_FETCH = "1";

	await mkdir(workspace.root, { recursive: true });
	// Before the harness exists: it resumes runs the moment it is created, and two harnesses would drive the same run.
	const lock = await lockWorkspace(workspace.root, log);
	/** What has been opened, in order; closed in reverse by `close()` and when a later step throws. */
	const opened: (() => Promise<void>)[] = [() => lock.release()];
	let closed = false;
	const close = async (): Promise<void> => {
		if (closed) return;
		closed = true;
		let failure: unknown;
		for (const closeOne of opened.reverse()) {
			await closeOne().catch((error: unknown) => {
				failure ??= error;
			});
		}
		if (failure !== undefined) throw failure;
	};
	try {
		return await build(config, options, { log, workspace, token, bind, opened, close });
	} catch (error) {
		await close().catch((closeError: Error) => log(`Closing after a failed start also failed: ${closeError.message}`));
		throw error;
	}
}

interface BuildContext {
	log: (line: string) => void;
	workspace: WorkspacePaths;
	token: string | undefined;
	bind: BindPlan | undefined;
	/** Every closer is pushed here as soon as its resource exists. */
	opened: (() => Promise<void>)[];
	close: () => Promise<void>;
}

async function build(config: EislerConfig, options: ComposeOptions, { log, workspace, token, bind, opened, close }: BuildContext): Promise<Composition> {
	await initWorkspace(workspace);
	const library = libraryPaths(workspace);
	const kicad = kicadRunner.createKicadRunner({
		...(config.kicad?.cli === undefined ? {} : { cli: config.kicad.cli }),
		...(config.kicad?.python === undefined ? {} : { python: config.kicad.python }),
		...(config.kicad?.timeoutMs === undefined ? {} : { timeoutMs: config.kicad.timeoutMs }),
		...(config.kicad?.sandboxRoot === undefined ? {} : { sandboxRoot: config.kicad.sandboxRoot }),
	});
	const minimumStatus = config.library?.minimumStatus ?? "datasheet-verified";
	const fab = knowledge.fabProfile(config.fab);

	const parts = await partsPackage.openParts({ library, versions: openVersionStore(library.root, { gitignore: [...LIBRARY_GITIGNORE] }), kicad });
	opened.push(() => parts.close());
	const verification = verificationPackage.createVerification({ library, parts, kicad, minimumStatus });
	const analyses = sim.createSim({ versions: (project) => openVersionStore(project.root, { gitignore: [...PROJECT_GITIGNORE] }) });
	const libraryService = partsPackage.libraryService(parts, verification.statusReport, verification.attest);
	const reportDeps: report.ReportDeps = { analyses, library: libraryService, minimumStatus };

	const toolPackages: ToolPackage[] = [
		kicadRunner.createToolPackage(kicad),
		knowledge.toolPackage,
		kicadLib.createToolPackage({ kicad, recordChange: (change, paths) => parts.recordChange(change, paths) }),
		kicadSch.createToolPackage({ kicad, resolvePart: (ipn) => resolvePart(parts, ipn) }),
		kicadPcb.createToolPackage({ kicad, fab: () => fab }),
		partsPackage.createToolPackage(parts),
		verificationPackage.createToolPackage(verification),
		sim.createToolPackage(analyses),
		report.createToolPackage(reportDeps),
	];
	const checks: CheckDefinition[] = [
		...kicadRunner.createChecks(kicad),
		...kicadLib.checks,
		...partsPackage.createChecks(parts),
		...kicadSch.createChecks({ kicad, resolvePart: (ipn) => resolvePart(parts, ipn) }),
		...kicadPcb.createChecks({ kicad, fab: () => fab }),
		...verificationPackage.createChecks(verification),
		...sim.createChecks(analyses),
		...report.createChecks(reportDeps),
	];
	assertComposition(toolPackages, checks);

	const { configFile } = options;
	const modelSetup =
		options.models === undefined
			? await createModelSetup(config.models, {
					log,
					...(options.credentials === undefined ? {} : { credentials: options.credentials }),
					...(options.modelProviders === undefined ? {} : { providers: options.modelProviders }),
					...(configFile === undefined ? {} : { persistRoles: (chosen) => saveModelRoles(configFile, chosen) }),
				})
			: undefined;
	if (modelSetup !== undefined) opened.push(async () => modelSetup.close());
	for (const [role, brain] of Object.entries(options.fauxBrains ?? {}) as [AgentRole, FauxBrain][]) {
		if (modelSetup === undefined || config.models !== "faux") throw new Error("compose: fauxBrains needs models: \"faux\"");
		modelSetup.setBrain(role, brain);
	}
	// Asked again whenever a run is about to start: the owner signs in, signs out and picks models while the
	// server runs. Models passed in by a caller are its business.
	let modelProblems: readonly string[] = [];
	const currentModelProblems = async (): Promise<readonly string[]> => {
		modelProblems = modelSetup === undefined ? [] : await modelSetup.problems();
		return modelProblems;
	};
	if ((await currentModelProblems()).length > 0) log(`Models are not configured, so design runs are refused: ${modelProblems.join("; ")}`);
	const runBlocked = async (): Promise<string | undefined> => {
		const problems = await currentModelProblems();
		return problems.length === 0 ? undefined : `Design runs cannot start until the models are configured. ${problems.join("; ")}`;
	};
	const roles = options.roles ?? modelSetup?.roles;
	if (roles === undefined) throw new Error("compose: `models` was given without `roles`");
	const parallel: ParallelSetting = { value: config.maxParallelAgents ?? 1 };
	const harness = await createHarness({
		workspace,
		models: options.models ?? (modelSetup as ModelSetup).models,
		roles,
		toolPackages,
		checks,
		toolPolicy,
		...(config.limits === undefined ? {} : { limits: config.limits }),
		maxParallelAgents: () => parallel.value,
		// What a feature's concept stage owns besides its directory: the analyses it defined (path-scoped commits).
		ownedPaths: async (project, stageKey) =>
			(await analyses.list(project)).filter((summary) => summary.definition.stageKey === stageKey).map((summary) => `analysis/${summary.definition.id}`),
		onReport: (entry) => log(`harness: ${entry.kind}: ${entry.message}`),
	});
	opened.push(() => harness.close());
	// A role switch reaches running stages too: their conversations move to the new model from the next request.
	const stopFollowing = modelSetup?.onRolesChanged((changes) => harness.rolesChanged(changes));
	if (stopFollowing !== undefined) opened.push(async () => stopFollowing());

	const servers: EislerServer[] = [];
	const urls: string[] = [];
	let tailscaleTimer: NodeJS.Timeout | undefined;
	// Servers close first (pushed last), so no request reaches a harness that is shutting down.
	opened.push(async () => {
		if (tailscaleTimer !== undefined) clearInterval(tailscaleTimer);
		tailscaleTimer = undefined;
		for (const server of servers) await server.close();
	});
	if (bind !== undefined) {
		for (const warning of bind.warnings) log(`WARNING: ${warning}`);
		const staticDir = existsSync(join(STATIC_DIR, "index.html")) ? STATIC_DIR : undefined;
		if (staticDir === undefined) log(`The web frontend is not built (${STATIC_DIR} is missing): serving the API only. Run "npm run build:web".`);
		const stages = harness.stageRequirements();
		// One identity checker for every listener, so its cache is shared. Without a token the server is open anyway.
		const tailnetIdentity = token !== undefined && tailnetSignInEnabled(config.server) ? createTailnetIdentity() : undefined;
		if (tailnetIdentity !== undefined) log("Tailnet sign-in is on: devices of this host's Tailscale user need no token (server.tailnetSignIn).");
		/** The model lines of the health response: why runs are refused, and how the models in use are authorised. */
		const modelHealth = async (): Promise<{ modelProblems?: readonly string[]; modelsVia?: ("subscription" | "api-key")[] }> => {
			const problems = await currentModelProblems();
			if (modelSetup === undefined || modelSetup.mode === "faux") return problems.length === 0 ? {} : { modelProblems: problems };
			const used = new Set(Object.values(modelSetup.roles).map((role) => role.model.provider));
			const status = await modelSetup.service.status();
			const via = new Set(status.providers.filter((provider) => used.has(provider.id) && provider.configuredVia !== null).map((provider) => provider.configuredVia as "subscription" | "api-key"));
			return { ...(problems.length === 0 ? {} : { modelProblems: problems }), ...(via.size === 0 ? {} : { modelsVia: [...via] }) };
		};
		const listen = (host: string[], port: number): Promise<EislerServer> =>
			startServer({
				workspace,
				controller: harness,
				library: libraryService,
				analyses,
				kicad,
				...(staticDir === undefined ? {} : { staticDir }),
				host,
				port,
				...(token === undefined ? {} : { authToken: token }),
				...(tailnetIdentity === undefined ? {} : { tailnetIdentity }),
				androidApk: ANDROID_APK,
				health: async () => ({
					kicad: await kicad.version().then(
						(version) => ({ available: true, version }),
						() => ({ available: false }),
					),
					ngspice: await analyses.toolVersions().then((versions) => (versions.ngspice === undefined ? { available: false } : { available: true, version: versions.ngspice })),
					models: (modelSetup?.mode ?? "configured") === "faux" ? "faux" : "configured",
					...(await modelHealth()),
				}),
				...(modelSetup === undefined ? {} : { models: withParallelSetting(modelSetup.service, parallel, configFile === undefined ? undefined : (value) => saveMaxParallelAgents(configFile, value), log) }),
				runBlocked,
				modelGlb: modelGlbRenderer(library, kicad),
				itemFrame: async (path) => kicadLib.itemFrame(path.endsWith(".kicad_sym") ? "symbol" : "footprint", await readFile(path, "utf8")),
				stageOf: (project, path) => owningStage(stages, project, path),
				log,
			});
		if (bind.addresses.length === 0 && !bind.waitingForTailscale) throw new Error("server.bind resolved to no address");
		let port = options.port ?? config.server?.port ?? DEFAULT_PORT;
		if (bind.addresses.length > 0) {
			const server = await listen(bind.addresses, port);
			servers.push(server);
			urls.push(...server.urls);
			port = Number(new URL(server.url).port);
		}
		if (bind.waitingForTailscale) {
			log(`Tailscale has no address yet: serving ${bind.addresses.join(", ") || "nothing"} and checking again every ${TAILSCALE_RETRY_MS / 1000} s.`);
			// The timer runs until a listen succeeds: `tailscale ip -4` can answer before the address can be bound.
			let attempting = false;
			let lastFailure: string | undefined;
			tailscaleTimer = setInterval(() => {
				if (attempting) return;
				attempting = true;
				void (async () => {
					const address = await tailscaleAddress();
					if (address === undefined || tailscaleTimer === undefined) return;
					if (!urls.some((url) => new URL(url).hostname === address)) {
						const server = await listen([address], port);
						if (tailscaleTimer === undefined) {
							// The composition was closed while this listen was under way.
							await server.close();
							return;
						}
						servers.push(server);
						urls.push(...server.urls);
						log(`Tailscale is up: now also listening on ${server.url}`);
					}
					clearInterval(tailscaleTimer);
					tailscaleTimer = undefined;
				})()
					.catch((error: Error) => {
						// Said once per distinct failure, not every 15 s.
						if (error.message !== lastFailure) log(`Could not listen on the Tailscale address yet (trying again every ${TAILSCALE_RETRY_MS / 1000} s): ${error.message}`);
						lastFailure = error.message;
					})
					.finally(() => {
						attempting = false;
					});
			}, TAILSCALE_RETRY_MS);
			tailscaleTimer.unref();
		}
	}

	return {
		harness,
		servers,
		urls,
		workspace,
		library,
		kicad,
		parts,
		verification,
		libraryService,
		analyses,
		get modelProblems() {
			return modelProblems;
		},
		modelSetup: modelSetup ?? callerModels(options.models as Models, roles),
		toolPackages,
		checks,
		close,
	};
}

/** The setup of a composition whose caller passed its own model collection: nothing to sign in to or configure. */
function callerModels(models: Models, roles: Record<AgentRole, RoleConfig>): ModelSetup {
	const refuse = (): never => {
		throw new ModelsServiceError("conflict", "This server was given its models by the program that started it; they cannot be changed here.");
	};
	const status = async (): Promise<ModelsStatus> => ({ providers: [], roles: {}, rolesFrom: "config", available: [], runsCanStart: true, problems: [], waiting: [] });
	return {
		models,
		roles,
		mode: "configured",
		setBrain: () => undefined,
		problems: async () => [],
		onRolesChanged: () => () => undefined,
		service: { status, startLogin: async () => refuse(), completeLogin: async () => refuse(), cancelLogin: async () => refuse(), logout: async () => refuse(), setRoles: async () => refuse() },
		close: () => undefined,
	};
}

/** What kicad-sch stamps on a placed symbol, from the part record (bare library names; kicad-sch adds `eisler:`). */
async function resolvePart(parts: Parts, ipn: string): Promise<kicadSch.PartInfo | undefined> {
	const record = await parts.get(ipn);
	if (record === undefined) return undefined;
	const source = record.sources.find((candidate) => candidate.preferred === true) ?? record.sources[0];
	return {
		ipn: record.ipn,
		symbol: record.symbol,
		footprint: record.footprint,
		value: record.value,
		description: record.description,
		...(source === undefined ? {} : { mpn: source.mpn, manufacturer: source.manufacturer }),
		...(source?.datasheet === undefined ? {} : { datasheet: source.datasheet.document }),
	};
}
