import { readdir, stat } from "node:fs/promises";
import { stageKey as makeStageKey } from "@eisler/contracts";
import type { ProjectPaths, StageId, StageRequirement, StageStatus } from "@eisler/contracts";

/** True when later stages may build on this one: it passed its gate, or the owner accepted it as it is. */
export function hasPassed(status: StageStatus): boolean {
	return status === "passed" || status === "accepted";
}

/** The stage table of PLAN section 3.2. Adding a stage or a check is an edit here. */
export const DEFAULT_STAGES: readonly StageRequirement[] = [
	{
		stage: "intake",
		title: "Intake",
		artifacts: [
			{ pattern: "spec/spec.md", kind: "spec", description: "Derived specification" },
			{ pattern: "spec/assumptions.json", kind: "spec", description: "Assumptions (SpecAssumption[])" },
			{ pattern: "spec/questions.json", kind: "spec", description: "At most three questions, each with a default" },
			{ pattern: "spec/features.json", kind: "spec", description: "Feature list (FeatureEntry[])" },
		],
		checks: ["harness.artifacts", "harness.spec-shape"],
		critics: ["blind", "design-review"],
		maxIterations: 3,
	},
	{
		stage: "concept",
		title: "Concept",
		perFeature: true,
		artifacts: [
			{ pattern: "concept/{item}/proposal.md", kind: "proposal", description: "Feature proposal" },
			{ pattern: "concept/{item}/block-diagram.mmd", kind: "block-diagram", description: "Feature block diagram" },
			{ pattern: "concept/{item}/components.json", kind: "bom", description: "Core components (ConceptComponent[])" },
		],
		checks: ["harness.artifacts", "sim.analyses", "parts.selection"],
		critics: ["blind", "design-review"],
		maxIterations: 3,
	},
	{
		stage: "concept-integration",
		title: "Concept integration",
		artifacts: [
			{ pattern: "concept/block-diagram.mmd", kind: "block-diagram", description: "System block diagram" },
			{ pattern: "concept/bom.json", kind: "bom", description: "Project BOM (ProjectBom)" },
			{ pattern: "concept/budgets.json", kind: "budget", description: "Cost, area and thermal budgets" },
			{ pattern: "gate/package.json", kind: "gate-package", description: "Gate package for the owner" },
		],
		checks: ["harness.artifacts", "parts.bom", "sim.analyses", "harness.budgets", "harness.gate-package"],
		critics: ["blind", "design-review"],
		maxIterations: 3,
	},
	{
		stage: "gate",
		title: "Owner gate",
		artifacts: [{ pattern: "gate/decision.json", kind: "gate-package", description: "The owner's decision" }],
		checks: [],
		critics: [],
		maxIterations: 1,
	},
	{
		stage: "schematic",
		title: "Schematic",
		artifacts: [
			{ pattern: "kicad/{slug}.kicad_pro", kind: "other", description: "KiCad project" },
			{ pattern: "kicad/{slug}.kicad_sch", kind: "schematic", description: "Root schematic" },
			{ pattern: "kicad/lib/lock.json", kind: "other", description: "Library snapshot lock" },
		],
		checks: [
			"harness.artifacts",
			"kicad.sch-loads",
			"kicad.erc",
			"parts.bom-match",
			"parts.library-sync",
			"library.lint",
			"verification.status",
			"sim.analyses",
		],
		critics: ["blind", "design-review"],
		maxIterations: 4,
	},
	{
		stage: "pcb-setup",
		title: "PCB setup",
		artifacts: [
			{ pattern: "kicad/{slug}.kicad_pcb", kind: "board", description: "Board with outline, mounting holes and stackup" },
			{ pattern: "kicad/{slug}.kicad_dru", kind: "other", description: "Custom design rules" },
			{ pattern: "pcb/plan.md", kind: "other", description: "Layer use, critical loops, placement and routing order" },
		],
		checks: ["harness.artifacts", "kicad.pcb-loads", "pcb.outline", "pcb.stackup", "pcb.fab-rules", "sim.analyses"],
		critics: ["blind", "design-review"],
		maxIterations: 3,
	},
	{
		stage: "placement",
		title: "Placement",
		artifacts: [
			{ pattern: "kicad/{slug}.kicad_pcb", kind: "board", description: "Board with every part placed" },
			{ pattern: "pcb/placement.md", kind: "other", description: "Placement record" },
		],
		checks: ["harness.artifacts", "kicad.erc", "kicad.drc-placement", "pcb.fab-rules", "verification.status", "sim.analyses"],
		critics: ["blind", "design-review"],
		maxIterations: 4,
	},
	{
		stage: "routing",
		title: "Routing",
		artifacts: [{ pattern: "kicad/{slug}.kicad_pcb", kind: "board", description: "Fully routed board, zones filled" }],
		checks: ["harness.artifacts", "kicad.erc", "kicad.drc", "pcb.fab-rules", "sim.analyses"],
		critics: ["blind", "design-review"],
		maxIterations: 6,
	},
	{
		stage: "release",
		title: "Release",
		artifacts: [
			{ pattern: "release/*/manifest.json", kind: "release-manifest", description: "Release manifest" },
			{ pattern: "release/*/status-report.json", kind: "other", description: "Library status report" },
		],
		checks: ["harness.artifacts", "kicad.drc", "release.complete", "verification.status", "parts.usage-recorded"],
		critics: ["blind", "design-review"],
		maxIterations: 3,
	},
	{
		stage: "report",
		title: "Report",
		artifacts: [
			{ pattern: "report/report.json", kind: "report", description: "Report data" },
			{ pattern: "report/index.html", kind: "report", description: "Slideshow" },
		],
		checks: ["harness.artifacts", "report.valid"],
		critics: ["blind"],
		blindRole: "report-critic",
		maxIterations: 3,
	},
];

/** One run of a stage: the stage, and the feature when the stage runs per feature. */
export interface StageInstance {
	readonly stage: StageId;
	readonly item?: string;
}

export function instanceKey(instance: StageInstance): string {
	return makeStageKey(instance.stage, instance.item);
}

export function parseStageKey(key: string): StageInstance {
	const colon = key.indexOf(":");
	return colon < 0 ? { stage: key as StageId } : { stage: key.slice(0, colon) as StageId, item: key.slice(colon + 1) };
}

/** Directory name of a stage key under `checks/` and `reviews/` (same rule as contracts `iterationDir`). */
export function stageDirName(stageKey: string): string {
	return stageKey.replace(/[^a-z0-9._-]+/gi, "_");
}

export function iterationName(iteration: number): string {
	return String(iteration).padStart(2, "0");
}

/** Replaces `{slug}` and `{item}`; an `{item}` without a value becomes `*`. */
export function expandPattern(pattern: string, slug: string, item: string | undefined): string {
	return pattern.replaceAll("{slug}", slug).replaceAll("{item}", item ?? "*");
}

function segmentRegExp(segment: string): RegExp {
	const escaped = segment.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*").replaceAll("?", "[^/]");
	return new RegExp(`^${escaped}$`);
}

/** True when a project-relative path matches a pattern (`*` within a segment, `**` across segments). */
export function matchesPattern(pattern: string, path: string): boolean {
	const dirPattern = pattern.endsWith("/");
	const segments = pattern.split("/").filter((s) => s !== "");
	const parts = path.split("/").filter((s) => s !== "");
	const match = (si: number, pi: number): boolean => {
		if (si === segments.length) return pi === parts.length || dirPattern;
		const segment = segments[si] as string;
		if (segment === "**") {
			for (let skip = pi; skip <= parts.length; skip++) if (match(si + 1, skip)) return true;
			return false;
		}
		const part = parts[pi];
		return part !== undefined && segmentRegExp(segment).test(part) && match(si + 1, pi + 1);
	};
	return match(0, 0);
}

async function walk(root: string, dir: string, out: string[]): Promise<void> {
	let names: import("node:fs").Dirent[];
	try {
		names = await readdir(`${root}/${dir}`, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of names) {
		if (entry.name === ".git" || entry.name === ".eisler" || entry.name === "node_modules") continue;
		const rel = dir === "" ? entry.name : `${dir}/${entry.name}`;
		if (entry.isDirectory()) await walk(root, rel, out);
		else if (entry.isFile()) out.push(rel);
	}
}

/** Project-relative files matching an expanded pattern, sorted. A pattern ending in `/` lists the files below it. */
export async function findFiles(project: ProjectPaths, pattern: string): Promise<string[]> {
	const segments = pattern.split("/").filter((s) => s !== "");
	const firstWild = segments.findIndex((s) => s.includes("*") || s.includes("?"));
	const staticPrefix = (firstWild < 0 ? segments.slice(0, pattern.endsWith("/") ? segments.length : -1) : segments.slice(0, firstWild)).join("/");
	const files: string[] = [];
	await walk(project.root, staticPrefix, files);
	return files.filter((file) => matchesPattern(pattern, file)).sort();
}

export async function isNonEmptyFile(path: string): Promise<boolean> {
	try {
		const info = await stat(path);
		return info.isFile() && info.size > 0;
	} catch {
		return false;
	}
}

export interface ArtifactPresence {
	readonly pattern: string;
	readonly description: string;
	/** Matching non-empty files. */
	readonly files: readonly string[];
}

/** Which required artifacts of a stage instance exist as non-empty files. */
export async function artifactPresence(project: ProjectPaths, requirement: StageRequirement, item: string | undefined): Promise<ArtifactPresence[]> {
	const out: ArtifactPresence[] = [];
	for (const artifact of requirement.artifacts) {
		const pattern = expandPattern(artifact.pattern, project.slug, item);
		const files: string[] = [];
		for (const file of await findFiles(project, pattern)) {
			if (await isNonEmptyFile(`${project.root}/${file}`)) files.push(file);
		}
		out.push({ pattern, description: artifact.description, files });
	}
	return out;
}

/** The stage whose required-artifact patterns match a project-relative path. */
export function owningStage(stages: readonly StageRequirement[], slug: string, path: string): StageId | undefined {
	for (const requirement of stages) {
		for (const artifact of requirement.artifacts) {
			if (matchesPattern(expandPattern(artifact.pattern, slug, undefined), path)) return requirement.stage;
		}
	}
	return undefined;
}
