import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Budgets, GateDecision, GateItem, GatePackage, ProjectBom } from "@eisler/contracts";
import { api, ApiError } from "../api.js";
import { FeedbackDialog, RefLink } from "../components.js";
import { artifactLink, routes } from "../links.js";
import { Link } from "../router.js";
import { useProjectLive, useProjectStore } from "../store.js";
import { cardItemIds, decisionIdsOf, firstSentence, gateCards, type FoldedItem, type GateCard } from "../gateCards.js";
import { useScrollToHash } from "../router.js";
import { BomBreakdown, BudgetMeters, GateDataContext, ItemEvidenceView, JumpLink, type GateData } from "./GateEvidence.js";
import { Async, Badge, Button, Empty, ErrorPanel, FEEDBACK_STATUS, Field, Icon, PageHeader, RELEASE_STATUS, StatusBadge, cx, formatMoney, formatTime, isConflict, useAsync, useOwnerName } from "../ui.js";

type Choice = { readonly action: "approve" | "change"; readonly note: string };

const KIND_LABELS: Readonly<Record<GateItem["kind"], string>> = {
	decision: "Decision",
	assumption: "Assumption",
	question: "Question",
	bom: "BOM",
	budget: "Budget",
	risk: "Risk",
};

const APPROVED: Choice = { action: "approve", note: "" };

/** What a stored decision said about each item, so a decided round shows what was sent and not a blank form. */
export function choicesOf(decision: GateDecision): ReadonlyMap<string, Choice> {
	return new Map((decision.items ?? []).map((item) => [item.id, { action: item.action, note: item.note ?? "" }]));
}

/** The body that will be posted: per-item entries only for items the owner changed. */
export function buildDecision(pkg: GatePackage, action: GateDecision["action"], choices: ReadonlyMap<string, Choice>, note: string, decidedBy: string): GateDecision {
	const changed = pkg.items.filter((item) => choices.get(item.id)?.action === "change").map((item) => ({ id: item.id, action: "change" as const, note: choices.get(item.id)?.note.trim() ?? "" }));
	return {
		round: pkg.round,
		action,
		...(action === "redirect" && changed.length > 0 ? { items: changed } : {}),
		...(note.trim() ? { note: note.trim() } : {}),
		...(decidedBy.trim() ? { decidedBy: decidedBy.trim() } : {}),
	};
}

/** Fields an agent may add to a gate item beyond the contract, in the order and wording an owner reads them. */
const EXTRA_TEXT: readonly (readonly [string, string])[] = [
	["default", "Default if unanswered"],
	["basis", "Basis"],
	["consequenceOfChange", "If you change it"],
];
const EXTRA_LISTS: readonly (readonly [string, string])[] = [
	["decisions", "Decisions"],
	["requirements", "Requirements"],
	["assumptions", "Assumptions"],
];
/** Shown by the card itself: decision-log ids as links. */
const KNOWN_FIELDS = new Set(["id", "kind", "feature", "title", "proposal", "rationale", "evidence", "alternatives", "questionId", "decisionIds", ...EXTRA_TEXT.map(([key]) => key), ...EXTRA_LISTS.map(([key]) => key)]);

function textOf(value: unknown): string {
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (Array.isArray(value)) return value.map(textOf).join(", ");
	if (typeof value === "object" && value !== null) {
		return Object.entries(value)
			.filter(([, inner]) => inner !== undefined && inner !== null && inner !== "")
			.map(([key, inner]) => `${key} ${textOf(inner)}`)
			.join("; ");
	}
	return "";
}

/** What the agent wrote into a gate item beyond the contract fields: defaults, basis, alternatives, linked ids. */
function ItemDetails({ item }: { item: GateItem }): ReactNode {
	const extra = item as unknown as Record<string, unknown>;
	const alternatives = Array.isArray(extra.alternatives) ? extra.alternatives : [];
	const others = Object.entries(extra).filter(([key, value]) => !KNOWN_FIELDS.has(key) && value !== undefined && value !== null && value !== "");
	return (
		<>
			{EXTRA_TEXT.map(([key, label]) =>
				typeof extra[key] === "string" && extra[key] !== "" ? (
					key === "consequenceOfChange" ? (
						<p key={key} className="prose gate-item__extra gate-item__consequence">
							<strong>{label}:</strong> {extra[key] as string}
						</p>
					) : (
						<p key={key} className="prose ev-muted gate-item__extra">
							{label}: {extra[key] as string}
						</p>
					)
				) : null,
			)}
			{alternatives.length > 0 ? (
				<div className="prose ev-muted gate-item__extra">
					<span className="ev-label">Alternatives</span>
					<ul>
						{alternatives.map((alternative, index) => {
							const entry = typeof alternative === "object" && alternative !== null ? (alternative as Record<string, unknown>) : undefined;
							const option = entry ? textOf(entry.option ?? entry.title ?? "") : textOf(alternative);
							const why = entry ? (entry.consequence ?? entry.rejectedBecause ?? entry.why) : undefined;
							return (
								<li key={index}>
									<strong>{option}</strong>
									{why !== undefined ? ` — ${textOf(why)}` : null}
								</li>
							);
						})}
					</ul>
				</div>
			) : null}
			{EXTRA_LISTS.map(([key, label]) =>
				Array.isArray(extra[key]) && (extra[key] as unknown[]).length > 0 ? (
					<p key={key} className="ev-muted gate-item__extra">
						{label}: {(extra[key] as unknown[]).map(textOf).join(", ")}
					</p>
				) : null,
			)}
			{others.map(([key, value]) => (
				<p key={key} className="ev-muted gate-item__extra">
					{key}: {textOf(value)}
				</p>
			))}
		</>
	);
}

const KIND_PLURAL: Readonly<Record<GateItem["kind"], string>> = {
	decision: "decisions",
	assumption: "assumptions",
	question: "questions",
	bom: "BOM items",
	budget: "budget items",
	risk: "risks",
};

/** "1 assumption and 2 risks" */
function foldedSummary(card: GateCard): string {
	const counts = new Map<GateItem["kind"], number>();
	for (const { item } of card.folded) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
	const parts = [...counts.entries()].map(([kind, count]) => (count === 1 ? `1 ${KIND_LABELS[kind].toLowerCase()}` : `${count} ${KIND_PLURAL[kind]}`));
	return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function DecisionChips({ slug, ids }: { slug: string; ids: readonly string[] }): ReactNode {
	if (ids.length === 0) return null;
	return (
		<span className="chips">
			<span className="ev-muted">Decision log</span>
			{ids.map((id) => (
				<Link key={id} className="chip" to={routes.decisions(slug, id)}>
					{id}
				</Link>
			))}
		</span>
	);
}

/** An assumption or risk folded into a card: one line, the rest on demand. */
function FoldedRow({ slug, entry }: { slug: string; entry: FoldedItem }): ReactNode {
	const { item } = entry;
	return (
		<li className="gate-fold" id={item.id} data-item={item.id}>
			<details>
				<summary className="gate-fold__summary">
					<Badge tone={item.kind === "risk" ? "warning" : "neutral"}>{KIND_LABELS[item.kind] ?? item.kind}</Badge>
					<span className="gate-fold__title">{item.title}</span>
					<span className="ev-muted ev-ref">{item.id}</span>
				</summary>
				<div className="gate-fold__body">
					<p className="prose">{item.proposal}</p>
					{item.rationale ? <p className="prose ev-muted">Why: {item.rationale}</p> : null}
					<ItemDetails item={item} />
					<p className="ev-muted gate-fold__why">Folded here because it rests on the same {entry.shared.join(", ")}.</p>
					<DecisionChips slug={slug} ids={decisionIdsOf(item)} />
					<ItemEvidenceView entries={item.evidence} />
				</div>
			</details>
		</li>
	);
}

function CardView(props: { slug: string; card: GateCard; choice: Choice; locked: boolean; onChange: (choice: Choice) => void }): ReactNode {
	const { slug, card, choice, locked } = props;
	const item = card.lead;
	const name = `gate-item-${item.id}`;
	return (
		<li className={cx("gate-item", choice.action === "change" && "gate-item--change")} id={item.id} data-item={item.id}>
			<div className="gate-item__head">
				<Badge tone={item.kind === "risk" ? "warning" : item.kind === "question" ? "accent" : "neutral"}>{KIND_LABELS[item.kind] ?? item.kind}</Badge>
				<h4 className="gate-item__title">{item.title}</h4>
				<span className="ev-muted ev-ref">{item.id}</span>
			</div>
			<p className="prose">{item.proposal}</p>
			{item.rationale ? <p className="prose ev-muted">Why: {item.rationale}</p> : null}
			<ItemDetails item={item} />
			<div className="row gate-item__refs">
				<DecisionChips slug={slug} ids={decisionIdsOf(item)} />
			</div>
			<ItemEvidenceView entries={item.evidence} />
			{card.folded.length > 0 ? (
				<div className="gate-item__folded">
					<p className="ev-label">Rests on {foldedSummary(card)} — stated once here, not as separate items</p>
					<ul className="plain-list">
						{card.folded.map((entry) => (
							<FoldedRow key={entry.item.id} slug={slug} entry={entry} />
						))}
					</ul>
				</div>
			) : null}
			<fieldset className="gate-item__choice" disabled={locked}>
				<legend className="visually-hidden">Your answer for “{item.title}”</legend>
				<label className="choice">
					<input type="radio" className="ev-radio" name={name} checked={choice.action === "approve"} onChange={() => props.onChange({ ...choice, action: "approve" })} />
					Approve
				</label>
				<label className="choice">
					<input type="radio" className="ev-radio" name={name} checked={choice.action === "change"} onChange={() => props.onChange({ ...choice, action: "change" })} />
					Change
				</label>
				{choice.action === "change" ? (
					<input
						className="ev-input gate-item__note"
						aria-label={`What to change in “${item.title}”`}
						placeholder={card.folded.length > 0 ? `What should be different? (goes with all ${card.folded.length + 1} items of this card)` : "What should be different?"}
						value={choice.note}
						onChange={(event) => props.onChange({ ...choice, note: event.target.value })}
					/>
				) : null}
			</fieldset>
		</li>
	);
}

/** The cards in a short list, one line each: where each one is and what the owner has said about it so far. */
function Contents({ groups, choiceOf }: { groups: readonly (readonly [string, readonly GateCard[]])[]; choiceOf: (id: string) => Choice }): ReactNode {
	return (
		<nav className="gate-contents" aria-label="Gate contents">
			<p className="ev-label">Contents</p>
			{groups.map(([feature, cards]) => (
				<div key={feature} className="gate-contents__group">
					<p className="gate-contents__feature">{feature === "" ? "Whole project" : feature}</p>
					<ol className="plain-list">
						{cards.map((card) => {
							const changed = choiceOf(card.lead.id).action === "change";
							return (
								<li key={card.lead.id}>
									<JumpLink to={card.lead.id} className={cx("gate-contents__link", changed && "gate-contents__link--change")}>
										<Icon name={changed ? "comment" : "check"} />
										<span>{card.lead.title}</span>
										{card.folded.length > 0 ? <span className="ev-count" title="Assumptions and risks folded into this card">+{card.folded.length}</span> : null}
									</JumpLink>
								</li>
							);
						})}
					</ol>
				</div>
			))}
			<p className="gate-contents__feature">Evidence</p>
			<ol className="plain-list">
				<li>
					<JumpLink to="gate-budgets" className="gate-contents__link">
						<Icon name="gauge" />
						<span>Budgets</span>
					</JumpLink>
				</li>
				<li>
					<JumpLink to="gate-bom" className="gate-contents__link">
						<Icon name="log" />
						<span>Bill of materials</span>
					</JumpLink>
				</li>
			</ol>
		</nav>
	);
}

function BomTable({ slug, bom }: { slug: string; bom: ProjectBom }): ReactNode {
	return (
		<div className="table-scroll">
			<table className="ev-table">
				<thead>
					<tr>
						<th className="ev-num">Qty</th>
						<th>Value</th>
						<th>Part</th>
						<th>Manufacturer part</th>
						<th className="ev-num">Unit price</th>
						<th className="ev-num">Stock</th>
						<th>Library status</th>
					</tr>
				</thead>
				<tbody>
					{bom.lines.map((line) => (
						<tr key={line.ipn}>
							<td className="ev-num">{line.quantity}</td>
							<td>
								<strong>{line.value}</strong>
								<div className="ev-muted">{line.description}</div>
							</td>
							<td>
								<Link className="ev-link ev-ref" to={routes.part(line.ipn)}>
									{line.ipn}
								</Link>
								{line.isNewPart ? <div className="ev-muted">new part</div> : <div className="ev-muted">reused</div>}
							</td>
							<td>
								<span className="ev-ref">{line.mpn}</span>
								<div className="ev-muted">{line.manufacturer}</div>
							</td>
							<td className="ev-num">
								{line.unitPrice === undefined ? (
									"no offer"
								) : line.offerEvidence ? (
									<Link className="ev-link" to={artifactLink(slug, { path: `library:evidence/${line.offerEvidence}.json` })} title={`Stored evidence ${line.offerEvidence}`}>
										{formatMoney(line.unitPrice, line.currency)}
									</Link>
								) : (
									formatMoney(line.unitPrice, line.currency)
								)}
								<div className="ev-muted">
									{line.distributor ?? ""}
									{line.priceSeenAt ? ` · seen ${formatTime(line.priceSeenAt)}` : ""}
								</div>
							</td>
							<td className="ev-num">{line.stock === undefined ? <span className="unknown">unknown</span> : line.stock.toLocaleString()}</td>
							<td>
								<StatusBadge table={RELEASE_STATUS} status={line.status} />
							</td>
						</tr>
					))}
				</tbody>
				<tfoot>
					<tr>
						<td className="ev-num">{bom.lines.reduce((sum, line) => sum + line.quantity, 0)}</td>
						<td colSpan={3}>
							{bom.totals.lineCount} lines · {bom.totals.newParts} new, {bom.totals.reusedParts} reused · priced for {bom.quantityBuilt} board{bom.quantityBuilt === 1 ? "" : "s"}
						</td>
						<td className="ev-num">
							<strong>{formatMoney(bom.totals.unitCost, bom.totals.currency)}</strong>
						</td>
						<td colSpan={2} className="ev-muted">
							parts per board
						</td>
					</tr>
				</tfoot>
			</table>
		</div>
	);
}

function DecisionSummary({ pkg, cards, choices, note }: { pkg: GatePackage; cards: readonly GateCard[]; choices: ReadonlyMap<string, Choice>; note: string }): ReactNode {
	const changedItems = pkg.items.filter((item) => choices.get(item.id)?.action === "change");
	const changedCards = cards.filter((card) => choices.get(card.lead.id)?.action === "change");
	return (
		<div className="gate-summary" aria-live="polite">
			<h3 className="ev-label">What will be sent</h3>
			<p>
				Round {pkg.round}: {pkg.items.length - changedItems.length} of {pkg.items.length} items approved as proposed
				{changedCards.length > 0 ? `, ${changedCards.length} card${changedCards.length === 1 ? "" : "s"} (${changedItems.length} item${changedItems.length === 1 ? "" : "s"}) to change:` : "."}
			</p>
			{changedCards.length > 0 ? (
				<ul className="plain-list">
					{changedCards.map((card) => (
						<li key={card.lead.id}>
							<strong>{card.lead.title}</strong>
							{card.folded.length > 0 ? <span className="ev-muted"> (with {cardItemIds(card).slice(1).join(", ")})</span> : null} — {choices.get(card.lead.id)?.note.trim() || <span className="unknown">no note yet</span>}
						</li>
					))}
				</ul>
			) : null}
			{note.trim() ? <p>Note: {note.trim()}</p> : null}
		</div>
	);
}

function GateBody({ slug, pkg, stored, onDecided, onConflict }: { slug: string; pkg: GatePackage; stored: GateDecision | null; onDecided: () => void; onConflict: (error: unknown) => void }): ReactNode {
	const store = useProjectStore();
	const live = useProjectLive();
	const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map());
	const [note, setNote] = useState("");
	const [decidedBy, setDecidedBy] = useOwnerName();
	const [busy, setBusy] = useState<GateDecision["action"]>();
	const [error, setError] = useState<unknown>();
	const [commenting, setCommenting] = useState(false);
	const bom = useAsync(() => api.projectFile<ProjectBom>(slug, pkg.bom.path || "concept/bom.json"), [slug, pkg.bom.path, pkg.round]);
	// The package names its budgets file beside the BOM (not a contract field; the concept stage writes it).
	const budgetsPath = (pkg as { budgets?: { path?: unknown } }).budgets?.path;
	const budgets = useAsync(() => api.projectFile<Budgets>(slug, typeof budgetsPath === "string" && budgetsPath !== "" ? budgetsPath : "concept/budgets.json"), [slug, budgetsPath, pkg.round]);
	const analyses = useAsync(() => api.analyses(slug), [slug, pkg.round]);
	const features = useMemo(() => [...new Set(pkg.items.map((item) => item.feature).filter((feature): feature is string => Boolean(feature)))], [pkg.items]);
	const gateData = useMemo<GateData>(() => ({ slug, analyses, budgets, bom, features }), [slug, analyses, budgets, bom, features]);

	const decision = stored && stored.round === pkg.round ? stored : null;
	const locked = decision !== null || live.run?.status !== "awaiting-gate";
	// Once decided, the items show the stored answer; the owner's unsent edits no longer mean anything.
	const shown = useMemo(() => (decision ? choicesOf(decision) : choices), [decision, choices]);
	const choiceOf = (id: string): Choice => shown.get(id) ?? APPROVED;
	const changed = pkg.items.filter((item) => choiceOf(item.id).action === "change");
	const missingNotes = changed.filter((item) => choiceOf(item.id).note.trim() === "");
	// Why a decision button is off: its tooltip on a desktop, a line under the buttons on a phone (no hover there).
	const approveBlocked = changed.length > 0 ? "Some items are marked “Change”: send the round back, or set them to “Approve”" : undefined;
	const redirectBlocked = changed.length === 0 && note.trim() === "" ? "Mark at least one item “Change”, or write a note saying what to change" : undefined;
	const cards = useMemo(() => gateCards(pkg.items), [pkg.items]);
	const groups = useMemo(() => {
		const byFeature = new Map<string, GateCard[]>();
		for (const card of cards) byFeature.set(card.lead.feature ?? "", [...(byFeature.get(card.lead.feature ?? "") ?? []), card]);
		return [...byFeature.entries()];
	}, [cards]);
	/** A card's answer is its lead's; changing a card sets every item it stands for. */
	const setCard = (card: GateCard, choice: Choice): void => {
		const next = new Map(choices);
		for (const id of cardItemIds(card)) next.set(id, choice);
		setChoices(next);
	};
	useScrollToHash(true);
	// Feedback posted from this screen shows at once; the package's own list is what the server had when it was fetched.
	const waiting = useMemo(() => {
		const ids = new Set((pkg.feedback ?? []).map((item) => item.id));
		const mine = live.feedback.filter((item) => !ids.has(item.id) && item.target.path === "gate/package.json");
		return [...(pkg.feedback ?? []).map((item) => live.feedback.find((current) => current.id === item.id) ?? item), ...mine];
	}, [pkg.feedback, live.feedback]);

	async function send(action: GateDecision["action"]): Promise<void> {
		setBusy(action);
		setError(undefined);
		try {
			const answer = await api.decideGate(slug, buildDecision(pkg, action, choices, note, decidedBy));
			if (!answer.accepted) throw new ApiError("conflict", answer.reason ?? "The gate did not accept the decision", 409);
			onDecided();
		} catch (failure) {
			if (isConflict(failure)) onConflict(failure);
			else setError(failure);
		}
		setBusy(undefined);
	}

	return (
		<GateDataContext.Provider value={gateData}>
			<section className="section gate-head">
				<div className="gate-head__text">
					<h2 className="section__title">
						Round {pkg.round}: {cards.length} {cards.length === 1 ? "thing" : "things"} to decide <span className="ev-muted">({pkg.items.length} items in the package)</span>
					</h2>
					<p className="prose prose--lead">{firstSentence(pkg.summary)}</p>
					{pkg.summary.trim() !== firstSentence(pkg.summary) ? (
						<details className="gate-head__summary">
							<summary>The whole summary</summary>
							<p className="prose">{pkg.summary}</p>
						</details>
					) : null}
					{pkg.estimatedUnitCost ? (
						<p className="ev-muted">
							Estimated {formatMoney(pkg.estimatedUnitCost.value, pkg.estimatedUnitCost.currency)} per board at {pkg.estimatedUnitCost.quantity} · prepared {formatTime(pkg.createdAt)}
						</p>
					) : null}
				</div>
				{locked ? null : (
					<JumpLink to="gate-decide" className="ev-button ev-button--primary gate__jump">
						Go to your decision
					</JumpLink>
				)}
			</section>

			{decision ? (
				<div className="banner" role="status">
					<Icon name={decision.action === "approve" ? "check" : "skip"} />
					<span>
						<strong>{decision.action === "approve" ? "You approved this round." : "You sent this round back with changes."}</strong>{" "}
						{decision.decidedBy ? `${decision.decidedBy}, ` : ""}
						{formatTime(decision.decidedAt)}
						{decision.note ? ` — ${decision.note}` : ""}
						{decision.items?.length ? ` (${decision.items.filter((item) => item.action === "change").length} item(s) changed)` : ""}
					</span>
				</div>
			) : null}

			{locked && !decision ? <p className="ev-notice">The run is not waiting at the gate, so there is nothing to decide now. This is the package of round {pkg.round}.</p> : null}

			<div className="gate">
				<Contents groups={groups} choiceOf={choiceOf} />
				<div className="gate__main">
					<section className="section gate__items" aria-labelledby="gate-items">
						<h2 id="gate-items" className="visually-hidden">
							Things to decide
						</h2>
						{groups.map(([feature, featureCards]) => (
							<div key={feature} className="gate__group">
								<h3 className="gate__feature">{feature === "" ? "Whole project" : feature}</h3>
								<ul className="gate__list">
									{featureCards.map((card) => (
										<CardView key={card.lead.id} slug={slug} card={card} choice={choiceOf(card.lead.id)} locked={locked} onChange={(choice) => setCard(card, choice)} />
									))}
								</ul>
							</div>
						))}
					</section>

					<aside className="section gate__feedback" aria-labelledby="gate-feedback">
						<h2 id="gate-feedback" className="section__title">
							Your feedback while waiting <span className="ev-count">{waiting.length}</span>
						</h2>
						{waiting.length === 0 ? (
							<p className="ev-muted">Comments you leave on any artifact while the run waits here are listed here and go back with your decision.</p>
						) : (
							<ul className="plain-list gate__waiting">
								{waiting.map((item) => (
									<li key={item.id}>
										<div className="row">
											<StatusBadge table={FEEDBACK_STATUS} status={item.status} />
											<span className="ev-ref">{item.id}</span>
										</div>
										<p>{item.text}</p>
										<RefLink slug={slug} at={item.target} />
									</li>
								))}
							</ul>
						)}
						<Button onClick={() => setCommenting(true)}>
							<Icon name="comment" /> Comment on the gate package
						</Button>
					</aside>

					<section className="section" id="gate-budgets" aria-labelledby="gate-budgets-title">
						<h2 id="gate-budgets-title" className="section__title">
							Budgets against their limits
						</h2>
						<Async state={budgets} what="the budgets">
							{(data) => <BudgetMeters budgets={data} />}
						</Async>
					</section>

					<section className="section" id="gate-bom" aria-labelledby="gate-bom-title">
						<h2 id="gate-bom-title" className="section__title">
							Bill of materials
						</h2>
						<Async state={bom} what="the bill of materials">
							{(data) => (
								<>
									<BomBreakdown bom={data} />
									<BomTable slug={slug} bom={data} />
								</>
							)}
						</Async>
					</section>

					{locked ? null : (
						<section className="section gate-decide" aria-labelledby="gate-decide">
							<h2 id="gate-decide" className="section__title">
								Your decision
							</h2>
							<DecisionSummary pkg={pkg} cards={cards} choices={choices} note={note} />
							<div className="gate-decide__fields">
								<Field label="Note (optional)">
									<textarea className="ev-input textarea textarea--line" rows={1} value={note} placeholder="Goes with the decision, whichever button you press" onChange={(event) => setNote(event.target.value)} />
								</Field>
								<Field label="Your name (optional)">
									<input className="ev-input" value={decidedBy} onChange={(event) => setDecidedBy(event.target.value)} />
								</Field>
							</div>
							{error ? <ErrorPanel compact title="The decision was not recorded" error={error} /> : null}
							<div className="row gate-decide__buttons">
								<Button variant="primary" busy={busy === "approve"} disabled={busy !== undefined || changed.length > 0} title={approveBlocked} onClick={() => void send("approve")}>
									Approve and continue
								</Button>
								<Button
									busy={busy === "redirect"}
									disabled={busy !== undefined || missingNotes.length > 0 || (changed.length === 0 && note.trim() === "")}
									title={redirectBlocked}
									onClick={() => void send("redirect")}
								>
									Send back with changes
								</Button>
								<span className="ev-muted">
									{changed.length > 0
										? missingNotes.length > 0
											? "Say what to change for each card marked “Change”."
											: "The concept is reworked for the features you changed, then comes back here."
										: "Approving lets the run go on to the final report by itself; it comes back to you only if it cannot go on at all."}
								</span>
								{approveBlocked || redirectBlocked ? <span className="ev-muted touch-reason">{[approveBlocked, redirectBlocked].filter(Boolean).join(". ")}.</span> : null}
							</div>
						</section>
					)}
				</div>
			</div>
			{commenting ? <FeedbackDialog slug={slug} target={{ path: "gate/package.json", anchor: { kind: "artifact" } }} onClose={() => setCommenting(false)} onPosted={(item) => store.addFeedback(item)} /> : null}
		</GateDataContext.Provider>
	);
}

export default function Gate({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const gate = useAsync(() => api.gate(slug), [slug, live.versions.gate]);
	const [conflict, setConflict] = useState<unknown>();
	const reload = gate.reload;
	// The run leaving or entering the gate changes what this screen should offer.
	useEffect(() => {
		reload();
	}, [live.run?.status, reload]);

	return (
		<div className="page">
			<PageHeader title="Gate" lead="The one point where the run waits for you. Approve what Eisler proposes, or say what to change — there is nothing to fill in." />
			{conflict ? (
				<ErrorPanel compact title="The gate had moved on — this is its current state" error={conflict} />
			) : null}
			<Async state={gate} what="the gate package">
				{(data) =>
					data.package === null ? (
						<Empty title="Nothing to decide yet">The gate package appears here when the concept and the bill of materials are complete. Until then the run needs nothing from you.</Empty>
					) : (
						<GateBody
							key={data.package.round}
							slug={slug}
							pkg={data.package}
							stored={data.decision}
							onDecided={() => {
								setConflict(undefined);
								gate.reload();
							}}
							onConflict={(error) => {
								setConflict(error);
								gate.reload();
							}}
						/>
					)
				}
			</Async>
		</div>
	);
}
