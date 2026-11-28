import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ARTIFACT_KINDS, libraryPaths, projectPaths, workspacePaths } from "@eisler/contracts";
import type { LibraryChange } from "@eisler/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	appendJsonl,
	buildManifest,
	initProject,
	initWorkspace,
	listProjects,
	nextId,
	openVersionStore,
	readJson,
	readJsonl,
	resolveInside,
	sha256Tree,
	toProjectRelative,
	writeFileAtomic,
	writeJson,
} from "../src/index.js";
import { removeStaleTempFiles } from "../src/files.js";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourceRepo = join(packageRoot, "..", "..");
let scratch: string;

beforeAll(async () => {
	await mkdir(join(packageRoot, ".tmp"), { recursive: true });
	scratch = await mkdtemp(join(packageRoot, ".tmp", "test-"));
});
afterAll(async () => {
	await rm(scratch, { recursive: true, force: true });
});

const put = async (root: string, path: string, content = path): Promise<void> => {
	await mkdir(dirname(join(root, path)), { recursive: true });
	await writeFile(join(root, path), content);
};

describe("files", () => {
	it("keeps the original when a write is interrupted before the rename", async () => {
		const path = join(scratch, "atomic", "design.kicad_sch");
		await writeFileAtomic(path, "original");
		await expect(
			writeFileAtomic(path, "replacement", {
				beforeRename: () => {
					throw new Error("crash");
				},
			}),
		).rejects.toThrow("crash");
		expect(await readFile(path, "utf8")).toBe("original");
		expect(await readdir(dirname(path))).toEqual(["design.kicad_sch"]);
		await writeFileAtomic(path, "replacement");
		expect(await readFile(path, "utf8")).toBe("replacement");
	});

	it("appends 50 concurrent JSON lines intact and ignores a torn last line", async () => {
		const path = join(scratch, "log", "decisions.jsonl");
		await Promise.all(Array.from({ length: 50 }, (_, index) => appendJsonl(path, { index, text: "x".repeat(2000) })));
		await appendFile(path, '{"index": 50, "te');
		const records = await readJsonl<{ index: number }>(path);
		expect(records.map((record) => record.index).sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, index) => index));

		// The append after a torn line must not be glued to it, and the log must stay readable.
		await appendJsonl(path, { index: 51 });
		await appendJsonl(path, { index: 52 });
		expect((await readJsonl<{ index: number }>(path)).slice(50)).toEqual([{ index: 51 }, { index: 52 }]);
		await appendFile(path, "not json\n");
		await expect(readJsonl(path)).rejects.toThrow(/line 54/);
	});

	it("writes stable JSON, reads missing as undefined, names the file on bad JSON, allocates ids", async () => {
		const dir = join(scratch, "records");
		await writeJson(join(dir, "F-0002.json"), { b: 1, a: { d: [{ z: 1, y: 2 }], c: null } });
		expect(await readFile(join(dir, "F-0002.json"), "utf8")).toBe('{\n  "a": {\n    "c": null,\n    "d": [\n      {\n        "y": 2,\n        "z": 1\n      }\n    ]\n  },\n  "b": 1\n}\n');
		expect(await readJson(join(dir, "missing.json"))).toBeUndefined();
		await writeFile(join(dir, "bad.json"), "{nope");
		await expect(readJson(join(dir, "bad.json"))).rejects.toThrow(/bad\.json/);
		expect(await nextId(dir, "F")).toBe("F-0003");
		expect(await nextId(join(dir, "none"), "D", 3)).toBe("D-001");
	});
});

describe("version store", () => {
	it("initialises, commits with agent trailers, reports revisions and dirtiness", async () => {
		const root = join(scratch, "repo");
		const store = openVersionStore(root, { gitignore: ["ignored/"] });
		await store.init();
		await store.init();
		expect(await readFile(join(root, ".gitignore"), "utf8")).toBe("ignored/\n");
		expect(await store.head()).toBeNull();
		expect(await store.log()).toEqual([]);

		await put(root, "a.txt", "one");
		await put(root, "other.txt", "x");
		const first = await store.commit({ message: "add files", author: { role: "generator", model: "anthropic/test-model" } });
		expect(first).toMatch(/^[0-9a-f]{40}$/);
		expect(await store.head()).toBe(first);
		expect(await store.commit({ message: "nothing", author: { role: "harness" } })).toBeNull();

		const [entry] = await store.log({ path: "a.txt", limit: 5 });
		expect(entry).toMatchObject({ commit: first, author: "generator", subject: "add files", role: "generator", model: "anthropic/test-model" });
		expect(entry?.paths).toContain("a.txt");

		const before = await store.revision(["a.txt", "not-there"]);
		expect(before).toMatchObject({ commit: first, dirty: false });
		await put(root, "other.txt", "changed");
		expect((await store.revision(["a.txt", "not-there"])).inputsHash).toBe(before.inputsHash);
		expect(await store.isDirty(["a.txt"])).toBe(false);
		expect(await store.isDirty()).toBe(true);
		await put(root, "a.txt", "two");
		const after = await store.revision(["a.txt", "not-there"]);
		expect(after.inputsHash).not.toBe(before.inputsHash);
		expect(after.dirty).toBe(true);

		// Only the named path is committed; a named path that does not exist is not an error.
		const second = await store.commit({ message: "edit a", paths: ["a.txt", "not-there"], author: { role: "human", name: "Ada" } });
		expect(second).not.toBeNull();
		expect(await store.isDirty(["other.txt"])).toBe(true);
		expect((await store.log({ limit: 1 }))[0]).toMatchObject({ author: "Ada", role: "human", paths: ["a.txt"] });

		// Ignored files and crash temp files are not design inputs; an untracked design file is.
		const tree = await store.revision(["."]);
		await put(root, "ignored/cache.bin");
		await put(root, ".a.txt.4242.0123456789ab.tmp");
		expect((await store.revision(["."])).inputsHash).toBe(tree.inputsHash);
		await put(root, "new.txt");
		expect((await store.revision(["."])).inputsHash).not.toBe(tree.inputsHash);
		await expect(sha256Tree(root, ["../repo/a.txt"])).rejects.toThrow(/escapes/);

		await store.tag("release-A", first ?? undefined);
		await store.tag("release-A", first ?? undefined);
		await expect(store.tag("release-A")).rejects.toThrow(/never moved/);
	});

	it("removes stale crash temp files on init and keeps those of a live process", async () => {
		const root = join(scratch, "debris");
		const store = openVersionStore(root);
		await store.init();
		const deadPid = 2 ** 22 + 4242; // above Linux's largest possible pid, so never a running process
		const old = new Date(Date.now() - 5 * 60_000);
		const plant = async (path: string, mtime?: Date): Promise<void> => {
			await put(root, path);
			if (mtime) await utimes(join(root, path), mtime, mtime);
		};
		await plant(`reviews/schematic/01/.responses.json.${deadPid}.0123456789ab.tmp`, old);
		await plant(`reviews/.package.md.${process.pid}.0123456789ab.tmp`, old); // writer still running
		await plant(`.fresh.json.${deadPid}.0123456789ab.tmp`); // younger than a minute
		await plant(`.git/.config.${deadPid}.0123456789ab.tmp`, old); // .git is not ours to clean
		await plant(".notes.tmp", old); // not the temp-file shape

		await store.init();
		expect(await readdir(join(root, "reviews", "schematic", "01"))).toEqual([]);
		expect(await readdir(join(root, "reviews"))).toContain(`.package.md.${process.pid}.0123456789ab.tmp`);
		const left = await readdir(root);
		expect(left).toContain(`.fresh.json.${deadPid}.0123456789ab.tmp`);
		expect(left).toContain(".notes.tmp");
		expect(await readdir(join(root, ".git"))).toContain(`.config.${deadPid}.0123456789ab.tmp`);

		await plant(`a/.x.${deadPid}.0123456789ab.tmp`, old);
		await plant(`b/c/.y.${deadPid}.0123456789ab.tmp`, old);
		expect(await removeStaleTempFiles(root)).toBe(2);
		expect(await removeStaleTempFiles(root)).toBe(0);
	});

	it("never touches an enclosing repository or the Eisler source tree", async () => {
		const before = execFileSync("git", ["--no-optional-locks", "status", "--porcelain"], { cwd: packageRoot, encoding: "utf8" });
		expect(() => openVersionStore(sourceRepo)).toThrow(/Eisler source tree/);
		const nested = openVersionStore(join(scratch, "not-a-repo"));
		await mkdir(nested.root, { recursive: true });
		await expect(nested.head()).rejects.toThrow(/call init\(\) first/);
		await expect(nested.commit({ message: "x", author: { role: "harness" } })).rejects.toThrow(/call init\(\) first/);
		expect(execFileSync("git", ["--no-optional-locks", "status", "--porcelain"], { cwd: packageRoot, encoding: "utf8" })).toBe(before);
	});
});

describe("workspace", () => {
	it("creates the workspace and a project skeleton with a first commit", async () => {
		const workspace = workspacePaths(join(scratch, "workspace"));
		await initWorkspace(workspace);
		await initWorkspace(workspace);
		expect(await readFile(join(workspace.library, ".gitignore"), "utf8")).toBe("db/\n.cache/\n.*.tmp\n");
		const library = libraryPaths(workspace);
		const libraryStore = openVersionStore(library.root);
		const changes = await readJsonl<LibraryChange>(library.changeLog);
		expect(changes).toHaveLength(1);
		expect(changes[0]).toMatchObject({ commit: null, action: "create", subject: "library", summary: "library created", by: { role: "harness" } });
		expect(await libraryStore.log({ path: "changelog.jsonl" })).toHaveLength(1);
		expect(await libraryStore.log()).toHaveLength(1);
		expect((await readdir(library.evidence)).length).toBe(0);
		await put(library.root, ".cache/render/r.png", "pixels");
		expect(await libraryStore.isDirty()).toBe(false);
		expect(await libraryStore.commit({ message: "nothing to commit", author: { role: "harness" } })).toBeNull();

		const project = projectPaths(workspace, "demo-board");
		await initProject(project, { name: "Demo board", brief: "Something like X, under 20 EUR." });
		await initProject(project, { name: "Demo board", brief: "Something like X, under 20 EUR." });
		await expect(initProject(project, { name: "Demo board", brief: "Different" })).rejects.toThrow(/different brief/);

		expect(await readJson(project.record)).toMatchObject({ schema: 1, slug: "demo-board", name: "Demo board" });
		expect(await readFile(project.brief, "utf8")).toBe("Something like X, under 20 EUR.");
		for (const directory of [project.spec, project.concept, project.gate, project.kicadLib, project.analysis, project.checks, project.reviews, project.release, project.report, project.sources, project.viewCache, project.renders]) {
			expect((await readdir(directory)).length).toBeGreaterThanOrEqual(0);
		}
		const store = openVersionStore(project.root);
		const log = await store.log();
		expect(log).toHaveLength(1);
		expect(log[0]?.paths?.slice().sort()).toEqual([".gitignore", "brief.md", "project.json"]);
		await put(project.root, ".eisler/run.sqlite", "state");
		expect(await store.isDirty()).toBe(false);
		expect(await listProjects(workspace)).toEqual(["demo-board"]);
	});

	it("keeps paths inside their root", async () => {
		const root = join(scratch, "inside");
		await mkdir(join(root, "sub"), { recursive: true });
		await symlink(scratch, join(root, "out"));
		expect(resolveInside(root, "sub/new/file.txt")).toBe(join(root, "sub", "new", "file.txt"));
		expect(() => resolveInside(root, "../x")).toThrow(/escapes/);
		expect(() => resolveInside(root, "sub/../../x")).toThrow(/escapes/);
		expect(() => resolveInside(root, "/etc/passwd")).toThrow(/relative/);
		expect(() => resolveInside(root, "out/x")).toThrow(/symlink/);
		const project = projectPaths(workspacePaths(join(scratch, "workspace")), "demo-board");
		expect(toProjectRelative(project, project.kicadBoard)).toBe("kicad/demo-board.kicad_pcb");
		expect(() => toProjectRelative(project, join(scratch, "elsewhere"))).toThrow(/not inside/);
	});
});

describe("manifest", () => {
	it("classifies one file of each kind", async () => {
		const workspace = workspacePaths(join(scratch, "manifest-ws"));
		const project = projectPaths(workspace, "fixture");
		const expected: Record<string, string> = {
			"brief.md": "brief",
			"spec/spec.md": "spec",
			"concept/power/proposal.md": "proposal",
			"concept/block-diagram.mmd": "block-diagram",
			"concept/power/block-diagram.mmd": "block-diagram",
			"concept/bom.json": "bom",
			"concept/budgets.json": "budget",
			"concept/power/components.json": "other",
			"gate/package.json": "gate-package",
			"kicad/fixture.kicad_sch": "schematic",
			"kicad/fixture.kicad_pcb": "board",
			"kicad/fixture.kicad_pro": "other",
			"kicad/lib/eisler.kicad_sym": "symbol",
			"kicad/lib/eisler.pretty/R_0603.kicad_mod": "footprint",
			"kicad/lib/3d/R_0603.step": "model3d",
			"analysis/thermal-1": "analysis",
			"checks/schematic/01/erc.json": "check-result",
			"reviews/schematic/01/package.md": "review-package",
			"reviews/schematic/01/blind.json": "review",
			"reviews/schematic/01/responses.json": "review",
			"reviews/schematic/package.md": "review-package",
			"reviews/schematic/responses.json": "review",
			"decisions/log.jsonl": "decision-log",
			"metrics/stages.jsonl": "metrics",
			"sources/ref/appnote.pdf": "datasheet",
			"library:datasheets/ti/tps62130.pdf": "datasheet",
			"release/A/gerbers": "gerber-set",
			"release/A/drill": "drill",
			"release/A/assembly/fixture-pos.csv": "position",
			"release/A/assembly/assembly.pdf": "drawing",
			"release/A/drawings/fab.pdf": "drawing",
			"release/A/3d/fixture.step": "step",
			"release/A/bom/bom.csv": "bom",
			"release/A/manifest.json": "release-manifest",
			"release/A/status-report.json": "other",
			"report": "report",
		};
		const sets: Record<string, string[]> = {
			"analysis/thermal-1": ["definition.json", "runs/r1/result.json"],
			"release/A/gerbers": ["fixture-F_Cu.gtl", "fixture-B_Cu.gbl"],
			"release/A/drill": ["fixture.drl"],
			report: ["index.html", "assets/board.svg"],
		};
		for (const path of Object.keys(expected)) {
			if (path.startsWith("library:")) await put(workspace.library, path.slice("library:".length));
			else if (sets[path]) for (const file of sets[path]) await put(project.root, `${path}/${file}`);
			else await put(project.root, path);
		}
		// Never listed: run state, KiCad backups, the manifest itself, root records.
		for (const path of [".eisler/views/x.svg", "kicad/fixture-backups/old.zip", "kicad/fixture.kicad_prl", "kicad/.fixture.kicad_sch.7.0123456789ab.tmp", "artifacts.json", "project.json"]) await put(project.root, path);

		const manifest = await buildManifest(project, { library: libraryPaths(workspace), stageOf: (path) => (path.startsWith("checks/schematic/") ? "schematic" : undefined) });
		expect(Object.fromEntries(manifest.entries.map((entry) => [entry.path, entry.kind]))).toEqual(expected);
		expect(manifest).toMatchObject({ schema: 1, project: "fixture" });

		const gerbers = manifest.entries.find((entry) => entry.path === "release/A/gerbers");
		expect(gerbers).toMatchObject({ title: "Gerbers", bytes: "fixture-F_Cu.gtl".length + "fixture-B_Cu.gbl".length + 2 * "release/A/gerbers/".length });
		expect(gerbers?.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(manifest.entries.find((entry) => entry.path === "release/A/status-report.json")?.title).toBe("Library status report");
		expect(manifest.entries.find((entry) => entry.path === "checks/schematic/01/erc.json")?.stage).toBe("schematic");
		expect(manifest.entries.every((entry) => (ARTIFACT_KINDS as readonly string[]).includes(entry.kind))).toBe(true);
	});
});
