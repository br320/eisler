export interface NetlistComponent {
	ref: string;
	value: string;
	footprint: string;
	libId: string;
	/** Human sheet path: `/` or `/power/`. */
	sheetPath: string;
	/** Uuids of the sheet symbols leading to the component: `/` or `/<sheet uuid>/…/`. */
	sheetUuidPath: string;
	/** Uuid of the symbol; for a multi-unit part, of its first unit (the one a board footprint is linked to). */
	uuid: string;
	/** Uuid of every unit placed in the schematic, first unit first. One entry for a single-unit part. */
	unitUuids: string[];
	/** What the board footprint's `(path "…")` holds for this component: `sheetUuidPath` + `uuid`. */
	footprintPath: string;
	/** Do not populate (`(dnp yes)` on the symbol). */
	dnp: boolean;
	/** `(in_bom no)` on the symbol. KiCad's BOM export leaves such a part out. */
	excludeFromBom: boolean;
	/** `(on_board no)` on the symbol: it must have no footprint on the board. It is still listed here, with its nets. */
	excludeFromBoard: boolean;
	fields: Record<string, string>;
}

export interface Netlist {
	components: NetlistComponent[];
	nets: { name: string; nodes: { ref: string; pin: string; pinFunction?: string; pinType?: string }[] }[];
}

interface XmlElement {
	name: string;
	attributes: Record<string, string>;
	children: XmlElement[];
	text: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, entity: string) => {
		if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
		if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
		return ENTITIES[entity] ?? whole;
	});
}

/**
 * Parses the plain XML KiCad writes for `--format kicadxml` (elements, attributes, text; no namespaces, CDATA or
 * DTD). Small on purpose: this package must not depend on a parser for one well-behaved file.
 */
function parseXml(xml: string): XmlElement {
	const root: XmlElement = { name: "#document", attributes: {}, children: [], text: "" };
	const stack: XmlElement[] = [root];
	const token = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
	for (const match of xml.matchAll(token)) {
		const [, closing, opening, attributeText, selfClosing, text] = match;
		const current = stack[stack.length - 1];
		if (!current) throw new Error("malformed netlist XML: unbalanced closing tag");
		if (text !== undefined) {
			current.text += decodeEntities(text);
		} else if (closing !== undefined) {
			if (current.name !== closing) throw new Error(`malformed netlist XML: </${closing}> closes <${current.name}>`);
			stack.pop();
		} else if (opening !== undefined) {
			const element: XmlElement = { name: opening, attributes: {}, children: [], text: "" };
			for (const attribute of (attributeText ?? "").matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
				element.attributes[attribute[1] ?? ""] = decodeEntities(attribute[2] ?? attribute[3] ?? "");
			}
			current.children.push(element);
			if (!selfClosing) stack.push(element);
		}
	}
	if (stack.length !== 1) throw new Error(`malformed netlist XML: <${stack[stack.length - 1]?.name}> is never closed`);
	return root;
}

const child = (element: XmlElement | undefined, name: string): XmlElement | undefined => element?.children.find((c) => c.name === name);
const children = (element: XmlElement | undefined, name: string): XmlElement[] => element?.children.filter((c) => c.name === name) ?? [];
const textOf = (element: XmlElement | undefined): string => element?.text.trim() ?? "";

/** Converts KiCad's `kicadxml` netlist export into a {@link Netlist}. */
export function parseNetlistXml(xml: string): Netlist {
	const exported = child(parseXml(xml), "export");
	if (!exported) throw new Error("not a KiCad XML netlist: no <export> element");

	const components = children(child(exported, "components"), "comp").map((comp): NetlistComponent => {
		const libsource = child(comp, "libsource")?.attributes ?? {};
		const sheet = child(comp, "sheetpath")?.attributes ?? {};
		const ref = comp.attributes.ref ?? "";
		// <tstamps> lists one uuid per placed unit, separated by spaces.
		const unitUuids = textOf(child(comp, "tstamps")).split(/\s+/).filter(Boolean);
		const uuid = unitUuids[0];
		if (!uuid) throw new Error(`KiCad XML netlist: component ${ref} has no <tstamps> uuid`);
		const sheetUuidPath = sheet.tstamps ?? "/";
		const fields: Record<string, string> = {};
		for (const field of children(child(comp, "fields"), "field")) fields[field.attributes.name ?? ""] = textOf(field);
		// Symbol flags are value-less <property name="dnp"/> children: present means set.
		const flags = new Set(children(comp, "property").map((property) => property.attributes.name));
		return {
			ref,
			value: textOf(child(comp, "value")),
			footprint: textOf(child(comp, "footprint")),
			libId: libsource.lib ? `${libsource.lib}:${libsource.part ?? ""}` : (libsource.part ?? ""),
			sheetPath: sheet.names ?? "/",
			sheetUuidPath,
			uuid,
			unitUuids,
			footprintPath: `${sheetUuidPath}${uuid}`,
			dnp: flags.has("dnp"),
			excludeFromBom: flags.has("exclude_from_bom"),
			excludeFromBoard: flags.has("exclude_from_board"),
			fields,
		};
	});

	const nets = children(child(exported, "nets"), "net").map((net) => ({
		name: net.attributes.name ?? "",
		nodes: children(net, "node").map((node) => ({
			ref: node.attributes.ref ?? "",
			pin: node.attributes.pin ?? "",
			...(node.attributes.pinfunction ? { pinFunction: node.attributes.pinfunction } : {}),
			...(node.attributes.pintype ? { pinType: node.attributes.pintype } : {}),
		})),
	}));

	return { components, nets };
}
