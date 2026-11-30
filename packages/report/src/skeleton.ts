import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ProjectPaths } from "@eisler/contracts";
import { openVersionStore } from "@eisler/store";
import { loadFacts } from "./facts.js";
import { boardSlides, releaseSlides, schematicSlides } from "./sections-build.js";
import { briefSlides, conceptSlides, partsSlides, proofSlides } from "./sections-design.js";
import { checkYourselfSlides, convergenceSlides, decisionSlides, metricsSlides, reviewSlides } from "./sections-process.js";
import type { Report, ReportDeps, Slide } from "./types.js";

async function headCommit(project: ProjectPaths): Promise<string | null> {
	// A project that is not a repository yet (tests, a half-created project) simply has no commit to cite.
	if (!existsSync(join(project.root, ".git"))) return null;
	return openVersionStore(project.root).head();
}

/**
 * The generated (fact) slides of a report, in section order. Everything on them is copied from project files, the
 * analysis service or the library status; nothing is written to disk. Every section yields at least one slide: when
 * its source files are missing, a slide that says so.
 */
export async function buildSkeleton(project: ProjectPaths, deps: ReportDeps): Promise<Report> {
	const facts = await loadFacts(project, deps);
	const slides: Slide[] = [
		...briefSlides(facts),
		...(await conceptSlides(facts)),
		...partsSlides(facts),
		...proofSlides(facts),
		...schematicSlides(facts),
		...(await boardSlides(facts)),
		...decisionSlides(facts),
		...reviewSlides(facts),
		...releaseSlides(facts),
		...metricsSlides(facts),
		...convergenceSlides(facts),
		...checkYourselfSlides(facts),
	];
	return {
		schema: 1,
		project: project.slug,
		title: facts.record?.name ?? project.slug,
		generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
		revision: { commit: await headCommit(project) },
		slides,
	};
}
