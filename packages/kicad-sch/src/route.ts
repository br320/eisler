import type { ProjectSchematics, SheetEntry } from "./context.js";
import { paperSize } from "./describe.js";
import { GRID_MM, isHorizontal, isVertical, near, normaliseBox, samePoint } from "./geometry.js";
import type { Box, Point } from "./geometry.js";

/**
 * Finds an orthogonal wire path on the 1.27 mm grid that avoids what `checkPath` refuses: symbol bodies, sheet
 * symbols, foreign pins, other wires' ends, running along another wire, and turning on top of one. Crossing a wire
 * is allowed (KiCad does not connect crossings) but costs extra, as does every bend. Dijkstra over (grid point,
 * direction); the search is limited to the ends' bounding box plus a margin.
 */

export interface RouteEnd {
	at: Point;
	/** Pins leave and arrive along their own direction. */
	outward?: Point;
}

const MARGIN_MM = 50.8;
const BODY_CLEARANCE_MM = 0.6;
const BEND_COST = 4;
const CROSS_COST = 3;
const MAX_STATES = 400_000;

const DIRECTIONS: readonly Point[] = [
	{ x: 1, y: 0 },
	{ x: -1, y: 0 },
	{ x: 0, y: 1 },
	{ x: 0, y: -1 },
];

const toGrid = (value: number): number => Math.round(value / GRID_MM);
const onGrid = (value: number): boolean => near(toGrid(value) * GRID_MM, value);
const key = (i: number, j: number): string => `${i},${j}`;
const fromGrid = (i: number): number => Number((i * GRID_MM).toFixed(6));
const directionIndex = (vector: Point | undefined): number => (vector ? DIRECTIONS.findIndex((d) => near(d.x, vector.x) && near(d.y, vector.y)) : -1);

class MinHeap {
	private items: { cost: number; state: number }[] = [];
	get size(): number {
		return this.items.length;
	}
	push(cost: number, state: number): void {
		const items = this.items;
		items.push({ cost, state });
		let index = items.length - 1;
		while (index > 0) {
			const parent = (index - 1) >> 1;
			if ((items[parent] as { cost: number }).cost <= cost) break;
			[items[parent], items[index]] = [items[index] as { cost: number; state: number }, items[parent] as { cost: number; state: number }];
			index = parent;
		}
	}
	pop(): { cost: number; state: number } | undefined {
		const items = this.items;
		const top = items[0];
		const last = items.pop();
		if (items.length > 0 && last) {
			items[0] = last;
			let index = 0;
			for (;;) {
				const left = 2 * index + 1;
				const right = left + 1;
				let smallest = index;
				if (left < items.length && (items[left] as { cost: number }).cost < (items[smallest] as { cost: number }).cost) smallest = left;
				if (right < items.length && (items[right] as { cost: number }).cost < (items[smallest] as { cost: number }).cost) smallest = right;
				if (smallest === index) break;
				[items[smallest], items[index]] = [items[index] as { cost: number; state: number }, items[smallest] as { cost: number; state: number }];
				index = smallest;
			}
		}
		return top;
	}
}

/** The corner points of a route from `from` to `to`, or undefined when no route exists in the search area. */
export function findRoute(context: ProjectSchematics, sheet: SheetEntry, from: RouteEnd, to: RouteEnd): Point[] | undefined {
	if (![from.at.x, from.at.y, to.at.x, to.at.y].every(onGrid)) return undefined;
	const page = paperSize(context, sheet);
	const area: Box = {
		x1: Math.max(0, Math.min(from.at.x, to.at.x) - MARGIN_MM),
		y1: Math.max(0, Math.min(from.at.y, to.at.y) - MARGIN_MM),
		x2: Math.min(page.w, Math.max(from.at.x, to.at.x) + MARGIN_MM),
		y2: Math.min(page.h, Math.max(from.at.y, to.at.y) + MARGIN_MM),
	};
	const [i0, j0, i1, j1] = [Math.ceil(area.x1 / GRID_MM), Math.ceil(area.y1 / GRID_MM), Math.floor(area.x2 / GRID_MM), Math.floor(area.y2 / GRID_MM)];
	const width = i1 - i0 + 1;
	const height = j1 - j0 + 1;
	const index = (i: number, j: number): number => (j - j0) * width + (i - i0);
	const inside = (i: number, j: number): boolean => i >= i0 && i <= i1 && j >= j0 && j <= j1;

	const start = { i: toGrid(from.at.x), j: toGrid(from.at.y) };
	const goal = { i: toGrid(to.at.x), j: toGrid(to.at.y) };
	const isEnd = (i: number, j: number): boolean => (i === start.i && j === start.j) || (i === goal.i && j === goal.j);

	const blocked = new Uint8Array(width * height);
	const block = (i: number, j: number): void => {
		if (inside(i, j) && !isEnd(i, j)) blocked[index(i, j)] = 1;
	};
	const blockBox = (box: Box): void => {
		for (let i = Math.ceil(box.x1 / GRID_MM); i <= Math.floor(box.x2 / GRID_MM); i++) {
			for (let j = Math.ceil(box.y1 / GRID_MM); j <= Math.floor(box.y2 / GRID_MM); j++) block(i, j);
		}
	};
	for (const shape of context.shapesOn(sheet)) blockBox({ x1: shape.box.x1 - BODY_CLEARANCE_MM, y1: shape.box.y1 - BODY_CLEARANCE_MM, x2: shape.box.x2 + BODY_CLEARANCE_MM, y2: shape.box.y2 + BODY_CLEARANCE_MM });
	for (const entry of sheet.doc.sheets()) blockBox(normaliseBox(entry.at, { x: entry.at.x + entry.size.w, y: entry.at.y + entry.size.h }));
	for (const pin of context.pinsOn(sheet)) block(toGrid(pin.at.x), toGrid(pin.at.y));
	for (const entry of sheet.doc.sheets()) for (const pin of entry.pins) block(toGrid(pin.at.x), toGrid(pin.at.y));

	// Existing wires: their ends are blocked; along them is blocked; their interior points may be crossed, not turned on.
	const wireInterior = new Uint8Array(width * height);
	const alongBlocked = new Set<string>();
	for (const wire of sheet.doc.wires()) {
		block(toGrid(wire.from.x), toGrid(wire.from.y));
		block(toGrid(wire.to.x), toGrid(wire.to.y));
		if (!isHorizontal(wire) && !isVertical(wire)) continue;
		const a = { i: toGrid(wire.from.x), j: toGrid(wire.from.y) };
		const b = { i: toGrid(wire.to.x), j: toGrid(wire.to.y) };
		const steps = Math.max(Math.abs(b.i - a.i), Math.abs(b.j - a.j));
		const di = Math.sign(b.i - a.i);
		const dj = Math.sign(b.j - a.j);
		for (let step = 0; step < steps; step++) {
			const p = { i: a.i + di * step, j: a.j + dj * step };
			const q = { i: p.i + di, j: p.j + dj };
			alongBlocked.add(`${key(p.i, p.j)}>${key(q.i, q.j)}`);
			alongBlocked.add(`${key(q.i, q.j)}>${key(p.i, p.j)}`);
			if (step > 0 && inside(p.i, p.j)) wireInterior[index(p.i, p.j)] = 1;
		}
	}

	const startDirection = directionIndex(from.outward);
	// Arriving at a pin means moving against its outward direction.
	const arriveDirection = to.outward ? directionIndex({ x: -to.outward.x, y: -to.outward.y }) : -1;
	const states = width * height * 4;
	if (states > MAX_STATES * 4) return undefined;
	const cost = new Float64Array(states).fill(Infinity);
	const previous = new Int32Array(states).fill(-1);
	const heap = new MinHeap();
	const stateOf = (i: number, j: number, d: number): number => index(i, j) * 4 + d;
	for (let d = 0; d < 4; d++) {
		if (startDirection !== -1 && d !== startDirection) continue;
		const s = stateOf(start.i, start.j, d);
		cost[s] = 0;
		heap.push(0, s);
	}
	let reached = -1;
	let popped = 0;
	while (heap.size > 0 && popped++ < MAX_STATES) {
		const entry = heap.pop() as { cost: number; state: number };
		if (entry.cost > (cost[entry.state] as number)) continue;
		const d = entry.state % 4;
		const cell = (entry.state - d) / 4;
		const i = (cell % width) + i0;
		const j = Math.floor(cell / width) + j0;
		if (i === goal.i && j === goal.j && (arriveDirection === -1 || d === arriveDirection)) {
			reached = entry.state;
			break;
		}
		for (let nd = 0; nd < 4; nd++) {
			const dir = DIRECTIONS[nd] as Point;
			const back = DIRECTIONS[d] as Point;
			if (dir.x === -back.x && dir.y === -back.y) continue;
			const turning = nd !== d;
			const atStart = i === start.i && j === start.j;
			if (turning && !atStart && wireInterior[index(i, j)]) continue;
			if (turning && atStart && startDirection !== -1) continue;
			const ni = i + dir.x;
			const nj = j + dir.y;
			if (!inside(ni, nj) || blocked[index(ni, nj)]) continue;
			if (alongBlocked.has(`${key(i, j)}>${key(ni, nj)}`)) continue;
			const step = 1 + (turning ? BEND_COST : 0) + (wireInterior[index(ni, nj)] ? CROSS_COST : 0);
			const next = stateOf(ni, nj, nd);
			const total = entry.cost + step;
			if (total < (cost[next] as number)) {
				cost[next] = total;
				previous[next] = entry.state;
				heap.push(total, next);
			}
		}
	}
	if (reached === -1) return undefined;
	const cells: Point[] = [];
	for (let state = reached; state !== -1; state = previous[state] as number) {
		const cell = (state - (state % 4)) / 4;
		cells.push({ x: fromGrid((cell % width) + i0), y: fromGrid(Math.floor(cell / width) + j0) });
	}
	cells.reverse();
	const path: Point[] = [from.at];
	for (let k = 1; k < cells.length - 1; k++) {
		const a = cells[k - 1] as Point;
		const b = cells[k] as Point;
		const c = cells[k + 1] as Point;
		if (!(near(a.x, b.x) && near(b.x, c.x)) && !(near(a.y, b.y) && near(b.y, c.y))) path.push(b);
	}
	if (!samePoint(path[path.length - 1] as Point, to.at)) path.push(to.at);
	return path;
}
