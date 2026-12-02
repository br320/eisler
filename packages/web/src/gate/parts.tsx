import type { ReactNode } from "react";
import type { GateItem, ProjectBom } from "@eisler/contracts";
import { artifactLink, routes } from "../links.js";
import { Link } from "../router.js";
import { RELEASE_STATUS, StatusBadge, formatMoney, formatTime } from "../ui.js";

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
export function ItemDetails({ item }: { item: GateItem }): ReactNode {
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

export function BomTable({ slug, bom }: { slug: string; bom: ProjectBom }): ReactNode {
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

