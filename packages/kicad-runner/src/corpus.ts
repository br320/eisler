import { existsSync } from "node:fs";
import { join } from "node:path";

export interface KicadCorpus {
	/** `share/kicad` of the application: `demos/`, `template/`, `schemas/`. */
	app: string;
	/** Stock symbol libraries (`*.kicad_sym`). */
	symbols: string;
	/** Stock footprint libraries (`*.pretty`). */
	footprints: string;
	/** Stock 3D models (`*.3dshapes`). */
	models3d: string;
	/** Stock project templates. */
	templates: string;
}

/**
 * Locates the KiCad 10 stock files installed with the Flatpak build. They are a format reference and a test
 * corpus only — never a source of parts. Returns undefined when any part is missing, so tests can skip.
 * `EISLER_KICAD_FLATPAK_ROOT` overrides the Flatpak installation root (default `/var/lib/flatpak`).
 */
export function kicadCorpus(): KicadCorpus | undefined {
	const root = process.env.EISLER_KICAD_FLATPAK_ROOT ?? "/var/lib/flatpak";
	const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
	const library = (name: string, sub: string): string => join(root, "runtime", `org.kicad.KiCad.Library.${name}`, arch, "stable", "active", "files", sub);
	const corpus: KicadCorpus = {
		app: join(root, "app", "org.kicad.KiCad", arch, "stable", "active", "files", "share", "kicad"),
		symbols: library("Symbols", "symbols"),
		footprints: library("Footprints", "footprints"),
		models3d: library("Packages3D", "3dmodels"),
		templates: library("Templates", "template"),
	};
	return Object.values(corpus).every((path) => existsSync(path)) ? corpus : undefined;
}
