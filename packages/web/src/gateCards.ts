import type { GateItem } from "@eisler/contracts";

/**
 * The gate package as the owner decides it: one card per thing to decide, with the assumptions and risks that rest on
 * the same decision-log entries folded into it.
 *
 * The concept-integration agent lists every decision it logged, so one fact often appears as a decision, an
 * assumption and a risk (the second `usb-pd-source` run: 27 items, the thermal margin three times). Nothing in the
 * contract says which items belong together; the items do name the decision-log entries (`decisionIds`) and the
 * evidence they rest on, and that is what is matched here. The grouping is a reading aid only: the decision sent to
 * the server is still per item (`buildDecision`).
 */
export interface GateCard {
	/** The item the owner decides: a decision, question, BOM or budget item, or an assumption or risk nothing claimed. */
	readonly lead: GateItem;
	/** Assumptions and risks that share decision-log entries or evidence with the lead, with what they share. */
	readonly folded: readonly FoldedItem[];
}

export interface FoldedItem {
	readonly item: GateItem;
	/** Decision ids and evidence paths the item shares with the card's lead. */
	readonly shared: readonly string[];
}

/** Kinds that are something to decide in their own right; the others are what a decision rests on or risks. */
const LEAD_KINDS: ReadonlySet<GateItem["kind"]> = new Set(["decision", "question", "bom", "budget"]);

const DECISION_ID = /^D-\d+$/;

/** Decision-log ids an item names. Agents write them as `decisionIds` or `decisions` (not contract fields). */
export function decisionIdsOf(item: GateItem): readonly string[] {
	const extra = item as unknown as Record<string, unknown>;
	const ids = new Set<string>();
	for (const key of ["decisionIds", "decisions"]) {
		const value = extra[key];
		if (Array.isArray(value)) for (const entry of value) if (typeof entry === "string" && DECISION_ID.test(entry.trim())) ids.add(entry.trim());
	}
	return [...ids];
}

/** Evidence paths an item cites. The contract says `ArtifactRef`; real packages also hold bare path strings. */
export function evidencePathsOf(item: GateItem): readonly string[] {
	const paths = new Set<string>();
	for (const entry of (item.evidence ?? []) as readonly unknown[]) {
		if (typeof entry === "string" && entry.trim() !== "") paths.add(entry.trim());
		else if (typeof entry === "object" && entry !== null && typeof (entry as { path?: unknown }).path === "string") paths.add((entry as { path: string }).path);
	}
	return [...paths];
}

interface Refs {
	readonly decisions: ReadonlySet<string>;
	readonly evidence: ReadonlySet<string>;
}

function refsOf(item: GateItem): Refs {
	return { decisions: new Set(decisionIdsOf(item)), evidence: new Set(evidencePathsOf(item)) };
}

/** A shared decision-log entry counts double: it is the same decision; shared evidence may be a common file. */
function overlap(a: Refs, b: Refs): { score: number; shared: string[] } {
	const decisions = [...a.decisions].filter((id) => b.decisions.has(id));
	const evidence = [...a.evidence].filter((path) => b.evidence.has(path));
	return { score: decisions.length * 2 + evidence.length, shared: [...decisions, ...evidence] };
}

/**
 * Groups gate items into cards, in package order. Each assumption or risk joins the decision-like item it overlaps
 * most (at least one shared decision-log entry, or two shared evidence files); ties go to the earlier item. It is
 * never folded into another assumption or risk, so a card is never more than one level deep.
 */
export function gateCards(items: readonly GateItem[]): GateCard[] {
	const leads = items.filter((item) => LEAD_KINDS.has(item.kind));
	const refs = new Map(items.map((item) => [item.id, refsOf(item)]));
	const folded = new Map<string, FoldedItem[]>();
	const claimed = new Set<string>();
	for (const item of items) {
		if (LEAD_KINDS.has(item.kind)) continue;
		let best: { lead: GateItem; score: number; shared: string[] } | undefined;
		for (const lead of leads) {
			const { score, shared } = overlap(refs.get(item.id) as Refs, refs.get(lead.id) as Refs);
			if (score >= 2 && (best === undefined || score > best.score)) best = { lead, score, shared };
		}
		if (!best) continue;
		folded.set(best.lead.id, [...(folded.get(best.lead.id) ?? []), { item, shared: best.shared }]);
		claimed.add(item.id);
	}
	return items.filter((item) => !claimed.has(item.id)).map((lead) => ({ lead, folded: folded.get(lead.id) ?? [] }));
}

/** Every item id a card stands for: a change to the card changes all of them. */
export function cardItemIds(card: GateCard): string[] {
	return [card.lead.id, ...card.folded.map((entry) => entry.item.id)];
}

/** The first sentence of a text (a gate summary), for a one-line lead; the whole text if it has no sentence end. */
export function firstSentence(text: string): string {
	const match = /^(.+?[.!?])(\s|$)/s.exec(text.trim());
	return match?.[1] ?? text.trim();
}
