import { child, children, deterministicUuid, isList, list, num, numberValue, stringValue, sym, walk } from "@eisler/kicad-core";
import type { List, Node } from "@eisler/kicad-core";
import { footprintPose, propertyNode } from "./board.js";
import { normalizeAngle, normalizeOrientation, round6 } from "./geom.js";
import type { Pt, Side } from "./types.js";

const atomText = (node: Node | undefined): string | undefined => (node !== undefined && !isList(node) ? String(node.value) : undefined);

/** Deep copy of a tree, so a library footprint can be instantiated more than once. */
export function cloneNode<T extends Node>(node: T): T {
	if (!isList(node)) return node;
	return { ...node, children: node.children.map((entry) => cloneNode(entry)) };
}

function setAtom(node: List, index: number, atom: Node): void {
	let seen = 0;
	for (let i = 0; i < node.children.length; i++) {
		if (isList(node.children[i])) continue;
		if (seen++ === index) {
			node.children[i] = atom;
			return;
		}
	}
	node.children.push(atom);
}
const stringAtom = (value: string): Node => ({ kind: "string", value });

/** Replaces `(tag …)` or inserts it after the last child whose tag is in `after` (else at the front of the lists). */
function put(node: List, replacement: List, after: readonly string[]): void {
	const index = node.children.findIndex((entry) => isList(entry) && entry.tag === replacement.tag);
	if (index >= 0) {
		node.children[index] = replacement;
		return;
	}
	let position = node.children.findIndex((entry) => isList(entry));
	if (position < 0) position = node.children.length;
	node.children.forEach((entry, i) => {
		if (isList(entry) && after.includes(entry.tag)) position = i + 1;
	});
	node.children.splice(position, 0, replacement);
}
const drop = (node: List, tag: string): void => {
	node.children = node.children.filter((entry) => !(isList(entry) && entry.tag === tag));
};

/** Sets the angle of an `(at x y [angle])`. Footprints and pads omit a zero angle; texts always write it. */
function setAngle(node: List, degrees: number, keepZero: boolean): void {
	const at = child(node, "at");
	if (!at) return;
	const [x, y] = [numberValue(at, 0) ?? 0, numberValue(at, 1) ?? 0];
	const replacement = degrees === 0 && !keepZero ? list("at", x, y) : list("at", x, y, degrees);
	node.children[node.children.indexOf(at)] = replacement;
}
const angleOf = (node: List): number => numberValue(child(node, "at"), 2) ?? 0;

const isText = (node: List): boolean => node.tag === "property" || node.tag === "fp_text";
const isUnlockedText = (node: List): boolean => atomText(child(node, "unlocked")?.children[0]) === "yes";

export interface InstanceIdentity {
	/** Project slug: two projects never share board uuids. */
	slug: string;
	/** What makes this instance unique on the board: the schematic path, or the reference for a board-only part. */
	key: string;
}

/**
 * Turns a library footprint (`.kicad_mod` root) into a board footprint at the origin, front side, rotation 0:
 * file header tokens dropped, the name made a library id, and every uuid derived from (project, instance, library
 * uuid) so that two instances of one footprint differ and a repeated call gives the same uuids.
 */
export function instantiateFootprint(library: List, libId: string, identity: InstanceIdentity): List {
	if (library.tag !== "footprint") throw new Error(`Library item for ${libId} is not a footprint (root token "${library.tag}")`);
	const footprint = cloneNode(library);
	for (const tag of ["version", "generator", "generator_version"]) drop(footprint, tag);
	setAtom(footprint, 0, stringAtom(libId));
	let anonymous = 0;
	walk(footprint, (node) => {
		node.children = node.children.map((entry) => {
			if (!isList(entry) || entry.tag !== "uuid") return entry;
			return list("uuid", deterministicUuid("eisler.pcb.footprint-item", identity.slug, identity.key, stringValue(entry) ?? String(anonymous++)));
		});
	});
	put(footprint, list("uuid", deterministicUuid("eisler.pcb.footprint", identity.slug, identity.key)), ["layer"]);
	put(footprint, list("at", 0, 0), ["uuid"]);
	return footprint;
}

export interface SchematicLink {
	ref: string;
	value: string;
	path: string;
	sheetName: string;
	sheetFile?: string;
	/** Symbol fields copied onto the footprint as hidden properties (KiCad's "update PCB from schematic" does the same). */
	fields: Record<string, string>;
	dnp: boolean;
	excludeFromBom: boolean;
}

function setPropertyValue(footprint: List, name: string, value: string): void {
	const property = propertyNode(footprint, name);
	if (property) {
		if (atomText(property.children[1]) !== value) property.children[1] = stringAtom(value);
		return;
	}
	const pose = footprintPose(footprint);
	const layer = pose.back ? "B.Fab" : "F.Fab";
	const effects = list("effects", list("font", list("size", 1, 1), list("thickness", 0.15)), pose.back ? list("justify", sym("mirror")) : undefined);
	const uuid = deterministicUuid("eisler.pcb.footprint-field", stringValue(child(footprint, "uuid")) ?? "", name);
	const node = list("property", name, value, list("at", 0, 0, normalizeAngle(pose.rotation)), list("unlocked", sym("yes")), list("layer", layer), list("hide", sym("yes")), list("uuid", uuid), effects);
	let position = 0;
	footprint.children.forEach((entry, i) => {
		if (isList(entry) && entry.tag === "property" && !isKeywordProperty(entry)) position = i + 1;
	});
	footprint.children.splice(position, 0, node);
}
/** `(property ki_fp_filters "…")`: an unquoted name marks KiCad's own keyword properties, which follow the fields. */
const isKeywordProperty = (property: List): boolean => {
	const name = property.children[0];
	return name !== undefined && !isList(name) && name.kind === "symbol";
};

function setAttributes(footprint: List, link: SchematicLink): void {
	const attr = child(footprint, "attr");
	const tokens = (attr?.children ?? []).map((entry) => atomText(entry) ?? "").filter((token) => token !== "dnp" && token !== "exclude_from_bom");
	// KiCad's order: type, board_only, exclude_from_pos_files, exclude_from_bom, allow_missing_courtyard, dnp, …
	const before = tokens.filter((token) => !["allow_missing_courtyard", "allow_soldermask_bridges"].includes(token));
	const after = tokens.filter((token) => ["allow_missing_courtyard", "allow_soldermask_bridges"].includes(token));
	const next = [...before, ...(link.excludeFromBom ? ["exclude_from_bom"] : []), ...after.filter((token) => token === "allow_missing_courtyard"), ...(link.dnp ? ["dnp"] : []), ...after.filter((token) => token !== "allow_missing_courtyard")];
	if (next.length === 0) {
		drop(footprint, "attr");
		return;
	}
	put(footprint, list("attr", ...next.map((token) => sym(token))), ["property", "path", "sheetname", "sheetfile", "units"]);
}

/** Writes reference, value, fields, attributes and the schematic link. Returns nothing; the node is edited in place. */
export function linkToSchematic(footprint: List, link: SchematicLink): void {
	setPropertyValue(footprint, "Reference", link.ref);
	setPropertyValue(footprint, "Value", link.value);
	for (const [name, value] of Object.entries(link.fields)) {
		if (name === "Footprint" || name === "Reference" || name === "Value") continue;
		if (value === "" && !propertyNode(footprint, name)) continue;
		setPropertyValue(footprint, name, value);
	}
	put(footprint, list("path", link.path), ["property"]);
	put(footprint, list("sheetname", link.sheetName), ["path"]);
	if (link.sheetFile !== undefined) put(footprint, list("sheetfile", link.sheetFile), ["sheetname"]);
	setAttributes(footprint, link);
}

export interface PadNet {
	net: string;
	pinFunction?: string;
	pinType?: string;
}

/** Tokens KiCad writes after the net of a pad; `(net …)` goes in front of the first one present. */
const AFTER_PAD_NET = ["pinfunction", "pintype", "die_length", "solder_mask_margin", "solder_paste_margin", "solder_paste_margin_ratio", "clearance", "zone_connect", "thermal_bridge_width", "thermal_bridge_angle", "thermal_gap", "options", "primitives", "teardrops", "tenting", "uuid"];

const hasCopper = (pad: List): boolean => (child(pad, "layers")?.children ?? []).some((entry) => (atomText(entry) ?? "").endsWith(".Cu"));

/**
 * Sets every pad's net from `netFor(padNumber)`; a pad it returns nothing for, an unnumbered pad and a pad without
 * copper carry no net. Returns how many pads changed net.
 */
export function assignPadNets(footprint: List, netFor: (padNumber: string) => PadNet | undefined): number {
	let changes = 0;
	for (const pad of children(footprint, "pad")) {
		const number = atomText(pad.children[0]) ?? "";
		const wanted = number !== "" && hasCopper(pad) ? netFor(number) : undefined;
		const current = stringValue(child(pad, "net")) ?? "";
		if ((wanted?.net ?? "") !== current) changes += 1;
		for (const tag of ["net", "pinfunction", "pintype"]) drop(pad, tag);
		if (!wanted || wanted.net === "") continue;
		let position = pad.children.findIndex((entry) => isList(entry) && AFTER_PAD_NET.includes(entry.tag));
		if (position < 0) position = pad.children.length;
		const nodes = [list("net", wanted.net), wanted.pinFunction ? list("pinfunction", wanted.pinFunction) : undefined, wanted.pinType ? list("pintype", wanted.pinType) : undefined].filter((node) => node !== undefined);
		pad.children.splice(position, 0, ...nodes);
	}
	return changes;
}

/** Moves a footprint. Children are footprint-local, so only `(at …)` changes. */
export function setPosition(footprint: List, at: Pt): void {
	const pose = footprintPose(footprint);
	const index = footprint.children.findIndex((entry) => isList(entry) && entry.tag === "at");
	const node = pose.rotation === 0 ? list("at", at.x, at.y) : list("at", at.x, at.y, pose.rotation);
	if (index >= 0) footprint.children[index] = node;
	else put(footprint, node, ["uuid", "layer"]);
}

/**
 * Turns a footprint to `rotation` (degrees counter-clockwise, KiCad's stored value). Child positions stay
 * footprint-local; the stored angles of pads and texts include the footprint's rotation, so they turn with it.
 */
export function setRotation(footprint: List, rotation: number): void {
	const pose = footprintPose(footprint);
	const target = normalizeOrientation(rotation);
	const delta = target - pose.rotation;
	if (delta === 0) return;
	setAngle(footprint, target, false);
	for (const entry of footprint.children) {
		if (!isList(entry)) continue;
		if (entry.tag === "pad") setAngle(entry, normalizeAngle(angleOf(entry) + delta), false);
		else if (isText(entry)) setAngle(entry, normalizeAngle(angleOf(entry) + delta), true);
	}
}

const SIDE_PAIRS = /^([FB])\.(Cu|Adhes|Paste|SilkS|Mask|CrtYd|Fab)$/;
const flipLayerName = (name: string): string => name.replace(SIDE_PAIRS, (_, side: string, rest: string) => `${side === "F" ? "B" : "F"}.${rest}`);

function flipLayers(node: List): void {
	node.children = node.children.map((entry) => {
		if (!isList(entry)) return entry;
		if (entry.tag === "layer") return list("layer", flipLayerName(stringValue(entry) ?? ""));
		if (entry.tag === "layers") return list("layers", ...entry.children.map((layer) => flipLayerName(atomText(layer) ?? "")));
		return entry;
	});
}

function mirrorY(node: List, tags: readonly string[]): void {
	node.children = node.children.map((entry) => {
		if (!isList(entry) || !tags.includes(entry.tag)) return entry;
		const [x, y, ...rest] = entry.children;
		if (x === undefined || y === undefined || isList(y) || y.kind !== "number") return entry;
		return { ...entry, children: [x, num(round6(-y.value)), ...rest] };
	});
}

function toggleMirror(text: List): void {
	const effects = child(text, "effects");
	if (!effects) return;
	const justify = child(effects, "justify");
	const tokens = (justify?.children ?? []).map((entry) => atomText(entry) ?? "");
	const next = tokens.includes("mirror") ? tokens.filter((token) => token !== "mirror") : [...tokens, "mirror"];
	drop(effects, "justify");
	if (next.length > 0) effects.children.push(list("justify", ...next.map((token) => sym(token))));
}

const isSideSpecific = (layer: string): boolean => SIDE_PAIRS.test(layer);

/**
 * Moves a footprint to the other side of the board the way KiCad's `Flip` (left/right, about the footprint's
 * anchor) does; derived from boards flipped by pcbnew 10.0.5 (`docs/notes/kicad-pcb.md`, "Flip rule"):
 * orientation θ → 180° − θ, every local Y negated, `F.*` ↔ `B.*`, pad angle → 180° − angle, text angle → 180° −
 * angle folded into [0°, 180°) (free-angle "unlocked" text: −angle), `(justify mirror)` toggled on texts of
 * side-specific layers, arc start and end swapped so the arc keeps its sense.
 */
export function flipFootprint(footprint: List): void {
	const warnings = flipWarnings(footprint);
	if (warnings.length > 0) throw new Error(warnings.join("; "));
	const pose = footprintPose(footprint);
	setAngle(footprint, normalizeOrientation(180 - pose.rotation), false);
	flipLayers(footprint);
	for (const entry of footprint.children) {
		if (!isList(entry)) continue;
		if (entry.tag === "pad") {
			mirrorY(entry, ["at"]);
			setAngle(entry, normalizeAngle(180 - angleOf(entry)), false);
			flipLayers(entry);
		} else if (isText(entry)) {
			const sided = isSideSpecific(stringValue(child(entry, "layer")) ?? "");
			mirrorY(entry, ["at"]);
			const angle = angleOf(entry);
			setAngle(entry, isUnlockedText(entry) ? normalizeAngle(-angle) : normalizeAngle(180 - angle) % 180, true);
			flipLayers(entry);
			if (sided) toggleMirror(entry);
		} else if (entry.tag === "point") {
			// pcbnew 10.0.5 moves a footprint's point to an absolute position when flipping (a bug); keep it local.
			mirrorY(entry, ["at"]);
			flipLayers(entry);
		} else if (entry.tag.startsWith("fp_")) {
			mirrorY(entry, ["start", "end", "mid", "center"]);
			const pts = child(entry, "pts");
			if (pts) mirrorY(pts, ["xy"]);
			if (entry.tag === "fp_arc") swapArcEnds(entry);
			flipLayers(entry);
		}
	}
}

function swapArcEnds(arc: List): void {
	const [start, end] = [child(arc, "start"), child(arc, "end")];
	if (!start || !end) return;
	const [startIndex, endIndex] = [arc.children.indexOf(start), arc.children.indexOf(end)];
	arc.children[startIndex] = list("start", ...end.children);
	arc.children[endIndex] = list("end", ...start.children);
}

/** Features the flip rule above was not derived for; a footprint that has one is refused rather than flipped wrongly. */
function flipWarnings(footprint: List): string[] {
	const ref = stringValue(propertyNode(footprint, "Reference"), 1) ?? "?";
	const reasons = new Set<string>();
	for (const entry of footprint.children) {
		if (!isList(entry)) continue;
		if (entry.tag === "pad") {
			if (child(entry, "primitives")) reasons.add("custom-shaped pads");
			if (child(entry, "chamfer")) reasons.add("chamfered pads");
			if (child(child(entry, "drill") ?? entry, "offset")) reasons.add("pads with a drill offset");
			if (atomText(entry.children[2]) === "trapezoid") reasons.add("trapezoid pads");
		} else if (entry.tag === "zone" || entry.tag === "fp_curve" || entry.tag === "fp_text_box" || entry.tag === "dimension") reasons.add(`${entry.tag} items`);
	}
	return reasons.size === 0 ? [] : [`${ref} cannot be moved to the other side by this tool: it has ${[...reasons].join(", ")}, for which the flip rule is not verified`];
}

export function setSide(footprint: List, side: Side): void {
	if ((footprintPose(footprint).back ? "back" : "front") !== side) flipFootprint(footprint);
}

/** `(locked yes)` directly after the footprint name, as KiCad 10 writes it. */
export function setLocked(footprint: List, locked: boolean): void {
	drop(footprint, "locked");
	footprint.children = footprint.children.filter((entry) => isList(entry) || entry.value !== "locked");
	if (!locked) return;
	const first = footprint.children.findIndex((entry) => isList(entry));
	footprint.children.splice(first < 0 ? footprint.children.length : first, 0, list("locked", sym("yes")));
}

/** Applies position, rotation and side of `from` to `to` (used when a footprint is replaced by another one). */
export function copyPose(from: List, to: List): void {
	const pose = footprintPose(from);
	if (pose.back) flipFootprint(to);
	setRotation(to, pose.rotation);
	setPosition(to, pose.at);
}
