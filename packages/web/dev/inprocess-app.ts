// The real Eisler app on a workspace, answered in-process instead of on a TCP port: for `check-app.mjs --intercept`,
// which hands every request the browser makes to the page's origin to this module's handler. Use it to look at
// real run data (a copy of a workspace) when no port may be bound.
//   EISLER_WORKSPACE=<copy> node dev/check-app.mjs --url http://eisler.test --intercept dev/inprocess-app.ts name=/path ...
// Models are faux and sign-ins are kept in memory only (the owner's credentials file is never read). Any run the
// harness resumes is stopped at once, so the copy is not changed further.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { STATIC_DIR, compose, configPath, defaultWorkspace, loadConfig } from "@eisler/app";
import { owningStage } from "@eisler/harness";
// Not exported by @eisler/server: the HTTP app without its listener.
import { createApp } from "../../server/dist/app.js";

const workspaceRoot = defaultWorkspace();
const config = { ...(await loadConfig(configPath(workspaceRoot))), workspace: workspaceRoot, models: "faux" as const };
const log = (line: string): void => console.log(`  app: ${line}`);
const composition = await compose(config, { serve: false, log });
const { harness } = composition;

for (const slug of await readdir(join(workspaceRoot, "projects"))) {
	await harness.stopRun(slug).then(
		(run) => log(`${slug}: run ${run.status}`),
		(error: unknown) => log(`${slug}: not stopped (${error instanceof Error ? error.message : String(error)})`),
	);
}

const stages = harness.stageRequirements();
const app = createApp(
	{
		workspace: composition.workspace,
		controller: harness,
		library: composition.libraryService,
		analyses: composition.analyses,
		kicad: composition.kicad,
		staticDir: STATIC_DIR,
		stageOf: (project: string, path: string) => owningStage(stages, project, path),
		log,
	},
	"dev",
);
await app.warmUp();

export default {
	handle: (request: Request): Response | Promise<Response> => app.fetch(request),
	close: async (): Promise<void> => {
		app.close();
		await composition.close();
	},
};
