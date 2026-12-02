import { useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import type { Budgets, GateDecision, GateItem, GatePackage, ProjectBom } from "@eisler/contracts";
import { api, ApiError } from "../api.js";
import { FeedbackDialog, RefLink } from "../components.js";
import { routes } from "../links.js";
import { Link } from "../router.js";
import { useProjectLive, useProjectStore } from "../store.js";
import { BomBreakdown, BudgetMeters, GateDataContext, ItemEvidenceView, type GateData } from "../screens/GateEvidence.js";
import { Async, Badge, Button, ErrorPanel, FEEDBACK_STATUS, Field, Icon, StatusBadge, cx, formatMoney, formatTime, isConflict, useAsync, useOwnerName } from "../ui.js";
import { Panes, Related, Title, reveal } from "../review/layout.js";
import { APPROVED, SECTION_ORDER, SECTION_TITLES, buildCardDecision, cardChoicesOf, cardItemIds, consolidateGate, type CardChoice, type GateCard } from "./consolidate.js";
import { BomTable, ItemDetails } from "./parts.js";

const KIND_LABELS: Readonly<Record<GateItem["kind"], string>> = {
	decision: "Decision",
	assumption: "Assumption",
	question: "Question",
	bom: "BOM",
	budget: "Budget",
	risk: "Risk",
};

function FoldedEntry({ item, because }: { item: GateItem; because: string }): ReactNode {
	return (
		<li className="folded">
			<details>
				<summary className="folded__summary">
					<Badge>{KIND_LABELS[item.kind] ?? item.kind}</Badge>
					<span className="folded__title">{item.title}</span>
					<span className="ev-muted ev-ref">{item.id}</span>
				</summary>
				<div className="folded__body">
					<p className="prose">{item.proposal}</p>
					{item.rationale ? <p className="prose ev-muted">Why: {item.rationale}</p> : null}
					<ItemDetails item={item} />
					<ItemEvidenceView entries={item.evidence} />
					<p className="ev-muted folded__because">Folded here because it {because}.</p>
				</div>
			</details>
		</li>
	);
}

function Card(props: { card: GateCard; choice: CardChoice; locked: boolean; focused: boolean; onChange: (choice: CardChoice) => void }): ReactNode {
	const { card, choice, locked } = props;
	const item = card.primary;
	const name = `gate-card-${card.id}`;
	return (
		<li id={`card-${card.id}`} className={cx("gate-card", choice.action === "change" && "gate-card--change", props.focused && "gate-card--focus")} data-item={item.id} data-items={cardItemIds(card).join(" ")}>
			<div className="gate-card__head">
				<Badge>{KIND_LABELS[item.kind] ?? item.kind}</Badge>
				<h3 className="gate-card__title">{item.title}</h3>
				<span className="ev-muted ev-ref">{item.id}</span>
				{item.feature ? <span className="ev-muted">{item.feature}</span> : null}
			</div>
			<p className="prose">{item.proposal}</p>
			{item.rationale ? <p className="prose ev-muted">Why: {item.rationale}</p> : null}
			<details className="gate-card__more">
				<summary>Basis, what changing it costs, and the evidence</summary>
				<ItemDetails item={item} />
				<ItemEvidenceView entries={item.evidence} />
			</details>
			{card.folded.length > 0 ? (
				<div className="gate-card__folded">
					<h4 className="ev-label">Settled by the same answer ({card.folded.length})</h4>
					<ul className="plain-list">
						{card.folded.map((entry) => (
							<FoldedEntry key={entry.item.id} item={entry.item} because={entry.because} />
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

function DecisionSummary({ pkg, cards, choices, note }: { pkg: GatePackage; cards: readonly GateCard[]; choices: ReadonlyMap<string, CardChoice>; note: string }): ReactNode {
	const changed = cards.filter((card) => choices.get(card.id)?.action === "change");
	return (
		<div className="gate-summary" aria-live="polite">
			<h3 className="ev-label">What will be sent</h3>
			<p>
				Round {pkg.round}: {cards.length - changed.length} of {cards.length} decisions approved as proposed{changed.length > 0 ? `, ${changed.length} to change:` : "."}
			</p>
			{changed.length > 0 ? (
				<ul className="plain-list">
					{changed.map((card) => (
						<li key={card.id}>
							<strong>{card.primary.title}</strong>
							{card.folded.length > 0 ? <span className="ev-muted"> (with {card.folded.map((entry) => entry.item.id).join(", ")})</span> : null} — {choices.get(card.id)?.note.trim() || <span className="unknown">no note yet</span>}
						</li>
					))}
				</ul>
			) : null}
			{note.trim() ? <p>Note: {note.trim()}</p> : null}
		</div>
	);
}

interface BodyProps {
	slug: string;
	pkg: GatePackage;
	stored: GateDecision | null;
	focusCard: string | undefined;
	crumbs: ReactNode;
	contentRef: RefObject<HTMLDivElement | null>;
	conflict: unknown;
	onDecided: () => void;
	onConflict: (error: unknown) => void;
}

function GateBody({ slug, pkg, stored, focusCard, crumbs, contentRef, conflict, onDecided, onConflict }: BodyProps): ReactNode {
	const store = useProjectStore();
	const live = useProjectLive();
	const cards = useMemo(() => consolidateGate(pkg.items), [pkg.items]);
	const [choices, setChoices] = useState<ReadonlyMap<string, CardChoice>>(new Map());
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
	// Once decided, the cards show the stored answer; the owner's unsent edits no longer mean anything.
	const shown = useMemo(() => (decision ? cardChoicesOf(decision, cards) : choices), [decision, cards, choices]);
	const choiceOf = (id: string): CardChoice => shown.get(id) ?? APPROVED;
	const changed = cards.filter((card) => choiceOf(card.id).action === "change");
	const missingNotes = changed.filter((card) => choiceOf(card.id).note.trim() === "");
	const approveBlocked = changed.length > 0 ? "Some decisions are marked “Change”: send the round back, or set them to “Approve”" : undefined;
	const redirectBlocked = changed.length === 0 && note.trim() === "" ? "Mark at least one decision “Change”, or write a note saying what to change" : undefined;
	const foldedCount = cards.reduce((sum, card) => sum + card.folded.length, 0);
	const waiting = useMemo(() => {
		const ids = new Set((pkg.feedback ?? []).map((item) => item.id));
		const mine = live.feedback.filter((item) => !ids.has(item.id) && item.target.path === "gate/package.json");
		return [...(pkg.feedback ?? []).map((item) => live.feedback.find((current) => current.id === item.id) ?? item), ...mine];
	}, [pkg.feedback, live.feedback]);

	useEffect(() => {
		if (!focusCard) return;
		reveal(document.getElementById(`card-${focusCard}`));
	}, [focusCard]);

	async function send(action: GateDecision["action"]): Promise<void> {
		setBusy(action);
		setError(undefined);
		try {
			const answer = await api.decideGate(slug, buildCardDecision(pkg.round, cards, action, choices, note, decidedBy));
			if (!answer.accepted) throw new ApiError("conflict", answer.reason ?? "The gate did not accept the decision", 409);
			onDecided();
		} catch (failure) {
			if (isConflict(failure)) onConflict(failure);
			else setError(failure);
		}
		setBusy(undefined);
	}

	const cardLink = (id: string): string => `${routes.gate(slug)}?card=${encodeURIComponent(id)}`;

	const content = (
		<>
			<Title meta={pkg.createdAt ? <span className="ev-muted">prepared {formatTime(pkg.createdAt)}</span> : undefined}>Gate · round {pkg.round}</Title>
			{conflict ? <ErrorPanel compact title="The gate had moved on — this is its current state" error={conflict} /> : null}
			{decision ? (
				<div className="banner" role="status">
					<Icon name={decision.action === "approve" ? "check" : "skip"} />
					<span>
						<strong>{decision.action === "approve" ? "You approved this round." : "You sent this round back with changes."}</strong> {decision.decidedBy ? `${decision.decidedBy}, ` : ""}
						{formatTime(decision.decidedAt)}
						{decision.note ? ` — ${decision.note}` : ""}
					</span>
				</div>
			) : null}
			{locked && !decision ? <p className="ev-notice">The run is not waiting at the gate, so there is nothing to decide now. This is the package of round {pkg.round}.</p> : null}
			<p className="prose gate-lead">
				<strong>
					{cards.length} decision{cards.length === 1 ? "" : "s"} for you.
				</strong>{" "}
				The package lists {pkg.items.length} items; {foldedCount === 0 ? "none restates another." : `${foldedCount} assumptions and risks that rest on the same decisions are folded into the card they belong to, and are answered with it.`}
				{pkg.estimatedUnitCost ? ` Estimated ${formatMoney(pkg.estimatedUnitCost.value, pkg.estimatedUnitCost.currency)} per board at ${pkg.estimatedUnitCost.quantity}.` : ""}
			</p>
			<section className="ws-section" aria-labelledby="gate-budgets">
				<h2 id="gate-budgets" className="ws-section__title">
					Budgets against their limits
				</h2>
				<Async state={budgets} what="the budgets">
					{(data) => <BudgetMeters budgets={data} compact />}
				</Async>
			</section>
			{SECTION_ORDER.map((section) => {
				const inSection = cards.filter((card) => card.section === section);
				if (inSection.length === 0) return null;
				return (
					<section key={section} className="ws-section" aria-label={SECTION_TITLES[section]}>
						<h2 className="ws-section__title">
							{SECTION_TITLES[section]} <span className="ev-count">{inSection.length}</span>
						</h2>
						<ul className="gate-cards">
							{inSection.map((card) => (
								<Card key={card.id} card={card} choice={choiceOf(card.id)} locked={locked} focused={focusCard === card.id} onChange={(choice) => setChoices(new Map(choices).set(card.id, choice))} />
							))}
						</ul>
					</section>
				);
			})}
			<details className="ws-section ws-fold">
				<summary className="ws-section__title">Bill of materials</summary>
				<Async state={bom} what="the bill of materials">
					{(data) => (
						<>
							<BomBreakdown bom={data} />
							<BomTable slug={slug} bom={data} />
						</>
					)}
				</Async>
			</details>
			{locked ? null : (
				<section id="gate-decide" className="ws-section gate-decide" aria-labelledby="gate-decide-title">
					<h2 id="gate-decide-title" className="ws-section__title">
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
						<Button busy={busy === "redirect"} disabled={busy !== undefined || missingNotes.length > 0 || (changed.length === 0 && note.trim() === "")} title={redirectBlocked} onClick={() => void send("redirect")}>
							Send back with changes
						</Button>
						<span className="ev-muted">
							{changed.length > 0
								? missingNotes.length > 0
									? "Say what to change for each decision marked “Change”."
									: "The concept is reworked for the features you changed, then comes back here."
								: "Approving lets the run go on to the final report by itself; it comes back to you only if it cannot go on at all."}
						</span>
						{approveBlocked || redirectBlocked ? <span className="ev-muted touch-reason">{[approveBlocked, redirectBlocked].filter(Boolean).join(". ")}.</span> : null}
					</div>
				</section>
			)}
		</>
	);

	const related = (
		<>
			<Related title="Decisions" count={cards.length}>
				{locked ? null : (
					<p>
						<a className="ev-button ev-button--primary" href="#gate-decide" onClick={(event) => {
							event.preventDefault();
							reveal(document.getElementById("gate-decide"));
						}}>
							Go to your decision
						</a>
					</p>
				)}
				<ol className="card-index">
					{cards.map((card) => {
						const marked = choiceOf(card.id).action === "change";
						return (
							<li key={card.id} className={cx(marked && "card-index--change", focusCard === card.id && "card-index--current")}>
								<Link className="ev-link" to={cardLink(card.id)}>
									{card.primary.title}
								</Link>
								{marked ? <Badge tone="warning">change</Badge> : null}
								{card.folded.length > 0 ? <span className="ev-muted"> +{card.folded.length}</span> : null}
							</li>
						);
					})}
				</ol>
			</Related>
			<Related title="Your feedback while waiting" count={waiting.length}>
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
			</Related>
			<Related title="The run's own summary">
				<details>
					<summary className="ev-muted">It restates the cards; open it for the overview in one paragraph</summary>
					<p className="prose">{pkg.summary}</p>
				</details>
			</Related>
		</>
	);

	return (
		<GateDataContext.Provider value={gateData}>
			<Panes crumbs={crumbs} contentRef={contentRef} content={content} context={related} />
			{commenting ? <FeedbackDialog slug={slug} target={{ path: "gate/package.json", anchor: { kind: "artifact" } }} onClose={() => setCommenting(false)} onPosted={(item) => store.addFeedback(item)} /> : null}
		</GateDataContext.Provider>
	);
}

/** The gate inside the review workspace: one card per thing the owner decides. */
export function GateWorkspace({ slug, search, crumbs, contentRef }: { slug: string; search: string; crumbs: ReactNode; contentRef: RefObject<HTMLDivElement | null> }): ReactNode {
	const live = useProjectLive();
	const gate = useAsync(() => api.gate(slug), [slug, live.versions.gate]);
	const [conflict, setConflict] = useState<unknown>();
	const reload = gate.reload;
	// The run leaving or entering the gate changes what this screen should offer.
	useEffect(() => {
		reload();
	}, [live.run?.status, reload]);
	const focusCard = new URLSearchParams(search).get("card") ?? undefined;

	if (!gate.data) {
		return <Panes crumbs={crumbs} contentRef={contentRef} content={<Async state={gate} what="the gate package">{() => null}</Async>} />;
	}
	const pkg = gate.data.package;
	if (pkg === null) {
		return (
			<Panes
				crumbs={crumbs}
				contentRef={contentRef}
				content={
					<>
						<Title>Gate</Title>
						<p className="ev-muted">Nothing to decide yet. The gate package appears here when the concept and the bill of materials are complete. Until then the run needs nothing from you.</p>
					</>
				}
			/>
		);
	}
	return (
		<GateBody
			key={pkg.round}
			slug={slug}
			pkg={pkg}
			stored={gate.data.decision}
			focusCard={focusCard}
			crumbs={crumbs}
			contentRef={contentRef}
			conflict={conflict}
			onDecided={() => {
				setConflict(undefined);
				gate.reload();
			}}
			onConflict={(error) => {
				setConflict(error);
				gate.reload();
			}}
		/>
	);
}
