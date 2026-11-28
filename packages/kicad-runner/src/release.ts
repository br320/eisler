import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { ProjectPaths } from "@eisler/contracts";
import { zipSync } from "fflate";
import type { Zippable } from "fflate";
import { KicadError } from "./process.js";
import type { KicadRunner, ReleaseManifest, ReleaseRole } from "./types.js";

export const RELEASE_ROLES: readonly ReleaseRole[] = [
	"gerber",
	"drill",
	"position",
	"bom",
	"fab-drawing",
	"assembly-drawing",
	"schematic-pdf",
	"step",
	"netlist",
	"render",
	"job",
	"archive",
];

const NON_COPPER_GERBER_LAYERS = ["F.Mask", "B.Mask", "F.Paste", "B.Paste", "F.SilkS", "B.SilkS", "Edge.Cuts"];
const BOM_FIELDS = ["Reference", "${QUANTITY}", "Value", "Footprint", "IPN", "MPN", "Manufacturer", "${DNP}"];
const BOM_LABELS = ["Refs", "Qty", "Value", "Footprint", "IPN", "MPN", "Manufacturer", "DNP"];
/** IPN first; the other keys only matter for parts without an IPN, which would otherwise collapse into one line. */
const BOM_GROUP_BY = ["IPN", "Value", "Footprint", "${DNP}"];
/** Zip entries get a fixed timestamp so the archive depends only on its contents. */
const ZIP_ENTRY_TIME = new Date(2000, 0, 1);
const REVISION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Files KiCad writes beside a project that are not design inputs. */
const NOT_AN_INPUT = /(\.kicad_prl|\.lck|\.bak|~)$|^(fp-info-cache|_autosave-.*|~.*)$/;

export function sha256File(file: string): string {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

const posix = (path: string): string => path.split("\\").join("/");

function walkFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true })
		.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
		.flatMap((entry) => {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) return entry.name.endsWith("-backups") ? [] : walkFiles(path);
			return entry.isFile() ? [path] : [];
		});
}

/** Copper layer names in stack order (`F.Cu`, `In1.Cu`, …, `B.Cu`), read from the board's `(layers …)` section. */
export function copperLayers(boardText: string): string[] {
	const section = /\(layers\s([\s\S]*?)\n\t\)/.exec(boardText)?.[1] ?? "";
	const names = [...section.matchAll(/\(\d+\s+"([^"]+\.Cu)"\s+(?:signal|power|mixed|jumper)\b/g)].map((match) => match[1] ?? "");
	const rank = (name: string): number => (name === "F.Cu" ? 0 : name === "B.Cu" ? Number.MAX_SAFE_INTEGER : Number(/^In(\d+)\.Cu$/.exec(name)?.[1] ?? 0));
	return names.sort((a, b) => rank(a) - rank(b));
}

/** KiCad layer a gerber holds, from its X2 `TF.FileFunction` attribute; undefined for files without one. */
export function gerberLayer(file: string, copper: readonly string[]): string | undefined {
	const header = readHead(file, 4096);
	const parts = /%TF\.FileFunction,([^*]+)\*%/.exec(header)?.[1]?.split(",");
	if (!parts) return undefined;
	const side = (top: string, bottom: string) => (parts.includes("Top") ? top : parts.includes("Bot") ? bottom : undefined);
	switch (parts[0]) {
		case "Copper":
			return copper[Number(parts[1]?.replace(/^L/, "")) - 1];
		case "Soldermask":
			return side("F.Mask", "B.Mask");
		case "Paste":
			return side("F.Paste", "B.Paste");
		case "Legend":
			return side("F.SilkS", "B.SilkS");
		case "Profile":
			return "Edge.Cuts";
		default:
			return undefined;
	}
}

function readHead(file: string, bytes: number): string {
	const buffer = Buffer.alloc(bytes);
	const fd = openSync(file, "r");
	try {
		return buffer.toString("latin1", 0, readSync(fd, buffer, 0, bytes, 0));
	} finally {
		closeSync(fd);
	}
}

/** Every design file under `kicad/` with its hash, as project-relative paths. */
export function hashInputs(project: ProjectPaths): ReleaseManifest["inputs"] {
	const root = resolve(project.root);
	return walkFiles(resolve(project.kicad))
		.filter((file) => !NOT_AN_INPUT.test(file.split(/[\\/]/).pop() ?? ""))
		.map((file) => ({ path: posix(relative(root, file)), sha256: sha256File(file) }));
}

function readManifest(file: string): ReleaseManifest {
	const manifest: unknown = JSON.parse(readFileSync(file, "utf8"));
	const fields = manifest as Partial<ReleaseManifest> | null;
	if (typeof fields !== "object" || fields === null || typeof fields.createdAt !== "string" || typeof fields.revision !== "string" || !Array.isArray(fields.files) || !Array.isArray(fields.inputs)) {
		throw new Error("not a release manifest (createdAt, revision, files and inputs are required)");
	}
	return fields as ReleaseManifest;
}

/**
 * Every release manifest of the project, newest first, plus the manifest files that could not be read. Directories
 * whose name starts with `.` are builds in progress and are skipped.
 */
export function releaseManifests(project: ProjectPaths): { manifests: { file: string; manifest: ReleaseManifest }[]; unreadable: { file: string; reason: string }[] } {
	const releaseRoot = resolve(project.release);
	const manifests: { file: string; manifest: ReleaseManifest }[] = [];
	const unreadable: { file: string; reason: string }[] = [];
	if (!existsSync(releaseRoot)) return { manifests, unreadable };
	for (const entry of readdirSync(releaseRoot, { withFileTypes: true })) {
		const file = join(releaseRoot, entry.name, "manifest.json");
		if (!entry.isDirectory() || entry.name.startsWith(".") || !existsSync(file)) continue;
		try {
			manifests.push({ file, manifest: readManifest(file) });
		} catch (error) {
			unreadable.push({ file, reason: error instanceof Error ? error.message : String(error) });
		}
	}
	manifests.sort((a, b) => (a.manifest.createdAt < b.manifest.createdAt ? 1 : -1));
	return { manifests, unreadable };
}

/** The readable manifest of the most recently created release, or undefined when the project has none. */
export function newestManifest(project: ProjectPaths): { file: string; manifest: ReleaseManifest } | undefined {
	return releaseManifests(project).manifests[0];
}

/**
 * Builds `release/<revision>/` from the board and schematic on disk. Everything is generated in
 * `release/.<revision>.building/` and moved into place only when the whole set and its manifest exist, so a failed
 * build leaves an earlier release of the same revision untouched and never leaves a half-built one behind.
 */
export async function buildRelease(runner: KicadRunner, project: ProjectPaths, revision: string, options: { commit?: string | null } = {}): Promise<ReleaseManifest> {
	if (!REVISION_PATTERN.test(revision)) throw new Error(`invalid release revision "${revision}" (letters, digits, ".", "_", "-")`);
	const root = resolve(project.root);
	const board = resolve(project.kicadBoard);
	const schematic = resolve(project.kicadSchematic);
	for (const file of [board, schematic]) if (!existsSync(file)) throw new Error(`release: design file does not exist: ${file}`);

	const kicadVersion = await runner.version();
	const out = resolve(project.release, revision);
	const staging = resolve(project.release, `.${revision}.building`);

	await runner.refillZones(board);
	rmSync(staging, { recursive: true, force: true });
	try {
		const manifest = await generateRelease(runner, { project, revision, board, schematic, staging, out, kicadVersion, commit: options.commit ?? null });
		rmSync(out, { recursive: true, force: true });
		renameSync(staging, out);
		return manifest;
	} catch (error) {
		rmSync(staging, { recursive: true, force: true });
		throw error;
	}
}

interface ReleaseBuild {
	project: ProjectPaths;
	revision: string;
	board: string;
	schematic: string;
	/** Directory the files are generated in. */
	staging: string;
	/** Directory they will be moved to; manifest paths name this one. */
	out: string;
	kicadVersion: string;
	commit: string | null;
}

/** Generates every release file and the manifest into `build.staging`. */
async function generateRelease(runner: KicadRunner, build: ReleaseBuild): Promise<ReleaseManifest> {
	const { project, revision, board, schematic, staging, out } = build;
	const root = resolve(project.root);
	const name = project.slug;
	const dir = (sub: string): string => {
		const path = join(staging, sub);
		mkdirSync(path, { recursive: true });
		return path;
	};

	const files: ReleaseManifest["files"][number][] = [];
	const warnings: string[] = [];
	const add = (role: ReleaseRole, file: string, layer?: string) => {
		const bytes = statSync(file).size;
		if (bytes === 0) throw new Error(`release: KiCad wrote an empty file: ${file}`);
		const released = join(out, relative(staging, file));
		files.push({ path: posix(relative(root, released)), role, ...(layer ? { layer } : {}), sha256: sha256File(file), bytes });
	};
	/** Runs a kicad-cli export that fills a directory and returns what it wrote. */
	const exportInto = async (target: string, args: string[]): Promise<string[]> => {
		const command = await runner.run([...args, "-o", `${target}/`, board]);
		const written = walkFiles(target);
		if (command.exitCode !== 0 || written.length === 0) throw new KicadError(`release: export into ${target} failed`, command);
		return written;
	};
	const exportOne = async (file: string, args: string[]): Promise<string> => {
		const command = await runner.run([...args, "-o", file, board]);
		if (command.exitCode !== 0 || !existsSync(file)) throw new KicadError(`release: KiCad did not write ${file}`, command);
		return file;
	};

	const copper = copperLayers(readFileSync(board, "utf8"));
	if (copper.length < 2) throw new Error(`release: could not read the copper layers from the (layers …) section of ${board}`);
	for (const file of await exportInto(dir("gerbers"), ["pcb", "export", "gerbers", "--layers", [...copper, ...NON_COPPER_GERBER_LAYERS].join(",")])) {
		if (file.endsWith(".gbrjob")) add("job", file);
		else add("gerber", file, gerberLayer(file, copper));
	}
	for (const file of await exportInto(dir("drill"), ["pcb", "export", "drill", "--excellon-separate-th", "--generate-map", "--map-format", "pdf"])) {
		add("drill", file);
	}

	const assembly = dir("assembly");
	add("position", await exportOne(join(assembly, `${name}-pos.csv`), ["pcb", "export", "pos", "--format", "csv", "--units", "mm", "--side", "both"]));
	add("assembly-drawing", await runner.boardPdf(board, join(assembly, `${name}-assembly-top.pdf`), { layers: ["F.Fab", "Edge.Cuts"] }));
	add("assembly-drawing", await runner.boardPdf(board, join(assembly, `${name}-assembly-bottom.pdf`), { layers: ["B.Fab", "Edge.Cuts"], mirror: true }));

	const drawings = dir("drawings");
	add("fab-drawing", await runner.boardPdf(board, join(drawings, `${name}-fab.pdf`), { layers: ["Edge.Cuts", "Dwgs.User", "Cmts.User"], drawingSheet: true }));
	add("schematic-pdf", await runner.schematicPdf(schematic, join(drawings, `${name}-schematic.pdf`)));

	const model = dir("3d");
	const step = await runner.boardStep(board, join(model, `${name}.step`));
	add("step", step.file);
	warnings.push(...step.warnings.map((warning) => `STEP export: ${warning}`));
	add("render", await runner.boardGlb(board, join(model, `${name}.glb`)));
	add("render", await runner.boardRender(board, join(model, `${name}-top.png`), { side: "top" }));
	add("render", await runner.boardRender(board, join(model, `${name}-bottom.png`), { side: "bottom" }));

	const bom = join(dir("bom"), `${name}-bom.csv`);
	await runner.bom(schematic, bom, { fields: BOM_FIELDS, labels: BOM_LABELS, groupBy: BOM_GROUP_BY });
	add("bom", bom);
	add("netlist", await exportOne(join(dir("netlist"), `${name}.d356`), ["pcb", "export", "ipcd356"]));

	const archive = join(staging, `${name}-${revision}.zip`);
	const entries: Zippable = {};
	for (const file of files) {
		const inRelease = relative(out, join(root, file.path));
		entries[posix(inRelease)] = readFileSync(join(staging, inRelease));
	}
	writeFileSync(archive, zipSync(entries, { level: 6, mtime: ZIP_ENTRY_TIME }));
	add("archive", archive);

	const manifest: ReleaseManifest = {
		schema: 1,
		project: project.slug,
		revision,
		createdAt: new Date().toISOString(),
		kicadVersion: build.kicadVersion,
		commit: build.commit,
		inputs: hashInputs(project),
		files,
		...(warnings.length > 0 ? { warnings } : {}),
	};
	writeFileSync(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, "\t")}\n`);
	return manifest;
}
