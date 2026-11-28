import pcbStackup from "./vendor/pcb-stackup.js";
import type { LayerRole } from "./x2.js";

export interface StackupInput {
	name: string;
	source: string;
	role: LayerRole;
}

export interface BoardFace {
	svg: string;
	/** Size in millimetres. */
	width: number;
	height: number;
}

export interface BoardPicture {
	top: BoardFace;
	bottom: BoardFace;
}

const MM_PER_INCH = 25.4;
let renderCount = 0;

function face(rendered: { svg: string; width: number; height: number; units: string }): BoardFace {
	const toMm = rendered.units === "in" ? MM_PER_INCH : 1;
	if (!(rendered.width > 0) || !(rendered.height > 0)) throw new Error("the rendered board has no size (no drawable content was found)");
	return { svg: rendered.svg, width: rendered.width * toMm, height: rendered.height * toMm };
}

/** Renders top and bottom pictures of the board from its gerber and drill files. Loaded lazily (large). */
export async function renderBoard(layers: readonly StackupInput[]): Promise<BoardPicture> {
	renderCount += 1;
	const stackup = await pcbStackup(
		layers.map((layer) => ({ filename: layer.name, gerber: layer.source, type: layer.role.type, side: layer.role.side })),
		{ id: `ev-gerber-${renderCount}`, useOutline: true },
	);
	return { top: face(stackup.top), bottom: face(stackup.bottom) };
}
