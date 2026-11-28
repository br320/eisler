import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { LibraryPaths, SvgFrame } from "@eisler/contracts";
import { parse } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import type { KicadRunner } from "@eisler/kicad-runner";
import { writeFileAtomic } from "@eisler/store";
import { footprintPath, modelReference } from "./footprint-build.js";
import { footprintModel } from "./footprint-read.js";
import { modelPath } from "./model.js";
import { previewBoard } from "./preview.js";

/**
 * Lays out the scratch project a 3D export needs in `dir`: the model at `lib/3d/<modelName>.step` and
 * `preview.kicad_pcb` holding the footprint, which references the model there. Returns the board path.
 * Refuses a footprint without a `(model …)`: the export would show a bare board and look like a success.
 */
export async function writePreviewScene(dir: string, footprint: List, modelName: string, stepFile: string): Promise<string> {
	const model = footprintModel(footprint);
	if (model.models.length === 0) throw new Error(`Footprint "${model.name}" references no 3D model, so the render would not show "${modelName}"`);
	await mkdir(join(dir, "lib", "3d"), { recursive: true });
	await copyFile(stepFile, join(dir, "lib", "3d", `${modelName}.step`));
	const board = join(dir, "preview.kicad_pcb");
	await writeFileAtomic(board, previewBoard(footprint, { modelPath: modelReference(modelName) }));
	return board;
}

async function readLibraryFile(file: string, what: string): Promise<string> {
	try {
		return await readFile(file, "utf8");
	} catch (error) {
		throw new Error(`renderModelGlb: ${what} not found at ${file} (${error instanceof Error ? error.message : String(error)})`);
	}
}

/**
 * GLB of the library footprint `name` with its 3D model `models/<name>.step` on the preview board — what the
 * server shows for a library STEP file. Writes a scratch project and `<name>.glb` into `outDir` and returns the
 * GLB path. `outDir` must be visible to KiCad (the Flatpak sandbox cannot see `/tmp`). Fails, naming the file,
 * when the footprint or the model does not exist or the footprint references no model.
 */
export async function renderModelGlb(input: { library: LibraryPaths; name: string; kicad: KicadRunner; outDir: string }): Promise<string> {
	const { library, name, kicad, outDir } = input;
	const footprintFile = footprintPath(library, name);
	const stepFile = modelPath(library, name);
	const footprint = parse(await readLibraryFile(footprintFile, `footprint "${name}" (a model is rendered on the footprint of the same name)`), { file: footprintFile });
	await readLibraryFile(stepFile, `3D model "${name}"`);
	const board = await writePreviewScene(outDir, footprint, name, stepFile);
	return kicad.boardGlb(board, join(outDir, `${name}.glb`));
}

/**
 * Where the file origin of a symbol or footprint lies in the SVG `sym export svg` / `fp export svg` write for it
 * (the offset from the top-left of the drawn bounding box; `yUp: true` for symbols).
 *
 * Always `undefined` today. KiCad 10 fits the view box to a bounding box that includes the field texts (and, for
 * symbols, pin texts), sized with its stroke font: the 0603 footprint's view box is 14.9 mm wide because of its
 * Value text, over pads spanning 2.45 mm. This package has no glyph metrics, so the box cannot be reproduced
 * exactly from the file, and a frame that is off would put anchors in the wrong place — an absent frame is safe.
 * The arguments are part of the agreed signature and are unused until text extents can be computed.
 */
export function itemFrame(_kind: "symbol" | "footprint", _fileText: string): SvgFrame | undefined {
	return undefined;
}
