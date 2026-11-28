import type { FauxBrain } from "../models.js";
import { scriptedBrain } from "./script.js";
import type { Call, TranscriptView, Turn } from "./script.js";

/**
 * The scripted critics and the scripted library verifier. They work the way their briefs ask: read through the
 * read-only tools, then finish with `submit_review` / `verification_submit`. What they conclude is computed from
 * what the tools returned, not fixed in advance.
 */
const STAGE_OF_BRIEF = /stage "[^"]*" \(([a-z-]+(?::[a-z0-9-]+)?)\), iteration (\d+)/;

const accept = (summary: string): Call => ["submit_review", { verdict: "accept", summary, findings: [] }];

/** Compares the +5V tracks on the board with the width `pcb/plan.md` states. */
function routingReview(view: TranscriptView): Call {
	const planned = Number(/\+5V track is (\d+(?:\.\d+)?) mm wide/.exec(view.results("read_file").join("\n"))?.[1]);
	const widths = [...view.results("pcb_describe").join("\n").matchAll(/track \S+ w(\d+(?:\.\d+)?) /g)].map((match) => Number(match[1]));
	const narrowest = Math.min(...widths);
	if (!Number.isFinite(planned) || widths.length === 0) {
		return ["submit_review", { verdict: "revise", summary: "The +5V track could not be compared with the board plan.", findings: [{ id: "B1", severity: "major", title: "+5V track or plan not found", detail: "pcb/plan.md states no +5V track width, or the board has no +5V track." }] }];
	}
	if (narrowest + 1e-9 >= planned) return accept(`The +5V track is ${narrowest} mm wide, as pcb/plan.md states (${planned} mm); the board is fully connected.`);
	return [
		"submit_review",
		{
			verdict: "revise",
			summary: `The +5V track is ${narrowest} mm wide; pcb/plan.md states ${planned} mm.`,
			findings: [
				{
					id: "B1",
					severity: "major",
					title: "+5V track narrower than the board plan states",
					detail: `pcb/plan.md says the +5V track is ${planned} mm wide. On the board it is ${narrowest} mm. The plan is the recorded intent for the supply track; the board does not follow it and no decision records why.`,
					recommendation: `Redraw the +5V track at ${planned} mm, or log a deviation that explains the narrower width.`,
					at: [{ path: "pcb/plan.md" }, { path: "kicad/status-led-board.kicad_pcb", anchor: { kind: "net", net: "+5V" } }],
					relatesTo: ["pcb/plan.md"],
				},
			],
		},
	];
}

function criticTurns(kind: "blind" | "design-review"): (view: TranscriptView) => readonly Turn[] {
	return (view) => {
		const [, stageKey = "", iteration = "1"] = STAGE_OF_BRIEF.exec(view.briefText) ?? [];
		const stage = stageKey.split(":")[0];
		if (kind === "blind" && stage === "routing") {
			return [
				[
					["read_file", { path: "pcb/plan.md" }],
					["pcb_describe", { net: "+5V" }],
				],
				(inner) => [routingReview(inner)],
			];
		}
		if (kind === "design-review") {
			const packagePath = /- (reviews\/\S+\/package\.md) /.exec(view.briefText)?.[1] ?? "reviews/package.md";
			return [[["read_file", { path: packagePath }]], [accept(`The review package of ${stageKey} (iteration ${iteration}) cites its decision and the decision is sound for this design.`)]];
		}
		const artifact = /^- ((?:spec|concept|gate|kicad|pcb|release|report)\/[^\s*]+) — /m.exec(view.briefText)?.[1];
		const look: Call = artifact === undefined ? ["list_files", { path: stage === "release" ? "release" : "." }] : ["read_file", { path: artifact }];
		return [[look], [accept(`The artifacts of ${stageKey} (iteration ${iteration}) meet the stage requirement and the specification.`)]];
	};
}

export const blindCritic: FauxBrain = scriptedBrain(criticTurns("blind"));
export const designReviewCritic: FauxBrain = scriptedBrain(criticTurns("design-review"));
export const reportCritic: FauxBrain = scriptedBrain(() => [[["report_get", {}]], [accept("The report follows the project files; every generated number carries its source.")]]);

/**
 * The library verifier: reads the dossier, opens the datasheet when the checklist needs one, and submits one
 * check per checklist id against the content hash it was shown.
 */
export const libraryVerifier: FauxBrain = scriptedBrain((view) => {
	const brief = view.briefText;
	const [, kind = "", name = ""] = /^# (symbol|footprint|model3d) (\S+)$/m.exec(brief) ?? [];
	const contentHash = /^Content hash: (\S+)$/m.exec(brief)?.[1] ?? "";
	const checklist = [...brief.matchAll(/^- (\S+) \[(needs a datasheet page|no datasheet needed)\]/gm)].map((match) => ({ id: match[1] as string, needsDatasheet: match[2] === "needs a datasheet page" }));
	const datasheet = /^- document (.+?)(?: \(sha256 ([0-9a-f]+)\))?$/m.exec(brief);
	const needsDatasheet = checklist.some((entry) => entry.needsDatasheet);
	const submit: Call = [
		"verification_submit",
		{
			kind,
			name,
			contentHash,
			...(needsDatasheet && datasheet !== null ? { datasheet: { document: datasheet[1], ...(datasheet[2] === undefined ? {} : { sha256: datasheet[2] }) } } : {}),
			checks: checklist.map((entry) =>
				entry.needsDatasheet
					? { id: entry.id, expected: "As the DEMO datasheet states on page 1 (pin table, dimensions, land pattern).", observed: "The extracted facts of the library item agree with it.", pass: true, page: 1, locator: "DEMO datasheet, page 1" }
					: { id: entry.id, expected: "As the house style and the checklist require.", observed: "The dossier's facts and lint result show it.", pass: true },
			),
			notes: "Checked by the demo's scripted verifier against the fictitious DEMO datasheet.",
		},
	];
	const read: Turn[] = needsDatasheet && datasheet !== null ? [[["datasheet_read", { document: datasheet[1] }]]] : [];
	return [[["verification_dossier", { kind, name }]], ...read, [submit]];
});
