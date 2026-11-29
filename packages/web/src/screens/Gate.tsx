import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { AnalysisSummary, Budgets, GateDecision, GateItem, GatePackage, ProjectBom } from "@eisler/contracts";
import { api, ApiError } from "../api.js";
import { FeedbackDialog, RefLink } from "../components.js";
import { artifactLink, routes } from "../links.js";
import { Link } from "../router.js";
import { useProjectLive, useProjectStore } from "../store.js";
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

function ItemCard(props: { slug: string; item: GateItem; choice: Choice; locked: boolean; onChange: (choice: Choice) => void }): ReactNode {
	const { item, choice, locked } = props;
	const name = `gate-item-${item.id}`;
	return (
		<li className={cx("gate-item", choice.action === "change" && "gate-item--change")} data-item={item.id}>
			<div className="gate-item__head">
				<Badge>{KIND_LABELS[item.kind] ?? item.kind}</Badge>
				<h4 className="gate-item__title">{item.title}</h4>
				<span className="ev-muted ev-ref">{item.id}</span>
			</div>
			<p className="prose">{item.proposal}</p>
			{item.rationale ? <p className="prose ev-muted">Why: {item.rationale}</p> : null}
			{item.evidence && item.evidence.length > 0 ? (
				<div className="gate-item__evidence">
					<span className="ev-label">Evidence</span>
					{item.evidence.map((ref, index) => (
						<RefLink key={index} slug={props.slug} at={ref} />
					))}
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
						placeholder="What should be different?"
						value={choice.note}
						onChange={(event) => props.onChange({ ...choice, note: event.target.value })}
					/>
				) : null}
			</fieldset>
		</li>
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

function Meter({ label, value, limit, format, limitLabel }: { label: string; value: number; limit: number | undefined; format: (value: number) => string; limitLabel: string }): ReactNode {
	const over = limit !== undefined && value > limit;
	const share = limit === undefined || limit <= 0 ? 0 : Math.min(100, (value / limit) * 100);
	return (
		<div className="meter">
			<div className="meter__head">
				<span className="ev-label">{label}</span>
				{limit === undefined ? <Badge>no {limitLabel} given</Badge> : <Badge tone={over ? "error" : "ok"} icon={over ? "cross" : "check"}>{over ? `over ${limitLabel}` : `within ${limitLabel}`}</Badge>}
			</div>
			<div className="meter__value">
				<strong>{format(value)}</strong>
				{limit === undefined ? null : (
					<span className="ev-muted">
						of {format(limit)} {limitLabel}
					</span>
				)}
			</div>
			{limit === undefined ? null : (
				<div className="bar" role="img" aria-label={`${Math.round((value / limit) * 100)} % of ${limitLabel}`}>
					<div className={cx("bar__fill", over && "bar__fill--over")} style={{ width: `${share}%` }} />
				</div>
			)}
		</div>
	);
}

function analysisVerdict(summary: AnalysisSummary | undefined): ReactNode {
	if (!summary) return <Badge tone="error" icon="cross">missing</Badge>;
	if (summary.loadError) return <Badge tone="error" icon="alert">load error</Badge>;
	if (!summary.latest) return <Badge icon="circle">not run</Badge>;
	if (summary.stale) return <Badge tone="warning" icon="alert">stale</Badge>;
	const pass = summary.latest.status === "ok" && summary.latest.assertions.every((assertion) => assertion.pass);
	return <Badge tone={pass ? "ok" : "error"} icon={pass ? "check" : "cross"}>{pass ? "pass" : "fail"}</Badge>;
}

function BudgetsView({ slug, budgets, analyses }: { slug: string; budgets: Budgets; analyses: readonly AnalysisSummary[] | undefined }): ReactNode {
	const money = (value: number): string => formatMoney(value, budgets.cost.currency);
	return (
		<div className="budgets">
			<div>
				<Meter label={`Cost per board at ${budgets.cost.quantity}`} value={budgets.cost.estimatedUnit} limit={budgets.cost.targetUnit} format={money} limitLabel="target" />
				{budgets.cost.otherUnit !== undefined ? <p className="ev-muted">includes {money(budgets.cost.otherUnit)} for fabrication and assembly</p> : null}
			</div>
			<div>
				<Meter label="Board area" value={budgets.area.requiredMm2} limit={budgets.area.availableMm2} format={(value) => `${value.toFixed(0)} mm²`} limitLabel="available" />
				<p className="ev-muted">Basis: {budgets.area.basis}</p>
			</div>
			<div className="meter">
				<div className="meter__head">
					<span className="ev-label">Thermal, at {budgets.thermal.ambientC} °C ambient</span>
				</div>
				{budgets.thermal.analyses.length === 0 ? (
					<p className="ev-muted">No thermal analysis backs this budget.</p>
				) : (
					<ul className="plain-list">
						{budgets.thermal.analyses.map((id) => (
							<li key={id} className="row">
								{analysisVerdict(analyses?.find((summary) => summary.definition.id === id))}
								<Link className="ev-link" to={routes.analyses(slug, id)}>
									{analyses?.find((summary) => summary.definition.id === id)?.definition.title ?? id}
								</Link>
							</li>
						))}
					</ul>
				)}
			</div>
			{budgets.notes ? <p className="ev-muted budgets__notes">{budgets.notes}</p> : null}
		</div>
	);
}

function DecisionSummary({ pkg, choices, note }: { pkg: GatePackage; choices: ReadonlyMap<string, Choice>; note: string }): ReactNode {
	const changed = pkg.items.filter((item) => choices.get(item.id)?.action === "change");
	return (
		<div className="gate-summary" aria-live="polite">
			<h3 className="ev-label">What will be sent</h3>
			<p>
				Round {pkg.round}: {pkg.items.length - changed.length} of {pkg.items.length} items approved as proposed{changed.length > 0 ? `, ${changed.length} to change:` : "."}
			</p>
			{changed.length > 0 ? (
				<ul className="plain-list">
					{changed.map((item) => (
						<li key={item.id}>
							<strong>{item.title}</strong> — {choices.get(item.id)?.note.trim() || <span className="unknown">no note yet</span>}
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
	const budgets = useAsync(() => api.projectFile<Budgets>(slug, "concept/budgets.json"), [slug, pkg.round]);
	const analyses = useAsync(() => api.analyses(slug), [slug, pkg.round]);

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
	const groups = useMemo(() => {
		const byFeature = new Map<string, GateItem[]>();
		for (const item of pkg.items) byFeature.set(item.feature ?? "", [...(byFeature.get(item.feature ?? "") ?? []), item]);
		return [...byFeature.entries()];
	}, [pkg.items]);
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
		<>
			<section className="section">
				<h2 className="section__title">Summary · round {pkg.round}</h2>
				<p className="prose prose--lead">{pkg.summary}</p>
				{pkg.estimatedUnitCost ? (
					<p className="ev-muted">
						Estimated {formatMoney(pkg.estimatedUnitCost.value, pkg.estimatedUnitCost.currency)} per board at {pkg.estimatedUnitCost.quantity} · prepared {formatTime(pkg.createdAt)}
					</p>
				) : null}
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
				<section className="section gate__items" aria-labelledby="gate-items">
					<h2 id="gate-items" className="section__title">
						Decisions and assumptions <span className="ev-count">{pkg.items.length}</span>
					</h2>
					{groups.map(([feature, items]) => (
						<div key={feature} className="gate__group">
							<h3 className="gate__feature">{feature === "" ? "Whole project" : feature}</h3>
							<ul className="gate__list">
								{items.map((item) => (
									<ItemCard key={item.id} slug={slug} item={item} choice={choiceOf(item.id)} locked={locked} onChange={(choice) => setChoices(new Map(choices).set(item.id, choice))} />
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
						<p className="ev-muted">Comments you leave on any artifact while the run waits here are listed beside the items and go back with your decision.</p>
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
			</div>

			<section className="section" aria-labelledby="gate-bom">
				<h2 id="gate-bom" className="section__title">
					Bill of materials
				</h2>
				<Async state={bom} what="the bill of materials">
					{(data) => <BomTable slug={slug} bom={data} />}
				</Async>
			</section>

			<section className="section" aria-labelledby="gate-budgets">
				<h2 id="gate-budgets" className="section__title">
					Budgets
				</h2>
				<Async state={budgets} what="the budgets">
					{(data) => <BudgetsView slug={slug} budgets={data} analyses={analyses.data?.analyses} />}
				</Async>
			</section>

			{locked ? null : (
				<section className="section gate-decide" aria-labelledby="gate-decide">
					<h2 id="gate-decide" className="section__title">
						Your decision
					</h2>
					<DecisionSummary pkg={pkg} choices={choices} note={note} />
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
						<Button
							variant="primary"
							busy={busy === "approve"}
							disabled={busy !== undefined || changed.length > 0}
							title={approveBlocked}
							onClick={() => void send("approve")}
						>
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
									? "Say what to change for each item marked “Change”."
									: "The concept is reworked for the features you changed, then comes back here."
								: "Approving starts the schematic; the run then continues to the final report on its own."}
						</span>
						{approveBlocked || redirectBlocked ? <span className="ev-muted touch-reason">{[approveBlocked, redirectBlocked].filter(Boolean).join(". ")}.</span> : null}
					</div>
				</section>
			)}
			{commenting ? <FeedbackDialog slug={slug} target={{ path: "gate/package.json", anchor: { kind: "artifact" } }} onClose={() => setCommenting(false)} onPosted={(item) => store.addFeedback(item)} /> : null}
		</>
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
