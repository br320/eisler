import { readdir, stat } from "node:fs/promises";
import { stageKey as makeStageKey } from "@eisler/contracts";
import type { ProjectPaths, StageId, StageRequirement, StageStatus } from "@eisler/contracts";

/** True when later stages may build on this one: it passed its gate, or the owner accepted it as it is. */
export function hasPassed(status: StageStatus): boolean {
	return status === "passed" || status === "accepted";
}

/**
 * The stage table (PLAN section 3.2). Adding a stage or a check is an edit here. No stage has a round limit: a stage
 * runs until its checks and critics pass or the owner stops the run; stalls are answered by the review gate.
 */
export const DEFAULT_STAGES: readonly StageRequirement[] = [
	{
		stage: "intake",
		title: "Intake",
		artifacts: [
			{ pattern: "spec/spec.md", kind: "spec", description: "Derived specification with its requirements table" },
			{ pattern: "spec/assumptions.json", kind: "spec", description: "Assumptions (SpecAssumption[])" },
			{ pattern: "spec/questions.json", kind: "spec", description: "At most three questions, each with a default" },
			{ pattern: "spec/features.json", kind: "spec", description: "Feature list (FeatureEntry[])" },
		],
		checks: ["harness.artifacts", "harness.spec-shape", "harness.progress-note"],
		critics: ["blind", "design-review"],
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
		checks: ["harness.artifacts", "sim.analyses", "parts.selection", "harness.progress-note"],
		critics: ["blind", "design-review"],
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
		checks: ["harness.artifacts", "parts.bom", "sim.analyses", "harness.budgets", "harness.gate-package", "harness.progress-note"],
		critics: ["blind", "design-review"],
	},
	{
		stage: "gate",
		title: "Owner gate",
		artifacts: [{ pattern: "gate/decision.json", kind: "gate-package", description: "The owner's decision" }],
		checks: [],
		critics: [],
	},
	{
		// Before the schematic: every symbol, footprint and 3D model of the approved BOM is made, verified
		// independently and snapshotted, so the schematic is drawn with checked parts and its review is not held up.
		stage: "library",
		title: "Library",
		artifacts: [{ pattern: "kicad/lib/lock.json", kind: "other", description: "Library snapshot lock of every BOM part and board feature" }],
		checks: ["harness.artifacts", "library.lint", "verification.status", "library.coverage", "harness.progress-note"],
		critics: ["blind"],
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
			"sch.layout",
			"parts.bom-match",
			"parts.library-sync",
			"library.lint",
			"verification.status",
			"sim.analyses",
			"harness.progress-note",
		],
		critics: ["blind", "design-review"],
		upstream: ["library"],
	},
	{
		stage: "pcb-setup",
		title: "PCB setup",
		artifacts: [
			{ pattern: "kicad/{slug}.kicad_pcb", kind: "board", description: "Board with outline, mounting holes and stackup" },
			{ pattern: "kicad/{slug}.kicad_dru", kind: "other", description: "Custom design rules, net-class widths from the calculations" },
			{ pattern: "pcb/plan.md", kind: "other", description: "Layer use, critical loops, fan-out plan, placement and routing order" },
		],
		checks: ["harness.artifacts", "kicad.pcb-loads", "pcb.outline", "pcb.stackup", "pcb.fab-rules", "sim.analyses", "harness.progress-note"],
		critics: ["blind", "design-review"],
		upstream: ["schematic"],
	},
	{
		stage: "placement",
		title: "Placement",
		artifacts: [
			{ pattern: "kicad/{slug}.kicad_pcb", kind: "board", description: "Board with every part placed" },
			{ pattern: "pcb/placement.md", kind: "other", description: "Placement record" },
		],
		checks: ["harness.artifacts", "kicad.erc", "kicad.drc-placement", "pcb.escape", "kicad.silkscreen", "pcb.fab-rules", "verification.status", "sim.analyses", "harness.progress-note"],
		critics: ["blind", "design-review"],
		upstream: ["schematic", "pcb-setup"],
	},
	{
		stage: "routing",
		title: "Routing",
		artifacts: [{ pattern: "kicad/{slug}.kicad_pcb", kind: "board", description: "Fully routed board, zones filled" }],
		checks: ["harness.artifacts", "kicad.erc", "kicad.drc", "kicad.silkscreen", "pcb.fab-rules", "sim.analyses", "harness.progress-note"],
		critics: ["blind", "design-review"],
		upstream: ["placement", "schematic"],
	},
	{
		stage: "release",
		title: "Release",
		artifacts: [
			{ pattern: "release/*/manifest.json", kind: "release-manifest", description: "Release manifest" },
			{ pattern: "release/*/status-report.json", kind: "other", description: "Library status report" },
		],
		checks: ["harness.artifacts", "kicad.drc", "kicad.silkscreen", "release.complete", "verification.status", "parts.usage-recorded", "harness.progress-note"],
		critics: ["blind", "design-review"],
		upstream: ["routing"],
	},
	{
		stage: "report",
		title: "Report",
		artifacts: [
			{ pattern: "report/report.json", kind: "report", description: "Report data" },
			{ pattern: "report/index.html", kind: "report", description: "Slideshow" },
		],
		checks: ["harness.artifacts", "report.valid", "harness.progress-note"],
		critics: ["blind"],
		blindRole: "report-critic",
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

/**
 * Project-relative directories (or files) that hold one per-feature stage instance's own artifacts: each required
 * artifact pattern cut after the segment that names the item (`concept/{item}/proposal.md` → `concept/<item>`).
 * Patterns that do not name the item are shared and not listed.
 */
export function itemArtifactRoots(requirement: StageRequirement, slug: string, item: string): string[] {
	const roots = new Set<string>();
	for (const artifact of requirement.artifacts) {
		const segments = artifact.pattern.split("/");
		const at = segments.findIndex((segment) => segment.includes("{item}"));
		if (at < 0) continue;
		roots.add(expandPattern(segments.slice(0, at + 1).join("/"), slug, item));
	}
	return [...roots];
}

/** True when `path` is the root or lies below it. */
export function isUnder(root: string, path: string): boolean {
	return path === root || path.startsWith(`${root}/`);
}

/**
 * Feature ids in an order that respects `dependsOn`, or the problem that prevents one: an unknown id, a feature
 * depending on itself, or a cycle. Used by `harness.spec-shape` and by the run's concept scheduler.
 */
export function dependencyProblems(features: readonly { readonly id: string; readonly dependsOn?: readonly string[] }[]): string[] {
	const ids = new Set(features.map((feature) => feature.id));
	const problems: string[] = [];
	const edges = new Map<string, string[]>();
	for (const feature of features) {
		const deps = feature.dependsOn ?? [];
		for (const dep of deps) {
			if (dep === feature.id) problems.push(`feature "${feature.id}" depends on itself`);
			else if (!ids.has(dep)) problems.push(`feature "${feature.id}" depends on "${dep}", which is not a feature id`);
		}
		edges.set(feature.id, deps.filter((dep) => dep !== feature.id && ids.has(dep)));
	}
	const state = new Map<string, "visiting" | "done">();
	const visit = (id: string, path: string[]): void => {
		if (state.get(id) === "done") return;
		if (state.get(id) === "visiting") {
			problems.push(`features depend on each other in a cycle: ${[...path.slice(path.indexOf(id)), id].join(" → ")}`);
			return;
		}
		state.set(id, "visiting");
		for (const dep of edges.get(id) ?? []) visit(dep, [...path, id]);
		state.set(id, "done");
	};
	for (const feature of features) visit(feature.id, []);
	return [...new Set(problems)];
}
