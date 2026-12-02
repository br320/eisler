import type { GateDecision, GateItem } from "@eisler/contracts";

/**
 * The gate as one card per thing the owner decides. A gate package lists decisions, questions, the BOM and the
 * budget, and beside them assumptions and risks that often restate one of those decisions (the same thermal margin
 * appears as a decision, an assumption and a risk). Each assumption or risk is folded into the card of the item it
 * is most clearly about; one that is about none of them keeps a card of its own.
 *
 * This module has only type imports, so Node can load it directly (dev scripts run it on real gate packages).
 */

export interface GateCard {
	/** The primary item's id; a card is addressed by it (`?card=<id>`). */
	readonly id: string;
	readonly primary: GateItem;
	/** Assumptions and risks folded into this card, strongest link first. */
	readonly folded: readonly FoldedItem[];
	readonly section: CardSection;
}

export interface FoldedItem {
	readonly item: GateItem;
	/** Why it was folded here, in words ("mentions G-STACKUP", "same decisions D-0193"). */
	readonly because: string;
}

export type CardSection = "questions" | "requirements" | "design" | "cost" | "other";

export const SECTION_TITLES: Readonly<Record<CardSection, string>> = {
	questions: "Questions the run answered with a default",
	requirements: "Changes to your requirements",
	design: "Design choices",
	cost: "Parts, cost and build",
	other: "Assumptions and risks on their own",
};

export const SECTION_ORDER: readonly CardSection[] = ["questions", "requirements", "design", "cost", "other"];

const PRIMARY_KINDS: ReadonlySet<GateItem["kind"]> = new Set(["decision", "question", "bom", "budget"]);

/** Extra fields agents add beyond the contract; read defensively. */
function extra(item: GateItem): Record<string, unknown> {
	return item as unknown as Record<string, unknown>;
}

function stringsOf(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((entry) => (typeof entry === "string" ? [entry] : typeof entry === "object" && entry !== null && typeof (entry as { path?: unknown }).path === "string" ? [(entry as { path: string }).path] : []));
}

export function decisionIdsOf(item: GateItem): string[] {
	const fields = extra(item);
	return [...stringsOf(fields.decisionIds), ...stringsOf(fields.decisions)].filter((id) => /^D-\d+$/.test(id));
}

/**
 * Evidence paths without a trailing note (`spec/spec.md R-EMC-01` → `spec/spec.md`), and an analysis run's file
 * as the analysis (`analysis/mt-thermal/runs/…/result.json` → `analysis/mt-thermal`).
 */
export function evidencePathsOf(item: GateItem): string[] {
	return stringsOf(extra(item).evidence ?? item.evidence).map((path) => (path.split(/\s+/)[0] ?? path).replace(/^(analysis\/[^/]+)\/.*$/, "$1"));
}

/** All the item's words, for finding ids it mentions. */
function textOf(item: GateItem): string {
	const fields = extra(item);
	return [item.title, item.proposal, item.rationale, fields.basis, fields.consequenceOfChange, fields.default].filter((value): value is string => typeof value === "string").join(" ");
}

function mentions(text: string, id: string): boolean {
	return new RegExp(`(^|[^A-Za-z0-9-])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9-]|$)`).test(text);
}

interface Link {
	readonly score: number;
	readonly because: string;
}

/**
 * Weights: naming the other item's id 3, each shared decision-log entry 2, each shared evidence file 1. A mention
 * can be a passing remark ("except D30, G-DEV-D30"), so two shared decisions outweigh it.
 */
const MENTION = 3;

/** How strongly a secondary item (assumption, risk) is about a primary one. */
export function linkStrength(secondary: GateItem, primary: GateItem): Link {
	const reasons: string[] = [];
	let score = 0;
	if (mentions(textOf(secondary), primary.id)) {
		score += MENTION;
		reasons.push(`mentions ${primary.id}`);
	} else if (mentions(textOf(primary), secondary.id)) {
		score += MENTION;
		reasons.push(`${primary.id} mentions it`);
	}
	const decisions = new Set(decisionIdsOf(primary));
	const sharedDecisions = decisionIdsOf(secondary).filter((id) => decisions.has(id));
	if (sharedDecisions.length > 0) {
		score += 2 * sharedDecisions.length;
		reasons.push(`same decision${sharedDecisions.length === 1 ? "" : "s"} ${sharedDecisions.join(", ")}`);
	}
	const evidence = new Set(evidencePathsOf(primary));
	const sharedEvidence = [...new Set(evidencePathsOf(secondary))].filter((path) => evidence.has(path) && !path.startsWith("spec/"));
	if (sharedEvidence.length > 0) {
		score += sharedEvidence.length;
		reasons.push(`same evidence ${sharedEvidence.join(", ")}`);
	}
	if (score > 0 && secondary.feature !== undefined && secondary.feature === primary.feature) {
		score += 1;
		reasons.push("same feature");
	}
	return { score, because: reasons.join("; ") };
}

/** A link this weak (one shared file, say) does not make two items one decision. */
const MIN_LINK = 2;

function sectionOf(item: GateItem): CardSection {
	if (item.kind === "question") return "questions";
	if (item.kind === "bom" || item.kind === "budget") return "cost";
	if (item.kind !== "decision") return "other";
	const text = `${item.id} ${item.title}`;
	if (/\bchanges? R-[A-Z]+-\d+|\bR-[A-Z]+-\d+.*\b(from|to)\b.*\d|\bdeviation\b/i.test(text)) return "requirements";
	if (/\b(cost|price|fee|assembly|PCBA|USD)\b/i.test(text)) return "cost";
	return "design";
}

export function consolidateGate(items: readonly GateItem[]): GateCard[] {
	const primaries = items.filter((item) => PRIMARY_KINDS.has(item.kind));
	const folded = new Map<string, FoldedItem[]>(primaries.map((item) => [item.id, []]));
	const alone: GateItem[] = [];
	for (const item of items) {
		if (PRIMARY_KINDS.has(item.kind)) continue;
		let best: { primary: GateItem; link: Link } | undefined;
		for (const primary of primaries) {
			const link = linkStrength(item, primary);
			if (link.score >= MIN_LINK && (!best || link.score > best.link.score)) best = { primary, link };
		}
		if (best) folded.get(best.primary.id)?.push({ item, because: best.link.because });
		else alone.push(item);
	}
	const cards: GateCard[] = [
		...primaries.map((primary) => ({ id: primary.id, primary, folded: folded.get(primary.id) ?? [], section: sectionOf(primary) })),
		...alone.map((item) => ({ id: item.id, primary: item, folded: [], section: "other" as const })),
	];
	// Stable within a section: the package's own order.
	return SECTION_ORDER.flatMap((section) => cards.filter((card) => card.section === section));
}

/** Every item id a card stands for. */
export function cardItemIds(card: GateCard): string[] {
	return [card.primary.id, ...card.folded.map((entry) => entry.item.id)];
}

export interface CardChoice {
	readonly action: "approve" | "change";
	readonly note: string;
}

export const APPROVED: CardChoice = { action: "approve", note: "" };

/**
 * The body to post. Changing a card changes every item it stands for with the same note: they are one fact, and
 * the harness re-runs the concept of each changed item's feature.
 */
export function buildCardDecision(round: number, cards: readonly GateCard[], action: GateDecision["action"], choices: ReadonlyMap<string, CardChoice>, note: string, decidedBy: string): GateDecision {
	const changed = cards
		.filter((card) => choices.get(card.id)?.action === "change")
		.flatMap((card) => cardItemIds(card).map((id) => ({ id, action: "change" as const, note: choices.get(card.id)?.note.trim() ?? "" })));
	return {
		round,
		action,
		...(action === "redirect" && changed.length > 0 ? { items: changed } : {}),
		...(note.trim() ? { note: note.trim() } : {}),
		...(decidedBy.trim() ? { decidedBy: decidedBy.trim() } : {}),
	};
}

/** A stored decision read back onto cards: a card is changed when any of its items was; distinct notes are joined. */
export function cardChoicesOf(decision: GateDecision, cards: readonly GateCard[]): Map<string, CardChoice> {
	const byItem = new Map((decision.items ?? []).map((item) => [item.id, item]));
	const choices = new Map<string, CardChoice>();
	for (const card of cards) {
		const changed = cardItemIds(card)
			.map((id) => byItem.get(id))
			.filter((item) => item?.action === "change");
		if (changed.length === 0) continue;
		const notes = [...new Set(changed.map((item) => item?.note?.trim() ?? "").filter((text) => text !== ""))];
		choices.set(card.id, { action: "change", note: notes.join(" / ") });
	}
	return choices;
}
