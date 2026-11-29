import { useState, type ReactNode } from "react";
import type { CheckResult, LibraryItemKind } from "@eisler/contracts";
import { api } from "./api.js";
import { Badge, Button, ErrorPanel, Field, useOwnerName } from "./ui.js";

/** One library item `verification.status` found below the minimum status, as the owner may accept it. */
export interface BelowMinimumItem {
	readonly kind: LibraryItemKind;
	readonly name: string;
	/** Absent in results written before waivers existed: the server then takes the item's current content. */
	readonly contentHash?: string;
	readonly message: string;
	/** The owner's decision id when the item is already accepted for this design. */
	readonly waivedBy?: string;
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
	readonly belowMinimum?: readonly { kind: LibraryItemKind; name: string; contentHash: string; waivedBy?: string }[];
}

/** The below-minimum items of a `verification.status` result, with the check's message for each. */
export function belowMinimumItems(result: CheckResult): BelowMinimumItem[] {
	if (result.checkId !== "verification.status") return [];
	const data = (result.data ?? {}) as CheckData;
	const known = new Map((data.belowMinimum ?? []).map((item) => [`${item.kind}:${item.name}`, item]));
	const items: BelowMinimumItem[] = [];
	for (const issue of result.issues) {
		if (issue.code !== "below-minimum-status" && issue.code !== "owner-waiver") continue;
		const item = itemOfPath(issue.at?.path);
		if (!item) continue;
		const listed = known.get(`${item.kind}:${item.name}`);
		const waivedBy = listed?.waivedBy ?? (issue.code === "owner-waiver" ? "" : undefined);
		items.push({ ...item, message: issue.message, ...(listed ? { contentHash: listed.contentHash } : {}), ...(waivedBy === undefined ? {} : { waivedBy }) });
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

function WaiverRow({ slug, item }: { slug: string; item: BelowMinimumItem }): ReactNode {
	const [open, setOpen] = useState(false);
	const [accepted, setAccepted] = useState<string | undefined>(item.waivedBy);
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
				) : (
					<Button aria-expanded={open} onClick={() => setOpen(!open)}>
						{open ? "Cancel" : "Accept for this design"}
					</Button>
				)}
			</div>
			<p className="waiver__message">{item.message}</p>
			{open && accepted === undefined ? (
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

/**
 * The owner's way past a library item that cannot reach the minimum status for this design (a datasheet that is
 * silent on a checklist point): accept it, with a reason, for this project only.
 */
export function WaiverPanel({ slug, result }: { slug: string; result: CheckResult }): ReactNode {
	const items = belowMinimumItems(result);
	if (items.length === 0) return null;
	return (
		<div className="responses waivers">
			<h4 className="ev-label">Library items below the minimum status</h4>
			<p className="ev-muted">
				The agent fixes items its verifier found wrong. Accept an item here only when its datasheet cannot settle a point (for example no pin 1 is assigned) and you will settle it yourself; the check then reports it as a warning for this design.
			</p>
			<ul className="plain-list">
				{items.map((item) => (
					<WaiverRow key={`${item.kind}:${item.name}`} slug={slug} item={item} />
				))}
			</ul>
		</div>
	);
}
