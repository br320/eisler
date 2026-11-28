import { join } from "node:path";
import type { LibraryPaths } from "@eisler/contracts";
import { footprintPlan } from "./footprint-build.js";
import type { FootprintPlan } from "./footprint-build.js";
import { padBox } from "./footprint-read.js";
import { houseStyle } from "./style.js";
import { rectProfile, writeStep } from "./step.js";
import type { Box, FootprintSpec, Pad, Solid } from "./types.js";
import { assertItemName, writeIfChanged } from "./write.js";
import type { WriteResult } from "./write.js";

type Colour = [number, number, number];
const PLASTIC: Colour = [0.15, 0.15, 0.15];
const METAL: Colour = [0.82, 0.82, 0.8];
const CERAMIC: Colour = [0.55, 0.45, 0.33];
const HOUSING: Colour = [0.1, 0.1, 0.1];
const GOLD: Colour = [0.85, 0.7, 0.25];

/** Lead metal thickness, also the height of leadless terminals and exposed pads below the body. */
const LEAD_THICKNESS = 0.2;
const LEADLESS_STANDOFF = 0.05;
/** Height of a pin header's plastic housing, and how far its pins reach below the board surface. */
const HEADER_HOUSING_HEIGHT = 2.54;
const HEADER_PIN_BELOW = 3.0;
/** A header pin is drawn as a square post this fraction of the drill wide. */
const HEADER_PIN_RATIO = 0.64;

const fix = (value: number): number => Math.round(value * 1e6) / 1e6;

/** Footprint box (Y down) → model profile (Y up), counter-clockwise. */
function boxSolid(name: string, color: Colour, box: Box, zMin: number, zMax: number): Solid {
	return { name, color, profile: rectProfile(box.x1, -box.y2, box.x2, -box.y1).map((p) => ({ x: fix(p.x), y: fix(p.y) })), zMin: fix(zMin), zMax: fix(zMax) };
}

/** Body prism whose pin-1 corner is chamfered like the F.Fab outline, so the model shows where pin 1 is (model.pin1). */
function bodySolid(plan: FootprintPlan, color: Colour, zMin: number, zMax: number): Solid {
	const solid = boxSolid("body", color, plan.body, zMin, zMax);
	if (plan.marking !== "pin1") return solid;
	const style = houseStyle().footprint;
	const { body } = plan;
	const chamfer = Math.min(style.pin1Chamfer, style.pin1ChamferMaxRatio * Math.min(body.x2 - body.x1, body.y2 - body.y1));
	const first = plan.pin1 ?? plan.pads.find((pad) => pad.number === "1" || pad.number === "A1")?.at ?? { x: body.x1, y: body.y1 };
	const cx = Math.abs(first.x - body.x1) <= Math.abs(first.x - body.x2) ? body.x1 : body.x2;
	const cy = Math.abs(first.y - body.y1) <= Math.abs(first.y - body.y2) ? body.y1 : body.y2;
	const corner = { x: cx, y: -cy };
	const profile: { x: number; y: number }[] = [];
	solid.profile.forEach((point, i) => {
		if (Math.abs(point.x - corner.x) > 1e-9 || Math.abs(point.y - corner.y) > 1e-9) return void profile.push(point);
		const count = solid.profile.length;
		const previous = solid.profile[(i + count - 1) % count] as { x: number; y: number };
		const next = solid.profile[(i + 1) % count] as { x: number; y: number };
		const towards = (other: { x: number; y: number }): { x: number; y: number } => ({ x: fix(point.x + Math.sign(other.x - point.x) * chamfer), y: fix(point.y + Math.sign(other.y - point.y) * chamfer) });
		profile.push(towards(previous), towards(next));
	});
	return { ...solid, profile };
}

const copperPads = (plan: FootprintPlan): Pad[] => plan.pads.filter((pad) => pad.layers.some((layer) => layer.endsWith(".Cu")));

function intersection(a: Box, b: Box): Box | undefined {
	const box = { x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), x2: Math.min(a.x2, b.x2), y2: Math.min(a.y2, b.y2) };
	return box.x2 - box.x1 > 1e-6 && box.y2 - box.y1 > 1e-6 ? box : undefined;
}

/**
 * One lead per pad. A pad that reaches outside the body gets a gull-wing lead in two prisms: a foot on the pad
 * (board to lead thickness) and a leg from the body edge to the foot, up to mid body height. A pad under the body
 * gets a flat terminal the size of the pad.
 */
function leadSolids(plan: FootprintPlan, bodyHeight: number, leadless: boolean): Solid[] {
	const solids: Solid[] = [];
	const { body } = plan;
	for (const pad of copperPads(plan)) {
		const box = padBox(pad);
		const label = pad.number === "" ? "pad" : `pin${pad.number}`;
		const under = intersection(box, body);
		const outside = box.x1 < body.x1 - 1e-6 || box.x2 > body.x2 + 1e-6 || box.y1 < body.y1 - 1e-6 || box.y2 > body.y2 + 1e-6;
		if (leadless || !outside) {
			if (under) solids.push(boxSolid(label, METAL, under, 0, LEADLESS_STANDOFF));
			continue;
		}
		const horizontal = box.x1 < body.x1 - 1e-6 || box.x2 > body.x2 + 1e-6;
		const shrink = (range: [number, number]): [number, number] => {
			const inset = (range[1] - range[0]) * 0.15;
			return [range[0] + inset, range[1] - inset];
		};
		const legTop = Math.max(LEAD_THICKNESS * 2, bodyHeight / 2);
		if (horizontal) {
			const [y1, y2] = shrink([box.y1, box.y2]);
			const leftSide = pad.at.x < (body.x1 + body.x2) / 2;
			const tip = leftSide ? box.x1 + (box.x2 - box.x1) * 0.1 : box.x2 - (box.x2 - box.x1) * 0.1;
			const edge = leftSide ? body.x1 : body.x2;
			const knee = leftSide ? Math.min(edge, tip + (edge - tip) * 0.6) : Math.max(edge, tip - (tip - edge) * 0.6);
			solids.push(boxSolid(`${label}-foot`, METAL, { x1: Math.min(tip, knee), y1, x2: Math.max(tip, knee), y2 }, 0, LEAD_THICKNESS));
			if (Math.abs(edge - knee) > 1e-6) solids.push(boxSolid(`${label}-leg`, METAL, { x1: Math.min(knee, edge), y1, x2: Math.max(knee, edge), y2 }, 0, legTop));
		} else {
			const [x1, x2] = shrink([box.x1, box.x2]);
			const topSide = pad.at.y < (body.y1 + body.y2) / 2;
			const tip = topSide ? box.y1 + (box.y2 - box.y1) * 0.1 : box.y2 - (box.y2 - box.y1) * 0.1;
			const edge = topSide ? body.y1 : body.y2;
			const knee = topSide ? Math.min(edge, tip + (edge - tip) * 0.6) : Math.max(edge, tip - (tip - edge) * 0.6);
			solids.push(boxSolid(`${label}-foot`, METAL, { x1, y1: Math.min(tip, knee), x2, y2: Math.max(tip, knee) }, 0, LEAD_THICKNESS));
			if (Math.abs(edge - knee) > 1e-6) solids.push(boxSolid(`${label}-leg`, METAL, { x1, y1: Math.min(knee, edge), x2, y2: Math.max(knee, edge) }, 0, legTop));
		}
	}
	return solids;
}

function requireHeight(spec: FootprintSpec, height: number): number {
	if (!(Number.isFinite(height) && height > 0)) throw new Error(`buildPackageModel: "${spec.name}" (${spec.kind}) needs a body height > 0, got ${height}`);
	return height;
}

/**
 * Solids for a package, from the same dimensions as its footprint: model origin = footprint origin, Z = 0 at the
 * board surface, +Z up, Y mirrored from footprint coordinates (KiCad's 3D frame has Y up). Simplified shapes with
 * planar faces only:
 *
 * - `chip`: ceramic body between two full-height end terminals of `terminalMm.length`.
 * - `gullwing-dual`, `sot`, `quad` with `leadless: false`: body from 0.1 mm above the board to `body.h`, with a
 *   two-prism lead per pad (foot + leg).
 * - `noleads-dual`, leadless `quad`: body from 0.05 mm to `body.h`, flat terminals and exposed pad below it.
 * - `header-tht`: housing 2.54 mm high (less when `body.h` is smaller) and one square post per hole from 3 mm
 *   below the board to `body.h` (the overall height above the board).
 * - `custom`: the body box from the board to `body.h`.
 * - `mounting-hole`: nothing — a hole has no model.
 *
 * The body's pin-1 corner is chamfered like the F.Fab outline.
 */
export function buildPackageModel(spec: FootprintSpec): Solid[] {
	const plan = footprintPlan(spec);
	switch (spec.kind) {
		case "chip": {
			const height = requireHeight(spec, spec.bodyMm.h);
			const terminal = Math.min(Math.max(spec.terminalMm.length, 0), spec.bodyMm.l / 2 - 0.01);
			const { body } = plan;
			const solids = [boxSolid("body", /^C[_-]/.test(spec.name) ? CERAMIC : PLASTIC, { ...body, x1: body.x1 + terminal, x2: body.x2 - terminal }, 0, height)];
			if (terminal > 0) {
				solids.push(boxSolid("pin1", METAL, { ...body, x2: body.x1 + terminal }, 0, height));
				solids.push(boxSolid("pin2", METAL, { ...body, x1: body.x2 - terminal }, 0, height));
			}
			return solids;
		}
		case "gullwing-dual":
		case "sot":
			return [bodySolid(plan, PLASTIC, 0.1, requireHeight(spec, spec.body.h)), ...leadSolids(plan, spec.body.h, false)];
		case "noleads-dual":
			return [bodySolid(plan, PLASTIC, LEADLESS_STANDOFF, requireHeight(spec, spec.body.h)), ...leadSolids(plan, spec.body.h, true)];
		case "quad":
			return [bodySolid(plan, PLASTIC, spec.leadless ? LEADLESS_STANDOFF : 0.1, requireHeight(spec, spec.body.h)), ...leadSolids(plan, spec.body.h, spec.leadless)];
		case "header-tht": {
			const height = requireHeight(spec, spec.body.h);
			const side = spec.drill * HEADER_PIN_RATIO;
			const posts = plan.pads.map((pad) => boxSolid(`pin${pad.number}`, GOLD, { x1: pad.at.x - side / 2, y1: pad.at.y - side / 2, x2: pad.at.x + side / 2, y2: pad.at.y + side / 2 }, -HEADER_PIN_BELOW, height));
			return [bodySolid(plan, HOUSING, 0, Math.min(HEADER_HOUSING_HEIGHT, height)), ...posts];
		}
		case "custom":
			return [bodySolid(plan, PLASTIC, 0, requireHeight(spec, spec.body.h))];
		case "mounting-hole":
			return [];
	}
}

/** `<library>/models/<name>.step`. */
export function modelPath(library: LibraryPaths, name: string): string {
	assertItemName("model3d", name);
	return join(library.models, `${name}.step`);
}

/** Writes `models/<name>.step` (product name = `name`, which is also the footprint name: name.model). */
export async function writeModel(library: LibraryPaths, name: string, solids: readonly Solid[]): Promise<WriteResult> {
	return writeIfChanged(modelPath(library, name), writeStep(solids, { productName: name }));
}
