import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { readFile, readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Anchor, ArtifactRef, LibraryPaths, ProjectPaths, SourceRef } from "@eisler/contracts";
import { resolveInside, sha256File, writeFileAtomic } from "@eisler/store";
import { flowchartSvg, parseFlowchart } from "./diagram.js";
import { escapeHtml, renderInline, renderMarkdown } from "./markdown.js";
import { COVER_ID, readReport, reportPath } from "./storage.js";
import { REPORT_ASSETS, REPORT_INDEX, REPORT_SECTIONS, blockProvenance, isSourceRef } from "./types.js";
import type { Block, Provenance, Report, Slide } from "./types.js";
import { SOURCE_HASH_META } from "./validate.js";

const PACKAGE_ASSETS = join(dirname(fileURLToPath(import.meta.url)), "..", "assets");
const STYLESHEET = "report.css";
const SCRIPT = "report.js";
/** Prefix of images copied into `report/assets/` from elsewhere in the project; stale ones are removed on render. */
const COPIED = "copied-";
const LIBRARY_PREFIX = "library:";
const URL = /^[a-z][a-z0-9+.-]*:\/\//i;
const NUMERIC = /^[-+−]?[\d.,\s]+(?:e[-+]?\d+)?\s*(%|[a-zµΩ°²/]{0,6})$/i;

const attr = escapeHtml;

export interface RenderOptions {
	/** Library that datasheet citations resolve against. Default: `library/` of the workspace the project is in. */
	readonly library?: Pick<LibraryPaths, "root">;
}

/** What a page is rendered against: the project, and the library its citations may point into. */
interface Roots {
	readonly project: ProjectPaths;
	readonly libraryRoot: string;
}

function fileIn(root: string, path: string): string | undefined {
	try {
		const absolute = resolveInside(root, path);
		return statSync(absolute).isFile() ? absolute : undefined;
	} catch {
		return undefined;
	}
}

function projectFile(project: ProjectPaths, path: string): string | undefined {
	return fileIn(project.root, path);
}

/** Writes only when the bytes differ, so an unchanged render touches nothing. True when the file was written. */
async function writeIfChanged(path: string, content: Buffer): Promise<boolean> {
	if (existsSync(path) && (await readFile(path)).equals(content)) return false;
	await writeFileAtomic(path, content);
	return true;
}

/** Collects the images a report shows and decides where each is served from. */
class Assets {
	private readonly copies = new Map<string, { from: string; name: string }>();
	/** Project-relative paths this render wrote or removed. */
	readonly changed: string[] = [];
	constructor(private readonly project: ProjectPaths) {}

	/** URL of an image relative to `report/index.html`, or undefined when the file does not exist. */
	async url(path: string): Promise<string | undefined> {
		const absolute = projectFile(this.project, path);
		if (absolute === undefined) return undefined;
		if (path.startsWith(`${REPORT_ASSETS}/`)) return `assets/${path.slice(REPORT_ASSETS.length + 1).split("/").map(encodeURIComponent).join("/")}`;
		const hash = (await sha256File(absolute)).slice(0, 12);
		const name = `${COPIED}${hash}-${basename(path).replace(/[^A-Za-z0-9._-]/g, "_")}`;
		this.copies.set(name, { from: absolute, name });
		return `assets/${name}`;
	}

	async write(): Promise<string[]> {
		const dir = join(this.project.root, REPORT_ASSETS);
		const written: string[] = [];
		for (const name of [STYLESHEET, SCRIPT]) {
			if (await writeIfChanged(join(dir, name), await readFile(join(PACKAGE_ASSETS, name)))) this.changed.push(`${REPORT_ASSETS}/${name}`);
			written.push(`${REPORT_ASSETS}/${name}`);
		}
		for (const { from, name } of [...this.copies.values()].sort((a, b) => a.name.localeCompare(b.name))) {
			// The name carries the content hash, so an existing copy is already right.
			if (!existsSync(join(dir, name))) {
				await writeFileAtomic(join(dir, name), await readFile(from));
				this.changed.push(`${REPORT_ASSETS}/${name}`);
			}
			written.push(`${REPORT_ASSETS}/${name}`);
		}
		for (const name of await readdir(dir)) {
			if (name.startsWith(COPIED) && !this.copies.has(name)) {
				await rm(join(dir, name));
				this.changed.push(`${REPORT_ASSETS}/${name}`);
			}
		}
		return written;
	}
}

// ── Provenance ─────────────────────────────────────────────────────────────────────────────────────────────────

function anchorText(ref: ArtifactRef): string {
	const anchor = ref.anchor;
	if (anchor === undefined) return "";
	switch (anchor.kind) {
		case "page":
			return `p. ${anchor.page}`;
		case "text":
			return anchor.quote ?? (anchor.line === undefined ? "" : `line ${anchor.line}`);
		case "ref":
			return anchor.ref;
		case "net":
			return `net ${anchor.net}`;
		case "slide":
			return `slide ${anchor.slide}`;
		default:
			return "";
	}
}

/** The tail of a long path, which is the part that identifies the file; the full path stays in the tooltip. */
function shortPath(path: string): string {
	const parts = path.split("/");
	return parts.length <= 3 ? path : `…/${parts.slice(-2).join("/")}`;
}

/**
 * The path the Eisler UI knows a cited document by: project-relative, or `library:<path>` when the document
 * exists only in the library (a `SourceRef.document` may be relative to either root).
 */
function documentPath(roots: Roots, document: string): string {
	if (URL.test(document) || document.startsWith(LIBRARY_PREFIX)) return document;
	if (projectFile(roots.project, document) !== undefined) return document;
	return fileIn(roots.libraryRoot, document) === undefined ? document : `${LIBRARY_PREFIX}${document}`;
}

/** `data-path` (and `data-anchor`, the `Anchor` as JSON) for the script to build the Eisler UI link from when served. */
function linkTarget(path: string, anchor: Anchor | undefined): string {
	if (URL.test(path)) return "";
	return ` data-path="${attr(path)}"${anchor === undefined || anchor.kind === "artifact" ? "" : ` data-anchor="${attr(JSON.stringify(anchor))}"`}`;
}

function chip(roots: Roots, entry: Provenance): string {
	const project = roots.project;
	const ref = entry.ref;
	let path: string;
	let detail: string;
	let title: string;
	let fragment = "";
	let anchor: Anchor | undefined;
	if (isSourceRef(ref)) {
		path = documentPath(roots, ref.document);
		if (ref.page !== undefined) anchor = { kind: "page", page: ref.page };
		const full = [ref.document, ref.page === undefined ? "" : `p. ${ref.page}`, ref.locator ?? ""].filter((part) => part !== "").join(" · ");
		detail = [URL.test(ref.document) ? ref.document : shortPath(ref.document), ref.page === undefined ? "" : `p. ${ref.page}`, ref.locator ?? ""].filter((part) => part !== "").join(" · ");
		title = [full, ref.quote === undefined ? "" : `“${ref.quote}”`, ref.sha256 === undefined ? "" : `sha256 ${ref.sha256}`].filter((part) => part !== "").join("\n");
		if (ref.page !== undefined) fragment = `#page=${ref.page}`;
	} else {
		path = ref.path;
		anchor = ref.anchor;
		detail = [shortPath(ref.path), anchorText(ref)].filter((part) => part !== "").join(" · ");
		title = [ref.path, anchorText(ref)].filter((part) => part !== "").join(" · ");
		if (ref.anchor?.kind === "page") fragment = `#page=${ref.anchor.page}`;
	}
	// A relative link works from a copy of the project folder; the script swaps in the Eisler UI link when served.
	const local = !URL.test(path) && !path.startsWith(LIBRARY_PREFIX) && projectFile(project, path) !== undefined;
	const href = local ? ` href="../${attr(path.split("/").map(encodeURIComponent).join("/"))}${fragment}"` : "";
	return `<a class="chip"${href}${linkTarget(path, anchor)} title="${attr(title)}"><span class="chip-label">${escapeHtml(entry.label)}</span><span class="chip-path">${escapeHtml(detail)}</span></a>`;
}

function sources(roots: Roots, provenance: readonly Provenance[]): string {
	if (provenance.length === 0) return `<div class="sources sources-missing"><span class="sources-title">Source</span><span class="chip chip-missing">no source given</span></div>`;
	return `<div class="sources"><span class="sources-title">Source</span>${provenance.map((entry) => chip(roots, entry)).join("")}</div>`;
}

// ── Blocks ─────────────────────────────────────────────────────────────────────────────────────────────────────

const VERDICT_TEXT = { pass: "✓ pass", fail: "✕ fail", info: "" } as const;

function cell(text: string): string {
	const trimmed = text.trim().toLowerCase();
	if (trimmed === "pass" || trimmed === "fail") return `<td><span class="badge badge-${trimmed}">${VERDICT_TEXT[trimmed]}</span></td>`;
	return `<td${NUMERIC.test(text.trim()) && text.trim() !== "" ? ' class="num"' : ""}>${escapeHtml(text)}</td>`;
}

function missingImage(path: string): string {
	return `<div class="image-missing" role="img" aria-label="Image not available">Image not available<code>${escapeHtml(path)}</code></div>`;
}

async function picture(project: ProjectPaths, assets: Assets, src: string, alt: string): Promise<string> {
	if (/\.mmd$/i.test(src)) {
		const absolute = projectFile(project, src);
		if (absolute === undefined) return missingImage(src);
		const text = await readFile(absolute, "utf8");
		const chart = parseFlowchart(text);
		// A diagram this renderer cannot draw is shown as its source rather than dropped.
		return chart === undefined ? `<pre class="diagram-source">${escapeHtml(text.trim())}</pre>` : `<button class="zoom" type="button" aria-label="Enlarge: ${attr(alt)}">${flowchartSvg(chart, alt, createHash("sha256").update(src).digest("hex").slice(0, 8))}</button>`;
	}
	const url = await assets.url(src);
	if (url === undefined) return missingImage(src);
	return `<button class="zoom" type="button" aria-label="Enlarge: ${attr(alt)}"><img src="${attr(url)}" alt="${attr(alt)}"></button>`;
}

async function renderBlock(roots: Roots, assets: Assets, block: Block): Promise<string> {
	const project = roots.project;
	switch (block.kind) {
		case "text":
			return `<div class="block prose">${renderMarkdown(block.markdown)}</div>`;
		case "value": {
			const verdict = block.verdict ?? "info";
			const badge = verdict === "info" ? "" : `<span class="badge badge-${verdict}">${VERDICT_TEXT[verdict]}</span>`;
			const unit = block.unit === undefined || block.unit === "" ? "" : `<span class="value-unit">${escapeHtml(block.unit)}</span>`;
			return `<div class="block value value-${verdict}"><div class="value-figure"><span class="value-number">${escapeHtml(block.value)}</span>${unit}${badge}</div><div class="value-label">${escapeHtml(block.label)}</div>${sources(roots, block.provenance)}</div>`;
		}
		case "table": {
			const head = block.columns.map((column) => `<th scope="col">${escapeHtml(column)}</th>`).join("");
			const body = block.rows.map((row) => `<tr>${row.map(cell).join("")}</tr>`).join("");
			const caption = block.caption === undefined || block.caption === "" ? "" : `<figcaption>${escapeHtml(block.caption)}</figcaption>`;
			return `<figure class="block table-block"><div class="table-scroll"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${caption}${sources(roots, block.provenance)}</figure>`;
		}
		case "bars": {
			const max = Math.max(...block.items.map((item) => item.value), 0);
			const rows = block.items
				.map((item) => {
					const width = max === 0 ? 0 : Math.round((item.value / max) * 1000) / 10;
					const shown = item.display ?? String(Math.round(item.value * 100) / 100);
					return `<div class="bar-row" title="${attr(`${item.label}: ${shown}${block.unit === undefined ? "" : ` ${block.unit}`}`)}"><span class="bar-label">${escapeHtml(item.label)}</span><span class="bar-track"><span class="bar-fill" style="width:${width}%"></span></span><span class="bar-value">${escapeHtml(shown)}</span></div>`;
				})
				.join("");
			const unit = block.unit === undefined ? "" : ` <span class="bars-unit">(${escapeHtml(block.unit)})</span>`;
			return `<figure class="block bars"><figcaption>${escapeHtml(block.caption)}${unit}</figcaption><div class="bar-rows">${rows}</div>${sources(roots, block.provenance)}</figure>`;
		}
		case "steps": {
			const items = block.items.map((item) => `<li class="step"><span class="step-title">${renderInline(item.title)}</span>${item.detail === undefined || item.detail === "" ? "" : `<span class="step-detail">${renderInline(item.detail)}</span>`}</li>`).join("");
			return `<ol class="block steps">${items}</ol>`;
		}
		case "figure":
			return `<figure class="block figure visual">${await picture(project, assets, block.src, block.caption)}<figcaption>${escapeHtml(block.caption)}</figcaption>${sources(roots, block.provenance)}</figure>`;
		case "compare": {
			const before = await assets.url(block.before);
			const after = await assets.url(block.after);
			const frame =
				before === undefined || after === undefined
					? missingImage(before === undefined ? block.before : block.after)
					: `<div class="compare-frame" style="--split:50%"><img class="compare-after" src="${attr(after)}" alt="After: ${attr(block.caption)}"><img class="compare-before" src="${attr(before)}" alt="Before: ${attr(block.caption)}"><span class="compare-tag compare-tag-before">Before</span><span class="compare-tag compare-tag-after">After</span><span class="compare-handle" aria-hidden="true"></span><input class="compare-range" type="range" min="0" max="100" value="50" aria-label="Move to compare before and after"></div>`;
			return `<figure class="block compare visual">${frame}<figcaption>${escapeHtml(block.caption)}</figcaption>${sources(roots, block.provenance)}</figure>`;
		}
		case "link": {
			const path = block.ref.path;
			const local = !path.startsWith(LIBRARY_PREFIX) && projectFile(project, path) !== undefined;
			const href = local ? ` href="../${attr(path.split("/").map(encodeURIComponent).join("/"))}"` : "";
			return `<p class="block link"><a class="artifact-link"${href}${linkTarget(path, block.ref.anchor)}>${escapeHtml(block.label)}</a><span class="link-path">${escapeHtml([path, anchorText(block.ref)].filter((part) => part !== "").join(" · "))}</span></p>`;
		}
	}
}

/** Consecutive value blocks sit side by side as one row of figures. */
function groupValues(blocks: readonly { kind: Block["kind"]; html: string }[]): { visual: boolean; html: string }[] {
	const out: { visual: boolean; html: string }[] = [];
	let run: string[] = [];
	const flush = (): void => {
		if (run.length > 0) out.push({ visual: false, html: `<div class="values values-${Math.min(run.length, 4)}">${run.join("")}</div>` });
		run = [];
	};
	for (const block of blocks) {
		if (block.kind === "value") {
			run.push(block.html);
			continue;
		}
		flush();
		out.push({ visual: block.kind === "figure" || block.kind === "compare", html: block.html });
	}
	flush();
	return out;
}

// ── Page ───────────────────────────────────────────────────────────────────────────────────────────────────────

function sectionNumber(section: string): number {
	return REPORT_SECTIONS.indexOf(section as (typeof REPORT_SECTIONS)[number]) + 1;
}

async function renderSlide(roots: Roots, assets: Assets, slide: Slide): Promise<string> {
	const rendered: { kind: Block["kind"]; html: string }[] = [];
	for (const block of slide.blocks) rendered.push({ kind: block.kind, html: await renderBlock(roots, assets, block) });
	const groups = groupValues(rendered);
	const visuals = groups.filter((group) => group.visual);
	const rest = groups.filter((group) => !group.visual);
	// One picture beside its explanation; a picture alone fills the slide; anything else reads top to bottom.
	const layout = visuals.length === 1 && rest.length > 0 ? "split" : visuals.length > 0 && rest.length === 0 ? "solo" : "flow";
	const body = layout === "split" ? `<div class="pane pane-visual">${visuals[0]?.html ?? ""}</div><div class="pane pane-text">${rest.map((group) => group.html).join("")}</div>` : groups.map((group) => group.html).join("");
	const number = sectionNumber(slide.section);
	const kicker = `<p class="kicker"><span class="kicker-number">${number > 0 ? String(number).padStart(2, "0") : "··"}</span>${escapeHtml(slide.section)}</p>`;
	const unsourced = slide.blocks.some((block) => blockProvenance(block)?.length === 0);
	return [
		`<section class="slide slide-${layout}${unsourced ? " slide-unsourced" : ""}" id="slide-${attr(slide.id)}" data-id="${attr(slide.id)}" data-section="${attr(slide.section)}" data-title="${attr(slide.title)}" data-takeaway="${attr(slide.takeaway)}">`,
		`<div class="slide-inner"><header class="slide-head">${kicker}<h2>${escapeHtml(slide.title)}</h2><p class="takeaway">${renderInline(slide.takeaway)}</p></header>`,
		`<div class="slide-body layout-${layout}">${body}</div></div></section>`,
	].join("");
}

function coverSlide(report: Report): string {
	const counts = REPORT_SECTIONS.map((section) => ({ section, first: report.slides.find((slide) => slide.section === section), count: report.slides.filter((slide) => slide.section === section).length })).filter((entry) => entry.first !== undefined);
	const contents = counts
		.map((entry) => `<li><a href="#/${attr(entry.first?.id ?? "")}"><span class="toc-number">${String(sectionNumber(entry.section)).padStart(2, "0")}</span><span class="toc-title">${escapeHtml(entry.section)}</span><span class="toc-count">${entry.count}</span></a></li>`)
		.join("");
	const commit = report.revision.commit === null ? "no commit recorded" : `design commit ${escapeHtml(report.revision.commit.slice(0, 10))}`;
	return [
		`<section class="slide slide-cover" id="slide-${COVER_ID}" data-id="${COVER_ID}" data-section="" data-title="${attr(report.title)}" data-takeaway="Design report">`,
		`<div class="slide-inner"><header class="slide-head"><p class="kicker"><span class="kicker-number">Eisler</span>Design report</p><h1>${escapeHtml(report.title)}</h1>`,
		`<p class="takeaway">${report.slides.length} slides, one idea each. Every number names the file it came from.</p>`,
		`<p class="cover-meta">Generated ${escapeHtml(report.generatedAt.slice(0, 10))} · ${commit}</p></header>`,
		`<div class="slide-body layout-flow"><ol class="toc">${contents}</ol><p class="cover-hint">Use <kbd>→</kbd> or <kbd>Space</kbd> to continue, <kbd>O</kbd> for an overview of every slide.</p></div></div></section>`,
	].join("");
}

async function renderPage(roots: Roots, report: Report, assets: Assets, sourceHash: string): Promise<string> {
	const slides: string[] = [coverSlide(report)];
	for (const slide of report.slides) slides.push(await renderSlide(roots, assets, slide));
	return [
		"<!doctype html>",
		`<html lang="en">`,
		"<head>",
		`<meta charset="utf-8">`,
		`<meta name="viewport" content="width=device-width, initial-scale=1">`,
		`<meta name="${SOURCE_HASH_META}" content="${sourceHash}">`,
		`<title>${escapeHtml(report.title)} · design report</title>`,
		`<link rel="stylesheet" href="assets/${STYLESHEET}">`,
		`<script>document.documentElement.className = "js";</script>`,
		"</head>",
		`<body data-project="${attr(report.project)}">`,
		`<header class="bar"><span class="bar-title">${escapeHtml(report.title)}</span><span class="bar-section" id="bar-section"></span><span class="bar-spacer"></span><span class="bar-count" id="bar-count"></span><button class="bar-button" id="overview-open" type="button" title="Overview of every slide (O)">Overview</button></header>`,
		`<main class="deck" id="deck">`,
		...slides,
		"</main>",
		`<footer class="foot"><button class="nav nav-prev" id="nav-prev" type="button" aria-label="Previous slide">‹</button><nav class="progress" id="progress" aria-label="Sections"></nav><button class="nav nav-next" id="nav-next" type="button" aria-label="Next slide">›</button></footer>`,
		`<div class="overview" id="overview" hidden><div class="overview-head"><span>Every slide</span><button class="bar-button" id="overview-close" type="button">Close</button></div><div class="overview-grid" id="overview-grid"></div><p class="overview-keys"><kbd>←</kbd> <kbd>→</kbd> <kbd>Space</kbd> move · <kbd>Home</kbd> <kbd>End</kbd> first and last · <kbd>O</kbd> overview · <kbd>Esc</kbd> close · click a picture to enlarge it</p></div>`,
		`<div class="lightbox" id="lightbox" hidden><button class="lightbox-close" id="lightbox-close" type="button" aria-label="Close">×</button><div class="lightbox-stage" id="lightbox-stage"></div></div>`,
		`<script src="assets/${SCRIPT}"></script>`,
		"</body>",
		"</html>",
		"",
	].join("\n");
}

/**
 * Writes `report/index.html` and `report/assets/` from `report/report.json`. The page uses only relative URLs and
 * no network resource, so it opens from the Eisler server and from a copy of the project folder alike. The same
 * `report.json` and images always give the same bytes. `changed` lists the files this call wrote or removed; it is
 * empty when the page on disk was already current.
 */
export async function renderReport(project: ProjectPaths, options: RenderOptions = {}): Promise<{ indexHtml: string; assets: string[]; changed: string[] }> {
	const report = await readReport(project);
	if (report === undefined) throw new Error(`Cannot render: ${reportPath(project)} does not exist. Build it with report_skeleton first.`);
	const assets = new Assets(project);
	const sourceHash = createHash("sha256").update(await readFile(reportPath(project))).digest("hex");
	const roots: Roots = { project, libraryRoot: options.library?.root ?? join(dirname(dirname(project.root)), "library") };
	const html = await renderPage(roots, report, assets, sourceHash);
	const written = await assets.write();
	const pageChanged = await writeIfChanged(join(project.root, REPORT_INDEX), Buffer.from(html, "utf8"));
	return { indexHtml: REPORT_INDEX, assets: written, changed: [...(pageChanged ? [REPORT_INDEX] : []), ...assets.changed] };
}
