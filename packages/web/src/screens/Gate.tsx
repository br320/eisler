import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Budgets, GateDecision, GateItem, GatePackage, ProjectBom } from "@eisler/contracts";
import { api, ApiError } from "../api.js";
import { FeedbackDialog, RefLink } from "../components.js";
import { artifactLink, routes } from "../links.js";
import { Link } from "../router.js";
import { useProjectLive, useProjectStore } from "../store.js";
import { Breadcrumbs, Clamp } from "../concept.js";
import { foldGate, leadSentence, type GateCard } from "../gatefold.js";
import { BomBreakdown, BudgetMeters, GateDataContext, ItemEvidenceView, type GateData } from "./GateEvidence.js";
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
const KNOWN_FIELDS = new Set(["id", "kind", "feature", "title", "proposal", "rationale", "evidence", "alternatives", "questionId", ...EXTRA_TEXT.map(([key]) => key), ...EXTRA_LISTS.map(([key]) => key)]);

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
					<p key={key} className="prose ev-muted gate-item__extra">
						{label}: {extra[key] as string}
					</p>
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

/* ---------- Concept B: one card per decision, assumptions and risks folded in ---------- */

/** "2 assumptions and 1 risk": only the kinds present, counted in words a person would write. */
function foldedLabel(related: readonly GateItem[]): string {
	const count = (kind: string, one: string, many: string): string | undefined => {
		const n = related.filter((entry) => entry.kind === kind).length;
		return n === 0 ? undefined : `${n} ${n === 1 ? one : many}`;
	};
	const parts = [count("assumption", "assumption", "assumptions"), count("risk", "risk", "risks")].filter((part): part is string => part !== undefined);
	const other = related.filter((entry) => entry.kind !== "assumption" && entry.kind !== "risk").length;
	if (other > 0) parts.push(`${other} other item${other === 1 ? "" : "s"}`);
	return parts.join(" and ");
}

/** Approve / Change for one item, with the note field once it is marked Change. */
function ChoiceField({ item, choice, locked, onChange, small }: { item: GateItem; choice: Choice; locked: boolean; onChange: (choice: Choice) => void; small?: boolean }): ReactNode {
	const name = `gate-item-${item.id}`;
	return (
		<fieldset className={cx("gcard__choice", small && "gcard__choice--small")} disabled={locked}>
			<legend className="visually-hidden">Your answer for “{item.title}”</legend>
			<label className="choice">
				<input type="radio" className="ev-radio" name={name} checked={choice.action === "approve"} onChange={() => onChange({ ...choice, action: "approve" })} />
				Approve
			</label>
			<label className="choice">
				<input type="radio" className="ev-radio" name={name} checked={choice.action === "change"} onChange={() => onChange({ ...choice, action: "change" })} />
				Change
			</label>
			{choice.action === "change" ? (
				<input
					className="ev-input gcard__note"
					aria-label={`What to change in “${item.title}”`}
					placeholder="What should be different?"
					value={choice.note}
					onChange={(event) => onChange({ ...choice, note: event.target.value })}
				/>
			) : null}
		</fieldset>
	);
}

interface CardProps {
	readonly card: GateCard;
	readonly choiceOf: (id: string) => Choice;
	readonly locked: boolean;
	readonly onChange: (id: string, choice: Choice) => void;
	readonly onDetails: (items: readonly GateItem[]) => void;
	readonly index: number;
}

function RelatedItem({ item, choice, locked, onChange }: { item: GateItem; choice: Choice; locked: boolean; onChange: (choice: Choice) => void }): ReactNode {
	const [open, setOpen] = useState(false);
	return (
		<li className={cx("gcard__related", choice.action === "change" && "gcard__related--change")} data-item={item.id}>
			<button type="button" className="gcard__relhead" aria-expanded={open} onClick={() => setOpen(!open)}>
				<Icon name="chevron" className={cx("fold2__chevron", open && "fold2__chevron--open")} />
				<Badge tone={item.kind === "risk" ? "warning" : "neutral"}>{KIND_LABELS[item.kind]}</Badge>
				<span>{item.title}</span>
			</button>
			{open ? <p className="prose gcard__relbody">{item.proposal}</p> : null}
			<ChoiceField item={item} choice={choice} locked={locked} onChange={onChange} small />
		</li>
	);
}

function DecisionCard({ card, choiceOf, locked, onChange, onDetails, index }: CardProps): ReactNode {
	const { item, related } = card;
	const choice = choiceOf(item.id);
	const changes = [item, ...related].filter((entry) => choiceOf(entry.id).action === "change").length;
	return (
		<li className={cx("gcard", changes > 0 && "gcard--change")} id={`card-${item.id}`}>
			<div className="gcard__own" data-item={item.id}>
				<div className="gcard__tags">
					<span className="gcard__num">{index}</span>
					<Badge tone={item.kind === "decision" ? "accent" : "neutral"}>{KIND_LABELS[item.kind]}</Badge>
					{item.feature ? <span className="ev-muted">{item.feature}</span> : <span className="ev-muted">whole board</span>}
					<span className="ev-spacer" />
					<span className="ev-muted ev-ref">{item.id}</span>
				</div>
				<h3 className="gcard__title">{item.title}</h3>
				<Clamp text={item.proposal} />
				<ChoiceField item={item} choice={choice} locked={locked} onChange={(next) => onChange(item.id, next)} />
			</div>
			{related.length > 0 ? (
				<div className="gcard__fold">
					<p className="ev-label">
						Folded in: {foldedLabel(related)}
					</p>
					<ul className="plain-list">
						{related.map((entry) => (
							<RelatedItem key={entry.id} item={entry} choice={choiceOf(entry.id)} locked={locked} onChange={(next) => onChange(entry.id, next)} />
						))}
					</ul>
				</div>
			) : null}
			<div className="gcard__foot">
				<Button variant="quiet" onClick={() => onDetails([item, ...related])}>
					Details: basis, if you change it, evidence
				</Button>
			</div>
		</li>
	);
}

/** A panel over the page from the right (bottom sheet on a phone). The page behind does not scroll while it is open. */
function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }): ReactNode {
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		const content = document.querySelector<HTMLElement>(".content");
		const before = content?.style.overflow;
		if (content) content.style.overflow = "hidden";
		return () => {
			window.removeEventListener("keydown", onKey);
			if (content) content.style.overflow = before ?? "";
		};
	}, [onClose]);
	return (
		<>
			<div className="drawer-scrim" aria-hidden="true" onClick={onClose} />
			<aside className="drawer" role="dialog" aria-modal="true" aria-label={title}>
				<header className="drawer__head">
					<h2 className="section__title">{title}</h2>
					<Button variant="quiet" onClick={onClose} aria-label="Close">
						<Icon name="cross" />
					</Button>
				</header>
				<div className="drawer__body">{children}</div>
			</aside>
		</>
	);
}

function ItemDetailsPanel({ items }: { items: readonly GateItem[] }): ReactNode {
	return (
		<div className="stack">
			{items.map((item) => (
				<section key={item.id} className="section">
					<div className="row">
						<Badge>{KIND_LABELS[item.kind]}</Badge>
						<span className="ev-ref ev-muted">{item.id}</span>
					</div>
					<h3 className="gcard__title">{item.title}</h3>
					<p className="prose">{item.proposal}</p>
					{item.rationale ? <p className="prose ev-muted">Why: {item.rationale}</p> : null}
					<ItemDetails item={item} />
					<ItemEvidenceView entries={item.evidence} />
				</section>
			))}
		</div>
	);
}

type DrawerContent = { readonly kind: "items"; readonly items: readonly GateItem[] } | { readonly kind: "package" };

function GateBody({ slug, pkg, stored, onDecided, onConflict }: { slug: string; pkg: GatePackage; stored: GateDecision | null; onDecided: () => void; onConflict: (error: unknown) => void }): ReactNode {
	const store = useProjectStore();
	const live = useProjectLive();
	const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map());
	const [note, setNote] = useState("");
	const [decidedBy, setDecidedBy] = useOwnerName();
	const [busy, setBusy] = useState<GateDecision["action"]>();
	const [error, setError] = useState<unknown>();
	const [commenting, setCommenting] = useState(false);
	const [noteOpen, setNoteOpen] = useState(false);
	const [drawer, setDrawer] = useState<DrawerContent>();
	const closeDrawer = useCallback(() => setDrawer(undefined), []);
	const bom = useAsync(() => api.projectFile<ProjectBom>(slug, pkg.bom.path || "concept/bom.json"), [slug, pkg.bom.path, pkg.round]);
	// The package names its budgets file beside the BOM (not a contract field; the concept stage writes it).
	const budgetsPath = (pkg as { budgets?: { path?: unknown } }).budgets?.path;
	const budgets = useAsync(() => api.projectFile<Budgets>(slug, typeof budgetsPath === "string" && budgetsPath !== "" ? budgetsPath : "concept/budgets.json"), [slug, budgetsPath, pkg.round]);
	const analyses = useAsync(() => api.analyses(slug), [slug, pkg.round]);
	const features = useMemo(() => [...new Set(pkg.items.map((item) => item.feature).filter((feature): feature is string => Boolean(feature)))], [pkg.items]);
	const gateData = useMemo<GateData>(() => ({ slug, analyses, budgets, bom, features }), [slug, analyses, budgets, bom, features]);
	const folded = useMemo(() => foldGate(pkg.items), [pkg.items]);
	const summary = useMemo(() => leadSentence(pkg.summary), [pkg.summary]);

	const decision = stored && stored.round === pkg.round ? stored : null;
	const locked = decision !== null || live.run?.status !== "awaiting-gate";
	// Once decided, the items show the stored answer; the owner's unsent edits no longer mean anything.
	const shown = useMemo(() => (decision ? choicesOf(decision) : choices), [decision, choices]);
	const choiceOf = (id: string): Choice => shown.get(id) ?? APPROVED;
	const changed = pkg.items.filter((item) => choiceOf(item.id).action === "change");
	const missingNotes = changed.filter((item) => choiceOf(item.id).note.trim() === "");
	const approveBlocked = changed.length > 0 ? "Some items are marked “Change”: send the round back, or set them to “Approve”" : undefined;
	const redirectBlocked = changed.length === 0 && note.trim() === "" ? "Mark at least one item “Change”, or write a note saying what to change" : undefined;
	const waiting = useMemo(() => {
		const ids = new Set((pkg.feedback ?? []).map((item) => item.id));
		const mine = live.feedback.filter((item) => !ids.has(item.id) && item.target.path === "gate/package.json");
		return [...(pkg.feedback ?? []).map((item) => live.feedback.find((current) => current.id === item.id) ?? item), ...mine];
	}, [pkg.feedback, live.feedback]);
	const foldedCount = folded.cards.reduce((sum, card) => sum + card.related.length, 0);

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
			<section className="section gsum">
				<p className="prose prose--lead">{summary.lead}</p>
				<div className="gsum__facts">
					{pkg.estimatedUnitCost ? (
						<span className="stat">
							<span className="stat__value">{formatMoney(pkg.estimatedUnitCost.value, pkg.estimatedUnitCost.currency)}</span>
							<span className="stat__label">per board at {pkg.estimatedUnitCost.quantity}</span>
						</span>
					) : null}
					<a className="stat" href="#gate-cards">
						<span className="stat__value">{folded.cards.length}</span>
						<span className="stat__label">decisions</span>
					</a>
					<span className="stat" title="Assumptions and risks shown inside the decision they belong to">
						<span className="stat__value">{foldedCount}</span>
						<span className="stat__label">assumptions and risks folded in</span>
					</span>
					{folded.loose.length > 0 ? (
						<a className="stat" href="#gate-loose">
							<span className="stat__value">{folded.loose.length}</span>
							<span className="stat__label">not tied to one decision</span>
						</a>
					) : null}
				</div>
				<details className="fold2" open>
					<summary className="fold2__summary">
						<Icon name="chevron" className="fold2__chevron" />
						<span className="fold2__text">
							<strong>The {folded.cards.length} decisions</strong> <span className="ev-muted">— jump to one</span>
						</span>
					</summary>
					<ol className="gindex">
						{folded.cards.map((card, index) => {
							const marked = [card.item, ...card.related].filter((entry) => choiceOf(entry.id).action === "change").length;
							return (
								<li key={card.item.id}>
									<a
										href={`#card-${card.item.id}`}
										className="gindex__link"
										onClick={(event) => {
											event.preventDefault();
											document.getElementById(`card-${card.item.id}`)?.scrollIntoView({ block: "start" });
										}}
									>
										<span className="gcard__num">{index + 1}</span>
										<span className="gindex__title">{card.item.title}</span>
										{marked > 0 ? (
											<Badge tone="warning" icon="alert">
												{marked} to change
											</Badge>
										) : null}
										{card.related.length > 0 ? <span className="ev-muted">+{card.related.length}</span> : null}
									</a>
								</li>
							);
						})}
					</ol>
				</details>
				<div className="row">
					{summary.rest ? (
						<details className="fold2 gsum__rest">
							<summary className="fold2__summary">
								<Icon name="chevron" className="fold2__chevron" />
								<span className="fold2__text">Read the whole summary</span>
							</summary>
							<div className="fold2__body">
								<p className="prose">{summary.rest}</p>
							</div>
						</details>
					) : null}
					<Button onClick={() => setDrawer({ kind: "package" })}>Budgets and bill of materials</Button>
				</div>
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

			<ol className="gcards" id="gate-cards" aria-label="Decisions">
				{folded.cards.map((card, index) => (
					<DecisionCard
						key={card.item.id}
						index={index + 1}
						card={card}
						choiceOf={choiceOf}
						locked={locked}
						onChange={(id, choice) => setChoices(new Map(choices).set(id, choice))}
						onDetails={(items) => setDrawer({ kind: "items", items })}
					/>
				))}
			</ol>

			{folded.loose.length > 0 ? (
				<section className="section" id="gate-loose" aria-labelledby="gate-loose-title">
					<h2 id="gate-loose-title" className="section__title">
						Assumptions and risks not tied to one decision <span className="ev-count">{folded.loose.length}</span>
					</h2>
					<ul className="plain-list">
						{folded.loose.map((item) => (
							<RelatedItem key={item.id} item={item} choice={choiceOf(item.id)} locked={locked} onChange={(choice) => setChoices(new Map(choices).set(item.id, choice))} />
						))}
					</ul>
					<Button variant="quiet" onClick={() => setDrawer({ kind: "items", items: folded.loose })}>
						Details of these
					</Button>
				</section>
			) : null}

			<aside className="section gate__feedback" aria-labelledby="gate-feedback">
				<h2 id="gate-feedback" className="section__title">
					Your feedback while waiting <span className="ev-count">{waiting.length}</span>
				</h2>
				{waiting.length === 0 ? null : (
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
				<div>
					<Button onClick={() => setCommenting(true)}>
						<Icon name="comment" /> Comment on the gate package
					</Button>
				</div>
			</aside>

			{locked ? null : (
				<section className={cx("gbar", changed.length > 0 && "gbar--change")} aria-labelledby="gate-decide">
					<h2 id="gate-decide" className="visually-hidden">
						Your decision
					</h2>
					<div className="gbar__row">
						<div className="gbar__status" aria-live="polite">
							<span className="gbar__icon" aria-hidden="true">
								<Icon name={changed.length > 0 ? "alert" : "check"} />
							</span>
							<span className="gbar__text">
								<strong>
									{pkg.items.length - changed.length} of {pkg.items.length} items approved as proposed{changed.length > 0 ? `, ${changed.length} to change` : ""}
								</strong>
								<span className={cx("gbar__sub", missingNotes.length > 0 && "gbar__sub--warn")}>
									{missingNotes.length > 0
										? `Say what to change for ${missingNotes.length === 1 ? "the item" : `the ${missingNotes.length} items`} marked “Change”.`
										: changed.length === 0 && note.trim() !== ""
											? "A note alone sends the round back with it."
											: `Round ${pkg.round}. Nothing is sent until you press a button.`}
								</span>
							</span>
						</div>
						<div className="gbar__buttons">
							<Button variant="quiet" className="gbar__note" aria-expanded={noteOpen} aria-controls="gate-note" onClick={() => setNoteOpen(!noteOpen)} aria-label={note.trim() || decidedBy.trim() ? "Edit the note and your name" : "Add a note or your name"}>
								<Icon name="comment" />
								<span className="hide-phone">{note.trim() ? "Note added" : "Note"}</span>
							</Button>
							<Button className="gbar__back" aria-label="Send back with changes" busy={busy === "redirect"} disabled={busy !== undefined || missingNotes.length > 0 || (changed.length === 0 && note.trim() === "")} title={redirectBlocked} onClick={() => void send("redirect")}>
								Send back<span className="hide-phone"> with changes</span>
							</Button>
							<Button variant="primary" className="gbar__approve" busy={busy === "approve"} disabled={busy !== undefined || changed.length > 0} title={approveBlocked} onClick={() => void send("approve")}>
								Approve and continue
							</Button>
						</div>
					</div>
					{noteOpen ? (
						<div className="gbar__fields" id="gate-note">
							<Field label="Note (optional)">
								<textarea className="ev-input textarea textarea--line" rows={2} value={note} placeholder="Goes with the decision, whichever button you press" onChange={(event) => setNote(event.target.value)} />
							</Field>
							<Field label="Your name (optional)">
								<input className="ev-input" value={decidedBy} onChange={(event) => setDecidedBy(event.target.value)} />
							</Field>
						</div>
					) : null}
					{error ? <ErrorPanel compact title="The decision was not recorded" error={error} /> : null}
				</section>
			)}
			{drawer?.kind === "items" ? (
				<Drawer title="Details" onClose={closeDrawer}>
					<ItemDetailsPanel items={drawer.items} />
				</Drawer>
			) : null}
			{drawer?.kind === "package" ? (
				<Drawer title="Budgets and bill of materials" onClose={closeDrawer}>
					<section className="section">
						<h3 className="section__title">Budgets against their limits</h3>
						<Async state={budgets} what="the budgets">
							{(data) => <BudgetMeters budgets={data} />}
						</Async>
					</section>
					<section className="section">
						<h3 className="section__title">Bill of materials</h3>
						<Async state={bom} what="the bill of materials">
							{(data) => (
								<>
									<BomBreakdown bom={data} />
									<BomTable slug={slug} bom={data} />
								</>
							)}
						</Async>
					</section>
				</Drawer>
			) : null}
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
	const round = gate.data?.package?.round;

	return (
		<div className="page page--calm">
			<PageHeader
				crumbs={<Breadcrumbs items={[{ label: live.project?.name ?? slug, to: routes.overview(slug) }, { label: "Gate" }]} />}
				title="Owner gate"
				lead="The one time the run stops for you: approve the concept as proposed, or send it back with what to change."
				meta={
					<>
						{round === undefined ? null : <span className="strong">Round {round}</span>}
						{live.run?.status === "awaiting-gate" ? (
							<Badge tone="warning" icon="person">
								Waiting for your decision
							</Badge>
						) : gate.data?.decision && gate.data.decision.round === round ? (
							gate.data.decision.action === "approve" ? (
								<Badge tone="ok" icon="check">
									Approved
								</Badge>
							) : (
								<Badge tone="accent" icon="skip">
									Sent back with changes
								</Badge>
							)
						) : null}
					</>
				}
			/>
			{conflict ? <ErrorPanel compact title="The gate had moved on — this is its current state" error={conflict} /> : null}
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
