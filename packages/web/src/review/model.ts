import { BLOCKING_SEVERITIES } from "@eisler/contracts";
import type { AgentRole, AnalysisSummary, ArtifactEntry, CheckResult, CriticKind, FindingResponse, Review, ReviewsResponse, RunState, StageState } from "@eisler/contracts";
import { CHECK_STATUS, STAGE_STATUS, VERDICT_STATUS, look, type IconName, type StatusLook, type Tone } from "../ui.js";

/**
 * The run as a tree the owner reviews: stage → round → checks and critic reviews, with the stage's conversations,
 * analyses and artifacts beside its rounds. Every node has an address (`id`), which is also the tail of its URL
 * (`/projects/<slug>/review/<id>`), so anything in the tree can be linked to and reached from the keyboard.
 *
 * Addresses: `""` (the run), `stage/<key>`, `stage/<key>/round/<n>`, `stage/<key>/round/<n>/check/<checkId>`,
 * `stage/<key>/round/<n>/review/<critic>`, `stage/<key>/conversations`, `stage/<key>/analyses`,
 * `stage/<key>/artifacts`, `conversation/<id>`, `analysis/<id>`, `artifact/<path>`, `gate`. Leaves that exist
 * once in a run (a conversation, an analysis, an artifact) are addressed without their stage, so a link to one
 * stays valid when the harness files it under another stage.
 */

export type NodeKind = "run" | "stage" | "round" | "check" | "review" | "group" | "conversation" | "analysis" | "artifact" | "gate";

export interface Round {
	readonly iteration: number;
	readonly checks: readonly CheckResult[];
	readonly reviews: readonly Review[];
}

export interface ConversationRef {
	readonly conversationId: number;
	readonly role: AgentRole;
	readonly active: boolean;
	/** The round a critic conversation reviewed (from the review's `reviewer.conversationId`). */
	readonly round?: number;
}

export interface ReviewNode {
	readonly id: string;
	readonly kind: NodeKind;
	readonly label: string;
	/** A short second line: counts, verdicts. */
	readonly detail?: string;
	readonly status?: StatusLook;
	readonly stageKey?: string;
	readonly children: readonly ReviewNode[];
}

export interface ReviewData {
	readonly run: RunState;
	readonly checks: readonly { readonly stageKey: string; readonly iteration: number; readonly result: CheckResult }[];
	readonly reviews: ReviewsResponse;
	readonly analyses: readonly AnalysisSummary[];
	readonly artifacts: readonly ArtifactEntry[];
	readonly gateOpen: boolean;
	readonly hasGatePackage: boolean;
}

export const CRITIC_TITLES: Readonly<Record<CriticKind, string>> = { blind: "Blind critic", "design-review": "Design-review critic" };
export const CRITICS: readonly CriticKind[] = ["blind", "design-review"];

/* ---------- Addresses ---------- */

const encode = encodeURIComponent;

export const nodeId = {
	run: (): string => "",
	stage: (key: string): string => `stage/${encode(key)}`,
	round: (key: string, iteration: number): string => `${nodeId.stage(key)}/round/${iteration}`,
	check: (key: string, iteration: number, checkId: string): string => `${nodeId.round(key, iteration)}/check/${encode(checkId)}`,
	review: (key: string, iteration: number, critic: CriticKind): string => `${nodeId.round(key, iteration)}/review/${critic}`,
	group: (key: string, group: "conversations" | "analyses" | "artifacts"): string => `${nodeId.stage(key)}/${group}`,
	conversation: (id: number): string => `conversation/${id}`,
	analysis: (id: string): string => `analysis/${encode(id)}`,
	artifact: (path: string): string => `artifact/${path.split("/").map(encode).join("/")}`,
	gate: (): string => "gate",
};

/** What an address names, decoded. `undefined` for an address that is not one of the forms above. */
export type ParsedNode =
	| { readonly kind: "run" }
	| { readonly kind: "gate" }
	| { readonly kind: "stage"; readonly stageKey: string }
	| { readonly kind: "round"; readonly stageKey: string; readonly iteration: number }
	| { readonly kind: "check"; readonly stageKey: string; readonly iteration: number; readonly checkId: string }
	| { readonly kind: "review"; readonly stageKey: string; readonly iteration: number; readonly critic: CriticKind }
	| { readonly kind: "group"; readonly stageKey: string; readonly group: "conversations" | "analyses" | "artifacts" }
	| { readonly kind: "conversation"; readonly conversationId: number }
	| { readonly kind: "analysis"; readonly analysisId: string }
	| { readonly kind: "artifact"; readonly path: string };

function decode(part: string | undefined): string {
	try {
		return decodeURIComponent(part ?? "");
	} catch {
		return part ?? "";
	}
}

/** Parses an address as found in the URL (segments still URI-encoded). */
export function parseNodeId(id: string): ParsedNode | undefined {
	const parts = id.split("/").filter((part) => part !== "");
	const [head, a, b, c, d, e] = parts;
	if (head === undefined) return { kind: "run" };
	if (head === "gate" && parts.length === 1) return { kind: "gate" };
	if (head === "conversation" && parts.length === 2 && /^\d+$/.test(a ?? "")) return { kind: "conversation", conversationId: Number(a) };
	if (head === "analysis" && parts.length === 2) return { kind: "analysis", analysisId: decode(a) };
	if (head === "artifact" && parts.length >= 2) return { kind: "artifact", path: parts.slice(1).map(decode).join("/") };
	if (head !== "stage" || a === undefined) return undefined;
	const stageKey = decode(a);
	if (parts.length === 2) return { kind: "stage", stageKey };
	if (parts.length === 3 && (b === "conversations" || b === "analyses" || b === "artifacts")) return { kind: "group", stageKey, group: b };
	if (b !== "round" || !/^\d+$/.test(c ?? "")) return undefined;
	const iteration = Number(c);
	if (parts.length === 4) return { kind: "round", stageKey, iteration };
	if (parts.length === 6 && d === "check") return { kind: "check", stageKey, iteration, checkId: decode(e) };
	if (parts.length === 6 && d === "review" && (e === "blind" || e === "design-review")) return { kind: "review", stageKey, iteration, critic: e };
	return undefined;
}

/* ---------- Grouping ---------- */

/** Checks and reviews of one stage gathered per iteration, newest first. */
export function roundsOf(stageKey: string, data: Pick<ReviewData, "checks" | "reviews">): Round[] {
	const rounds = new Map<number, { iteration: number; checks: CheckResult[]; reviews: Review[] }>();
	const round = (iteration: number) => {
		const existing = rounds.get(iteration) ?? { iteration, checks: [], reviews: [] };
		rounds.set(iteration, existing);
		return existing;
	};
	for (const entry of data.checks) if (entry.stageKey === stageKey) round(entry.iteration).checks.push(entry.result);
	for (const review of data.reviews.reviews) if (review.stageKey === stageKey) round(review.iteration).reviews.push(review);
	for (const entry of rounds.values()) entry.checks.sort((a, b) => Number(a.status === "pass") - Number(b.status === "pass") || a.checkId.localeCompare(b.checkId));
	return [...rounds.values()].sort((a, b) => b.iteration - a.iteration);
}

/** The generator's answers to the blocking findings of one review (the latest answer per finding). */
export function responsesTo(review: Review, all: ReviewsResponse["responses"]): FindingResponse[] {
	const latest = new Map<string, FindingResponse>();
	for (const file of [...all].filter((entry) => entry.stageKey === review.stageKey).sort((a, b) => a.iteration - b.iteration)) {
		for (const response of file.responses) {
			if (response.critic === review.critic && response.iteration === review.iteration) latest.set(response.findingId, response);
		}
	}
	return [...latest.values()];
}

export function blockingFindings(review: Review): Review["findings"] {
	return review.findings.filter((finding) => BLOCKING_SEVERITIES.includes(finding.severity));
}

/** Blocking findings of a review the generator has not answered yet. */
export function openFindings(review: Review, responses: ReviewsResponse["responses"]): number {
	const answered = new Set(responsesTo(review, responses).map((response) => response.findingId));
	return blockingFindings(review).filter((finding) => !answered.has(finding.id)).length;
}

/** The stage's conversations, critic ones tagged with the round they reviewed. */
export function conversationsOf(stage: StageState, reviews: readonly Review[]): ConversationRef[] {
	const roundOf = new Map<number, number>();
	for (const review of reviews) if (review.stageKey === stage.key && review.reviewer.conversationId !== undefined) roundOf.set(review.reviewer.conversationId, review.iteration);
	return stage.conversations.map((conversation) => {
		const round = roundOf.get(conversation.conversationId);
		return { ...conversation, ...(round === undefined ? {} : { round }) };
	});
}

export const ROLE_NAMES: Readonly<Record<AgentRole, string>> = {
	generator: "Generator",
	"blind-critic": "Blind critic",
	"design-review-critic": "Design-review critic",
	"library-verifier": "Library verifier",
	"report-critic": "Report critic",
};

export function conversationLabel(conversation: ConversationRef): string {
	return `${ROLE_NAMES[conversation.role] ?? conversation.role}${conversation.round === undefined ? "" : ` · round ${conversation.round}`}`;
}

/* ---------- Verdicts ---------- */

const tone = (value: Tone, icon: IconName, label: string): StatusLook => ({ tone: value, icon, label });

/** One word for the state of an analysis; a load error and a stale result are never shown as a pass. */
export function analysisVerdict(summary: AnalysisSummary): StatusLook {
	if (summary.loadError) return tone("error", "alert", "load error");
	if (!summary.latest) return tone("neutral", "circle", "not run");
	if (summary.stale) return tone("warning", "alert", "stale");
	if (summary.latest.status === "error") return tone("error", "alert", "could not run");
	const pass = summary.latest.status === "ok" && summary.latest.assertions.every((assertion) => assertion.pass);
	return pass ? tone("ok", "check", "pass") : tone("error", "cross", "fail");
}

export function roundStatus(round: Round): StatusLook {
	const failing = round.checks.filter((check) => check.status !== "pass").length;
	if (failing > 0) return tone("error", "cross", `${failing} check${failing === 1 ? "" : "s"} failing`);
	if (round.reviews.length === 0) return round.checks.length > 0 ? tone("ok", "check", "checks pass") : tone("neutral", "circle", "no results");
	if (round.reviews.some((review) => review.verdict === "revise")) return tone("warning", "alert", "revise");
	return round.reviews.length === CRITICS.length ? tone("ok", "check", "accepted") : tone("neutral", "progress", "partly reviewed");
}

function roundDetail(round: Round): string {
	const parts = [`${round.checks.length} check${round.checks.length === 1 ? "" : "s"}`];
	for (const review of round.reviews) parts.push(`${review.critic === "blind" ? "blind" : "design review"} ${review.verdict}`);
	return parts.join(" · ");
}

/** The latest round's figures for a stage, as one line: what the owner scans for in the navigator. */
export interface StageSummary {
	readonly rounds: number;
	readonly failingChecks: number;
	readonly openFindings: number;
	readonly blockingFindings: number;
}

export function stageSummary(stageKey: string, data: Pick<ReviewData, "checks" | "reviews">): StageSummary {
	const rounds = roundsOf(stageKey, data);
	const latest = rounds[0];
	return {
		rounds: rounds.length,
		failingChecks: latest?.checks.filter((check) => check.status !== "pass").length ?? 0,
		openFindings: latest?.reviews.reduce((sum, review) => sum + openFindings(review, data.reviews.responses), 0) ?? 0,
		blockingFindings: latest?.reviews.reduce((sum, review) => sum + blockingFindings(review).length, 0) ?? 0,
	};
}

export function stageDetail(summary: StageSummary): string {
	const parts = [summary.rounds === 0 ? "no rounds yet" : `${summary.rounds} round${summary.rounds === 1 ? "" : "s"}`];
	if (summary.failingChecks > 0) parts.push(`${summary.failingChecks} failing`);
	if (summary.blockingFindings > 0) parts.push(`${summary.blockingFindings} blocking`);
	return parts.join(" · ");
}

/* ---------- The tree ---------- */

function roundNode(stageKey: string, round: Round, responses: ReviewsResponse["responses"]): ReviewNode {
	const checks = round.checks.map<ReviewNode>((check) => ({
		id: nodeId.check(stageKey, round.iteration, check.checkId),
		kind: "check",
		label: check.title || check.checkId,
		detail: check.checkId,
		status: look(CHECK_STATUS, check.status),
		stageKey,
		children: [],
	}));
	const reviews = CRITICS.flatMap<ReviewNode>((critic) => {
		const review = round.reviews.find((candidate) => candidate.critic === critic);
		if (!review) return [];
		const blocking = blockingFindings(review).length;
		const open = openFindings(review, responses);
		return [
			{
				id: nodeId.review(stageKey, round.iteration, critic),
				kind: "review",
				label: CRITIC_TITLES[critic],
				detail: `${review.findings.length} finding${review.findings.length === 1 ? "" : "s"}${blocking > 0 ? ` · ${blocking} blocking${open > 0 ? `, ${open} unanswered` : ""}` : ""}`,
				status: look(VERDICT_STATUS, review.verdict),
				stageKey,
				children: [],
			},
		];
	});
	return { id: nodeId.round(stageKey, round.iteration), kind: "round", label: `Round ${round.iteration}`, detail: roundDetail(round), status: roundStatus(round), stageKey, children: [...reviews, ...checks] };
}

function stageNode(stage: StageState, data: ReviewData): ReviewNode {
	const rounds = roundsOf(stage.key, data);
	const conversations = conversationsOf(stage, data.reviews.reviews);
	const analyses = data.analyses.filter((summary) => summary.definition.stageKey === stage.key);
	const artifacts = data.artifacts.filter((entry) => entry.stage === stage.key && entry.kind !== "analysis");
	const groups: ReviewNode[] = [];
	if (conversations.length > 0) {
		groups.push({
			id: nodeId.group(stage.key, "conversations"),
			kind: "group",
			label: "Conversations",
			detail: `${conversations.length}`,
			stageKey: stage.key,
			children: conversations.map((conversation) => ({
				id: nodeId.conversation(conversation.conversationId),
				kind: "conversation",
				label: conversationLabel(conversation),
				detail: `#${conversation.conversationId}${conversation.active ? " · active" : ""}`,
				...(conversation.active ? { status: tone("accent", "progress", "active") } : {}),
				stageKey: stage.key,
				children: [],
			})),
		});
	}
	if (analyses.length > 0) {
		groups.push({
			id: nodeId.group(stage.key, "analyses"),
			kind: "group",
			label: "Analyses",
			detail: `${analyses.length}`,
			stageKey: stage.key,
			children: analyses.map((summary) => ({
				id: nodeId.analysis(summary.definition.id),
				kind: "analysis",
				label: summary.definition.title || summary.definition.id,
				detail: summary.definition.id,
				status: analysisVerdict(summary),
				stageKey: stage.key,
				children: [],
			})),
		});
	}
	if (artifacts.length > 0) {
		groups.push({
			id: nodeId.group(stage.key, "artifacts"),
			kind: "group",
			label: "Artifacts",
			detail: `${artifacts.length}`,
			stageKey: stage.key,
			children: artifacts.map((entry) => ({ id: nodeId.artifact(entry.path), kind: "artifact", label: entry.title || entry.path, detail: entry.path, stageKey: stage.key, children: [] })),
		});
	}
	return {
		id: nodeId.stage(stage.key),
		kind: "stage",
		label: stage.title,
		detail: stageDetail(stageSummary(stage.key, data)),
		status: look(STAGE_STATUS, stage.status),
		stageKey: stage.key,
		children: [...rounds.map((round) => roundNode(stage.key, round, data.reviews.responses)), ...groups],
	};
}

/** The whole run as a tree. Stages in run order; the gate sits where the run puts it. */
export function buildTree(data: ReviewData): ReviewNode {
	const children = data.run.stages.map((stage) =>
		stage.stage === "gate"
			? { id: nodeId.gate(), kind: "gate" as const, label: stage.title || "Gate", detail: data.hasGatePackage ? "decision list" : "nothing to decide yet", status: data.gateOpen ? tone("warning", "person", "Needs you") : look(STAGE_STATUS, stage.status), stageKey: stage.key, children: [] }
			: stageNode(stage, data),
	);
	return { id: nodeId.run(), kind: "run", label: "Run", children };
}

/* ---------- Walking the tree ---------- */

/** Depth-first order, the order j / k move in. */
export function flatten(node: ReviewNode): ReviewNode[] {
	return [node, ...node.children.flatMap(flatten)];
}

/** The node with this id and its ancestors, root first; empty when absent. */
export function pathTo(root: ReviewNode, id: string): ReviewNode[] {
	if (root.id === id) return [root];
	for (const child of root.children) {
		const path = pathTo(child, id);
		if (path.length > 0) return [root, ...path];
	}
	return [];
}

/** Normalises an address from the URL to the form the tree uses (decoding and re-encoding each part). */
export function canonicalId(id: string): string {
	const parsed = parseNodeId(id);
	if (!parsed) return id;
	switch (parsed.kind) {
		case "run":
			return nodeId.run();
		case "gate":
			return nodeId.gate();
		case "stage":
			return nodeId.stage(parsed.stageKey);
		case "round":
			return nodeId.round(parsed.stageKey, parsed.iteration);
		case "check":
			return nodeId.check(parsed.stageKey, parsed.iteration, parsed.checkId);
		case "review":
			return nodeId.review(parsed.stageKey, parsed.iteration, parsed.critic);
		case "group":
			return nodeId.group(parsed.stageKey, parsed.group);
		case "conversation":
			return nodeId.conversation(parsed.conversationId);
		case "analysis":
			return nodeId.analysis(parsed.analysisId);
		case "artifact":
			return nodeId.artifact(parsed.path);
	}
}
