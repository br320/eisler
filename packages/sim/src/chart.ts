/**
 * Standalone SVG line charts. No external fonts, scripts or stylesheets, so a chart renders the same offline on the
 * Pi, inside the report and in the web UI. Light colours are written as presentation attributes (every rasteriser
 * honours them); a `prefers-color-scheme: dark` rule overrides them where CSS is supported.
 */

export interface Axis {
	readonly label: string;
	readonly unit?: string;
	readonly scale?: "linear" | "log";
}

export interface ChartSeries {
	readonly title: string;
	readonly x: Axis;
	readonly y: Axis;
	readonly lines: readonly { readonly name: string; readonly points: readonly (readonly [number, number])[] }[];
}

const WIDTH = 720;
const HEIGHT = 420;
const MARGIN = { left: 72, right: 24, bottom: 52 };
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const CHAR_WIDTH = 6.6; // average glyph advance at 12 px, used only to lay out the legend
const MAX_POINTS_PER_LINE = 1500;

/** Categorical colours in fixed order (light, dark); validated for colour-vision-deficiency separation. */
const SERIES_COLOURS: readonly (readonly [string, string])[] = [
	["#257de0", "#338ced"],
	["#f47230", "#e76624"],
	["#00b894", "#00a888"],
	["#f2a600", "#d28e05"],
	["#ee7fac", "#e24d8b"],
	["#008a17", "#0aac23"],
	["#6a4ce2", "#9887ef"],
	["#ec4647", "#eb6263"],
];
/** Past eight lines the hues repeat with a dash pattern, so identity never rests on colour alone. */
const DASHES = ["", "6 4", "2 3"];
const INK = {
	surface: ["#ffffff", "#191919"],
	text: ["#191919", "#efefef"],
	muted: ["#666666", "#9c9c9c"],
	grid: ["#e7e7e7", "#303030"],
	axis: ["#c2c2c2", "#474747"],
} as const;

interface Scale {
	readonly ticks: readonly number[];
	readonly min: number;
	readonly max: number;
	position(value: number): number;
	format(value: number): string;
}

const escapeXml = (text: string): string =>
	text.replace(/[<>&"']/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[char] ?? char);
const px = (value: number): string => (Math.round(value * 100) / 100).toString();
const axisTitle = (axis: Axis): string => (axis.unit ? `${axis.label} (${axis.unit})` : axis.label);

function niceStep(span: number, targetTicks: number): number {
	const raw = span / Math.max(1, targetTicks);
	const magnitude = 10 ** Math.floor(Math.log10(raw));
	const fraction = raw / magnitude;
	const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
	return nice * magnitude;
}

function formatNumber(value: number, step: number, largest: number): string {
	if (value === 0) return "0";
	if (largest >= 1e5 || largest < 1e-3) {
		const digits = Math.max(0, Math.min(6, Math.round(Math.log10(largest / step))));
		return value.toExponential(digits).replace(/\.?0+e/, "e").replace("e+", "e");
	}
	const decimals = Math.max(0, Math.min(9, -Math.floor(Math.log10(step) + 1e-9)));
	return value.toFixed(decimals);
}

/** `expand` rounds the domain out to whole ticks (y axis); otherwise ticks sit inside the data extent (x axis). */
function linearScale(low: number, high: number, start: number, end: number, expand: boolean): Scale {
	let min = low;
	let max = high;
	if (min === max) {
		const pad = min === 0 ? 1 : Math.abs(min) * 0.1;
		min -= pad;
		max += pad;
	}
	const step = niceStep(max - min, 6);
	if (expand) {
		min = Math.floor(min / step + 1e-9) * step;
		max = Math.ceil(max / step - 1e-9) * step;
	}
	const ticks: number[] = [];
	for (let index = Math.ceil(min / step - 1e-9); index * step <= max + step * 1e-9; index += 1) ticks.push(index * step);
	const largest = Math.max(Math.abs(min), Math.abs(max));
	return {
		ticks,
		min,
		max,
		position: (value) => start + ((value - min) / (max - min)) * (end - start),
		format: (value) => formatNumber(value, step, largest),
	};
}

function logScale(low: number, high: number, start: number, end: number): Scale {
	let min = Math.log10(low);
	let max = Math.log10(high);
	if (max - min < 1e-12) {
		min -= 0.5;
		max += 0.5;
	}
	const ticks: number[] = [];
	const everyDecade = Math.max(1, Math.ceil((max - min) / 8));
	for (let decade = Math.ceil(min - 1e-9); decade <= max + 1e-9; decade += everyDecade) ticks.push(10 ** decade);
	if (ticks.length < 2) {
		// Less than a decade of data: label 1-2-5 steps so the axis still has a readable scale.
		ticks.length = 0;
		for (let decade = Math.floor(min); decade <= Math.ceil(max); decade += 1) {
			for (const factor of [1, 2, 5]) {
				const tick = factor * 10 ** decade;
				if (Math.log10(tick) >= min - 1e-9 && Math.log10(tick) <= max + 1e-9) ticks.push(tick);
			}
		}
	}
	return {
		ticks,
		min: 10 ** min,
		max: 10 ** max,
		position: (value) => start + ((Math.log10(value) - min) / (max - min)) * (end - start),
		format: (value) => (value >= 1e-3 && value < 1e5 ? String(Number(value.toPrecision(3))) : value.toExponential(0).replace("e+", "e")),
	};
}

/** Keeps the minimum and maximum of each bucket so decimation never hides a peak. */
function decimate(points: readonly (readonly [number, number])[]): readonly (readonly [number, number])[] {
	if (points.length <= MAX_POINTS_PER_LINE) return points;
	const bucket = Math.ceil(points.length / (MAX_POINTS_PER_LINE / 2));
	const kept: (readonly [number, number])[] = [];
	for (let start = 0; start < points.length; start += bucket) {
		const slice = points.slice(start, start + bucket);
		let low = 0;
		let high = 0;
		slice.forEach((point, index) => {
			if (point[1] < (slice[low]?.[1] ?? Infinity)) low = index;
			if (point[1] > (slice[high]?.[1] ?? -Infinity)) high = index;
		});
		for (const index of [...new Set([Math.min(low, high), Math.max(low, high)])]) {
			const point = slice[index];
			if (point) kept.push(point);
		}
	}
	return kept;
}

/** The points that can be drawn, and how many were left out because a log axis cannot show a value <= 0. */
function drawable(series: ChartSeries): { lines: { name: string; points: (readonly [number, number])[] }[]; offLogScale: number } {
	const usable = (value: number, axis: Axis): boolean => Number.isFinite(value) && (axis.scale !== "log" || value > 0);
	const finite = (point: readonly [number, number]): boolean => Number.isFinite(point[0]) && Number.isFinite(point[1]);
	let offLogScale = 0;
	const lines = series.lines.map((line) => ({
		name: line.name,
		points: line.points.filter((point) => {
			const keep = usable(point[0], series.x) && usable(point[1], series.y);
			if (!keep && finite(point)) offLogScale += 1;
			return keep;
		}),
	}));
	return { lines, offLogScale };
}

function legend(names: readonly string[], top: number): { svg: string; height: number } {
	if (names.length < 2) return { svg: "", height: 0 };
	const parts: string[] = [];
	let x = MARGIN.left;
	let row = 0;
	names.forEach((name, index) => {
		const label = name.length > 40 ? `${name.slice(0, 39)}…` : name;
		const width = 26 + label.length * CHAR_WIDTH + 16;
		if (x + width > WIDTH - MARGIN.right && x > MARGIN.left) {
			x = MARGIN.left;
			row += 1;
		}
		const y = top + row * 18;
		parts.push(
			`<line class="s${index % SERIES_COLOURS.length}" x1="${px(x)}" y1="${y}" x2="${px(x + 20)}" y2="${y}" stroke="${SERIES_COLOURS[index % SERIES_COLOURS.length]?.[0]}" stroke-width="2" stroke-linecap="round"${dashAttribute(index)}/>`,
			`<text class="muted" x="${px(x + 26)}" y="${y + 4}" font-size="12" fill="${INK.muted[0]}">${escapeXml(label)}</text>`,
		);
		x += width;
	});
	return { svg: parts.join("\n"), height: (row + 1) * 18 + 6 };
}

function dashAttribute(index: number): string {
	const dash = DASHES[Math.floor(index / SERIES_COLOURS.length) % DASHES.length];
	return dash ? ` stroke-dasharray="${dash}"` : "";
}

function darkStyle(): string {
	const rules = [
		`.bg{fill:${INK.surface[1]}}`,
		`.text{fill:${INK.text[1]}}`,
		`.muted{fill:${INK.muted[1]}}`,
		`.grid{stroke:${INK.grid[1]}}`,
		`.axis{stroke:${INK.axis[1]}}`,
		...SERIES_COLOURS.map((colour, index) => `.s${index}{stroke:${colour[1]}}.d${index}{fill:${colour[1]}}`),
	];
	return `<style>@media (prefers-color-scheme: dark){${rules.join("")}}</style>`;
}

/**
 * Renders a line chart as a self-contained SVG document. Points that are not finite are skipped; points that are not
 * positive on a log axis are skipped too, and the chart says how many.
 */
export function renderChart(series: ChartSeries): string {
	const { lines, offLogScale } = drawable(series);
	const all = lines.flatMap((line) => line.points);
	const key = legend(lines.map((line) => line.name), 50);
	const plot = { left: MARGIN.left, right: WIDTH - MARGIN.right, top: 40 + key.height + 8, bottom: HEIGHT - MARGIN.bottom };
	const out: string[] = [
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}" font-family="${FONT}" role="img" aria-label="${escapeXml(series.title)}">`,
		`<title>${escapeXml(series.title)}</title>`,
		darkStyle(),
		`<rect class="bg" width="${WIDTH}" height="${HEIGHT}" fill="${INK.surface[0]}"/>`,
		`<text class="text" x="${MARGIN.left}" y="26" font-size="15" font-weight="600" fill="${INK.text[0]}">${escapeXml(series.title)}</text>`,
		key.svg,
		offLogScale > 0
			? `<text class="muted" x="${WIDTH - MARGIN.right}" y="26" font-size="11" text-anchor="end" fill="${INK.muted[0]}">${offLogScale} point${offLogScale === 1 ? "" : "s"} ≤ 0 not shown (log axis)</text>`
			: "",
	];
	if (all.length === 0) {
		out.push(`<text class="muted" x="${WIDTH / 2}" y="${HEIGHT / 2}" font-size="13" text-anchor="middle" fill="${INK.muted[0]}">No data to plot</text>`, "</svg>");
		return `${out.filter(Boolean).join("\n")}\n`;
	}
	const extent = (index: 0 | 1): [number, number] => {
		let low = Infinity;
		let high = -Infinity;
		for (const point of all) {
			low = Math.min(low, point[index]);
			high = Math.max(high, point[index]);
		}
		return [low, high];
	};
	const [xLow, xHigh] = extent(0);
	const [yLow, yHigh] = extent(1);
	const x = series.x.scale === "log" ? logScale(xLow, xHigh, plot.left, plot.right) : linearScale(xLow, xHigh, plot.left, plot.right, false);
	const y = series.y.scale === "log" ? logScale(yLow, yHigh, plot.bottom, plot.top) : linearScale(yLow, yHigh, plot.bottom, plot.top, true);

	for (const tick of y.ticks) {
		const at = px(y.position(tick));
		out.push(
			`<line class="grid" x1="${plot.left}" y1="${at}" x2="${plot.right}" y2="${at}" stroke="${INK.grid[0]}" stroke-width="1"/>`,
			`<text class="muted" x="${plot.left - 8}" y="${px(y.position(tick) + 4)}" font-size="11" text-anchor="end" fill="${INK.muted[0]}">${y.format(tick)}</text>`,
		);
	}
	for (const tick of x.ticks) {
		const at = px(x.position(tick));
		out.push(
			`<line class="grid" x1="${at}" y1="${plot.top}" x2="${at}" y2="${plot.bottom}" stroke="${INK.grid[0]}" stroke-width="1"/>`,
			`<text class="muted" x="${at}" y="${plot.bottom + 16}" font-size="11" text-anchor="middle" fill="${INK.muted[0]}">${x.format(tick)}</text>`,
		);
	}
	out.push(
		`<line class="axis" x1="${plot.left}" y1="${plot.bottom}" x2="${plot.right}" y2="${plot.bottom}" stroke="${INK.axis[0]}" stroke-width="1"/>`,
		`<line class="axis" x1="${plot.left}" y1="${plot.top}" x2="${plot.left}" y2="${plot.bottom}" stroke="${INK.axis[0]}" stroke-width="1"/>`,
		`<text class="muted" x="${(plot.left + plot.right) / 2}" y="${HEIGHT - 12}" font-size="12" text-anchor="middle" fill="${INK.muted[0]}">${escapeXml(axisTitle(series.x))}</text>`,
		`<text class="muted" transform="translate(16 ${(plot.top + plot.bottom) / 2}) rotate(-90)" font-size="12" text-anchor="middle" fill="${INK.muted[0]}">${escapeXml(axisTitle(series.y))}</text>`,
	);

	lines.forEach((line, index) => {
		const slot = index % SERIES_COLOURS.length;
		const colour = SERIES_COLOURS[slot]?.[0];
		const points = decimate(line.points);
		const first = points[0];
		if (!first) return;
		if (points.length === 1) {
			out.push(`<circle class="d${slot}" cx="${px(x.position(first[0]))}" cy="${px(y.position(first[1]))}" r="4" fill="${colour}"/>`);
			return;
		}
		const path = points.map((point, at) => `${at === 0 ? "M" : "L"}${px(x.position(point[0]))} ${px(y.position(point[1]))}`).join("");
		out.push(`<path class="s${slot}" d="${path}" fill="none" stroke="${colour}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${dashAttribute(index)}/>`);
	});
	out.push("</svg>");
	return `${out.filter(Boolean).join("\n")}\n`;
}
