/**
 * Draws a Mermaid flowchart (`flowchart LR`, `graph TD`, …) as a plain SVG, so block diagrams appear in the report
 * without a browser-side Mermaid runtime. Covers nodes with the common shapes, chained and `&`-grouped edges and
 * edge labels. Subgraphs are flattened and styling statements are ignored.
 */

interface Node {
	readonly id: string;
	label: string;
	rank: number;
	order: number;
	x: number;
	y: number;
	width: number;
	height: number;
	lines: string[];
}
interface Edge {
	readonly from: string;
	readonly to: string;
	readonly label?: string;
	readonly dashed: boolean;
}
export interface Flowchart {
	readonly direction: "LR" | "TD";
	readonly nodes: readonly { readonly id: string; readonly label: string }[];
	readonly edges: readonly Edge[];
}

const HEADER = /^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)\b/i;
const IGNORED = /^(subgraph|end|classDef|class|style|linkStyle|direction|click|accTitle|accDescr)\b/;
const ID = /^[\p{L}\p{N}_]+(?:[-.][\p{L}\p{N}_]+)*/u;
const EDGE = /^\s*(?:(?:--|==|-\.)\s*([^-=.>|\s][^>|]*?)\s*(?:--+|==+|\.+-)[>xo]?|<?(?:--+|==+|-\.+-)[>xo]?)(?:\s*\|([^|]*)\|)?/;
const SHAPES: readonly (readonly [string, string])[] = [["([", "])"], ["[(", ")]"], ["((", "))"], ["[[", "]]"], ["{{", "}}"], ["[/", "/]"], ["[", "]"], ["(", ")"], ["{", "}"], [">", "]"]];

function cleanLabel(raw: string): string {
	return raw
		.trim()
		.replace(/^"(.*)"$/s, "$1")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<[^>]+>/g, "")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;|#quot;/g, '"');
}

/** Parses the flowchart; undefined when the text is not one or holds no node. */
export function parseFlowchart(source: string): Flowchart | undefined {
	const lines = source.split("\n").map((line) => line.replace(/%%.*$/, "").trim());
	const headerIndex = lines.findIndex((line) => line !== "");
	const header = HEADER.exec(lines[headerIndex] ?? "");
	if (header === null) return undefined;
	const direction = /^(LR|RL)$/i.test(header[1] ?? "") ? "LR" : "TD";
	const labels = new Map<string, string>();
	const edges: Edge[] = [];

	const readGroup = (text: string): { ids: string[]; rest: string } | undefined => {
		const ids: string[] = [];
		let rest = text;
		for (;;) {
			rest = rest.trimStart();
			const id = ID.exec(rest)?.[0];
			if (id === undefined) return undefined;
			rest = rest.slice(id.length);
			const shape = SHAPES.find(([open]) => rest.startsWith(open));
			if (shape !== undefined) {
				const close = rest.indexOf(shape[1], shape[0].length);
				if (close < 0) return undefined;
				labels.set(id, cleanLabel(rest.slice(shape[0].length, close)));
				rest = rest.slice(close + shape[1].length);
			} else if (!labels.has(id)) {
				labels.set(id, id);
			}
			rest = rest.replace(/^:::[\w-]+/, "");
			ids.push(id);
			if (!/^\s*&/.test(rest)) return { ids, rest };
			rest = rest.replace(/^\s*&/, "");
		}
	};

	for (const statement of lines.slice(headerIndex + 1).flatMap((line) => line.split(";"))) {
		const text = statement.trim();
		if (text === "" || IGNORED.test(text)) continue;
		let group = readGroup(text);
		while (group !== undefined) {
			const edge = EDGE.exec(group.rest);
			if (edge === null || edge[0].trim() === "") break;
			const next = readGroup(group.rest.slice(edge[0].length));
			if (next === undefined) break;
			const label = cleanLabel(edge[1] ?? edge[2] ?? "");
			for (const from of group.ids) for (const to of next.ids) edges.push({ from, to, dashed: edge[0].includes("."), ...(label === "" ? {} : { label }) });
			group = next;
		}
	}
	if (labels.size === 0) return undefined;
	return { direction, nodes: [...labels].map(([id, label]) => ({ id, label })), edges };
}

const CHAR = 6.9;
const LINE = 17;
const EDGE_CHAR = 6.2;

function wrap(label: string, width = 22): string[] {
	const lines: string[] = [];
	for (const paragraph of label.split("\n")) {
		let line = "";
		for (const word of paragraph.split(/\s+/).filter((part) => part !== "")) {
			if (line !== "" && line.length + 1 + word.length > width) {
				lines.push(line);
				line = word;
			} else {
				line = line === "" ? word : `${line} ${word}`;
			}
		}
		lines.push(line);
	}
	return lines.filter((line, index) => line !== "" || index === 0);
}

/** Edges that close a cycle (found depth-first in declaration order); they do not take part in layering. */
function cycleEdges(nodes: Map<string, Node>, edges: readonly Edge[]): Set<Edge> {
	const closing = new Set<Edge>();
	const state = new Map<string, "open" | "done">();
	const visit = (id: string): void => {
		state.set(id, "open");
		for (const edge of edges) {
			if (edge.from !== id || !nodes.has(edge.to)) continue;
			if (state.get(edge.to) === "open") closing.add(edge);
			else if (state.get(edge.to) === undefined) visit(edge.to);
		}
		state.set(id, "done");
	};
	for (const id of nodes.keys()) if (state.get(id) === undefined) visit(id);
	return closing;
}

function assignRanks(nodes: Map<string, Node>, edges: readonly Edge[]): void {
	// Longest-path layering over the acyclic part of the graph.
	const closing = cycleEdges(nodes, edges);
	for (let pass = 0; pass < nodes.size; pass += 1) {
		let moved = false;
		for (const edge of edges) {
			const from = nodes.get(edge.from);
			const to = nodes.get(edge.to);
			if (from === undefined || to === undefined || from === to || closing.has(edge)) continue;
			if (to.rank < from.rank + 1) {
				to.rank = from.rank + 1;
				moved = true;
			}
		}
		if (!moved) break;
	}
}

function orderWithinRanks(nodes: Map<string, Node>, edges: readonly Edge[]): Node[][] {
	const ranks: Node[][] = [];
	for (const node of nodes.values()) (ranks[node.rank] ??= []).push(node);
	const layers = ranks.filter((layer) => layer !== undefined);
	layers.forEach((layer, rank) => {
		if (rank > 0) {
			const weight = (node: Node): number => {
				const parents = edges.filter((edge) => edge.to === node.id).map((edge) => nodes.get(edge.from)).filter((parent): parent is Node => parent !== undefined && parent.rank < node.rank);
				return parents.length === 0 ? node.order : parents.reduce((sum, parent) => sum + parent.order, 0) / parents.length;
			};
			const weights = new Map(layer.map((node) => [node.id, weight(node)]));
			layer.sort((a, b) => (weights.get(a.id) ?? 0) - (weights.get(b.id) ?? 0));
		}
		layer.forEach((node, index) => {
			node.order = index;
			node.rank = rank;
		});
	});
	return layers;
}

const escapeXml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const round = (value: number): string => String(Math.round(value * 10) / 10);

/**
 * Inline SVG for a flowchart. Colours come from the page's CSS (`.diagram-*` classes), so it follows the theme.
 * `id` must be unique on the page: a marker shared with a diagram on a hidden slide would not be drawn.
 */
export function flowchartSvg(chart: Flowchart, title: string, id: string): string {
	const nodes = new Map<string, Node>();
	chart.nodes.forEach((entry, index) => {
		const lines = wrap(entry.label);
		const width = Math.max(96, Math.max(...lines.map((line) => line.length)) * CHAR + 32);
		nodes.set(entry.id, { id: entry.id, label: entry.label, rank: 0, order: index, x: 0, y: 0, width, height: lines.length * LINE + 22, lines });
	});
	assignRanks(nodes, chart.edges);
	const layers = orderWithinRanks(nodes, chart.edges);
	const horizontal = chart.direction === "LR";
	const longestLabel = Math.max(0, ...chart.edges.map((edge) => edge.label?.length ?? 0));
	const gapMain = Math.max(64, longestLabel * EDGE_CHAR + 48);
	const gapCross = 22;
	const main = (node: Node): number => (horizontal ? node.width : node.height);
	const cross = (node: Node): number => (horizontal ? node.height : node.width);
	const crossTotal = (layer: Node[]): number => layer.reduce((sum, node) => sum + cross(node), 0) + gapCross * (layer.length - 1);
	const extent = Math.max(...layers.map(crossTotal));
	let offset = 0;
	for (const layer of layers) {
		const thickness = Math.max(...layer.map(main));
		let position = (extent - crossTotal(layer)) / 2;
		for (const node of layer) {
			const along = offset + (thickness - main(node)) / 2;
			node.x = horizontal ? along : position;
			node.y = horizontal ? position : along;
			position += cross(node) + gapCross;
		}
		offset += thickness + gapMain;
	}
	const pad = 12;
	// Edges that run against the flow arc around the outside instead of through nodes: below for LR; for TD on
	// whichever side the edge starts nearer to.
	const against = chart.edges.filter((edge) => edge.from !== edge.to && (nodes.get(edge.to)?.rank ?? 0) <= (nodes.get(edge.from)?.rank ?? 0));
	const onLeft = new Set(
		against.filter((edge) => {
			const from = nodes.get(edge.from);
			return !horizontal && from !== undefined && from.x + from.width / 2 < extent / 2;
		}),
	);
	const detour = 52;
	const before = onLeft.size > 0 ? detour : 0;
	const after = against.length > onLeft.size ? detour : 0;
	if (before > 0) for (const node of nodes.values()) node.x += before;
	const width = (horizontal ? offset - gapMain : extent + before + after) + pad * 2;
	const height = (horizontal ? extent + after : offset - gapMain) + pad * 2;
	const arrow = `diagram-arrow-${id}`;

	type Point = { x: number; y: number };
	const point = (p: Point): string => `${round(p.x + pad)} ${round(p.y + pad)}`;
	const paths: string[] = [];
	const labels: string[] = [];
	for (const edge of chart.edges) {
		const from = nodes.get(edge.from);
		const to = nodes.get(edge.to);
		if (from === undefined || to === undefined || from === to) continue;
		let start: Point;
		let end: Point;
		let c1: Point;
		let c2: Point;
		if (to.rank > from.rank) {
			start = horizontal ? { x: from.x + from.width, y: from.y + from.height / 2 } : { x: from.x + from.width / 2, y: from.y + from.height };
			end = horizontal ? { x: to.x, y: to.y + to.height / 2 } : { x: to.x + to.width / 2, y: to.y };
			const bend = (horizontal ? end.x - start.x : end.y - start.y) / 2;
			c1 = horizontal ? { x: start.x + bend, y: start.y } : { x: start.x, y: start.y + bend };
			c2 = horizontal ? { x: end.x - bend, y: end.y } : { x: end.x, y: end.y - bend };
		} else if (horizontal) {
			start = { x: from.x + from.width / 2, y: from.y + from.height };
			end = { x: to.x + to.width / 2, y: to.y + to.height };
			c1 = { x: start.x, y: Math.max(start.y, end.y) + detour * 1.25 };
			c2 = { x: end.x, y: Math.max(start.y, end.y) + detour * 1.25 };
		} else if (onLeft.has(edge)) {
			start = { x: from.x, y: from.y + from.height / 2 };
			end = { x: to.x, y: to.y + to.height / 2 };
			c1 = { x: Math.min(start.x, end.x) - detour * 1.25, y: start.y };
			c2 = { x: Math.min(start.x, end.x) - detour * 1.25, y: end.y };
		} else {
			start = { x: from.x + from.width, y: from.y + from.height / 2 };
			end = { x: to.x + to.width, y: to.y + to.height / 2 };
			c1 = { x: Math.max(start.x, end.x) + detour * 1.25, y: start.y };
			c2 = { x: Math.max(start.x, end.x) + detour * 1.25, y: end.y };
		}
		paths.push(`<path class="diagram-edge${edge.dashed ? " diagram-dashed" : ""}" d="M${point(start)} C${point(c1)} ${point(c2)} ${point(end)}" marker-end="url(#${arrow})"/>`);
		if (edge.label !== undefined) {
			// The point half way along the curve.
			const mid = { x: (start.x + 3 * c1.x + 3 * c2.x + end.x) / 8 + pad, y: (start.y + 3 * c1.y + 3 * c2.y + end.y) / 8 + pad };
			const labelWidth = edge.label.length * EDGE_CHAR + 12;
			labels.push(`<rect class="diagram-edge-label-bg" x="${round(mid.x - labelWidth / 2)}" y="${round(mid.y - 9)}" width="${round(labelWidth)}" height="18" rx="4"/>`);
			labels.push(`<text class="diagram-edge-label" x="${round(mid.x)}" y="${round(mid.y + 4)}" text-anchor="middle">${escapeXml(edge.label)}</text>`);
		}
	}
	const parts: string[] = [...paths, ...labels];
	for (const node of nodes.values()) {
		const x = node.x + pad;
		const y = node.y + pad;
		parts.push(`<rect class="diagram-node" x="${round(x)}" y="${round(y)}" width="${round(node.width)}" height="${round(node.height)}" rx="7"/>`);
		const first = y + (node.height - node.lines.length * LINE) / 2 + 12.5;
		const spans = node.lines.map((line, index) => `<tspan x="${round(x + node.width / 2)}" y="${round(first + index * LINE)}">${escapeXml(line)}</tspan>`).join("");
		parts.push(`<text class="diagram-label" text-anchor="middle">${spans}</text>`);
	}
	return [
		`<svg class="diagram" viewBox="0 0 ${round(width)} ${round(height)}" role="img" aria-label="${escapeXml(title)}">`,
		`<defs><marker id="${arrow}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="diagram-arrow" d="M0 0 10 5 0 10z"/></marker></defs>`,
		...parts,
		"</svg>",
	].join("");
}
