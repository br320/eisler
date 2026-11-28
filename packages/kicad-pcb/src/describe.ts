import type { ProjectPaths } from "@eisler/contracts";
import { Board, footprintExtent } from "./board.js";
import { netConnectivity } from "./connectivity.js";
import { insideOutline } from "./editor.js";
import { polygonArea, round6 } from "./geom.js";
import { loadNetClasses } from "./netclass.js";
import { naturalCompare } from "./sync.js";
import { readStackup } from "./template.js";
import type { BoardDeps, BoardSummary } from "./types.js";

/**
 * The board as an agent needs it: size, layers, where every footprint is and whether it is on the board, and per
 * net what is routed and which connections are still open. Nets are ordered with the widest net class first
 * (power before signals), then by how much is left to route.
 */
export async function describeBoard(project: ProjectPaths, _deps: BoardDeps): Promise<BoardSummary> {
	const board = await Board.load(project.kicadBoard);
	const classes = await loadNetClasses(project);
	const outline = board.outline();
	const bbox = outline.bbox;
	const [outer, ...holes] = outline.loops;
	const area = outer === undefined ? 0 : Math.abs(polygonArea(outer)) - holes.reduce((sum, hole) => sum + Math.abs(polygonArea(hole)), 0);
	const footprints = board.footprints().sort((a, b) => naturalCompare(a.ref, b.ref)).map((footprint) => {
		const bboxOf = footprintExtent(footprint);
		return { ref: footprint.ref, at: footprint.at, rotation: footprint.rotation, side: footprint.side, placed: insideOutline(outline, bboxOf) === true, bbox: bboxOf };
	});
	const nets = netConnectivity(board)
		.map((net) => ({ net, netClass: classes.of(net.name) }))
		.sort((a, b) => b.netClass.trackWidth - a.netClass.trackWidth || b.net.airwires.length - a.net.airwires.length || naturalCompare(a.net.name, b.net.name))
		.map(({ net, netClass }) => ({
			name: net.name,
			netClass: netClass.name,
			pads: net.pads,
			routedLengthMm: net.routedLengthMm,
			viaCount: net.viaCount,
			airwires: net.airwires.map((wire) => ({ from: wire.from, to: wire.to, lengthMm: wire.lengthMm })),
		}));
	return {
		outline: { widthMm: bbox ? round6(bbox.x2 - bbox.x1) : 0, heightMm: bbox ? round6(bbox.y2 - bbox.y1) : 0, areaMm2: round6(area), closed: outline.closed },
		layers: board.copperLayers(),
		stackup: readStackup(board.root),
		footprints,
		nets,
		unplaced: footprints.filter((footprint) => !footprint.placed).map((footprint) => footprint.ref),
		unroutedConnections: nets.reduce((sum, net) => sum + net.airwires.length, 0),
	};
}
