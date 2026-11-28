import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { EISLER_LIB_NICKNAME } from "@eisler/contracts";
import type { ProjectPaths } from "@eisler/contracts";
import { child, children, isList, list, num, numberValue, parse, serialize, stringValue } from "@eisler/kicad-core";
import type { List, Node } from "@eisler/kicad-core";
import type { Netlist, NetlistComponent } from "@eisler/kicad-runner";
import { Board, footprintExtent, footprintRef, propertyNode, readFootprintNode } from "./board.js";
import { assignPadNets, cloneNode, copyPose, instantiateFootprint, linkToSchematic, setLocked, setPosition } from "./footprint.js";
import type { PadNet, SchematicLink } from "./footprint.js";
import { pt, unionBox } from "./geom.js";
import type { Box, Pt } from "./types.js";

const PARK_GAP = 2;
const PARK_ROW_WIDTH = 150;
const PARK_MARGIN = 5;

export const naturalCompare = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });

/** `eisler:Name` → the snapshot file `kicad/lib/eisler.pretty/Name.kicad_mod`. Other libraries are not Eisler's. */
function libraryFile(project: ProjectPaths, footprintId: string): string {
	const separator = footprintId.indexOf(":");
	const [nickname, name] = separator < 0 ? ["", footprintId] : [footprintId.slice(0, separator), footprintId.slice(separator + 1)];
	if (nickname !== EISLER_LIB_NICKNAME) throw new Error(`footprint "${footprintId}" is not in the "${EISLER_LIB_NICKNAME}" library; designs use only library items (set the symbol's Footprint to ${EISLER_LIB_NICKNAME}:<name>)`);
	if (name === "" || /[\\/]/.test(name) || name.startsWith(".")) throw new Error(`footprint name "${name}" is not a valid library item name`);
	return join(project.kicadLib, `${EISLER_LIB_NICKNAME}.pretty`, `${name}.kicad_mod`);
}

async function loadLibraryFootprint(project: ProjectPaths, footprintId: string, cache: Map<string, List>): Promise<List> {
	const cached = cache.get(footprintId);
	if (cached) return cached;
	const file = libraryFile(project, footprintId);
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`footprint "${footprintId}" is not in the project library snapshot (${file}); run library_sync first`);
		throw error;
	}
	const node = parse(text, { file });
	cache.set(footprintId, node);
	return node;
}

interface SheetInfo {
	/** Schematic file name of the sheet, as its `Sheetfile` property gives it. */
	file: string;
	/** Human sheet path: `/` or `/power/`. */
	namePath: string;
}

/**
 * The sheets of a design by uuid path (`/` → the root, `/<sheet uuid>/` → that sheet), read from the
 * `(sheet … (property "Sheetname" …) (property "Sheetfile" …))` items. The netlist carries neither the file of a
 * sheet nor the paths of sheets without components.
 */
async function readSheets(rootSchematic: string): Promise<Map<string, SheetInfo>> {
	const sheets = new Map<string, SheetInfo>([["/", { file: basename(rootSchematic), namePath: "/" }]]);
	const visit = async (file: string, uuidPath: string, namePath: string, depth: number): Promise<void> => {
		if (depth > 16) return;
		let root: List;
		try {
			root = parse(await readFile(file, "utf8"), { file });
		} catch {
			return;
		}
		for (const sheet of children(root, "sheet")) {
			const uuid = stringValue(child(sheet, "uuid"));
			const property = (name: string): string | undefined => {
				const node = children(sheet, "property").find((entry) => stringValue(entry) === name);
				return node === undefined ? undefined : stringValue(node, 1);
			};
			const [sheetFile, sheetName] = [property("Sheetfile"), property("Sheetname")];
			if (uuid === undefined || sheetFile === undefined) continue;
			const info = { file: sheetFile, namePath: `${namePath}${sheetName ?? uuid}/` };
			sheets.set(`${uuidPath}${uuid}/`, info);
			await visit(join(dirname(file), sheetFile), `${uuidPath}${uuid}/`, info.namePath, depth + 1);
		}
	};
	await visit(rootSchematic, "/", "/", 0);
	return sheets;
}

/**
 * The name a net has on the board. KiCad escapes a `/` inside a label as `{slash}` (`/VPP{slash}MCLR`), keeping
 * real slashes for the sheet path only; its XML netlist prints both as `/`. The sheet paths tell them apart.
 */
export function boardNetName(netlistName: string, sheetPaths: readonly string[]): string {
	const sheet = netlistName.startsWith("/") ? ([...sheetPaths].sort((a, b) => b.length - a.length).find((path) => netlistName.startsWith(path)) ?? "/") : "";
	return sheet + netlistName.slice(sheet.length).replaceAll("/", "{slash}");
}

function padNets(netlist: Netlist, sheetPaths: readonly string[]): Map<string, Map<string, PadNet>> {
	const byRef = new Map<string, Map<string, PadNet>>();
	for (const net of netlist.nets) {
		const name = boardNetName(net.name, sheetPaths);
		for (const node of net.nodes) {
			const pads = byRef.get(node.ref) ?? new Map<string, PadNet>();
			const entry: PadNet = { net: name };
			if (node.pinFunction) entry.pinFunction = node.pinFunction;
			if (node.pinType) entry.pinType = node.pinType;
			pads.set(node.pin, entry);
			byRef.set(node.ref, pads);
		}
	}
	return byRef;
}

export interface SyncResult {
	added: string[];
	removed: string[];
	netChanges: number;
	warnings: string[];
}

/** Places new footprints in rows, left to right, wrapping after {@link PARK_ROW_WIDTH}. */
class ParkingLot {
	private cursor: Pt;
	private rowHeight = 0;
	constructor(private readonly origin: Pt) {
		this.cursor = { ...origin };
	}
	park(footprint: List): void {
		const box = footprintExtent(readFootprintNode(footprint));
		const [width, height] = [box.x2 - box.x1, box.y2 - box.y1];
		if (this.cursor.x > this.origin.x && this.cursor.x + width > this.origin.x + PARK_ROW_WIDTH) {
			this.cursor = { x: this.origin.x, y: this.cursor.y + this.rowHeight + PARK_GAP };
			this.rowHeight = 0;
		}
		// The footprint sits at (0, 0) here, so `box` is its extent relative to its anchor.
		setPosition(footprint, pt(this.cursor.x - box.x1, this.cursor.y - box.y1));
		this.cursor = { x: this.cursor.x + width + PARK_GAP, y: this.cursor.y };
		this.rowHeight = Math.max(this.rowHeight, height);
	}
}

/** Below the outline and below everything already on the board, so parked parts never land on placed ones. */
function defaultParkingOrigin(board: Board): Pt {
	let occupied: Box | undefined = board.outline().bbox;
	for (const footprint of board.footprints()) occupied = unionBox(occupied, footprintExtent(footprint));
	return occupied ? pt(occupied.x1, Math.ceil(occupied.y2 + PARK_MARGIN)) : pt(20, 20);
}

/**
 * Brings the board in line with the netlist: adds missing footprints (parked), relinks and updates the ones that
 * are there, sets every pad's net, exchanges a footprint whose library item changed (other id, or other content
 * under the same id) at its pose, and removes footprints whose symbol is gone. Footprints already on the board
 * are never moved. Tracks, vias and zones are left alone.
 */
export async function syncBoard(board: Board, project: ProjectPaths, netlist: Netlist, parkAt?: Pt): Promise<SyncResult> {
	const result: SyncResult = { added: [], removed: [], netChanges: 0, warnings: [] };
	const sheets = await readSheets(project.kicadSchematic);
	const sheetPaths = [...new Set([...[...sheets.values()].map((sheet) => sheet.namePath), ...netlist.components.map((component) => component.sheetPath)])];
	const nets = padNets(netlist, sheetPaths);
	const cache = new Map<string, List>();
	const wanted = netlist.components.filter((component) => !component.excludeFromBoard).sort((a, b) => naturalCompare(a.ref, b.ref));
	const missingFootprint = wanted.filter((component) => component.footprint === "");
	if (missingFootprint.length > 0) throw new Error(`These symbols have no footprint assigned: ${missingFootprint.map((component) => component.ref).join(", ")}. Assign one in the schematic (or mark the symbol "exclude from board").`);

	const existing = new Map<string, List>();
	const byRef = new Map<string, List>();
	for (const node of board.footprintNodes()) {
		const path = stringValue(child(node, "path")) ?? "";
		if (path !== "") existing.set(path, node);
		byRef.set(footprintRef(node), node);
	}
	const parking = new ParkingLot(parkAt ?? defaultParkingOrigin(board));
	const linked = new Set<List>();
	const wantedPaths = new Set(wanted.map((component) => component.footprintPath));

	for (const component of wanted) {
		const link = linkFor(component, sheets);
		const placed = existing.get(component.footprintPath) ?? orphanWithRef(byRef.get(component.ref), wantedPaths, linked);
		const pads = nets.get(component.ref);
		const identity = { slug: project.slug, key: component.footprintPath };
		if (link.sheetFile === undefined) result.warnings.push(`${component.ref}: the schematic file of sheet ${component.sheetPath} was not found, so the footprint carries no sheetfile`);
		if (placed === undefined) {
			const fresh = instantiateFootprint(await loadLibraryFootprint(project, component.footprint, cache), component.footprint, identity);
			parking.park(fresh);
			board.insert(fresh);
			result.added.push(component.ref);
			linkToSchematic(fresh, link);
			assignPadNets(fresh, (number) => pads?.get(number));
			linked.add(fresh);
			continue;
		}
		linkToSchematic(placed, link);
		result.netChanges += assignPadNets(placed, (number) => pads?.get(number));
		const sameId = stringValue(placed) === component.footprint;
		let library: List;
		try {
			library = await loadLibraryFootprint(project, component.footprint, cache);
		} catch (error) {
			// A footprint that stays as it is does not need its library file; one that must be exchanged does.
			if (!sameId) throw error;
			result.warnings.push(`${component.ref}: ${error instanceof Error ? error.message : String(error)}; the footprint on the board could not be compared with the library and was left as it is`);
			linked.add(placed);
			continue;
		}
		const fresh = instantiateFootprint(library, component.footprint, identity);
		linkToSchematic(fresh, link);
		copyPose(placed, fresh);
		setLocked(fresh, readFootprintNode(placed).locked);
		if (sameId) keepReferenceText(placed, fresh);
		assignPadNets(fresh, (number) => pads?.get(number));
		const libraryFields = libraryPropertyNames(library);
		if (sameId && comparable(placed, libraryFields) === comparable(fresh, libraryFields)) {
			linked.add(placed);
			continue;
		}
		board.root.children[board.root.children.indexOf(placed)] = fresh;
		result.warnings.push(
			sameId
				? `${component.ref}: the footprint on the board differed from ${component.footprint} in the library and was replaced by the library's version (position, rotation, side, lock and reference text kept); check the routing at its pads`
				: `${component.ref}: footprint changed from ${stringValue(placed) ?? "?"} to ${component.footprint}; position kept, check its routing`,
		);
		linked.add(fresh);
	}

	const gone = board.footprintNodes().filter((node) => !linked.has(node) && (stringValue(child(node, "path")) ?? "") !== "");
	for (const node of gone) result.removed.push(footprintRef(node));
	board.removeWhere((node) => gone.includes(node));
	result.removed.sort(naturalCompare);
	const excluded = netlist.components.filter((component) => component.excludeFromBoard).map((component) => component.ref);
	if (excluded.length > 0) result.warnings.push(`Not placed (symbol excluded from board): ${excluded.join(", ")}`);
	return result;
}

const propertyName = (property: List): string => stringValue(property) ?? "";
const libraryPropertyNames = (library: List): Set<string> => new Set(children(library, "property").map(propertyName));

/** Where the reference text sits and whether it shows are board decisions (`moveRefText`); a refresh keeps them. */
function keepReferenceText(from: List, to: List): void {
	const [old, fresh] = [propertyNode(from, "Reference"), propertyNode(to, "Reference")];
	if (!old || !fresh) return;
	const [oldAt, freshAt] = [child(old, "at"), child(fresh, "at")];
	if (oldAt && freshAt) fresh.children[fresh.children.indexOf(freshAt)] = cloneNode(oldAt);
	fresh.children = fresh.children.filter((entry) => !(isList(entry) && entry.tag === "hide"));
	const hide = child(old, "hide");
	if (hide) fresh.children.splice(fresh.children.findIndex((entry) => isList(entry) && entry.tag === "layer") + 1, 0, cloneNode(hide));
}

const COMPARE_DECIMALS = 4;

/** Every number rounded to 0.1 µm: pcbnew writes rounding noise (`1.930001`) into parts at other than right angles. */
function rounded(node: Node): Node {
	if (isList(node)) return { ...node, children: node.children.map(rounded) };
	return node.kind === "number" ? num(Number(node.value.toFixed(COMPARE_DECIMALS)) + 0) : node;
}

/** `fp_rect` and `fp_poly` as one form with sorted corners: pcbnew saves a rectangle that is not axis-parallel as a polygon. */
function cornerForm(shape: List): List {
	const corner = (node: List | undefined): [number, number] => [numberValue(node, 0) ?? 0, numberValue(node, 1) ?? 0];
	let corners: [number, number][];
	if (shape.tag === "fp_rect") {
		const [[x1, y1], [x2, y2]] = [corner(child(shape, "start")), corner(child(shape, "end"))];
		corners = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
	} else corners = children(child(shape, "pts") ?? shape, "xy").map(corner);
	corners.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const rest = shape.children.filter((entry) => !(isList(entry) && ["start", "end", "pts"].includes(entry.tag)));
	return list("fp_poly", list("pts", ...corners.map(([x, y]) => list("xy", x, y))), ...rest);
}

/**
 * A footprint as text for comparing the board's copy with the library's at the same pose. Left out is what differs
 * without the library having changed: fields the schematic added (not in the library footprint), the half turn of
 * a keep-upright text (its stored angle depends on the order in which the part was turned and flipped), the order
 * of the items, and what pcbnew rewrites when it saves a part at an odd angle (see the two helpers above).
 */
export function comparable(footprint: List, libraryFields: ReadonlySet<string>): string {
	const items: string[] = [];
	for (const entry of (rounded(footprint) as List).children) {
		if (!isList(entry)) {
			items.push(serialize(list("name", entry)));
			continue;
		}
		if (entry.tag === "property" && !libraryFields.has(propertyName(entry))) continue;
		let item = entry;
		if (item.tag === "fp_rect" || item.tag === "fp_poly") item = cornerForm(item);
		const at = child(item, "at");
		if (at && (item.tag === "property" || item.tag === "fp_text") && stringValue(child(item, "unlocked")) !== "yes") {
			item = { ...item, children: item.children.map((part) => (part === at ? list("at", numberValue(at, 0) ?? 0, numberValue(at, 1) ?? 0, (numberValue(at, 2) ?? 0) % 180) : part)) };
		}
		items.push(serialize(item));
	}
	return items.sort().join("\n");
}

/**
 * A footprint with the component's reference whose own symbol is gone (or that never had one) is taken over, so a
 * symbol that was deleted and drawn again keeps its placement. One that belongs to another live symbol is not.
 */
function orphanWithRef(node: List | undefined, wantedPaths: ReadonlySet<string>, linked: ReadonlySet<List>): List | undefined {
	if (node === undefined || linked.has(node)) return undefined;
	const path = stringValue(child(node, "path")) ?? "";
	return path === "" || !wantedPaths.has(path) ? node : undefined;
}

function linkFor(component: NetlistComponent, sheets: Map<string, SheetInfo>): SchematicLink {
	const sheetFile = sheets.get(component.sheetUuidPath)?.file;
	return {
		ref: component.ref,
		value: component.value,
		path: component.footprintPath,
		sheetName: component.sheetPath,
		...(sheetFile === undefined ? {} : { sheetFile }),
		fields: component.fields,
		dnp: component.dnp,
		excludeFromBom: component.excludeFromBom,
	};
}

