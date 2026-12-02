import { useEffect, useMemo, useState, type ReactNode } from "react";
import { PART_CLASSES } from "@eisler/contracts";
import type { ArtifactEntry, AttestItemRequest, EvidenceRecord, ItemResponse, LibraryItemKind, LibraryItemRef, PartResponse, SourceRef, VerificationRecord } from "@eisler/contracts";
import { api, urls } from "../api.js";
import { ArtifactPane } from "../components.js";
import { Breadcrumbs } from "../concept.js";
import { routes } from "../links.js";
import { Link, matchRoute } from "../router.js";
import { Async, Badge, Button, Empty, ErrorPanel, Field, PageHeader, RELEASE_STATUS, StatusBadge, formatAge, formatMoney, formatTime, useAsync, useOwnerName, type IconName, type Tone } from "../ui.js";
import { KIND_NAMES, UnsettledBadge, UnsettledChecks } from "../unsettled.js";

const ITEM_KINDS: readonly LibraryItemKind[] = ["symbol", "footprint", "model3d"];
const ARTIFACT_KIND = { symbol: "symbol", footprint: "footprint", model3d: "model3d" } as const;

/** Library-relative file of an item (the layout in `LibraryPaths`). */
export function itemFile(item: LibraryItemRef): string {
	if (item.kind === "symbol") return `symbols/${item.name}.kicad_sym`;
	if (item.kind === "footprint") return `footprints/eisler.pretty/${item.name}.kicad_mod`;
	return `models/${item.name}.step`;
}

function itemEntry(item: LibraryItemRef, updatedAt = ""): ArtifactEntry {
	return { path: `library:${itemFile(item)}`, kind: ARTIFACT_KIND[item.kind], title: `${KIND_NAMES[item.kind]} ${item.name}`, updatedAt };
}

function SourceLink({ source }: { source: SourceRef }): ReactNode {
	const external = /^https?:/i.test(source.document);
	const href = external ? source.document : `${urls.libraryFile(source.document)}${source.page === undefined ? "" : `#page=${source.page}`}`;
	return (
		<a className="ev-link ev-ref" href={href} target="_blank" rel="noreferrer">
			{source.document.split("/").pop()}
			{source.page === undefined ? "" : `, page ${source.page}`}
			{source.locator ? ` (${source.locator})` : ""}
		</a>
	);
}

/* ---------- Parts list ---------- */

function PartsList(): ReactNode {
	const [text, setText] = useState("");
	const [query, setQuery] = useState("");
	useEffect(() => {
		const timer = setTimeout(() => setQuery(text.trim()), 250);
		return () => clearTimeout(timer);
	}, [text]);
	const state = useAsync(() => api.listParts(query === "" ? undefined : query), [query]);
	return (
		<div className="page page--narrow">
			<PageHeader
				title="Library"
				lead="Every part Eisler has made, with the release status of its symbol, footprint and 3D model. Parts already here are preferred in new designs."
				meta={state.data ? <PartsSummary parts={state.data.parts} searching={query !== ""} /> : undefined}
			/>
			<div className="library__toolbar">
				<input className="ev-input library__search" type="search" placeholder="Search by value, part number or description" aria-label="Search parts" value={text} onChange={(event) => setText(event.target.value)} />
			</div>
			<Async state={state} what="the parts">
				{(data) =>
					data.parts.length === 0 ? (
						<Empty icon="library" title={query === "" ? "The library is empty" : `No part matches “${query}”`}>
							{query === "" ? "Parts are created by the concept stage of the first project, each from its datasheet." : "Search looks at the internal part number, value, description and manufacturer part numbers."}
						</Empty>
					) : (
						<section className="section section--flush" aria-label="Parts">
							<div className="partlist__head" aria-hidden="true">
								<span>Part</span>
								<span>Value</span>
								<span>Symbol · footprint · model</span>
								<span>Lowest status</span>
								<span className="ev-num">Used in</span>
							</div>
							<ul className="partlist">
								{data.parts.map((part) => (
									<li key={part.ipn}>
										<Link className="partlist__row" to={routes.part(part.ipn)}>
											<span className="partlist__part">
												<span className="partlist__ipn ev-ref">{part.ipn}</span>
												<span className="partlist__desc">{part.description}</span>
											</span>
											<span className="partlist__value">
												{part.value}
												<span className="partlist__class">{PART_CLASSES[part.class] ?? part.class}</span>
											</span>
											<span className="partlist__items ev-ref">
												{part.symbol} · {part.footprint} · {part.model3d ?? <span className="ev-muted">no model</span>}
											</span>
											<span className="partlist__status">
												<StatusBadge table={RELEASE_STATUS} status={part.status} />
											</span>
											<span className="partlist__used ev-num">
												{part.usageCount} design{part.usageCount === 1 ? "" : "s"}
											</span>
										</Link>
									</li>
								))}
							</ul>
						</section>
					)
				}
			</Async>
		</div>
	);
}

/** How many parts there are, and how many sit at each release status. */
function PartsSummary({ parts, searching }: { parts: readonly { status: string }[]; searching: boolean }): ReactNode {
	const counts = new Map<string, number>();
	for (const part of parts) counts.set(part.status, (counts.get(part.status) ?? 0) + 1);
	return (
		<>
			<span>
				<strong className="library__count">{parts.length}</strong> part{parts.length === 1 ? "" : "s"}
				{searching ? " found" : ""}
			</span>
			{[...counts.entries()].map(([status, count]) => (
				<span key={status} className="row library__statuscount">
					<StatusBadge table={RELEASE_STATUS} status={status} /> {count}
				</span>
			))}
		</>
	);
}

/* ---------- Part detail ---------- */

function ItemViewers({ items }: { items: readonly LibraryItemRef[] }): ReactNode {
	const [kind, setKind] = useState<LibraryItemKind>(items[0]?.kind ?? "symbol");
	const item = items.find((candidate) => candidate.kind === kind) ?? items[0];
	if (!item) return null;
	return (
		<section className="section library__viewer">
			<div className="section__head">
				<h2 className="section__title">Drawings</h2>
				<div className="ev-segmented" role="group" aria-label="Item">
					{items.map((candidate) => (
						<Button key={candidate.kind} pressed={candidate.kind === item.kind} onClick={() => setKind(candidate.kind)}>
							{KIND_NAMES[candidate.kind]}
						</Button>
					))}
				</div>
			</div>
			<ArtifactPane entry={itemEntry(item)} />
		</section>
	);
}

function PartDetail({ ipn }: { ipn: string }): ReactNode {
	const state = useAsync(() => api.getPart(ipn), [ipn]);
	return (
		<div className="page page--narrow">
			<PageHeader
				crumbs={<Breadcrumbs items={[{ label: "Library", to: routes.library() }, { label: ipn }]} />}
				title={<span className="ev-ref library__title">{ipn}</span>}
				lead={state.data?.part.description}
				meta={state.data ? <PartFacts data={state.data} /> : undefined}
			/>
			<Async state={state} what="the part">
				{(data) => <PartBody data={data} />}
			</Async>
		</div>
	);
}

/** Under the part's title: its value and class, and the status of each of its library items. */
function PartFacts({ data }: { data: PartResponse }): ReactNode {
	return (
		<>
			<span>
				<strong className="library__fact">{data.part.value}</strong> · {PART_CLASSES[data.part.class] ?? data.part.class}
			</span>
			{data.items.map((item) => (
				<span key={`${item.kind}/${item.name}`} className="row library__statuscount">
					{KIND_NAMES[item.kind]} <StatusBadge table={RELEASE_STATUS} status={item.status} />
				</span>
			))}
		</>
	);
}

function PartBody({ data }: { data: PartResponse }): ReactNode {
	const { part, items, usage } = data;
	const parameters = Object.entries(part.parameters);
	const drawable = useMemo(() => ITEM_KINDS.flatMap((kind) => items.filter((item) => item.kind === kind).map((item) => ({ kind: item.kind, name: item.name }))), [items]);
	return (
		<>
			<div className="split">
				<section className="section split__main">
					<h2 className="section__title">Record</h2>
					<dl className="facts facts--wide">
						<dt>Value</dt>
						<dd>{part.value}</dd>
						<dt>Class</dt>
						<dd>
							{PART_CLASSES[part.class] ?? part.class} · {part.generic ? "generic (interchangeable sources)" : "specific part"}
						</dd>
						<dt>Lifecycle</dt>
						<dd>{part.lifecycle}</dd>
						<dt>Created</dt>
						<dd>
							{formatTime(part.createdAt)} by {part.createdBy.name ?? part.createdBy.role}
						</dd>
						{part.creationNote ? (
							<>
								<dt>Why a new part</dt>
								<dd>{part.creationNote}</dd>
							</>
						) : null}
						{parameters.map(([name, value]) => (
							<div key={name} className="facts__pair">
								<dt>{name}</dt>
								<dd className="ev-ref">{typeof value === "object" ? JSON.stringify(value) : String(value)}</dd>
							</div>
						))}
					</dl>
				</section>
				<section className="section split__side">
					<h2 className="section__title">Library items</h2>
					<ul className="plain-list items">
						{items.map((item) => (
							<li key={`${item.kind}/${item.name}`}>
								<div className="items__row">
									<span className="items__status">
										<StatusBadge table={RELEASE_STATUS} status={item.status} />
									</span>
									<Link className="ev-link items__name" to={routes.item(item.kind, item.name)}>
										{KIND_NAMES[item.kind]} <span className="ev-ref">{item.name}</span>
									</Link>
									<span className="ev-muted items__records">
										{item.evidence.length} record{item.evidence.length === 1 ? "" : "s"}
									</span>
								</div>
								{item.unsettled?.length ? (
									<div className="items__unsettled">
										<UnsettledBadge checks={item.unsettled} />
										<UnsettledChecks checks={item.unsettled} />
									</div>
								) : null}
							</li>
						))}
					</ul>
					<h3 className="ev-label items__usage">Used in</h3>
					{usage.length === 0 ? (
						<p className="ev-muted">No design has used this part yet.</p>
					) : (
						<ul className="plain-list usage-list">
							{usage.map((entry, index) => (
								<li key={index}>
									<Link className="ev-link" to={routes.run(entry.project)}>
										{entry.project}
									</Link>{" "}
									× {entry.quantity} <span className="ev-muted">· {formatTime(entry.at)}</span>
								</li>
							))}
						</ul>
					)}
				</section>
			</div>

			<section className="section section--flush">
				<h2 className="section__title section__title--inset">Sources and offers</h2>
				<div className="table-scroll">
					<table className="ev-table table-cards offers">
						<thead>
							<tr>
								<th>Manufacturer part</th>
								<th>Datasheet</th>
								<th>Distributor</th>
								<th className="ev-num">Unit price</th>
								<th className="ev-num">Stock</th>
								<th>Evidence</th>
								<th>Seen</th>
							</tr>
						</thead>
						<tbody>
							{part.sources.flatMap((source) => {
								const offers = source.offers && source.offers.length > 0 ? source.offers : [undefined];
								return offers.map((offer, index) => (
									<tr key={`${source.mpn}-${index}`}>
										<td className="offers__source">
											{index === 0 ? (
												<>
													<span className="ev-ref strong">{source.mpn}</span>
													<div className="ev-muted">
														{source.manufacturer}
														{source.preferred ? " · preferred" : ""}
													</div>
												</>
											) : null}
										</td>
										<td data-label={index === 0 ? "Datasheet" : undefined}>{index === 0 ? source.datasheet ? <SourceLink source={source.datasheet} /> : <span className="unknown">none stored</span> : null}</td>
										{offer ? (
											<>
												<td data-label="Distributor">
													{offer.distributor}
													{offer.sku ? <div className="ev-muted ev-ref">{offer.sku}</div> : null}
												</td>
												<td className="ev-num" data-label="Unit price">
													{formatMoney(offer.unitPrice, offer.currency)} <span className="ev-muted">@ {offer.quantity}</span>
												</td>
												<td className="ev-num" data-label="Stock">
													{offer.stock === undefined ? <span className="unknown">unknown</span> : offer.stock.toLocaleString()}
												</td>
												<td data-label="Evidence">
													<a className="ev-link ev-ref" href={urls.libraryFile(`evidence/${offer.evidence}.json`)} target="_blank" rel="noreferrer" title={`“${offer.quote}”`}>
														{offer.evidence}
													</a>
												</td>
												<td title={offer.seenAt} data-label="Seen">
													{formatAge(offer.seenAt)}
												</td>
											</>
										) : (
											<td colSpan={5} className="ev-muted">
												No offer recorded: price and stock are unknown.
											</td>
										)}
									</tr>
								));
							})}
						</tbody>
					</table>
				</div>
			</section>

			{drawable.length > 0 ? <ItemViewers items={drawable} /> : null}
		</>
	);
}

/* ---------- Item detail and attestation ---------- */

const VERDICT_LOOK: Readonly<Record<VerificationRecord["verdict"], { tone: Tone; icon: IconName; title: string }>> = {
	pass: { tone: "ok", icon: "check", title: "Every check passed" },
	fail: { tone: "error", icon: "cross", title: "A check found a fault: the item is fixed and verified again" },
	unsettled: { tone: "warning", icon: "person", title: "Every check passed except facts no stored document can settle: check those in person" },
};

function EvidenceCard({ record }: { record: EvidenceRecord }): ReactNode {
	if (record.type === "attestation") {
		return (
			<li className="evidence">
				<div className="row">
					<Badge tone="ok" icon="person">
						attestation
					</Badge>
					<span className="ev-ref">{record.id}</span>
					<span className="ev-muted">
						{record.attestedBy.name ?? record.attestedBy.role} · {formatTime(record.createdAt)}
					</span>
				</div>
				<p>
					Grants <strong>{record.grants}</strong>
					{record.project ? ` · project ${record.project}` : ""}
					{record.boardRevision ? ` · board revision ${record.boardRevision}` : ""}
				</p>
				<p className="prose">{record.statement}</p>
			</li>
		);
	}
	const verdict = VERDICT_LOOK[record.verdict] ?? VERDICT_LOOK.fail;
	return (
		<li className="evidence">
			<div className="row">
				<Badge tone={verdict.tone} icon={verdict.icon} title={verdict.title}>
					verification {record.verdict}
				</Badge>
				<span className="ev-ref">{record.id}</span>
				<span className="ev-muted">
					{record.verifier.role}
					{record.verifier.conversationId === undefined ? "" : ` #${record.verifier.conversationId}`} · {formatTime(record.createdAt)}
				</span>
			</div>
			{record.datasheet.document === "" ? (
				<p className="ev-muted">No datasheet: the checklist of this item needs none.</p>
			) : (
				<p>
					Against <SourceLink source={record.datasheet} />
				</p>
			)}
			{record.refusedBecause === undefined || record.refusedBecause.length === 0 ? null : (
				<ul>
					{record.refusedBecause.map((reason) => (
						<li key={reason}>Not promoted: {reason}</li>
					))}
				</ul>
			)}
			{/* On a phone each check is a card; on a desktop a row of four columns. */}
			<div className="table-scroll">
				<table className="ev-table table-cards evidence__checks">
					<thead>
						<tr>
							<th>Check</th>
							<th>Expected (datasheet)</th>
							<th>Observed (item)</th>
							<th>Result</th>
						</tr>
					</thead>
					<tbody>
						{record.checks.map((check) => (
							<tr key={check.id}>
								<td>
									{check.description}
									<div className="ev-muted ev-ref">{check.id}</div>
								</td>
								<td data-label="Expected">
									{check.expected}
									<div>
										<SourceLink source={check.source} />
									</div>
								</td>
								<td data-label="Observed">{check.observed}</td>
								<td data-label="Result">
									{check.undeterminable === true && !check.pass ? (
										<Badge tone="warning" icon="person" title="No stored document settles this: check it in person">
											in person
										</Badge>
									) : (
										<Badge tone={check.pass ? "ok" : "error"} icon={check.pass ? "check" : "cross"}>
											{check.pass ? "pass" : "fail"}
										</Badge>
									)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{record.notes ? <p className="ev-muted">{record.notes}</p> : null}
		</li>
	);
}

function AttestForm({ kind, name, onDone }: { kind: LibraryItemKind; name: string; onDone: () => void }): ReactNode {
	const [grants, setGrants] = useState<AttestItemRequest["grants"]>("prototype-proven");
	const [statement, setStatement] = useState("");
	const [boardRevision, setBoardRevision] = useState("");
	const [project, setProject] = useState("");
	const [attestedBy, setAttestedBy] = useOwnerName();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const [done, setDone] = useState<string>();
	const ready = statement.trim() !== "" && attestedBy.trim() !== "";

	async function submit(): Promise<void> {
		setBusy(true);
		setError(undefined);
		setDone(undefined);
		try {
			const status = await api.attestItem(kind, name, {
				grants,
				statement: statement.trim(),
				attestedBy: attestedBy.trim(),
				...(boardRevision.trim() ? { boardRevision: boardRevision.trim() } : {}),
				...(project.trim() ? { project: project.trim() } : {}),
			});
			setDone(`Recorded. The item is now ${status.status}.`);
			setStatement("");
			onDone();
		} catch (failure) {
			setError(failure);
		}
		setBusy(false);
	}

	return (
		<form
			className="stack"
			onSubmit={(event) => {
				event.preventDefault();
				if (ready) void submit();
			}}
		>
			<p className="ev-muted">Only a person can say that an item worked on real hardware. Your statement is stored with the item’s content hash; if the item changes later it returns to draft.</p>
			<Field label="This item is">
				<select className="ev-input" value={grants} onChange={(event) => setGrants(event.target.value as AttestItemRequest["grants"])}>
					<option value="prototype-proven">prototype-proven — built and working on a prototype</option>
					<option value="production">production — used in a production build</option>
				</select>
			</Field>
			<Field label="What was built and what you checked">
				<textarea className="ev-input textarea" rows={4} value={statement} onChange={(event) => setStatement(event.target.value)} placeholder="Five boards assembled; part soldered cleanly, pin 1 as marked, all pins verified with a meter…" />
			</Field>
			<div className="form-row">
				<Field label="Project (optional)">
					<input className="ev-input" value={project} onChange={(event) => setProject(event.target.value)} />
				</Field>
				<Field label="Board revision (optional)">
					<input className="ev-input" value={boardRevision} onChange={(event) => setBoardRevision(event.target.value)} />
				</Field>
				<Field label="Your name">
					<input className="ev-input" value={attestedBy} onChange={(event) => setAttestedBy(event.target.value)} />
				</Field>
			</div>
			{error ? <ErrorPanel compact title="The attestation was not recorded" error={error} /> : null}
			{done ? (
				<p role="status">
					<Badge tone="ok" icon="check">
						{done}
					</Badge>
				</p>
			) : null}
			<div className="row">
				<Button type="submit" variant="primary" busy={busy} disabled={!ready}>
					Attest
				</Button>
			</div>
		</form>
	);
}

function ItemBody({ kind, name, data, onChanged }: { kind: LibraryItemKind; name: string; data: ItemResponse; onChanged: () => void }): ReactNode {
	const entry = useMemo(() => itemEntry({ kind, name }, data.status.updatedAt), [kind, name, data.status.updatedAt]);
	return (
		<>
			<div className="split">
				{/* The viewer's own toolbar names the item, so its card carries no second title. */}
				<section className="section split__main library__viewer library__viewer--bare" aria-label={`${KIND_NAMES[kind]} drawing`}>
					<ArtifactPane entry={entry} version={data.status.contentHash} />
				</section>
				<div className="split__side stack">
					<section className="section">
						<h2 className="section__title">Status</h2>
						<p className="row">
							<StatusBadge table={RELEASE_STATUS} status={data.status.status} />
							{data.status.unsettled?.length ? <UnsettledBadge checks={data.status.unsettled} /> : null}
						</p>
						{data.status.unsettled?.length ? (
							<div className="stack unsettled-status">
								<p className="ev-muted">
									An independent verifier passed every other check; no stored document settles these. Designs may use the item as a draft. Check them on the first article, then attest
									the item below.
								</p>
								<UnsettledChecks checks={data.status.unsettled} />
							</div>
						) : null}
						<dl className="facts">
							<dt>Updated</dt>
							<dd>{formatTime(data.status.updatedAt)}</dd>
							<dt>Content</dt>
							<dd className="ev-ref" title={data.status.contentHash}>
								{data.status.contentHash.slice(0, 16)}…
							</dd>
							<dt>Used by</dt>
							<dd>{data.usedBy.length === 0 ? "no part" : data.usedBy.map((ipn, index) => <span key={ipn}>{index > 0 ? ", " : ""}<Link className="ev-link ev-ref" to={routes.part(ipn)}>{ipn}</Link></span>)}</dd>
						</dl>
					</section>
					<section className="section">
						<h2 className="section__title">Attest</h2>
						<AttestForm kind={kind} name={name} onDone={onChanged} />
					</section>
				</div>
			</div>
			<section className="section">
				<h2 className="section__title">
					Evidence <span className="ev-count">{data.evidence.length}</span>
				</h2>
				{data.evidence.length === 0 ? (
					<p className="ev-muted">No verification or attestation is recorded: the item is a draft until an independent verifier has compared it with the datasheet.</p>
				) : (
					<ul className="plain-list evidence-list">
						{[...data.evidence].reverse().map((record) => (
							<EvidenceCard key={record.id} record={record} />
						))}
					</ul>
				)}
			</section>
		</>
	);
}

function ItemDetail({ kind, name }: { kind: LibraryItemKind; name: string }): ReactNode {
	const state = useAsync(() => api.getItem(kind, name), [kind, name]);
	return (
		<div className="page page--narrow">
			<PageHeader
				crumbs={<Breadcrumbs items={[{ label: "Library", to: routes.library() }, { label: `${KIND_NAMES[kind]} ${name}` }]} />}
				title={
					<>
						{KIND_NAMES[kind]} <span className="ev-ref library__title">{name}</span>
					</>
				}
				meta={
					state.data ? (
						<span className="row">
							<StatusBadge table={RELEASE_STATUS} status={state.data.status.status} />
							{state.data.status.unsettled?.length ? <UnsettledBadge checks={state.data.status.unsettled} /> : null}
							<span>
								{state.data.evidence.length} evidence record{state.data.evidence.length === 1 ? "" : "s"}
							</span>
						</span>
					) : undefined
				}
			/>
			<Async state={state} what="the library item">
				{(data) => <ItemBody kind={kind} name={name} data={data} onChanged={state.reload} />}
			</Async>
		</div>
	);
}

export default function Library({ rest }: { rest: string }): ReactNode {
	const part = matchRoute("/parts/:ipn", `/${rest}`);
	if (part?.ipn !== undefined) return <PartDetail ipn={part.ipn} />;
	const item = matchRoute("/items/:kind/:name", `/${rest}`);
	if (item?.kind !== undefined && item.name !== undefined) {
		if (!ITEM_KINDS.includes(item.kind as LibraryItemKind))
			return (
				<div className="page page--narrow">
					<Empty icon="library" title={`“${item.kind}” is not a kind of library item`}>
						Items are symbols, footprints and 3D models.
					</Empty>
				</div>
			);
		return <ItemDetail kind={item.kind as LibraryItemKind} name={item.name} />;
	}
	if (rest !== "")
		return (
			<div className="page page--narrow">
				<Empty icon="library" title="There is no library page at this address">
					<Link className="ev-link" to={routes.library()}>
						Go to the parts list
					</Link>
				</Empty>
			</div>
		);
	return <PartsList />;
}
