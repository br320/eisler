import type { ReactNode } from "react";
import type { RoundClass, StageProgress, StallAction } from "@eisler/contracts";
import { Badge, cx, type IconName, type StatusLook } from "./ui.js";

/*
 * How a stage moves from round to round (`StageProgress`, docs/reviews/context-and-progress-rules.md Part B), in
 * words: the figure, the best round, the class of the latest round and what the harness did about a stall.
 */

interface Described extends StatusLook {
	/** The sentence behind the short label, for its tooltip. */
	readonly detail: string;
}

export const ROUND_CLASS: Readonly<Record<RoundClass, Described>> = {
	first: { tone: "neutral", icon: "circle", label: "first round", detail: "Nothing to compare with yet" },
	improving: { tone: "ok", icon: "down", label: "improving", detail: "The best figure fell by at least max(1, 5 %) in the latest round" },
	frozen: { tone: "warning", icon: "equal", label: "flat: nothing changed", detail: "None of the items it must fix changed in the latest round" },
	churning: { tone: "warning", icon: "cycle", label: "flat: churning", detail: "Items were fixed and others broke in the latest round, with no net gain" },
	slow: { tone: "warning", icon: "equal", label: "flat: slow", detail: "The latest round gained less than max(1, 5 %) of the best" },
	"gave-up": { tone: "warning", icon: "alert", label: "no change made", detail: "The stage's files did not change at all in the latest round" },
	regressed: { tone: "warning", icon: "up", label: "worse than the best", detail: "More than the best so far; allowed when a move makes later progress possible" },
};

const STALL_LOOK: Readonly<Partial<Record<StallAction, { readonly icon: IconName; readonly label: string; readonly detail: string }>>> = {
	critics: {
		icon: "review",
		label: "critics diagnosing",
		detail: "The critics review the failing state to find why progress stopped; the generator then continues from a fresh context with what they found",
	},
	"change-method": {
		icon: "wrench",
		label: "change of method",
		detail: "The generator must take a different approach to what stayed open: a simulation instead of a hand model, a circuit or layout change, or a recorded deviation",
	},
	effort: { icon: "gauge", label: "effort raised", detail: "The generator's thinking level was raised for the next rounds" },
	arbitrate: { icon: "scale", label: "arbitration", detail: "An independent arbiter rules on an issue that stayed open for three rounds; the ruling binds generator and critics" },
	upstream: { icon: "back", label: "reopened an earlier stage", detail: "An earlier stage was reopened with this stage's request; this stage resumes after it" },
};

/** The chip of a stall action, or undefined for `continue` and `pass`. `reopened`: the stage an upstream action reopened. */
export function stallLook(action: StallAction, reopened?: string): { icon: IconName; label: string; detail: string } | undefined {
	const look = STALL_LOOK[action];
	if (look === undefined || action !== "upstream" || reopened === undefined) return look;
	return { ...look, label: `reopened ${reopened}` };
}

/** "Placement" → "placement" inside a sentence; a title that starts with an abbreviation ("PCB setup") stays. */
export function inSentence(title: string): string {
	return /^[A-Z][a-z]/.test(title) ? `${title[0]?.toLowerCase() ?? ""}${title.slice(1)}` : title;
}

/** "67 failing check items", "1 open blocking issue". */
export function figureLabel(kind: StageProgress["kind"], count: number): string {
	const plural = count === 1 ? "" : "s";
	return kind === "checkpoint" ? `${count} failing check item${plural}` : `${count} open blocking issue${plural}`;
}

const SERIES_TITLE: Readonly<Record<StageProgress["kind"], string>> = { checkpoint: "Failing check items", review: "Open blocking issues" };

/**
 * The round number of each history entry, or undefined when the history cannot be placed. The harness moves
 * `bestIteration` only when the figure falls below the best, so the first entry equal to `best` is that round; the
 * last entry must then be the current round or the one before it (a round in progress has no figure yet).
 */
export function historyRounds(progress: StageProgress, iteration: number): number[] | undefined {
	const at = progress.history.indexOf(progress.best);
	if (at === -1) return undefined;
	const first = progress.bestIteration - at;
	const last = first + progress.history.length - 1;
	if (first < 1 || last > iteration || last < iteration - 1) return undefined;
	return progress.history.map((_, index) => first + index);
}

/** `pad` leaves room for the end dot (radius 4) and its 2-px ring. */
const SPARK = { width: 88, height: 26, pad: 6 } as const;

/**
 * A one-series line of a figure per round, oldest first, on a zero baseline (the figure a stage drives to zero). The
 * latest value is the accent dot; the best earlier one is a ring. Each round has a hover target with its value; the
 * whole series is the image's accessible name, so nothing depends on the drawing.
 */
export function Sparkline({ values, label, pointLabel, className }: { values: readonly number[]; label: string; pointLabel: (value: number, index: number) => string; className?: string }): ReactNode {
	if (values.length === 0) return null;
	const { width, height, pad } = SPARK;
	const max = Math.max(...values, 1);
	const last = values.length - 1;
	const x = (index: number): number => (last === 0 ? width / 2 : pad + (index * (width - 2 * pad)) / last);
	const y = (value: number): number => pad + (height - 2 * pad) * (1 - value / max);
	const best = Math.min(...values);
	const bestAt = values.indexOf(best);
	const final = values[last] ?? 0;
	return (
		<svg className={cx("spark", className)} viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={label}>
			<line className="spark__base" x1={pad} x2={width - pad} y1={height - pad} y2={height - pad} />
			{last > 0 ? <polyline className="spark__line" points={values.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`).join(" ")} /> : null}
			{bestAt !== last && best < final ? <circle className="spark__best" cx={x(bestAt)} cy={y(best)} r={3} /> : null}
			<circle className="spark__now" cx={x(last)} cy={y(final)} r={4} />
			{values.map((value, index) => {
				const from = index === 0 ? 0 : (x(index - 1) + x(index)) / 2;
				const to = index === last ? width : (x(index) + x(index + 1)) / 2;
				return (
					<rect key={index} className="spark__hit" x={from} y={0} width={Math.max(0, to - from)} height={height}>
						<title>{pointLabel(value, index)}</title>
					</rect>
				);
			})}
		</svg>
	);
}

/** The sparkline of a stage's figure per round, labelled with round numbers when they can be placed. */
export function ProgressSparkline({ progress, rounds, attemptLabel = "of this attempt" }: { progress: Pick<StageProgress, "kind" | "history">; rounds?: readonly number[]; attemptLabel?: string }): ReactNode {
	const round = (index: number): string => {
		const number = rounds?.[index];
		return number === undefined ? `Round ${index + 1} ${attemptLabel}` : `Round ${number}`;
	};
	return (
		<Sparkline
			values={progress.history}
			label={`${SERIES_TITLE[progress.kind]} per round, oldest first: ${progress.history.join(", ")}`}
			pointLabel={(value, index) => `${round(index)}: ${figureLabel(progress.kind, value)}`}
		/>
	);
}

/**
 * One line under a stage's title: the figure after the latest round, the best round, a sparkline of the rounds, the
 * class of the latest round and the stall action the harness took. `reopened`: the title of the stage an upstream
 * action reopened, when known.
 */
export function StageProgressLine({ progress, iteration, reopened }: { progress: StageProgress; iteration: number; reopened?: string }): ReactNode {
	const rounds = historyRounds(progress, iteration);
	// A class a newer harness added is shown by its name.
	const roundClass: Described = ROUND_CLASS[progress.class] ?? { tone: "neutral", icon: "dot", label: progress.class, detail: progress.class };
	const action = stallLook(progress.action, reopened);
	const flat = progress.flatRounds > 0 ? ` ${progress.flatRounds} round${progress.flatRounds === 1 ? "" : "s"} without improvement.` : "";
	const steps = progress.injections > 0 ? ` ${progress.injections} new-information step${progress.injections === 1 ? "" : "s"} since the last improving round.` : "";
	return (
		<div className="stage__progress" data-progress-kind={progress.kind}>
			<ProgressSparkline progress={progress} rounds={rounds} />
			<span className="stage__figure">{figureLabel(progress.kind, progress.defects)}</span>
			<span className="ev-muted stage__best">{progress.best < progress.defects ? `best ${progress.best} in round ${progress.bestIteration}` : `best so far (round ${progress.bestIteration})`}</span>
			{progress.class === "first" ? null : (
				<Badge tone={roundClass.tone} icon={roundClass.icon} title={`${roundClass.detail}.${flat}`}>
					{roundClass.label}
				</Badge>
			)}
			{action ? (
				<Badge tone="accent" icon={action.icon} title={`What the harness did about the stall: ${action.detail}.${steps}`}>
					{action.label}
				</Badge>
			) : null}
		</div>
	);
}
