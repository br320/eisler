import { isBlocking, statusRank } from "@eisler/contracts";
import type { ArtifactRef, DecisionEntry, Finding, SourceRef } from "@eisler/contracts";
import { FILES, acceptedAfterEscalation } from "./facts.js";
import type { Facts, StageReviews } from "./facts.js";
import { clip, plural, showDate, showDuration, showMoney, slug } from "./format.js";
import { analysisTitle, chunk, file, generated, metricTotal, metricValue, numbered, unavailable } from "./slides.js";
import { isSourceRef } from "./types.js";
import type { Block, MetricField, Provenance, Slide } from "./types.js";

const ACCEPTED_BY_OWNER = "accepted by the owner after escalation";

/** Where a decision-log entry is: the log file, anchored to the entry's id. */
function logEntry(entry: DecisionEntry): Provenance {
	return file(`decision log, ${entry.id}`, FILES.decisions, { kind: "text", quote: entry.id });
}

/** Provenance of "the owner accepted this stage": the human decision, or the metrics line when the log has none. */
function acceptanceProvenance(accepted: DecisionEntry | "unrecorded"): Provenance {
	return accepted === "unrecorded" ? file("stage metrics", FILES.metrics) : logEntry(accepted);
}

// ── 7 Decisions ────────────────────────────────────────────────────────────────────────────────────────────────

const REPORTED_KINDS = ["decision", "deviation", "human"];
const DECISION_SLIDES = 8;

function significance(entry: DecisionEntry): number {
	const kind = entry.kind === "human" ? 100 : entry.kind === "deviation" ? 50 : 0;
	return kind + 3 * (entry.alternatives?.length ?? 0) + (entry.evidence?.length ?? 0);
}

function evidenceProvenance(evidence: readonly (ArtifactRef | SourceRef)[]): Provenance[] {
	return evidence.slice(0, 4).map((ref) => {
		if (isSourceRef(ref)) return { label: `${ref.document.split("/").pop() ?? ref.document}${ref.page === undefined ? "" : `, p. ${ref.page}`}`, ref };
		return { label: ref.path.split("/").slice(-2).join("/"), ref };
	});
}

export function decisionSlides(facts: Facts): Slide[] {
	const section = "Decisions";
	const superseded = new Set(facts.decisions.flatMap((entry) => (entry.supersedes === undefined ? [] : [entry.supersedes])));
	const entries = facts.decisions.filter((entry) => REPORTED_KINDS.includes(entry.kind) && !superseded.has(entry.id));
	if (entries.length === 0) return [unavailable(section, "decisions-none", "Decisions", "The decision log holds no design decision, deviation or human decision yet.")];
	const log = logEntry;
	const chosen = [...entries].sort((a, b) => significance(b) - significance(a) || a.id.localeCompare(b.id)).slice(0, DECISION_SLIDES);
	const stages = [...new Set(entries.map((entry) => entry.stageKey))];
	const ordered = stages.flatMap((stage) => chosen.filter((entry) => entry.stageKey === stage));

	const slides = [
		generated(section, "decisions-overview", "The decisions that shaped the design", `${plural(entries.length, "decision was", "decisions were")} logged across ${plural(stages.length, "stage")}; the ${ordered.length === entries.length ? "" : `${ordered.length} most significant `}follow one per slide.`, [
			{
				kind: "table",
				columns: ["ID", "Stage", "Kind", "Decision"],
				rows: ordered.map((entry) => [entry.id, entry.stageKey, entry.kind, clip(entry.title, 14)]),
				provenance: [file("decision log", FILES.decisions)],
			},
			{ kind: "link", label: "The full decision log", ref: { path: FILES.decisions } },
		]),
	];
	for (const entry of ordered) {
		const blocks: Block[] = [{ kind: "text", markdown: `**Why** (${entry.kind === "human" ? "decided by a person" : "decided"} in stage \`${entry.stageKey}\`): ${clip(entry.rationale, 60)}` }];
		const evidence = evidenceProvenance(entry.evidence ?? []);
		if ((entry.alternatives ?? []).length > 0) {
			blocks.push({
				kind: "table",
				caption: "Alternatives considered.",
				columns: ["Option", "Rejected because"],
				rows: (entry.alternatives ?? []).slice(0, 5).map((alternative) => [clip(alternative.option, 12), clip(alternative.rejectedBecause, 24)]),
				provenance: [log(entry), ...evidence],
			});
		} else {
			blocks.push({ kind: "value", label: entry.kind === "human" ? "Decided by a person" : `Logged as a ${entry.kind}`, value: entry.id, provenance: [log(entry), ...evidence] });
		}
		blocks.push({ kind: "link", label: `${entry.id} in the decision log`, ref: { path: FILES.decisions, anchor: { kind: "text", quote: entry.id } } });
		slides.push(generated(section, `decision-${slug(entry.id)}`, entry.title, clip(entry.decision, 30), blocks));
	}
	return slides;
}

// ── 8 Reviews ──────────────────────────────────────────────────────────────────────────────────────────────────

function resolution(stage: StageReviews, critic: string, iteration: number, finding: Finding): string {
	const response = stage.responses.find((candidate) => candidate.critic === critic && candidate.iteration === iteration && candidate.findingId === finding.id);
	if (response === undefined) return "no response recorded";
	return `${response.action === "fixed" ? "fixed" : `deviation${response.decisionId === undefined ? "" : ` (${response.decisionId})`}`}: ${clip(response.note, 16)}`;
}

function reviewSlide(facts: Facts, stage: StageReviews): Slide {
	const section = "Reviews";
	const files = stage.reviews.map(({ review, path }) => file(`${review.critic} review, round ${review.iteration}`, path));
	const responses = stage.responsesPath === undefined ? [] : [file("generator's responses", stage.responsesPath)];
	const blocking = stage.reviews.flatMap(({ review }) => review.findings.filter(isBlocking).map((finding) => ({ review, finding })));
	const withBlocking = stage.reviews.filter(({ review }) => review.findings.some(isBlocking)).map(({ review, path }) => file(`${review.critic} review, round ${review.iteration}`, path));
	const all = stage.reviews.reduce((sum, { review }) => sum + review.findings.length, 0);
	const last = Math.max(...stage.reviews.map(({ review }) => review.iteration));
	const accepted = stage.reviews.filter(({ review }) => review.iteration === last).every(({ review }) => review.verdict === "accept");
	const byOwner = acceptedAfterEscalation(stage.stageKey, facts.metrics, facts.decisions);
	const blocks: Block[] = [
		{ kind: "value", label: "Review rounds", value: String(stage.iterations), provenance: files.slice(-2) },
		{ kind: "value", label: "Findings that sent the work back", value: String(blocking.length), verdict: "info", provenance: withBlocking.length > 0 ? withBlocking.slice(0, 4) : files.slice(-2) },
		{ kind: "value", label: "Verdict of the last round", value: accepted ? "accepted" : "revise", verdict: accepted ? "pass" : "fail", provenance: files.slice(-2) },
	];
	if (byOwner !== undefined) blocks.push({ kind: "value", label: "How the stage ended", value: ACCEPTED_BY_OWNER, verdict: "info", provenance: [acceptanceProvenance(byOwner)] });
	if (blocking.length > 0) {
		blocks.push({
			kind: "table",
			caption: blocking.length > 6 ? `The first 6 of ${blocking.length} blocking findings.` : "Every blocking finding and what was done about it.",
			columns: ["Critic", "Round", "Finding", "Resolution"],
			rows: blocking.slice(0, 6).map(({ review, finding }) => [review.critic, String(review.iteration), `${finding.severity}: ${clip(finding.title, 14)}`, resolution(stage, review.critic, review.iteration, finding)]),
			provenance: [...files.slice(0, 6), ...responses],
		});
	}
	const ending = byOwner !== undefined ? `; the stage was ${ACCEPTED_BY_OWNER}, not by the critics` : accepted ? "; the last round was accepted" : "; the last round was not accepted";
	const takeaway = blocking.length === 0 && byOwner === undefined ? `The critics accepted the work with ${all === 0 ? "no findings" : `${plural(all, "minor finding")} and nothing blocking`}.` : `The critics sent the work back ${plural(blocking.length, "time", "times")} in total${ending}.`;
	return generated(section, `reviews-${slug(stage.stageKey)}`, `Review of ${stage.stageKey}`, takeaway, blocks);
}

function openMinorFindings(facts: Facts): { stage: string; critic: string; finding: Finding; path: string }[] {
	return facts.reviews.flatMap((stage) => {
		const last = Math.max(...stage.reviews.map(({ review }) => review.iteration));
		return stage.reviews.filter(({ review }) => review.iteration === last).flatMap(({ review, path }) => review.findings.filter((finding) => !isBlocking(finding)).map((finding) => ({ stage: stage.stageKey, critic: review.critic, finding, path })));
	});
}

export function reviewSlides(facts: Facts): Slide[] {
	const section = "Reviews";
	if (facts.reviews.length === 0) return [unavailable(section, "reviews-none", "Independent reviews", "No critic review has been stored for any stage yet.")];
	const slides = facts.reviews.map((stage) => reviewSlide(facts, stage));
	const minor = openMinorFindings(facts);
	if (minor.length > 0) {
		const paths = [...new Set(minor.map((entry) => entry.path))];
		slides.push(
			generated(section, "reviews-open-minor", "Minor findings left open", `${plural(minor.length, "minor finding or note was", "minor findings and notes were")} recorded in the final rounds and did not block; they are yours to weigh.`, [
				{
					kind: "table",
					...(minor.length > 8 ? { caption: `The first 8 of ${minor.length}.` } : {}),
					columns: ["Stage", "Critic", "Finding"],
					rows: minor.slice(0, 8).map((entry) => [entry.stage, entry.critic, `${entry.finding.severity}: ${clip(entry.finding.title, 18)}`]),
					provenance: paths.slice(0, 6).map((path) => file(path.split("/").slice(1).join("/"), path)),
				},
			]),
		);
	}
	return slides;
}

// ── 10 How it went ─────────────────────────────────────────────────────────────────────────────────────────────

export function metricsSlides(facts: Facts): Slide[] {
	const section = "How it went";
	const all = facts.metrics;
	const stopped = facts.stoppedAttempts;
	// A stopped attempt spent money and time, so totals count it; it is not the result of a stage.
	const counted = [...all, ...stopped];
	if (counted.length === 0) return [unavailable(section, "metrics-none", "How the run went", "No stage metrics have been recorded yet (metrics/stages.jsonl is empty or missing).")];
	const source = [file("stage metrics", FILES.metrics)];
	const total = (field: MetricField) => metricTotal(counted, field);
	const acceptedBy = new Map(
		all.flatMap((metrics) => {
			const accepted = acceptedAfterEscalation(metrics.stageKey, all, facts.decisions);
			return accepted === undefined ? [] : [[metrics.stageKey, accepted] as const];
		}),
	);
	const ran = `${plural(all.length, "stage")} ran${stopped.length === 0 ? "" : ` and ${plural(stopped.length, "attempt was", "attempts were")} stopped by the owner`}`;
	const hours = total("wallMs") / 3_600_000;
	const slides: Slide[] = [
		generated(section, "metrics-totals", "The run in four numbers", `${ran}; this is what it took the models to get from the brief to this report.`, [
			{ kind: "value", label: "Review rounds in total", value: String(total("iterations")), source: { kind: "metric", field: "iterations" }, provenance: source },
			{ kind: "value", label: "Failed check runs", value: String(total("checkFailures")), source: { kind: "metric", field: "checkFailures" }, provenance: source },
			{ kind: "value", label: "Model cost", value: showMoney(total("costUsd")), unit: "USD", source: { kind: "metric", field: "costUsd" }, provenance: source },
			{ kind: "value", label: "Working time", value: hours.toFixed(2), unit: "h", source: { kind: "metric", field: "wallMs", scale: 1 / 3_600_000 }, provenance: source },
		]),
	];
	chunk(all, 10).forEach((stages, index, pages) => {
		slides.push(
			generated(section, `metrics-stages-${index + 1}`, numbered("Stage by stage", index, pages.length), "Rounds, failed checks and critic findings show where the models struggled; cost and time show what that cost.", [
				{
					kind: "table",
					columns: ["Stage", "Rounds", "Check failures", "Findings", "Tool calls", "Tool errors", "Cost (USD)", "Time", "Outcome"],
					rows: stages.map((metrics) => [
						metrics.stageKey,
						String(metrics.iterations),
						String(metricValue(metrics, "checkFailures")),
						String(metricValue(metrics, "findings")),
						String(metrics.toolCalls),
						String(metrics.toolErrors),
						showMoney(metrics.costUsd),
						showDuration(metrics.wallMs),
						acceptedBy.has(metrics.stageKey) ? "accepted by owner" : metrics.outcome,
					]),
					provenance: source,
				},
			]),
		);
	});
	const bars = (id: string, title: string, takeaway: string, caption: string, field: MetricField, unit: string, show: (value: number) => string, scale = 1): void => {
		const items = all.slice(0, 14).map((metrics) => ({ label: metrics.stageKey, value: metricValue(metrics, field) * scale, display: show(metricValue(metrics, field)) }));
		if (items.every((item) => item.value === 0)) return;
		slides.push(generated(section, id, title, takeaway, [{ kind: "bars", caption, unit, items, provenance: source }]));
	};
	const most = (field: MetricField): string => [...all].sort((a, b) => metricValue(b, field) - metricValue(a, field))[0]?.stageKey ?? "";
	bars("metrics-iterations", "Where it took more than one try", `Most review rounds: ${most("iterations")}.`, "Generator, checks and critics rounds per stage", "iterations", "rounds", String);
	bars("metrics-findings", "Where the critics found the most", `Most critic findings: ${most("findings")}.`, "Critic findings per stage, all severities", "findings", "findings", String);
	bars("metrics-cost", "Where the money went", `Most expensive stage: ${most("costUsd")}.`, "Model cost per stage", "costUsd", "USD", showMoney);
	bars("metrics-time", "Where the time went", `Longest stage: ${most("wallMs")}.`, "Working time per stage", "wallMs", "min", showDuration, 1 / 60_000);

	if (stopped.length > 0) {
		slides.push(
			generated(section, "metrics-stopped", "Attempts the owner stopped", `${plural(stopped.length, "attempt was", "attempts were")} stopped before a result; what they cost is in the totals, and they are not counted as stage results.`, [
				{ kind: "value", label: "Model cost of stopped attempts", value: showMoney(metricTotal(stopped, "costUsd")), unit: "USD", provenance: source },
				{
					kind: "table",
					caption: stopped.length > 10 ? `The first 10 of ${stopped.length} stopped attempts.` : "Every stopped attempt.",
					columns: ["Stage", "Started", "Rounds", "Tool calls", "Cost (USD)", "Time"],
					rows: stopped.slice(0, 10).map((metrics) => [metrics.stageKey, showDate(metrics.startedAt), String(metrics.iterations), String(metrics.toolCalls), showMoney(metrics.costUsd), showDuration(metrics.wallMs)]),
					provenance: source,
				},
			]),
		);
	}

	const escalated = all.filter((metrics) => metrics.outcome === "escalated" || metrics.outcome === "accepted");
	const human = facts.decisions.filter((entry) => entry.kind === "human");
	const humanBlocks: Block[] = [
		{ kind: "value", label: "Stages that had to be escalated to a person", value: String(escalated.length), verdict: escalated.length === 0 ? "pass" : "fail", provenance: source },
		{ kind: "value", label: "Human decisions in the log", value: String(human.length), provenance: facts.exists(FILES.decisions) ? [file("decision log", FILES.decisions)] : source },
		{ kind: "value", label: "Feedback items delivered to stages", value: String(total("feedbackItems")), source: { kind: "metric", field: "feedbackItems" }, provenance: source },
	];
	if (acceptedBy.size > 0) {
		humanBlocks.splice(1, 0, { kind: "value", label: `Of those, ${ACCEPTED_BY_OWNER} as they were`, value: String(acceptedBy.size), verdict: "info", provenance: [...acceptedBy.values()].slice(0, 4).map(acceptanceProvenance) });
	}
	if (facts.feedback.length > 0) {
		humanBlocks.push({
			kind: "table",
			caption: facts.feedback.length > 6 ? `The first 6 of ${facts.feedback.length} feedback items.` : "Feedback the owner left, and what became of it.",
			columns: ["ID", "On", "Said", "Status"],
			rows: facts.feedback.slice(0, 6).map(({ feedback }) => [feedback.id, feedback.target.path, clip(feedback.text, 16), feedback.resolution === undefined ? feedback.status : `${feedback.status}: ${clip(feedback.resolution.note, 10)}`]),
			provenance: facts.feedback.slice(0, 6).map(({ feedback, path }) => file(`feedback ${feedback.id}`, path)),
		});
	}
	slides.push(generated(section, "metrics-human", "How much a person had to step in", escalated.length === 0 ? "After the gate the run needed no rescue: no stage was escalated." : `${plural(escalated.length, "stage")} could not converge alone: ${escalated.map((metrics) => metrics.stageKey).join(", ")}${acceptedBy.size === 0 ? "" : `; ${acceptedBy.size === escalated.length ? "all" : acceptedBy.size} ${ACCEPTED_BY_OWNER}`}.`, humanBlocks));
	return slides;
}

// ── 11 What to check yourself ──────────────────────────────────────────────────────────────────────────────────

/** An assumption counts as confirmed when an approved gate put it to the owner and the owner did not change it. */
function unconfirmedAssumptions(facts: Facts) {
	const decision = facts.gateDecision;
	const changed = new Set((decision?.items ?? []).filter((item) => item.action === "change").map((item) => item.id));
	const presented = (facts.gatePackage?.items ?? []).filter((item) => item.kind === "assumption" && !changed.has(item.id));
	return facts.assumptions.filter((assumption) => decision?.action !== "approve" || !presented.some((item) => item.id === assumption.id || `${item.title} ${item.proposal}`.includes(assumption.id)));
}

/**
 * How each stage converged: rounds, the stall actions the harness took instead of asking a person (critics on the
 * failing state, a change of method, raised effort, an arbiter), compactions, and the earlier stages it reopened.
 */
export function convergenceSlides(facts: Facts): Slide[] {
	const section = "How it went";
	const all = facts.metrics;
	const reopened = facts.decisions.filter((entry) => entry.key.startsWith("upstream:"));
	const stalled = all.some((metrics) => (metrics.stallActions ?? 0) > 0 || (metrics.compactions ?? 0) > 0);
	if (!stalled && reopened.length === 0) return [];
	const rows = all.map((metrics) => [
		metrics.stageKey,
		String(metrics.iterations),
		String(metrics.stallActions ?? 0),
		String(metrics.compactions ?? 0),
		String(reopened.filter((entry) => entry.stageKey === metrics.stageKey).length),
		metrics.progress === undefined ? "" : clip(metrics.progress.join(" → "), 12),
	]);
	const blocks: Block[] = [
		{
			kind: "table",
			columns: ["Stage", "Rounds", "Stall actions", "Compactions", "Stages reopened", "Failing items per round"],
			rows: rows.slice(0, 14),
			provenance: [file("stage metrics", FILES.metrics), ...(reopened.length === 0 ? [] : [file("decision log", FILES.decisions)])],
		},
	];
	if (reopened.length > 0) {
		blocks.push({
			kind: "table",
			caption: reopened.length > 6 ? `The first 6 of ${reopened.length} reopenings.` : "Each reopening is a decision the asking stage logged.",
			columns: ["Decision", "Asked by", "What had to change, and why"],
			rows: reopened.slice(0, 6).map((entry) => [entry.id, entry.stageKey, clip(entry.rationale, 40)]),
			provenance: reopened.slice(0, 6).map(logEntry),
		});
	}
	return [
		generated(section, "metrics-convergence", "How the stages converged", "Rounds never run out: when a stage stopped improving, the harness brought in new information (critics, a change of method, more effort) or reopened an earlier stage, instead of asking you.", blocks),
	];
}

export function checkYourselfSlides(facts: Facts): Slide[] {
	const section = "What to check yourself";
	const slides: Slide[] = [];

	const risks = (facts.gatePackage?.items ?? []).filter((item) => item.kind === "risk");
	const failing = [...facts.checks.values()].filter((stored) => stored.result.status !== "pass").sort((a, b) => a.result.checkId.localeCompare(b.result.checkId));
	const unproven = facts.analyses.filter((summary) => summary.loadError !== undefined || summary.latest === undefined || summary.stale || summary.latest.status !== "ok" || summary.latest.assertions.some((assertion) => !assertion.pass));
	const openRows: string[][] = [];
	const openProvenance: Provenance[] = [];
	for (const risk of risks.slice(0, 5)) openRows.push(["risk accepted at the gate", clip(risk.title, 10), clip(risk.proposal, 20)]);
	if (risks.length > 0) openProvenance.push(file("gate package", FILES.gatePackage));
	for (const stored of failing.slice(0, 4)) {
		openRows.push(["check not passing", stored.result.title, clip(stored.result.summary, 20)]);
		openProvenance.push(file(`check ${stored.result.checkId}`, stored.path));
	}
	for (const summary of unproven.slice(0, 3)) {
		// A broken analysis may have lost its title, and its definition file may not exist to cite.
		const definitionPath = `analysis/${summary.definition.id}/definition.json`;
		openRows.push(["analysis not proven", analysisTitle(summary), summary.loadError !== undefined ? `could not be read: ${clip(summary.loadError, 14)}` : summary.latest === undefined ? "never run" : summary.stale ? "inputs changed since the last run" : "the last run failed"]);
		if (facts.exists(definitionPath)) openProvenance.push(file(`analysis ${summary.definition.id}`, definitionPath));
	}
	if (openRows.length > 0) {
		slides.push(
			generated(section, "check-open-risks", "Open risks", `${plural(openRows.length, "item needs", "items need")} your judgement before you rely on this board.`, [{ kind: "table", columns: ["What", "Item", "Detail"], rows: openRows, provenance: openProvenance }]),
		);
	}

	const unconfirmed = unconfirmedAssumptions(facts);
	chunk(unconfirmed.slice(0, 12), 6).forEach((assumptions, index, pages) => {
		slides.push(
			generated(section, `check-assumptions-${index + 1}`, numbered("Assumptions nobody confirmed", index, pages.length), `${plural(unconfirmed.length, "assumption was", "assumptions were")} never put to you and approved; the design is only right if they are.`, [
				{
					kind: "table",
					columns: ["ID", "Assumed", "If it is wrong"],
					rows: assumptions.map((assumption) => [assumption.id, clip(assumption.statement, 24), clip(assumption.risk, 20)]),
					provenance: [file("assumptions", FILES.assumptions), ...(facts.gateDecision === undefined ? [] : [file("gate decision", FILES.gateDecision)])],
				},
			]),
		);
	});

	const status = facts.status;
	const statusPath = facts.release !== undefined && facts.exists(`${facts.release.dir}/status-report.json`) ? `${facts.release.dir}/status-report.json` : facts.exists(FILES.libraryLock) ? FILES.libraryLock : undefined;
	if (status !== undefined && statusPath !== undefined) {
		const proven = statusRank("prototype-proven");
		const parts = status.parts.filter((part) => statusRank(part.lowest) < proven);
		if (parts.length > 0) {
			const drafts = parts.filter((part) => part.lowest === "draft").length;
			slides.push(
				generated(section, "check-library", "Parts never proven on hardware", `${plural(parts.length, "part has", "parts have")} a symbol, footprint or model that was only checked against a datasheet${drafts > 0 ? `, and ${drafts} of them not even that` : ""}: inspect the first boards closely.`, [
					{
						kind: "table",
						caption: parts.length > 10 ? `The first 10 of ${parts.length}, least proven first.` : "Least proven first.",
						columns: ["Refs", "Part", "Value", "Symbol", "Footprint", "3D model"],
						rows: [...parts]
							.sort((a, b) => statusRank(a.lowest) - statusRank(b.lowest) || a.ipn.localeCompare(b.ipn))
							.slice(0, 10)
							.map((part) => [clip(part.refs.join(", "), 5), part.ipn, part.value, part.symbol.status, part.footprint.status, part.model3d?.status ?? "none"]),
						provenance: [file(statusPath === FILES.libraryLock ? "library snapshot of this design" : "status report in the release", statusPath)],
					},
				]),
			);
		}
	}
	const unsettled = status?.unsettled ?? [];
	if (unsettled.length > 0 && statusPath !== undefined) {
		const rows = unsettled.flatMap((item) => item.checks.map((check) => [`${item.kind} ${item.name}`, check.id, clip(check.reason, 24)]));
		slides.push(
			generated(section, "check-unsettled", "Checks no datasheet could settle", `${plural(unsettled.length, "library item has", "library items have")} facts that no stored document settles; check them in person on the first board.`, [
				{
					kind: "table",
					caption: rows.length > 12 ? `The first 12 of ${rows.length}.` : "Recorded by the independent verifier.",
					columns: ["Item", "Checklist item", "Why it is open"],
					rows: rows.slice(0, 12),
					provenance: [file(statusPath === FILES.libraryLock ? "library snapshot of this design" : "status report in the release", statusPath)],
				},
			]),
		);
	}
	if (slides.length === 0) {
		slides.push(unavailable(section, "check-none", "Nothing flagged", "No open risk, unconfirmed assumption, failing check or unproven library part was found in the project files. That is a statement about the records, not a guarantee about the board."));
	}
	return slides;
}
