import { KICAD_FORMAT, EISLER_LIB_NICKNAME } from "@eisler/contracts";
import { deterministicUuid, isList, list, serialize, stringValue, sym } from "@eisler/kicad-core";
import type { List, Node } from "@eisler/kicad-core";
import { footprintModel } from "./footprint-read.js";

/** Where the footprint sits on the preview board, and how far the board edge is from its courtyard. */
const ORIGIN = { x: 100, y: 100 };
const BOARD_MARGIN = 2;
/** Tokens of a library footprint that a footprint placed on a board does not carry. */
const LIBRARY_ONLY = new Set(["version", "generator", "generator_version", "layer"]);

/**
 * Text of a minimal `.kicad_pcb` holding one library footprint at (100, 100) on a board just larger than its
 * courtyard — the scratch board used to render a footprint with its 3D model (`pcb render`, `pcb export glb|step`).
 * `modelPath` replaces the footprint's model reference (e.g. with `${KIPRJMOD}/lib/3d/<Name>.step` next to the board).
 */
export function previewBoard(footprint: List, options: { modelPath?: string } = {}): string {
	const model = footprintModel(footprint);
	const extent = model.courtyard ?? model.bodyBox ?? model.padBox;
	const kept: Node[] = footprint.children.slice(1).filter((entry) => !isList(entry) || !LIBRARY_ONLY.has(entry.tag));
	const children = kept.map((entry): Node => {
		if (!isList(entry) || entry.tag !== "model" || options.modelPath === undefined) return entry;
		return { ...entry, children: [{ kind: "string", value: options.modelPath }, ...entry.children.slice(1)] };
	});
	const placed = list("footprint", `${EISLER_LIB_NICKNAME}:${stringValue(footprint) ?? model.name}`, list("layer", "F.Cu"), list("uuid", deterministicUuid("eisler.preview", model.name)), list("at", ORIGIN.x, ORIGIN.y), ...children);
	const outline = list(
		"gr_rect",
		list("start", ORIGIN.x + extent.x1 - BOARD_MARGIN, ORIGIN.y + extent.y1 - BOARD_MARGIN),
		list("end", ORIGIN.x + extent.x2 + BOARD_MARGIN, ORIGIN.y + extent.y2 + BOARD_MARGIN),
		list("stroke", list("width", 0.1), list("type", sym("solid"))),
		list("fill", sym("no")),
		list("layer", "Edge.Cuts"),
	);
	const layer = (id: number, name: string, type: string): List => ({ kind: "list", tag: String(id), children: [{ kind: "string", value: name }, sym(type)] });
	return serialize(
		list(
			"kicad_pcb",
			list("version", KICAD_FORMAT.board),
			list("generator", KICAD_FORMAT.generator),
			list("generator_version", KICAD_FORMAT.generatorVersion),
			list("general", list("thickness", 1.6)),
			list("paper", "A4"),
			list("layers", layer(0, "F.Cu", "signal"), layer(2, "B.Cu", "signal"), layer(25, "Edge.Cuts", "user")),
			outline,
			placed,
		),
	);
}
