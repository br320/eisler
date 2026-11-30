import { useState, type ReactNode } from "react";
import type { CheckResult, LibraryItemKind } from "@eisler/contracts";
import { api } from "./api.js";
import { Badge, Button, ErrorPanel, Field, useOwnerName } from "./ui.js";
import { UnsettledBadge, UnsettledChecks, type UnsettledItem } from "./unsettled.js";

/** One library item `verification.status` found below the minimum status, as the owner may accept it. */
export interface BelowMinimumItem {
	readonly kind: LibraryItemKind;
	readonly name: string;
	/** Absent in results written before waivers existed: the server then takes the item's current content. */
	readonly contentHash?: string;
	readonly message: string;
	/** The owner's decision id when the item is already accepted for this design. */
	readonly waivedBy?: string;
	/** Set when the check found the item `unsettled`: the checklist ids no stored document settles. */
	readonly unsettled?: readonly string[];
}

const LIBRARY_PATH = /^library:(symbols\/(.+)\.kicad_sym|footprints\/[^/]+\.pretty\/(.+)\.kicad_mod|models\/(.+)\.step)$/;

function itemOfPath(path: string | undefined): { kind: LibraryItemKind; name: string } | undefined {
	const match = LIBRARY_PATH.exec(path ?? "");
	if (!match) return undefined;
	if (match[2] !== undefined) return { kind: "symbol", name: match[2] };
	if (match[3] !== undefined) return { kind: "footprint", name: match[3] };
	return { kind: "model3d", name: match[4] as string };
}

interface CheckData {
	readonly belowMinimum?: readonly { kind: LibraryItemKind; name: string; contentHash: string; waivedBy?: string; unsettled?: readonly string[] }[];
}

/** Issue codes of `verification.status` that name one below-minimum item (`unsettled` since 2026-11-30). */
const ITEM_CODES = new Set(["below-minimum-status", "owner-waiver", "unsettled"]);

/** The below-minimum items of a `verification.status` result, with the check's message for each. */
export function belowMinimumItems(result: CheckResult): BelowMinimumItem[] {
	if (result.checkId !== "verification.status") return [];
	const data = (result.data ?? {}) as CheckData;
	const known = new Map((data.belowMinimum ?? []).map((item) => [`${item.kind}:${item.name}`, item]));
	const items: BelowMinimumItem[] = [];
	for (const issue of result.issues) {
		if (!ITEM_CODES.has(issue.code)) continue;
		const item = itemOfPath(issue.at?.path);
		if (!item) continue;
		const listed = known.get(`${item.kind}:${item.name}`);
		const waivedBy = listed?.waivedBy ?? (issue.code === "owner-waiver" ? "" : undefined);
		const unsettled = listed?.unsettled ?? (issue.code === "unsettled" ? [] : undefined);
		items.push({
			...item,
			message: issue.message,
			...(listed ? { contentHash: listed.contentHash } : {}),
			...(waivedBy === undefined ? {} : { waivedBy }),
			...(unsettled === undefined ? {} : { unsettled }),
		});
	}
	return items;
}

function WaiverForm({ slug, item, onDone }: { slug: string; item: BelowMinimumItem; onDone: (id: string) => void }): ReactNode {
	const [reason, setReason] = useState("");
	const [decidedBy, setDecidedBy] = useOwnerName();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const ready = reason.trim() !== "";

	async function submit(): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			const entry = await api.waiveItem(slug, {
				kind: item.kind,
				name: item.name,
				reason: reason.trim(),
				...(item.contentHash ? { contentHash: item.contentHash } : {}),
				...(decidedBy.trim() ? { decidedBy: decidedBy.trim() } : {}),
			});
			onDone(entry.id);
		} catch (failure) {
			setError(failure);
		}
		setBusy(false);
	}

	return (
		<form
			className="stack waiver__form"
			onSubmit={(event) => {
				event.preventDefault();
				if (ready) void submit();
			}}
		>
			<Field label="Why this design may use it" hint="Stored in the decision log with the item's content hash. If the item is edited, the acceptance no longer applies.">
				<textarea className="ev-input textarea" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="XT30 pin polarity to be settled from a sample" />
			</Field>
			<Field label="Your name">
				<input className="ev-input" value={decidedBy} onChange={(event) => setDecidedBy(event.target.value)} />
			</Field>
			{error ? <ErrorPanel compact title="The acceptance was not recorded" error={error} /> : null}
			<div className="row">
				<Button type="submit" variant="primary" busy={busy} disabled={!ready}>
					Accept for this design
				</Button>
			</div>
		</form>
	);
}

/**
 * One below-minimum item. `unsettled`: the status report's entry for it, with the reasons. An item the check or the
 * report calls unsettled needs an in-person check, so no acceptance is offered.
 */
function WaiverRow({ slug, item, unsettled }: { slug: string; item: BelowMinimumItem; unsettled?: UnsettledItem }): ReactNode {
	const [open, setOpen] = useState(false);
	const [accepted, setAccepted] = useState<string | undefined>(item.waivedBy);
	const inPerson = unsettled !== undefined || item.unsettled !== undefined;
	return (
		<li className="waiver">
			<div className="row waiver__head">
				<span className="ev-ref">
					{item.kind} {item.name}
				</span>
				{accepted !== undefined ? (
					<Badge tone="warning" icon="check">
						accepted by the owner{accepted ? ` (${accepted})` : ""}
					</Badge>
				) : inPerson ? (
					<UnsettledBadge checks={unsettled?.checks ?? (item.unsettled ?? []).map((id) => ({ id, reason: "no stored document settles it", recordId: "" }))} />
				) : (
					<Button variant="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
						{open ? "Cancel" : "Accept for this design…"}
					</Button>
				)}
			</div>
			<p className="waiver__message">{item.message}</p>
			{unsettled && accepted === undefined ? <UnsettledChecks checks={unsettled.checks} /> : null}
			{open && accepted === undefined && !inPerson ? (
				<WaiverForm
					slug={slug}
					item={item}
					onDone={(id) => {
						setAccepted(id);
						setOpen(false);
					}}
				/>
			) : null}
		</li>
	);
}

/** The unsettled entry for a below-minimum item: same item, and the same content when the check recorded it. */
function unsettledFor(item: BelowMinimumItem, unsettled: readonly UnsettledItem[]): UnsettledItem | undefined {
	return unsettled.find((entry) => entry.kind === item.kind && entry.name === item.name && (item.contentHash === undefined || entry.contentHash === item.contentHash));
}

/**
 * The library items a failing `verification.status` found below the minimum status. The run does not wait for the
 * owner here: the agent fixes what its verifier found wrong, and an item no document can settle is `unsettled` (it
 * needs an in-person check, not a waiver). Accepting an item for this design remains possible, as projects recorded
 * before 2026-11-30 needed it.
 */
export function WaiverPanel({ slug, result, unsettled = [] }: { slug: string; result: CheckResult; unsettled?: readonly UnsettledItem[] }): ReactNode {
	const items = belowMinimumItems(result);
	if (items.length === 0) return null;
	return (
		<div className="responses waivers">
			<h4 className="ev-label">Library items below the minimum status</h4>
			<p className="ev-muted">
				Nothing here waits for you. The agent fixes what its verifier found wrong; an item whose datasheet cannot settle a point (for example no pin 1 is assigned) is listed as
				needing an in-person check. You can still accept an item for this design yourself; the check then reports it as a warning.
			</p>
			<ul className="plain-list">
				{items.map((item) => (
					<WaiverRow key={`${item.kind}:${item.name}`} slug={slug} item={item} unsettled={unsettledFor(item, unsettled)} />
				))}
			</ul>
		</div>
	);
}
