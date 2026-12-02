import { createContext, useContext, useEffect, useMemo, type ReactNode, type RefObject } from "react";
import type { AnalysisSummary, ArtifactEntry, ArtifactRef, CheckResult, DecisionEntry, DecisionsResponse, Finding, GateResponse, Review, ReviewsResponse, ViewDescriptor } from "@eisler/contracts";
import { CheckResultView, ReviewView } from "@eisler/viewers";
import { urls } from "../api.js";
import { ArtifactPane, RefLink } from "../components.js";
import { artifactLink, routes } from "../links.js";
import { Link, navigate } from "../router.js";
import { useProjectLive } from "../store.js";
import { InPersonChecks, type UnsettledItem } from "../unsettled.js";
import { WaiverPanel } from "../waivers.js";
import { Badge, CHECK_STATUS, Empty, ErrorPanel, Icon, StatusBadge, VERDICT_STATUS, cx, formatTime, look, type AsyncState, type StatusLook } from "../ui.js";
import { consolidateGate, evidencePathsOf } from "../gate/consolidate.js";
import { GateWorkspace } from "../gate/GateWorkspace.js";
import { StageProgressLine } from "../progress.js";
import { ConversationView } from "./Conversation.js";
import { LinkList, NodeRows, Panes, Related, Title, reveal } from "./layout.js";
import {
	CRITIC_TITLES,
	analysisVerdict,
	blockingFindings,
	conversationLabel,
	conversationsOf,
	nodeId,
	openFindings,
	parseNodeId,
	responsesTo,
	roundsOf,
	stageSummary,
	type ReviewNode,
	type Round,
	type StageSummary,
} from "./model.js";

export interface ReviewContextValue {
	readonly slug: string;
	readonly tree: ReviewNode;
	readonly data: {
		readonly checks: readonly { readonly stageKey: string; readonly iteration: number; readonly result: CheckResult }[];
		readonly reviews: ReviewsResponse;
		readonly analyses: readonly AnalysisSummary[];
		readonly artifacts: readonly ArtifactEntry[];
		readonly gate: GateResponse;
	};
	readonly decisions: AsyncState<DecisionsResponse>;
	readonly unsettled: readonly UnsettledItem[];
	readonly statusReportError?: unknown;
	readonly search: string;
	readonly reload: () => void;
}

export const ReviewContext = createContext<ReviewContextValue | undefined>(undefined);

function useReview(): ReviewContextValue {
	const value = useContext(ReviewContext);
	if (!value) throw new Error("useReview outside the review workspace");
	return value;
}

/* ---------- The run ---------- */

interface Attention {
	readonly key: string;
	readonly to: string;
	readonly label: string;
	readonly status: StatusLook;
	readonly detail: string;
}

/** What still needs a look in the latest round of every stage, and analyses that do not pass. */
function attentionList(context: ReviewContextValue): Attention[] {
	const { slug, tree, data } = context;
	const items: Attention[] = [];
	for (const stage of tree.children) {
		if (stage.kind !== "stage" || !stage.stageKey) continue;
		const latest = roundsOf(stage.stageKey, data)[0];
		if (!latest) continue;
		for (const check of latest.checks.filter((entry) => entry.status !== "pass")) {
			items.push({ key: `c-${stage.id}-${check.checkId}`, to: routes.review(slug, nodeId.check(stage.stageKey, latest.iteration, check.checkId)), label: check.title, status: look(CHECK_STATUS, check.status), detail: `${stage.label}, round ${latest.iteration}` });
		}
		for (const review of latest.reviews) {
			const open = openFindings(review, data.reviews.responses);
			if (open > 0) items.push({ key: `r-${stage.id}-${review.critic}`, to: routes.review(slug, nodeId.review(stage.stageKey, latest.iteration, review.critic)), label: `${open} unanswered blocking finding${open === 1 ? "" : "s"}`, status: { tone: "warning", icon: "alert", label: "unanswered" }, detail: `${CRITIC_TITLES[review.critic]}, ${stage.label}, round ${latest.iteration}` });
		}
	}
	for (const summary of data.analyses) {
		const verdict = analysisVerdict(summary);
		if (verdict.tone === "ok") continue;
		items.push({ key: `a-${summary.definition.id}`, to: routes.review(slug, nodeId.analysis(summary.definition.id)), label: summary.definition.title || summary.definition.id, status: verdict, detail: `analysis ${verdict.label}` });
	}
	return items;
}

function latestRoundText(summary: StageSummary): string {
	const checks = summary.failingChecks === 0 ? "checks pass" : `${summary.failingChecks} check${summary.failingChecks === 1 ? "" : "s"} failing`;
	const findings = summary.blockingFindings === 0 ? "no blocking findings" : `${summary.blockingFindings} blocking finding${summary.blockingFindings === 1 ? "" : "s"}`;
	return `${checks}, ${findings}`;
}

function useRunView(): { content: ReactNode; related: ReactNode } {
	const context = useReview();
	const { slug, tree, data } = context;
	const live = useProjectLive();
	const attention = useMemo(() => attentionList(context), [context]);
	const content = (
		<>
			<Title meta={<span className="ev-muted">{live.project?.name}</span>}>Review</Title>
			<p className="prose ev-muted">Every stage of the run with its latest round. Open a stage for its rounds, checks, critic reviews, conversations and analyses.</p>
			{context.statusReportError ? <ErrorPanel compact title="Could not load the library status, so items that need an in-person check are not listed" error={context.statusReportError} /> : null}
			<InPersonChecks items={context.unsettled} />
			<table className="ev-table table-cards stage-table">
				<thead>
					<tr>
						<th>Stage</th>
						<th>Status</th>
						<th className="ev-num">Rounds</th>
						<th>Latest round</th>
						<th>Analyses</th>
					</tr>
				</thead>
				<tbody>
					{tree.children.map((stage) => {
						const summary = stage.stageKey && stage.kind === "stage" ? stageSummary(stage.stageKey, data) : undefined;
						const analyses = data.analyses.filter((entry) => entry.definition.stageKey === stage.stageKey);
						const failing = analyses.filter((entry) => analysisVerdict(entry).tone !== "ok").length;
						return (
							<tr key={stage.id}>
								<td>
									<Link className="ev-link strong" to={routes.review(slug, stage.id)}>
										{stage.label}
									</Link>
								</td>
								<td data-label="Status">{stage.status ? <Badge tone={stage.status.tone} icon={stage.status.icon}>{stage.status.label}</Badge> : null}</td>
								<td className="ev-num" data-label="Rounds">
									{summary?.rounds ?? "—"}
								</td>
								<td data-label="Latest round">{summary && summary.rounds > 0 ? latestRoundText(summary) : "—"}</td>
								<td data-label="Analyses">{analyses.length === 0 ? "—" : failing > 0 ? `${analyses.length - failing} of ${analyses.length} pass` : `all ${analyses.length} pass`}</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</>
	);
	const related = (
		<Related title="Needs a look" count={attention.length}>
			{attention.length === 0 ? <p className="ev-muted">Nothing: the latest round of every stage passes its checks, its blocking findings are answered, and every analysis passes.</p> : <LinkList items={attention} />}
		</Related>
	);
	return { content, related };
}

/* ---------- A stage ---------- */

function decisionsOfStage(decisions: AsyncState<DecisionsResponse>, stageKey: string): DecisionEntry[] | undefined {
	return decisions.data?.decisions.filter((entry) => entry.stageKey === stageKey);
}

function useStageView({ node }: { node: ReviewNode }): { content: ReactNode; related: ReactNode } {
	const { slug, data, decisions } = useReview();
	const live = useProjectLive();
	const stage = live.run?.stages.find((candidate) => candidate.key === node.stageKey);
	const rounds = node.children.filter((child) => child.kind === "round");
	const groups = node.children.filter((child) => child.kind === "group");
	const cards = useMemo(() => (data.gate.package ? consolidateGate(data.gate.package.items) : []), [data.gate.package]);
	const gateCards = stage?.item ? cards.filter((card) => card.primary.feature === stage.item || card.folded.some((entry) => entry.item.feature === stage.item)) : [];
	const logged = decisionsOfStage(decisions, node.stageKey ?? "");
	const content = (
		<>
			<Title status={node.status} meta={<span className="ev-muted ev-ref">{node.stageKey}</span>}>
				{node.label}
			</Title>
			{stage?.progress ? <StageProgressLine progress={stage.progress} iteration={stage.iteration} /> : null}
			<section className="ws-section">
				<h2 className="ws-section__title">Rounds</h2>
				<NodeRows slug={slug} nodes={rounds} empty="No round has finished its checks yet." />
			</section>
			{groups.map((group) => (
				<section key={group.id} className="ws-section">
					<h2 className="ws-section__title">
						{group.label} <span className="ev-count">{group.children.length}</span>
					</h2>
					<NodeRows slug={slug} nodes={group.children} />
				</section>
			))}
		</>
	);
	const related = (
		<>
			{gateCards.length > 0 ? (
				<Related title="At the gate for this feature" count={gateCards.length}>
					<LinkList items={gateCards.map((card) => ({ key: card.id, to: `${routes.gate(slug)}?card=${encodeURIComponent(card.id)}`, label: card.primary.title, detail: card.folded.length > 0 ? `+ ${card.folded.length} folded` : undefined }))} />
				</Related>
			) : null}
			<Related title="Decisions logged in this stage" count={logged?.length}>
				{decisions.error ? <ErrorPanel compact title="Could not load the decision log" error={decisions.error} onRetry={decisions.reload} /> : null}
				{logged === undefined ? null : logged.length === 0 ? (
					<p className="ev-muted">None.</p>
				) : (
					<ul className="plain-list related__decisions">
						{logged.slice(-15).reverse().map((entry) => (
							<li key={entry.id}>
								<span className="ev-ref">{entry.id}</span> {entry.title}
							</li>
						))}
					</ul>
				)}
				<Link className="ev-link" to={routes.decisions(slug)}>
					The whole decision log
				</Link>
			</Related>
		</>
	);
	return { content, related };
}

/* ---------- A round ---------- */

function findRound(context: ReviewContextValue, stageKey: string, iteration: number): Round | undefined {
	return roundsOf(stageKey, context.data).find((round) => round.iteration === iteration);
}

function useRoundView({ node }: { node: ReviewNode }): { content: ReactNode; related: ReactNode } {
	const context = useReview();
	const { slug, data, tree } = context;
	const parsed = parseNodeId(node.id);
	const iteration = parsed?.kind === "round" ? parsed.iteration : 0;
	const stageKey = node.stageKey ?? "";
	const round = findRound(context, stageKey, iteration);
	const stageNode = tree.children.find((candidate) => candidate.stageKey === stageKey);
	const siblings = stageNode?.children.filter((child) => child.kind === "round") ?? [];
	const checks = node.children.filter((child) => child.kind === "check");
	const live = useProjectLive();
	const stage = live.run?.stages.find((candidate) => candidate.key === stageKey);
	const critics = stage ? conversationsOf(stage, data.reviews.reviews).filter((conversation) => conversation.round === iteration) : [];
	const failing = round?.checks.filter((check) => check.status !== "pass") ?? [];
	const content = (
		<>
			<Title status={node.status}>
				{stageNode?.label} · round {iteration}
			</Title>
			<section className="ws-section">
				<h2 className="ws-section__title">Critic reviews</h2>
				{round && round.reviews.length > 0 ? (
					<ul className="review-cards">
						{round.reviews.map((review) => (
							<li key={review.critic}>
								<Link to={routes.review(slug, nodeId.review(stageKey, iteration, review.critic))} className="review-card">
									<span className="review-card__head">
										<StatusBadge table={VERDICT_STATUS} status={review.verdict} />
										<strong>{CRITIC_TITLES[review.critic]}</strong>
										<span className="ev-muted">
											{review.findings.length} findings · {blockingFindings(review).length} blocking
										</span>
									</span>
									<span className="review-card__summary">{review.summary}</span>
								</Link>
							</li>
						))}
					</ul>
				) : (
					<p className="ev-muted">No critic has reviewed this round{failing.length > 0 ? ": the checks must pass first" : " yet"}.</p>
				)}
			</section>
			<section className="ws-section">
				<h2 className="ws-section__title">
					Deterministic checks <span className="ev-count">{checks.length}</span>
				</h2>
				<NodeRows slug={slug} nodes={checks} empty="No checks ran in this round." />
			</section>
		</>
	);
	const related = (
		<>
			<Related title="Rounds of this stage" count={siblings.length}>
				<LinkList items={siblings.map((sibling) => ({ key: sibling.id, to: routes.review(slug, sibling.id), label: sibling.id === node.id ? <strong>{sibling.label}</strong> : sibling.label, status: sibling.status, detail: sibling.status?.label }))} />
			</Related>
			{critics.length > 0 ? (
				<Related title="Critic conversations">
					<LinkList items={critics.map((conversation) => ({ key: String(conversation.conversationId), to: routes.review(slug, nodeId.conversation(conversation.conversationId)), label: conversationLabel(conversation), detail: `#${conversation.conversationId}` }))} />
				</Related>
			) : null}
		</>
	);
	return { content, related };
}

/* ---------- A check ---------- */

function useCheckView({ node }: { node: ReviewNode }): { content: ReactNode; related: ReactNode } {
	const context = useReview();
	const { slug, data, unsettled } = context;
	const parsed = parseNodeId(node.id);
	if (parsed?.kind !== "check") return { content: <Missing />, related: null };
	const rounds = roundsOf(parsed.stageKey, data);
	const result = rounds.find((round) => round.iteration === parsed.iteration)?.checks.find((check) => check.checkId === parsed.checkId);
	if (!result) return { content: <Missing />, related: null };
	const latest = rounds[0]?.iteration === parsed.iteration;
	const history = rounds.flatMap((round) => {
		const check = round.checks.find((entry) => entry.checkId === parsed.checkId);
		return check ? [{ round: round.iteration, check }] : [];
	});
	const content = (
		<div className="ws-flow">
			<CheckResultView result={result} onOpenIssue={(at: ArtifactRef) => navigate(artifactLink(slug, at))} />
			{latest ? <WaiverPanel slug={slug} result={result} unsettled={unsettled} /> : null}
		</div>
	);
	const related = (
		<>
			<Related title="This check in every round" count={history.length}>
				<LinkList
					items={history.map(({ round, check }) => ({
						key: String(round),
						to: routes.review(slug, nodeId.check(parsed.stageKey, round, parsed.checkId)),
						label: round === parsed.iteration ? <strong>Round {round}</strong> : `Round ${round}`,
						status: look(CHECK_STATUS, check.status),
						detail: check.summary,
					}))}
				/>
			</Related>
			<Related title="About this result">
				<dl className="facts">
					<dt>Check</dt>
					<dd className="ev-ref">{result.checkId}</dd>
					{result.tool ? (
						<>
							<dt>Tool</dt>
							<dd>{result.tool}</dd>
						</>
					) : null}
					<dt>Ran</dt>
					<dd>
						{formatTime(result.startedAt)} · {Math.round(result.durationMs / 100) / 10} s
					</dd>
					{result.rawReport ? (
						<>
							<dt>Raw report</dt>
							<dd>
								<RefLink slug={slug} at={{ path: result.rawReport }} />
							</dd>
						</>
					) : null}
				</dl>
			</Related>
		</>
	);
	return { content, related };
}

/* ---------- A critic review ---------- */

function useFocusFinding(search: string): string | undefined {
	const finding = new URLSearchParams(search).get("finding") ?? undefined;
	useEffect(() => {
		if (!finding) return;
		reveal(document.getElementById(`finding-${finding}`));
	}, [finding]);
	return finding;
}

function ResponseBox({ finding, review, responses, decisions }: { finding: Finding; review: Review; responses: ReviewsResponse["responses"]; decisions: readonly DecisionEntry[] | undefined }): ReactNode {
	if (!blockingFindings(review).some((entry) => entry.id === finding.id)) return null;
	const answer = responsesTo(review, responses).find((candidate) => candidate.findingId === finding.id);
	const decision = answer?.decisionId ? decisions?.find((entry) => entry.id === answer.decisionId) : undefined;
	return (
		<div className={cx("answer", answer ? `answer--${answer.action}` : "answer--none")}>
			<span className="ev-label">Generator’s answer</span>
			{answer ? (
				<>
					<Badge tone={answer.action === "fixed" ? "ok" : "warning"} icon={answer.action === "fixed" ? "check" : "alert"}>
						{answer.action === "fixed" ? "fixed" : "deviation"}
					</Badge>
					<p className="answer__note">{answer.note}</p>
					{answer.decisionId ? (
						<p className="ev-muted">
							Decision <span className="ev-ref">{answer.decisionId}</span>
							{decision ? `: ${decision.title}` : ""}
						</p>
					) : null}
				</>
			) : (
				<Badge icon="circle">no answer yet</Badge>
			)}
		</div>
	);
}

function useReviewView({ node }: { node: ReviewNode }): { content: ReactNode; related: ReactNode } {
	const context = useReview();
	const { slug, data, decisions, search } = context;
	const parsed = parseNodeId(node.id);
	const review = parsed?.kind === "review" ? data.reviews.reviews.find((entry) => entry.stageKey === parsed.stageKey && entry.iteration === parsed.iteration && entry.critic === parsed.critic) : undefined;
	const focused = useFocusFinding(search);
	if (!review || parsed?.kind !== "review") return { content: <Missing />, related: null };
	const answers = responsesTo(review, data.reviews.responses);
	const otherRounds = roundsOf(parsed.stageKey, data).flatMap((round) => round.reviews.filter((entry) => entry.critic === parsed.critic).map((entry) => ({ round: round.iteration, review: entry })));
	const conversation = review.reviewer.conversationId;
	const findingLink = (finding: Finding): string => `${routes.review(slug, node.id)}?finding=${encodeURIComponent(finding.id)}`;
	const content = (
		<div className={cx("ws-flow", focused && "ws-flow--focus")} data-focus={focused}>
			<ReviewView review={review} onOpenFinding={(at) => navigate(artifactLink(slug, at))} renderFindingExtra={(finding) => <ResponseBox finding={finding} review={review} responses={data.reviews.responses} decisions={decisions.data?.decisions} />} />
		</div>
	);
	const related = (
		<>
			<Related title="Findings" count={review.findings.length}>
				{review.findings.length === 0 ? (
					<p className="ev-muted">None.</p>
				) : (
					<ul className="finding-index">
						{review.findings.map((finding) => {
							const blocking = blockingFindings(review).some((entry) => entry.id === finding.id);
							const answer = answers.find((entry) => entry.findingId === finding.id);
							return (
								<li key={finding.id} className={cx(focused === finding.id && "finding-index--current")}>
									<Link className="finding-index__link" to={findingLink(finding)}>
										<span className={cx("finding-index__severity", `severity-${finding.severity}`)}>{finding.severity}</span>
										<span className="ev-ref">{finding.id}</span>
										<span className="finding-index__title">{finding.title}</span>
									</Link>
									{blocking ? <span className="ev-muted finding-index__answer">{answer ? answer.action : "no answer yet"}</span> : null}
								</li>
							);
						})}
					</ul>
				)}
			</Related>
			<Related title={`${CRITIC_TITLES[parsed.critic]} in other rounds`}>
				<LinkList items={otherRounds.map(({ round, review: entry }) => ({ key: String(round), to: routes.review(slug, nodeId.review(parsed.stageKey, round, parsed.critic)), label: round === parsed.iteration ? <strong>Round {round}</strong> : `Round ${round}`, status: look(VERDICT_STATUS, entry.verdict), detail: `${entry.findings.length} findings` }))} />
			</Related>
			{conversation !== undefined ? (
				<Related title="The critic's conversation">
					<Link className="ev-link" to={routes.review(slug, nodeId.conversation(conversation))}>
						Conversation #{conversation}
					</Link>
					{review.reviewer.model ? <span className="ev-muted"> · {review.reviewer.model}</span> : null}
				</Related>
			) : null}
		</>
	);
	return { content, related };
}

/* ---------- Groups, analyses, artifacts ---------- */

function useGroupView({ node }: { node: ReviewNode }): { content: ReactNode; related: ReactNode } {
	const { slug, tree } = useReview();
	const stage = tree.children.find((candidate) => candidate.stageKey === node.stageKey);
	return {
		content: (
			<>
				<Title>
					{stage?.label} · {node.label.toLowerCase()}
				</Title>
				<NodeRows slug={slug} nodes={node.children} />
			</>
		),
		related: null,
	};
}

/** Whether a decision cites a file or anything under it. Agents sometimes cite with a plain string ("analysis/x p.2"). */
function citesPath(evidence: DecisionEntry["evidence"], prefix: string): boolean {
	return ((evidence ?? []) as readonly unknown[]).some((entry) => {
		const path = typeof entry === "string" ? entry.split(/\s+/)[0] : typeof entry === "object" && entry !== null ? ((entry as { path?: unknown; document?: unknown }).path ?? (entry as { document?: unknown }).document) : undefined;
		return typeof path === "string" && (path === prefix || path.startsWith(`${prefix}/`));
	});
}

function useAnalysisView({ node }: { node: ReviewNode }): { content: ReactNode; related: ReactNode } {
	const { slug, data, decisions, tree } = useReview();
	const parsed = parseNodeId(node.id);
	const id = parsed?.kind === "analysis" ? parsed.analysisId : "";
	const summary = data.analyses.find((entry) => entry.definition.id === id);
	const entry = useMemo<ArtifactEntry>(() => ({ path: `analysis/${id}`, kind: "analysis", title: summary?.definition.title ?? id, updatedAt: summary?.latest?.startedAt ?? "" }), [id, summary?.definition.title, summary?.latest?.startedAt]);
	const view = useMemo<ViewDescriptor>(() => ({ kind: "analysis", analysisId: id, filesUrl: urls.file(slug, `analysis/${id}`) }), [slug, id]);
	if (!summary) return { content: <Missing />, related: null };
	const path = `analysis/${id}`;
	const citing = decisions.data?.decisions.filter((decision) => citesPath(decision.evidence, path)) ?? [];
	const cards = data.gate.package ? consolidateGate(data.gate.package.items) : [];
	const atGate = cards.filter((card) => [card.primary, ...card.folded.map((folded) => folded.item)].some((item) => evidencePathsOf(item).includes(path)));
	const stage = tree.children.find((candidate) => candidate.stageKey === summary.definition.stageKey);
	const content = summary.loadError ? (
		<Empty title="This analysis could not be loaded">{summary.loadError}</Empty>
	) : (
		<div className="ws-flow">
			<ArtifactPane slug={slug} entry={entry} view={view} version={`${summary.latest?.runId ?? ""}|${summary.runCount}`} />
		</div>
	);
	const related = (
		<>
			<Related title="Result">
				<Badge tone={analysisVerdict(summary).tone} icon={analysisVerdict(summary).icon}>
					{analysisVerdict(summary).label}
				</Badge>
				<p className="ev-muted">
					{summary.runCount} run{summary.runCount === 1 ? "" : "s"}, latest {formatTime(summary.latest?.startedAt)}
					{stage ? (
						<>
							{" · defined in "}
							<Link className="ev-link" to={routes.review(slug, stage.id)}>
								{stage.label}
							</Link>
						</>
					) : null}
				</p>
				{summary.definition.supports?.length ? <p className="ev-muted">Supports {summary.definition.supports.join(", ")}</p> : null}
			</Related>
			{atGate.length > 0 ? (
				<Related title="Cited at the gate" count={atGate.length}>
					<LinkList items={atGate.map((card) => ({ key: card.id, to: `${routes.gate(slug)}?card=${encodeURIComponent(card.id)}`, label: card.primary.title }))} />
				</Related>
			) : null}
			<Related title="Decisions that rest on it" count={decisions.data ? citing.length : undefined}>
				{citing.length === 0 ? (
					<p className="ev-muted">{decisions.data ? "None cites it." : "Loading the decision log…"}</p>
				) : (
					<ul className="plain-list related__decisions">
						{citing.map((decision) => (
							<li key={decision.id}>
								<span className="ev-ref">{decision.id}</span> {decision.title}
							</li>
						))}
					</ul>
				)}
			</Related>
		</>
	);
	return { content, related };
}

/** Kinds a reader scrolls through; the rest (drawings, boards, 3D) are pan-and-zoom canvases of a fixed height. */
const FLOWING_KINDS: ReadonlySet<ArtifactEntry["kind"]> = new Set(["brief", "spec", "proposal", "bom", "budget", "gate-package", "check-result", "review", "review-package", "decision-log", "release-manifest", "metrics", "other", "netlist", "position", "drill"]);

function useArtifactView({ node }: { node: ReviewNode }): { content: ReactNode; related: ReactNode } {
	const { slug, data, tree } = useReview();
	const parsed = parseNodeId(node.id);
	const entry = parsed?.kind === "artifact" ? data.artifacts.find((candidate) => candidate.path === parsed.path) : undefined;
	if (!entry) return { content: <Missing />, related: null };
	const stage = tree.children.find((candidate) => candidate.stageKey === entry.stage);
	return {
		content: (
			<div className={FLOWING_KINDS.has(entry.kind) ? "ws-flow" : "ws-canvas"}>
				<ArtifactPane slug={slug} entry={entry} version={entry.sha256 ?? entry.updatedAt} />
			</div>
		),
		related: (
			<Related title="About this artifact">
				<dl className="facts">
					<dt>Path</dt>
					<dd className="ev-ref">{entry.path}</dd>
					<dt>Changed</dt>
					<dd>{formatTime(entry.updatedAt)}</dd>
					{stage ? (
						<>
							<dt>Stage</dt>
							<dd>
								<Link className="ev-link" to={routes.review(slug, stage.id)}>
									{stage.label}
								</Link>
							</dd>
						</>
					) : null}
					{entry.sources?.length ? (
						<>
							<dt>Derived from</dt>
							<dd>
								{entry.sources.map((source) => (
									<div key={source}>
										<RefLink slug={slug} at={{ path: source }} />
									</div>
								))}
							</dd>
						</>
					) : null}
				</dl>
				<Link className="ev-link" to={artifactLink(slug, { path: entry.path })}>
					Open in Artifacts, with comments and findings pinned
				</Link>
			</Related>
		),
	};
}

function Missing(): ReactNode {
	const { slug } = useReview();
	return (
		<Empty title="This item is not in the run">
			The link may point to a round, review or analysis that no longer exists.{" "}
			<Link className="ev-link" to={routes.review(slug)}>
				Go to the overview
			</Link>
		</Empty>
	);
}

/* ---------- The switch ---------- */

function useUnknownView(): { content: ReactNode; related: ReactNode } {
	return { content: <Missing />, related: null };
}

const VIEWS: Readonly<Record<ReviewNode["kind"], (props: { node: ReviewNode }) => { content: ReactNode; related: ReactNode }>> = {
	run: useRunView,
	stage: useStageView,
	round: useRoundView,
	check: useCheckView,
	review: useReviewView,
	group: useGroupView,
	analysis: useAnalysisView,
	artifact: useArtifactView,
	conversation: useUnknownView,
	gate: useUnknownView,
};

/** The selected item in the middle pane and what relates to it on the right. */
export function NodeView({ node, address, contentRef, crumbs }: { node: ReviewNode | undefined; address: string; contentRef: RefObject<HTMLDivElement | null>; crumbs: ReactNode }): ReactNode {
	const { slug, search } = useReview();
	if (!node) {
		const parsed = parseNodeId(address);
		// A conversation that is not filed under a stage (or the stage list has not caught up) still opens.
		if (parsed?.kind === "conversation") return <ConversationView slug={slug} conversationId={parsed.conversationId} search={search} crumbs={crumbs} contentRef={contentRef} />;
		return <Panes crumbs={crumbs} contentRef={contentRef} content={<Missing />} />;
	}
	if (node.kind === "conversation") {
		const parsed = parseNodeId(node.id);
		return parsed?.kind === "conversation" ? <ConversationView slug={slug} conversationId={parsed.conversationId} search={search} crumbs={crumbs} contentRef={contentRef} /> : null;
	}
	if (node.kind === "gate") return <GateWorkspace slug={slug} search={search} crumbs={crumbs} contentRef={contentRef} />;
	return <Selected node={node} crumbs={crumbs} contentRef={contentRef} />;
}

function Selected({ node, crumbs, contentRef }: { node: ReviewNode; crumbs: ReactNode; contentRef: RefObject<HTMLDivElement | null> }): ReactNode {
	// Each kind's hook runs for the life of this component: the parent keys it by the selected address.
	const useView = VIEWS[node.kind];
	const { content, related } = useView({ node });
	return <Panes crumbs={crumbs} contentRef={contentRef} content={content} context={related} />;
}

