import type { GateItem } from "@eisler/contracts";

/**
 * The gate page shows one card per thing the owner decides. Decisions, questions, the BOM and the budget are cards;
 * an assumption or a risk is folded into the card it shares the most decision-log entries with (`decisionIds`, an
 * agent field beside the contract), so the same fact is not read three times. An assumption or risk that shares no
 * entry with any card is listed once under "Assumptions and risks not tied to one decision". Every item keeps its
 * own approve/change answer: folding changes the layout, never what is sent.
 */

const CARD_KINDS: ReadonlySet<GateItem["kind"]> = new Set(["decision", "question", "bom", "budget"]);

export interface GateCard {
	readonly item: GateItem;
	/** Assumptions and risks folded into this card, in package order. */
	readonly related: readonly GateItem[];
}

export interface FoldedGate {
	readonly cards: readonly GateCard[];
	readonly loose: readonly GateItem[];
}

export function decisionIdsOf(item: GateItem): readonly string[] {
	const ids = (item as unknown as { decisionIds?: unknown }).decisionIds;
	return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/** Score of folding `item` into `card`: shared decision entries first, the same feature breaks a tie. */
function affinity(item: GateItem, card: GateItem): number {
	const ids = new Set(decisionIdsOf(card));
	const shared = decisionIdsOf(item).filter((id) => ids.has(id)).length;
	if (shared === 0) return 0;
	const sameFeature = item.feature !== undefined && item.feature === card.feature ? 1 : 0;
	// A decision is a better home than the BOM or the budget, which share entries with almost everything.
	const kindBonus = card.kind === "decision" || card.kind === "question" ? 0.5 : 0;
	return shared * 2 + sameFeature + kindBonus;
}

export function foldGate(items: readonly GateItem[]): FoldedGate {
	const anchors = items.filter((item) => CARD_KINDS.has(item.kind));
	const related = new Map<string, GateItem[]>(anchors.map((item) => [item.id, []]));
	const loose: GateItem[] = [];
	for (const item of items) {
		if (CARD_KINDS.has(item.kind)) continue;
		let best: GateItem | undefined;
		let bestScore = 0;
		for (const anchor of anchors) {
			const score = affinity(item, anchor);
			if (score > bestScore) [best, bestScore] = [anchor, score];
		}
		if (best) related.get(best.id)?.push(item);
		else loose.push(item);
	}
	return { cards: anchors.map((item) => ({ item, related: related.get(item.id) ?? [] })), loose };
}

/** The summary's first sentence, for the top of the page; the rest stays behind "Read the whole summary". */
export function leadSentence(summary: string): { lead: string; rest: string } {
	const match = /^(.{40,400}?[.!?])\s+(?=[A-Z0-9])/s.exec(summary);
	if (!match?.[1]) return { lead: summary, rest: "" };
	return { lead: match[1], rest: summary.slice(match[0].length) };
}
