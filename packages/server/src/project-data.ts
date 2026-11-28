import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { CheckResult, ChecksResponse, Feedback, FindingResponse, ProjectPaths, Review, ReviewsResponse } from "@eisler/contracts";
import { readJson } from "@eisler/store";

/** Every `*.json` below `directory`, as paths relative to it (POSIX), sorted. Missing directory → none. */
async function jsonFilesBelow(directory: string, prefix = ""): Promise<string[]> {
	const children = await readdir(join(directory, prefix), { withFileTypes: true }).catch(() => []);
	const files: string[] = [];
	for (const child of children.sort((a, b) => a.name.localeCompare(b.name))) {
		const path = prefix === "" ? child.name : `${prefix}/${child.name}`;
		if (child.isDirectory()) files.push(...(await jsonFilesBelow(directory, path)));
		else if (child.isFile() && child.name.endsWith(".json") && !child.name.startsWith(".")) files.push(path);
	}
	return files;
}

export type Log = (line: string) => void;

/**
 * One stored JSON file, or undefined when it cannot be read or parsed. Raw KiCad reports are written in place by
 * `kicad-cli` and a crash can leave half a file; one such file must not hide every other result of the route.
 */
async function readJsonOrSkip(path: string, log: Log): Promise<unknown> {
	try {
		return await readJson<unknown>(path);
	} catch (error) {
		log(`server: skipped unreadable ${path}: ${error instanceof Error ? error.message : String(error)}`);
		return undefined;
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** `<stageKeyDir>/<iteration>/<file>` → its two directory names; the stage directory is a lossy form of the key. */
function iterationPath(path: string): { stageDir: string; iteration: number } | undefined {
	const parts = path.split("/");
	const iteration = Number.parseInt(parts[1] ?? "", 10);
	return parts.length === 3 && Number.isInteger(iteration) ? { stageDir: parts[0] ?? "", iteration } : undefined;
}

/**
 * Check results stored under `checks/`. Stage key and iteration come from each `CheckResult`; the directory names
 * are used only for a result that lacks them, so that no stored result is hidden. Raw KiCad reports kept beside
 * the results are JSON too and are skipped (they have no `checkId`), as is a file that is not valid JSON (logged).
 */
export async function readChecks(project: ProjectPaths, everyIteration: boolean, log: Log): Promise<ChecksResponse> {
	const results: { stageKey: string; iteration: number; result: CheckResult }[] = [];
	for (const path of await jsonFilesBelow(project.checks)) {
		const value = await readJsonOrSkip(join(project.checks, path), log);
		if (!isRecord(value) || typeof value.checkId !== "string" || typeof value.status !== "string" || !Array.isArray(value.issues)) continue;
		const result = value as unknown as CheckResult;
		const fromPath = iterationPath(path);
		results.push({ stageKey: result.stageKey ?? fromPath?.stageDir ?? "", iteration: result.iteration ?? fromPath?.iteration ?? 0, result });
	}
	results.sort((a, b) => a.stageKey.localeCompare(b.stageKey) || a.iteration - b.iteration || a.result.checkId.localeCompare(b.result.checkId));
	if (everyIteration) return { results };
	const latest = new Map<string, (typeof results)[number]>();
	for (const entry of results) latest.set(`${entry.stageKey}\0${entry.result.checkId}`, entry); // sorted: the last one is the latest
	return { results: [...latest.values()] };
}

/** The frozen review rounds under `reviews/<stageKey>/<iteration>/`: critics' reviews and the generator's responses. */
export async function readReviews(project: ProjectPaths, log: Log): Promise<ReviewsResponse> {
	const reviews: Review[] = [];
	const responseFiles: { stageDir: string; iteration: number; responses: FindingResponse[] }[] = [];
	const stageKeyOfRound = new Map<string, string>();
	for (const path of await jsonFilesBelow(project.reviews)) {
		const round = iterationPath(path);
		if (!round) continue; // working copies directly under reviews/<stageKey>/ are not a frozen round
		const value = await readJsonOrSkip(join(project.reviews, path), log);
		if (path.endsWith("/responses.json")) {
			if (Array.isArray(value)) responseFiles.push({ ...round, responses: value as FindingResponse[] });
		} else if (isRecord(value) && typeof value.critic === "string" && typeof value.verdict === "string" && Array.isArray(value.findings)) {
			const review = value as unknown as Review;
			reviews.push(review);
			stageKeyOfRound.set(`${round.stageDir}/${round.iteration}`, review.stageKey);
			stageKeyOfRound.set(round.stageDir, review.stageKey);
		}
	}
	reviews.sort((a, b) => a.stageKey.localeCompare(b.stageKey) || a.iteration - b.iteration || a.critic.localeCompare(b.critic));
	const responses = responseFiles.map(({ stageDir, iteration, responses: list }) => ({
		stageKey: stageKeyOfRound.get(`${stageDir}/${iteration}`) ?? stageKeyOfRound.get(stageDir) ?? stageDir,
		iteration,
		responses: list,
	}));
	return { reviews, responses };
}

export async function readFeedback(project: ProjectPaths, log: Log): Promise<Feedback[]> {
	const names = (await readdir(project.feedback).catch(() => [] as string[])).filter((name) => name.endsWith(".json") && !name.startsWith(".")).sort();
	const items: Feedback[] = [];
	for (const name of names) {
		const value = await readJsonOrSkip(join(project.feedback, name), log);
		if (isRecord(value) && typeof value.id === "string") items.push(value as unknown as Feedback);
	}
	return items;
}
