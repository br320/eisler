import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "../../..");
export const kicadCli = path.join(repoRoot, "bin/kicad-cli");

const FLATPAK = "/var/lib/flatpak";
export const KICAD_APP = `${FLATPAK}/app/org.kicad.KiCad/x86_64/stable/active/files/share/kicad`;
export const KICAD_SYM = `${FLATPAK}/runtime/org.kicad.KiCad.Library.Symbols/x86_64/stable/active/files/symbols`;
export const KICAD_FP = `${FLATPAK}/runtime/org.kicad.KiCad.Library.Footprints/x86_64/stable/active/files/footprints`;
export const DEMO = `${KICAD_APP}/demos/pic_programmer`;

/** Tests that need the stock KiCad 10 files or kicad-cli are skipped on hosts without them. */
export const hasCorpus = existsSync(DEMO) && existsSync(KICAD_SYM) && existsSync(KICAD_FP);

/** Fresh scratch directory under the package: the Flatpak sandbox cannot see /tmp. */
export function scratch(name: string): string {
	const dir = path.join(here, "../.tmp", name);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	return dir;
}

export interface CliResult {
	status: number;
	output: string;
}

export function runKicadCli(args: string[]): CliResult {
	try {
		const output = execFileSync(kicadCli, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
		return { status: 0, output };
	} catch (error) {
		const failed = error as { status?: number; stdout?: string; stderr?: string };
		if (typeof failed.status !== "number") throw error;
		return { status: failed.status, output: `${failed.stdout ?? ""}${failed.stderr ?? ""}` };
	}
}

/** `count` footprints spread evenly over the sorted stock libraries (one per library, deterministic). */
export function sampleFootprints(count: number): string[] {
	const libs = readdirSync(KICAD_FP).filter((name) => name.endsWith(".pretty")).sort();
	const step = Math.floor(libs.length / count);
	const picked: string[] = [];
	for (let i = 0; i < count; i++) {
		const lib = path.join(KICAD_FP, libs[i * step] as string);
		const files = readdirSync(lib).filter((name) => name.endsWith(".kicad_mod")).sort();
		picked.push(path.join(lib, files[Math.floor(files.length / 2)] as string));
	}
	return picked;
}
