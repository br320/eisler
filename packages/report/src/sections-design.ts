import { RELEASE_STATUSES, statusRank } from "@eisler/contracts";
import type { AnalysisSummary, BomLine, DecisionEntry, SourceRef } from "@eisler/contracts";
import { FILES } from "./facts.js";
import type { Facts } from "./facts.js";
import { clip, plural, showDate, showMoney, showNumber, showQuantity } from "./format.js";
import { analysisTitle, chunk, file, generated, numbered, unavailable } from "./slides.js";
import type { Block, Provenance, Slide, Verdict } from "./types.js";

// ── 1 The brief ────────────────────────────────────────────────────────────────────────────────────────────────

export function briefSlides(facts: Facts): Slide[] {
	const section = "The brief";
	const slides: Slide[] = [];
	if (facts.brief !== undefined && facts.brief.trim() !== "") {
		slides.push(
			generated(section, "brief", facts.record?.name ?? facts.project.slug, "This is what was asked for, in the owner's own words.", [
				{ kind: "text", markdown: `> ${clip(facts.brief, 80)}` },
				{ kind: "link", label: "The brief as written", ref: { path: FILES.brief } },
			]),
		);
	}
	chunk(facts.features, 6).forEach((features, index, all) => {
		slides.push(
			generated(section, `brief-spec-${index + 1}`, numbered("What the brief was read as", index, all.length), `The brief became a written specification with ${plural(facts.features.length, "feature")} to design.`, [
				{ kind: "steps", items: features.map((feature) => ({ title: feature.title, detail: clip(feature.summary, 18) })) },
				...(facts.exists(FILES.spec) ? [{ kind: "link", label: "The derived specification", ref: { path: FILES.spec } } as const] : []),
			]),
		);
	});
	chunk(facts.assumptions, 5).forEach((assumptions, index, all) => {
		slides.push(
			generated(section, `brief-assumptions-${index + 1}`, numbered("Assumptions made", index, all.length), `Where the brief was silent, ${plural(facts.assumptions.length, "assumption was", "assumptions were")} recorded instead of guessed quietly.`, [
				{
					kind: "table",
					columns: ["ID", "Assumed", "Because", "If it is wrong"],
					rows: assumptions.map((assumption) => [assumption.id, clip(assumption.statement, 22), clip(assumption.basis, 16), clip(assumption.risk, 16)]),
					provenance: [file("assumptions", FILES.assumptions)],
				},
			]),
		);
	});
	if (facts.questions.length > 0) {
		slides.push(
			generated(section, "brief-questions", "Questions asked at intake", "Each question came with the answer that would be assumed, so nothing waited on a reply.", [
				{
					kind: "table",
					columns: ["Question", "Assumed unless told otherwise", "Owner's answer"],
					rows: facts.questions.slice(0, 6).map((question) => [clip(question.question, 24), clip(question.default, 18), question.answer === undefined ? "not answered" : clip(question.answer, 18)]),
					provenance: [file("intake questions", FILES.questions)],
				},
			]),
		);
	}
	slides.push(gateSlide(facts));
	return slides;
}

/** Human decisions the harness logs when the owner redirects the concept at the gate (stage key `gate`). */
function gateRedirects(facts: Facts): DecisionEntry[] {
	return facts.decisions.filter((entry) => entry.kind === "human" && entry.stageKey === "gate" && entry.key.startsWith("gate:"));
}

/**
 * Feedback given at the gate. A feedback file does not say where the run was when it was posted, so this takes
 * what the files can show: a comment on a file under `gate/`, or one posted between the time the current gate
 * package was presented and the time the owner decided.
 */
function gateFeedback(facts: Facts): Facts["feedback"] {
	const presented = Date.parse(facts.gatePackage?.createdAt ?? "");
	const decided = Date.parse(facts.gateDecision?.decidedAt ?? "");
	return facts.feedback.filter(({ feedback }) => {
		const posted = Date.parse(feedback.createdAt);
		return feedback.target.path.startsWith("gate/") || (posted >= presented && posted <= decided);
	});
}

/** One table of everything the owner said at the gate besides the decision itself: earlier redirects and comments. */
function gateInput(facts: Facts): Block | undefined {
	const redirects = gateRedirects(facts).slice(-4);
	const feedback = gateFeedback(facts);
	if (redirects.length === 0 && feedback.length === 0) return undefined;
	const shown = feedback.slice(0, 6);
	return {
		kind: "table",
		caption: feedback.length > shown.length ? `Earlier rounds and the first ${shown.length} of ${feedback.length} comments given at the gate.` : "What the owner said at the gate besides the decision: earlier rounds and comments.",
		columns: ["What", "Said", "What became of it"],
		rows: [
			// The first line of the logged text only repeats the title; the owner's note and item changes follow it.
			...redirects.map((entry) => [clip(entry.title, 8), clip(entry.decision.split("\n").slice(1).join("; ") || "no note given", 26), "concept reworked and presented again"]),
			...shown.map(({ feedback: item }) => [`${item.id} on ${item.target.path}`, clip(item.text, 22), item.resolution === undefined ? item.status : `${item.status}: ${clip(item.resolution.note, 12)}`]),
		],
		provenance: [...redirects.map((entry) => file(`decision log, ${entry.id}`, FILES.decisions, { kind: "text", quote: entry.id })), ...shown.map(({ feedback: item, path }) => file(`feedback ${item.id}`, path))],
	};
}

function gateSlide(facts: Facts): Slide {
	const section = "The brief";
	const decision = facts.gateDecision;
	if (decision === undefined) {
		return unavailable(section, "brief-gate", "The owner's gate decision", facts.gatePackage === undefined ? "No gate package exists yet: the concept has not been presented for approval." : "The concept was presented at the gate, and no decision has been recorded yet.");
	}
	const decisionFile = file("gate decision", FILES.gateDecision);
	const overrides = new Map((decision.items ?? []).map((item) => [item.id, item]));
	const items = facts.gatePackage?.items ?? [];
	const changed = [...overrides.values()].filter((item) => item.action === "change").length;
	const blocks: Block[] = [
		{ kind: "value", label: "Owner's decision", value: decision.action === "approve" ? "Approved" : "Redirected", provenance: [decisionFile] },
		{ kind: "value", label: "Gate round", value: String(decision.round), source: { kind: "json", path: FILES.gateDecision, pointer: "/round" }, provenance: [decisionFile] },
		{ kind: "value", label: decision.decidedBy === undefined ? "Decided on" : `Decided by ${decision.decidedBy} on`, value: showDate(decision.decidedAt) || "not recorded", provenance: [decisionFile] },
	];
	if (decision.note !== undefined && decision.note.trim() !== "") blocks.push({ kind: "text", markdown: `> ${clip(decision.note, 50)}` });
	if (items.length > 0) {
		blocks.push({
			kind: "table",
			caption: items.length > 7 ? `The first 7 of ${items.length} items put to the owner.` : "What was put to the owner.",
			columns: ["Item", "Proposal", "Outcome"],
			rows: items.slice(0, 7).map((item) => {
				const override = overrides.get(item.id);
				const outcome = override?.action === "change" ? `changed${override.note === undefined ? "" : `: ${clip(override.note, 14)}`}` : decision.action === "approve" ? "approved as proposed" : "not changed";
				return [clip(item.title, 10), clip(item.proposal, 20), outcome];
			}),
			provenance: [file("gate package", FILES.gatePackage), decisionFile],
		});
	}
	const input = gateInput(facts);
	if (input !== undefined) blocks.push(input);
	const earlier = decision.round > 1 ? ` in round ${decision.round}, after sending it back ${decision.round === 2 ? "once" : `${decision.round - 1} times`}` : "";
	const takeaway = decision.action === "approve" ? `The owner approved the concept${earlier}${changed > 0 ? ` with ${plural(changed, "change")}` : ""}; from here the design ran without further approval.` : `The owner sent the concept back with changes${decision.round > 1 ? ` (round ${decision.round})` : ""}.`;
	return generated(section, "brief-gate", decision.round > 1 ? "The human decision at the gate" : "The one human decision", takeaway, blocks);
}

// ── 2 Concept ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The first line of a markdown file that is prose: not a heading, list marker, rule, table or code fence. */
function summaryLine(markdown: string): string | undefined {
	return markdown
		.split("\n")
		.map((line) => line.trim())
		.find((line) => line !== "" && !/^(#|[-*+] |\d+\. |```|~~~|\||>|---|===)/.test(line));
}

export async function conceptSlides(facts: Facts): Promise<Slide[]> {
	const section = "Concept";
	const slides: Slide[] = [];
	if (facts.exists(FILES.blockDiagram)) {
		slides.push(
			generated(section, "concept-system", "How the system fits together", "The whole design as blocks, before any part was chosen.", [
				{ kind: "figure", src: FILES.blockDiagram, caption: "System block diagram", provenance: [file("block diagram source", FILES.blockDiagram)] },
			]),
		);
	}
	for (const feature of facts.features) {
		const dir = `concept/${feature.id}`;
		const proposal = await facts.text(`${dir}/proposal.md`);
		const components = facts.components.get(feature.id) ?? [];
		const summary = (proposal === undefined ? undefined : summaryLine(proposal)) ?? feature.summary;
		const blocks: Block[] = [{ kind: "text", markdown: clip(summary, 45) }];
		if (facts.exists(`${dir}/block-diagram.mmd`)) {
			blocks.push({ kind: "figure", src: `${dir}/block-diagram.mmd`, caption: `${feature.title}: block diagram`, provenance: [file("block diagram source", `${dir}/block-diagram.mmd`)] });
		}
		if (components.length > 0) {
			blocks.push({
				kind: "table",
				caption: components.length > 6 ? `The first 6 of ${components.length} core components.` : "Core components.",
				columns: ["Role", "Qty", "Part", "Why this one"],
				rows: components.slice(0, 6).map((component) => [clip(component.role, 8), String(component.quantity), component.ipn, clip(component.reason, 18)]),
				provenance: [file("core components", `${dir}/components.json`)],
			});
		}
		if (proposal !== undefined) blocks.push({ kind: "link", label: "The full proposal", ref: { path: `${dir}/proposal.md` } });
		slides.push(generated(section, `concept-feature-${feature.id}`, feature.title, clip(feature.summary, 28), blocks));
	}
	if (slides.length === 0) slides.push(unavailable(section, "concept-none", "Concept", "No concept files exist yet: neither a system block diagram nor a feature list has been written."));
	return slides;
}

// ── 3 Parts and cost ───────────────────────────────────────────────────────────────────────────────────────────

const extended = (line: BomLine): number => (line.unitPrice ?? 0) * line.quantity;

function bomSlides(facts: Facts): Slide[] {
	const section = "Parts and cost";
	if (facts.bom === undefined) return [unavailable(section, "parts-cost", "Parts and cost", "No bill of materials exists yet (neither concept/bom.json nor a release BOM).")];
	const { bom, path } = facts.bom;
	const bomFile = file(path.startsWith("release/") ? "released BOM" : "concept BOM", path);
	const pointer = (name: string) => ({ kind: "json" as const, path, pointer: `/totals/${name}` });
	const currency = bom.totals.currency ?? "";
	const cost: Block[] = [];
	if (bom.totals.unitCost !== undefined) {
		cost.push({ kind: "value", label: `Parts cost per board at ${plural(bom.quantityBuilt, "board")}`, value: showMoney(bom.totals.unitCost), unit: currency, source: pointer("unitCost"), provenance: [bomFile] });
	}
	cost.push(
		{ kind: "value", label: "Lines on the bill of materials", value: String(bom.totals.lineCount), source: pointer("lineCount"), provenance: [bomFile] },
		{ kind: "value", label: "Parts created for this project", value: String(bom.totals.newParts), source: pointer("newParts"), provenance: [bomFile] },
		{ kind: "value", label: "Parts reused from the library", value: String(bom.totals.reusedParts), source: pointer("reusedParts"), provenance: [bomFile] },
	);
	const unpriced = bom.lines.filter((line) => line.unitPrice === undefined).length;
	const costTakeaway = bom.totals.unitCost === undefined ? "No total cost can be stated yet: the bill of materials carries no priced total." : `The parts for one board cost ${showMoney(bom.totals.unitCost)} ${currency}${unpriced > 0 ? `, with ${plural(unpriced, "line")} still unpriced` : ", and every price has stored evidence behind it"}.`;
	const slides = [generated(section, "parts-cost", "What the parts cost", costTakeaway, cost)];

	const ranked = [...bom.lines].sort((a, b) => extended(b) - extended(a) || a.ipn.localeCompare(b.ipn));
	const pages = chunk(ranked.slice(0, 16), 8);
	pages.forEach((lines, index) => {
		const evidence: Provenance[] = lines.flatMap((line) => (line.offerEvidence === undefined ? [] : [file(`${line.mpn} price, ${line.distributor ?? "offer"}, retrieved ${showDate(line.priceSeenAt)}`, `library:evidence/${line.offerEvidence}.json`)]));
		slides.push(
			generated(section, `parts-bom-${index + 1}`, numbered("Where the money goes", index, pages.length), ranked.length > 16 ? `The 16 most expensive of ${ranked.length} lines; each price names the stored page it was read from.` : "Every line, most expensive first; each price names the stored page it was read from.", [
				{
					kind: "table",
					columns: ["Part", "Manufacturer part", "Qty", `Unit price${currency === "" ? "" : ` (${currency})`}`, "Seen at", "On", "Evidence"],
					rows: lines.map((line) => [line.ipn, clip(`${line.manufacturer} ${line.mpn}`, 6), String(line.quantity), line.unitPrice === undefined ? "no offer" : showMoney(line.unitPrice), line.distributor ?? "", showDate(line.priceSeenAt), line.offerEvidence ?? "none"]),
					provenance: [bomFile, ...evidence],
				},
				{ kind: "link", label: "The full bill of materials", ref: { path } },
			]),
		);
	});
	return slides;
}

function analysisState(summary: AnalysisSummary | undefined): { text: string; verdict: Verdict } {
	if (summary === undefined) return { text: "not defined", verdict: "fail" };
	if (summary.loadError !== undefined) return { text: "could not be read", verdict: "fail" };
	const run = summary.latest;
	if (run === undefined) return { text: "never run", verdict: "fail" };
	if (run.status !== "ok") return { text: run.status === "error" ? "could not run" : "failed", verdict: "fail" };
	if (run.assertions.some((assertion) => !assertion.pass)) return { text: "assertion failed", verdict: "fail" };
	if (summary.stale) return { text: "stale: inputs changed since the run", verdict: "fail" };
	return { text: "pass", verdict: "pass" };
}

function budgetSlide(facts: Facts): Slide[] {
	const budgets = facts.budgets;
	if (budgets === undefined) return [];
	const budgetFile = file("budgets", FILES.budgets);
	const pointer = (path: string) => ({ kind: "json" as const, path: FILES.budgets, pointer: path });
	const { cost, area, thermal } = budgets;
	const costOk = cost.targetUnit === undefined ? undefined : cost.estimatedUnit <= cost.targetUnit;
	const areaOk = area.requiredMm2 <= area.availableMm2;
	const blocks: Block[] = [
		{
			kind: "value",
			label: `Estimated cost per board at ${plural(cost.quantity, "board")}${cost.targetUnit === undefined ? " · the brief set no target" : ` · target ${showMoney(cost.targetUnit)} ${cost.currency}`}`,
			value: showMoney(cost.estimatedUnit),
			unit: cost.currency,
			verdict: costOk === undefined ? "info" : costOk ? "pass" : "fail",
			source: pointer("/cost/estimatedUnit"),
			provenance: [budgetFile],
		},
		{ kind: "value", label: `Board area needed · ${showNumber(area.availableMm2)} mm² available`, value: showNumber(area.requiredMm2), unit: "mm²", verdict: areaOk ? "pass" : "fail", source: pointer("/area/requiredMm2"), provenance: [budgetFile] },
		{ kind: "value", label: "Ambient temperature assumed", value: showNumber(thermal.ambientC), unit: "°C", verdict: "info", source: pointer("/thermal/ambientC"), provenance: [budgetFile] },
	];
	if (thermal.analyses.length > 0) {
		const byId = new Map(facts.analyses.map((summary) => [summary.definition.id, summary]));
		blocks.push({
			kind: "table",
			caption: "Thermal estimates the budget rests on.",
			columns: ["Analysis", "Result"],
			rows: thermal.analyses.slice(0, 6).map((id) => {
				const summary = byId.get(id);
				return [summary === undefined ? id : analysisTitle(summary), analysisState(summary).text];
			}),
			provenance: [budgetFile, ...thermal.analyses.slice(0, 6).flatMap((id) => (byId.has(id) && facts.exists(`analysis/${id}/definition.json`) ? [file(`analysis ${id}`, `analysis/${id}/definition.json`)] : []))],
		});
	}
	blocks.push({ kind: "text", markdown: `Area estimate: ${clip(area.basis, 30)}` });
	const fits = areaOk && costOk !== false;
	return [generated("Parts and cost", "parts-budgets", "Does it fit the budget?", fits ? "Cost and board area are inside what the brief allows." : "At least one budget is exceeded; see the marked value.", blocks)];
}

function libraryStatusSlides(facts: Facts): Slide[] {
	const section = "Parts and cost";
	const title = "How proven are the library parts?";
	if (facts.status === undefined) {
		return [unavailable(section, "parts-library-status", title, `The library status of this design could not be read${facts.statusError === undefined ? "." : `: ${clip(facts.statusError, 40)}`}`)];
	}
	const releaseReport = facts.release === undefined ? undefined : `${facts.release.dir}/status-report.json`;
	const sourcePath = releaseReport !== undefined && facts.exists(releaseReport) ? releaseReport : facts.exists(FILES.libraryLock) ? FILES.libraryLock : undefined;
	if (sourcePath === undefined) return [unavailable(section, "parts-library-status", title, "The design has no library snapshot yet (kicad/lib/lock.json), so there is no symbol, footprint or model to report on.")];
	const status = facts.status;
	const source = [file(sourcePath === FILES.libraryLock ? "library snapshot of this design" : "status report in the release", sourcePath)];
	const minimum = facts.deps.minimumStatus ?? "datasheet-verified";
	const below = status.parts.filter((part) => statusRank(part.lowest) < statusRank(minimum));
	const otherBelow = status.otherItems.filter((item) => statusRank(item.status) < statusRank(minimum));
	const blocks: Block[] = [
		{ kind: "value", label: "Lowest status of anything used", value: status.overall, verdict: statusRank(status.overall) >= statusRank(minimum) ? "pass" : "fail", provenance: source },
		{ kind: "bars", caption: "Symbols, footprints and 3D models used, by release status", unit: "items", items: RELEASE_STATUSES.map((name) => ({ label: name, value: status.counts[name] ?? 0 })), provenance: source },
	];
	if (below.length > 0) {
		blocks.push({
			kind: "table",
			caption: `Parts below the release minimum (${minimum})${below.length > 6 ? `: the first 6 of ${below.length}` : ""}.`,
			columns: ["Refs", "Part", "Value", "Lowest status"],
			rows: below.slice(0, 6).map((part) => [clip(part.refs.join(", "), 6), part.ipn, part.value, part.lowest]),
			provenance: source,
		});
	}
	if (status.otherItems.length > 0) {
		blocks.push({
			kind: "table",
			caption: `Items that belong to no part (power symbols, flags)${status.otherItems.length > 6 ? `: the first 6 of ${status.otherItems.length}` : ""}.`,
			columns: ["Item", "Kind", "Status"],
			rows: status.otherItems.slice(0, 6).map((item) => [item.name, item.kind, item.status]),
			provenance: source,
		});
	}
	const short = below.length + otherBelow.length;
	const takeaway = short === 0 ? `Everything the design uses is at least ${minimum}.` : `${plural(short, "item is", "items are")} below the release minimum of ${minimum}.`;
	return [generated(section, "parts-library-status", title, takeaway, blocks)];
}

export function partsSlides(facts: Facts): Slide[] {
	return [...bomSlides(facts), ...budgetSlide(facts), ...libraryStatusSlides(facts)];
}

// ── 4 Proof ────────────────────────────────────────────────────────────────────────────────────────────────────

function datasheetProvenance(summary: AnalysisSummary): Provenance[] {
	const refs: SourceRef[] = [];
	for (const input of Object.values(summary.definition.inputs)) if (typeof input.source === "object") refs.push(input.source);
	refs.push(...(summary.latest?.sources ?? []));
	const seen = new Set<string>();
	const provenance: Provenance[] = [];
	for (const ref of refs) {
		const key = `${ref.document}#${ref.page ?? ""}#${ref.locator ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const name = ref.document.split("/").pop() ?? ref.document;
		provenance.push({ label: `${name}${ref.page === undefined ? "" : `, p. ${ref.page}`}${ref.locator === undefined ? "" : `, ${ref.locator}`}`, ref });
	}
	return provenance.slice(0, 4);
}

function proofSlide(facts: Facts, summary: AnalysisSummary): Slide {
	const section = "Proof";
	const { definition, latest } = summary;
	const dir = `analysis/${definition.id}`;
	if (summary.loadError !== undefined) {
		// Shown, never left out: a reader must not take a missing proof slide for "nothing needed proving".
		const stored = facts.exists(`${dir}/definition.json`) ? [{ kind: "link", label: "The analysis definition as stored", ref: { path: `${dir}/definition.json` } } as const] : [];
		return generated(section, `proof-${definition.id}`, analysisTitle(summary), "This analysis could not be read, so what it was meant to prove is not proven.", [
			{ kind: "text", markdown: `The analysis in \`${dir}/\` could not be read: ${clip(summary.loadError, 60)}` },
			...stored,
		]);
	}
	const inputs = file("inputs and their sources", `${dir}/definition.json`);
	const script = facts.exists(`${dir}/${definition.entry}`) ? [file(`script ${definition.entry}`, `${dir}/${definition.entry}`)] : [];
	const purpose: Block = { kind: "text", markdown: clip(definition.purpose, 45) };
	if (latest === undefined) {
		return generated(section, `proof-${definition.id}`, definition.title, "This analysis was defined and never run, so it proves nothing yet.", [purpose, { kind: "link", label: "The analysis definition", ref: { path: `${dir}/definition.json` } }]);
	}
	const runDir = `${dir}/runs/${latest.runId}`;
	const run = file(`run ${latest.runId.split("-")[0]}`, `${runDir}/result.json`);
	const provenance = [run, ...script, inputs, ...datasheetProvenance(summary)];
	const blocks: Block[] = [purpose];
	for (const output of latest.outputs.slice(0, 2)) {
		blocks.push({
			kind: "value",
			label: output.description ?? output.name,
			value: showQuantity(output.value),
			...(output.unit === undefined ? {} : { unit: output.unit }),
			verdict: "info",
			source: { kind: "analysis-output", analysisId: definition.id, runId: latest.runId, name: output.name },
			provenance,
		});
	}
	if (latest.assertions.length > 0) {
		blocks.push({
			kind: "table",
			caption: latest.assertions.length > 6 ? `The first 6 of ${latest.assertions.length} assertions.` : "What the analysis asserts about the design.",
			columns: ["Must hold", "Actual", "Limit", "Result"],
			rows: latest.assertions.slice(0, 6).map((assertion) => [clip(assertion.description, 16), showQuantity(assertion.actual), assertion.limit, assertion.pass ? "pass" : "fail"]),
			provenance: [run, inputs],
		});
	}
	const chart = latest.series.find((series) => series.plot !== undefined);
	if (chart?.plot !== undefined) blocks.push({ kind: "figure", src: `${runDir}/${chart.plot}`, caption: chart.title, provenance: [run, file("chart data", `${runDir}/${chart.data}`), ...script] });
	if (latest.outputs.length > 2 && blocks.length < 5) {
		blocks.push({
			kind: "table",
			caption: "Further outputs of the same run.",
			columns: ["Quantity", "Value", "Unit"],
			rows: latest.outputs.slice(2, 10).map((output) => [output.description ?? output.name, showQuantity(output.value), output.unit ?? ""]),
			provenance: [run],
		});
	}
	blocks.push({ kind: "link", label: "Open the analysis: inputs, script, every run", ref: { path: `${dir}/definition.json` } });
	const state = analysisState(summary);
	const passed = latest.assertions.filter((assertion) => assertion.pass).length;
	const takeaway =
		state.verdict === "pass"
			? latest.assertions.length === 0
				? "The run completed; it states results and makes no pass/fail assertion."
				: `${passed === 1 ? "The one assertion holds" : passed === 2 ? "Both assertions hold" : `All ${passed} assertions hold`} for the design revision the run was made against.`
			: `Not proven: ${state.text}.`;
	return generated(section, `proof-${definition.id}`, definition.title, takeaway, blocks);
}

export function proofSlides(facts: Facts): Slide[] {
	if (facts.analyses.length === 0) return [unavailable("Proof", "proof-none", "Calculations and simulations", "No analysis has been defined for this project, so no result on these slides rests on a calculation or simulation.")];
	return facts.analyses.map((summary) => proofSlide(facts, summary));
}
