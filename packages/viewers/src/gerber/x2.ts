/** Reading the X2 file attributes KiCad writes into gerber (`%TF.Name,v1,v2*%`) and Excellon (`; #@! TF.Name,v1,v2`) files. */

export type X2Attributes = Readonly<Record<string, readonly string[]>>;

const GERBER_ATTRIBUTE = /%TF\.([A-Za-z0-9_.]+),?([^*%]*)\*%/g;
const DRILL_ATTRIBUTE = /^;\s*#@!\s*TF\.([A-Za-z0-9_.]+),?(.*)$/gm;
/** File attributes sit in the header; there is no need to scan megabytes of draw commands. */
const HEADER_BYTES = 8192;

export function parseX2Attributes(source: string): X2Attributes {
	const header = source.slice(0, HEADER_BYTES);
	const attributes: Record<string, readonly string[]> = {};
	for (const pattern of [GERBER_ATTRIBUTE, DRILL_ATTRIBUTE]) {
		for (const match of header.matchAll(pattern)) {
			const name = match[1];
			if (name && !(name in attributes)) attributes[name] = (match[2] ?? "").trim().split(",").filter((value) => value !== "");
		}
	}
	return attributes;
}

export type StackupType = "copper" | "soldermask" | "silkscreen" | "solderpaste" | "drill" | "outline";
export type StackupSide = "top" | "bottom" | "inner" | "all";

export interface LayerRole {
	type: StackupType;
	side: StackupSide;
}

function sideFrom(values: readonly string[]): StackupSide | undefined {
	if (values.includes("Top")) return "top";
	if (values.includes("Bot")) return "bottom";
	if (values.includes("Inr")) return "inner";
	return undefined;
}

const FUNCTION_TYPES: Readonly<Record<string, StackupType>> = {
	Copper: "copper",
	Soldermask: "soldermask",
	Legend: "silkscreen",
	Paste: "solderpaste",
};

/**
 * Where a file belongs in the board picture, decided from `TF.FileFunction` — never from the file name, which
 * KiCad derives from free-text user layer names. Returns undefined for files that are not part of the picture
 * (fabrication and assembly drawings, courtyards, user layers).
 */
export function layerRole(attributes: X2Attributes, descriptorRole: "gerber" | "drill"): LayerRole | undefined {
	const fileFunction = attributes.FileFunction ?? [];
	const kind = fileFunction[0];
	if (descriptorRole === "drill" || kind === "Plated" || kind === "NonPlated" || kind === "MixedPlating") return { type: "drill", side: "all" };
	if (kind === "Profile") return { type: "outline", side: "all" };
	const type = kind ? FUNCTION_TYPES[kind] : undefined;
	const side = sideFrom(fileFunction);
	return type && side ? { type, side } : undefined;
}

export function describeFileFunction(attributes: X2Attributes): string {
	const fileFunction = attributes.FileFunction;
	return fileFunction && fileFunction.length > 0 ? fileFunction.join(", ") : "not declared";
}
