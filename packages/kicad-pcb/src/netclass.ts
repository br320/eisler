import type { ProjectPaths } from "@eisler/contracts";
import { readProjectFile } from "./rules.js";

export interface ResolvedNetClass {
	name: string;
	trackWidth: number;
	clearance: number;
	viaDiameter: number;
	viaDrill: number;
}

/** KiCad's defaults, used when the project has no net classes yet. */
const FALLBACK: ResolvedNetClass = { name: "Default", trackWidth: 0.2, clearance: 0.2, viaDiameter: 0.6, viaDrill: 0.3 };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const numberOr = (value: unknown, fallback: number): number => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

/** A net-class pattern: an exact net name, with `*` and `?` as wildcards (the subset `pcb_set_rules` documents). */
export function patternMatches(pattern: string, net: string): boolean {
	const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
	return new RegExp(`^${source}$`).test(net);
}

export interface NetClasses {
	classes: ResolvedNetClass[];
	/** The class a net belongs to: the first matching assignment, else Default. */
	of(net: string): ResolvedNetClass;
}

/** Net classes and assignments as the project file holds them. */
export async function loadNetClasses(project: ProjectPaths): Promise<NetClasses> {
	const settings = (await readProjectFile(project))?.net_settings;
	const raw = isRecord(settings) && Array.isArray(settings.classes) ? settings.classes.filter(isRecord) : [];
	const classes = raw.map((entry) => ({
		name: typeof entry.name === "string" ? entry.name : "",
		trackWidth: numberOr(entry.track_width, FALLBACK.trackWidth),
		clearance: numberOr(entry.clearance, FALLBACK.clearance),
		viaDiameter: numberOr(entry.via_diameter, FALLBACK.viaDiameter),
		viaDrill: numberOr(entry.via_drill, FALLBACK.viaDrill),
	}));
	const patterns = isRecord(settings) && Array.isArray(settings.netclass_patterns) ? settings.netclass_patterns.filter(isRecord) : [];
	const fallback = classes.find((entry) => entry.name === "Default") ?? FALLBACK;
	return {
		classes: classes.length > 0 ? classes : [FALLBACK],
		of(net) {
			for (const entry of patterns) {
				if (typeof entry.pattern !== "string" || typeof entry.netclass !== "string" || !patternMatches(entry.pattern, net)) continue;
				const found = classes.find((candidate) => candidate.name === entry.netclass);
				if (found) return found;
			}
			return fallback;
		},
	};
}
