# Spec: report

Wave 2 · owns `packages/report/` · package `@eisler/report` · depends on `@eisler/contracts`, `@eisler/store`.

Third-party dependencies (installed by the integrator): runtime `marked@18.3.0`; dev `happy-dom@21.0.4`.
Tests: vitest, node environment, except the one rendering test file which selects happy-dom. store is built — see
`docs/notes/store.md`.

## Purpose

The final report (REQUIREMENTS §2 step 7): an easy-to-digest, step-by-step **web slideshow** that walks a person
through the design without overloading them, where every result is verifiable and shows where it came from (script,
inputs, datasheet page). The package provides the report data model, deterministic slide builders that pull facts
from the project files, the tools the report-writing agent uses to add narrative, a self-contained HTML renderer,
and the `report.valid` check.

Division of labour: **facts are assembled by code** (numbers, check results, statuses, metrics are copied from their
source files, never retyped by a model); **the agent writes the narrative** (what matters, why, in what order) and
chooses which visuals to show; a blind critic reviews the result in the `report` stage.

## Public API

```ts
import type { ArtifactRef, SourceRef, CheckDefinition, ToolPackage, ProjectPaths, AnalysisService, LibraryService } from "@eisler/contracts";
// File shapes read by buildSkeleton are contracts types: SpecAssumption, IntakeQuestion, FeatureEntry, ConceptComponent,
// ProjectBom, Budgets, GatePackage, GateDecision, ReleaseManifest, StageMetrics, CheckResult, Review, FindingResponse, DecisionEntry.

export interface Provenance { label: string; ref: ArtifactRef | SourceRef }      // "calc buck-inductor-ripple, run 2026…", "datasheet p. 14"
export type Block =
  | { kind: "text"; markdown: string }
  | { kind: "figure"; src: string /* project-relative image or SVG */; caption: string; provenance: Provenance[] }
  | { kind: "value"; label: string; value: string; unit?: string; verdict?: "pass" | "fail" | "info"; provenance: Provenance[] }
  | { kind: "table"; columns: string[]; rows: string[][]; caption?: string; provenance: Provenance[] }
  | { kind: "steps"; items: { title: string; detail?: string }[] }                // revealed one at a time
  | { kind: "compare"; before: string; after: string; caption: string; provenance: Provenance[] }
  | { kind: "link"; label: string; ref: ArtifactRef };
export interface Slide { id: string; section: string; title: string; takeaway: string /* one sentence */; blocks: Block[]; notes?: string; generated?: boolean }
export interface Report { schema: 1; project: string; title: string; generatedAt: string; revision: { commit: string | null }; slides: Slide[] }

export interface ReportDeps { analyses: AnalysisService; library: LibraryService }
export function buildSkeleton(project: ProjectPaths, deps: ReportDeps): Promise<Report>;   // the generated (fact) slides, in order
export function readReport(project: ProjectPaths): Promise<Report | undefined>;
export function upsertSlide(project: ProjectPaths, slide: Slide, options?: { after?: string }): Promise<{ changed: boolean }>;
export function removeSlide(project: ProjectPaths, slideId: string): Promise<{ changed: boolean }>;
export function renderReport(project: ProjectPaths): Promise<{ indexHtml: string; assets: string[] }>;  // writes report/index.html + report/assets/
export function validateReport(project: ProjectPaths): Promise<{ ok: boolean; problems: { slide: string; problem: string }[] }>;

export function createChecks(deps: ReportDeps): CheckDefinition[];     // report.valid
export function createToolPackage(deps: ReportDeps): ToolPackage;      // report_skeleton, report_get, report_upsert_slide, report_remove_slide, report_render
```

## Report structure

`buildSkeleton` produces these sections from project files (each slide `generated: true`, re-creatable at any time):

| Section | Slides built from |
|---|---|
| 1 The brief | `brief.md` (quoted), derived spec highlights, assumptions (`spec/assumptions.json`), the gate decision |
| 2 Concept | system block diagram; one slide per feature (`concept/<feature>/proposal.md` summary line, core components) |
| 3 Parts and cost | BOM summary (`release/<rev>/bom/bom.json` if present, else `concept/bom.json`): cost at quantity with each price's evidence id and retrieval date as provenance, budgets (`concept/budgets.json`: cost vs target, area, thermal), new vs reused parts, **library status** (`StatusReport`: counts per status, anything below the release minimum listed, `otherItems`) |
| 4 Proof | one slide per analysis: purpose, key outputs, assertions, chart, with provenance to the run, script, inputs and datasheet pages |
| 5 Schematic | sheet images, ERC result |
| 6 Board | stackup and outline, placement, routing (layer images, 3D render), DRC and parity results, fab-rule check |
| 7 Decisions | the most significant decision-log entries (kind `decision`/`deviation`/`human`), grouped by stage, each with rationale and alternatives |
| 8 Reviews | per stage: iterations, what the critics found and how it was resolved (`responses.json`: fixed or deviation); open minor findings |
| 9 Release | what is in the manufacturing package (`release/<rev>/manifest.json`), how to order |
| 10 How it went | the capability assessment: `metrics/stages.jsonl` as a table and bar chart — iterations, check failures, findings, tool calls, cost and time per stage; escalations and human feedback |
| 11 What to check yourself | open risks, assumptions never confirmed, items with `draft` or merely `datasheet-verified` status |

Images the skeleton needs (schematic sheets, board layers, renders) are referenced by project-relative path; the
package does **not** render KiCad files. It looks for them where the release puts them (`release/<rev>/3d/*.png`)
and under `report/assets/`. The agent puts images there with kicad-runner's `render_schematic`, `render_board` and
`render_board_3d`, whose `out` parameter accepts a project-relative path under `report/assets/` (that is the only
way a binary file gets into `report/`; `write_file` refuses it). A missing image becomes a problem in
`validateReport`, not a broken slide. Markdown in `text` blocks is rendered with `marked` (raw HTML escaped).

## Rendering

- Output: `report/index.html` + `report/assets/` (copied images, one CSS file, one small JS file). It must open from
  the Eisler server at `/api/projects/<slug>/files/report/index.html` (the ordinary files route; there is no
  special report route) **and** by double-clicking the file from a zipped copy (relative URLs only, no network
  requests, no CDN, no web fonts).
- A slideshow: one slide per screen, keyboard (left/right/space, Home/End), click/tap zones, a progress bar, section
  navigation, URL hash per slide (`#/<slide-id>`) so feedback can anchor to a slide (`Anchor { kind: "slide" }`),
  an overview grid (press `o`), print stylesheet (one slide per page).
- "Appropriate visuals/animation": `steps` blocks reveal progressively; `compare` blocks are a before/after slider;
  figures can zoom to full screen; slide transitions are subtle (respect `prefers-reduced-motion`). Hand-written
  vanilla JS and CSS, a few hundred lines — no slide framework dependency.
- **Provenance is always visible**: every `value`, `figure`, `table` and `compare` block shows a "source" chip row;
  each chip links to the artifact in the Eisler UI when served (detected by `location.pathname` starting with
  `/api/projects/<slug>/files/`; the link is `/projects/<slug>/artifacts/<path>` opened in the parent window) and
  shows the path/page as text when opened standalone.
- One idea per slide: the `takeaway` is shown large under the title; `validateReport` enforces limits (at most 6
  blocks and 120 words of text per slide) so the human is not overloaded.
- Deterministic: rendering the same `report.json` twice gives the same bytes.

## `report.valid`

Fails when: `report/report.json` is missing or does not validate; any block that requires provenance has none; a
provenance or figure path does not exist in the project (or library, for `library:` refs); a `value` block's number
does not match its source when the source is machine-readable (an analysis output, a check count, a metric) — the
check re-reads the source and compares; a section from the table above is absent without a slide saying why; a slide
exceeds the size limits; `index.html` is older than `report.json`.

## Tools

| Tool | Effect | Summary |
|---|---|---|
| `report_skeleton` | write | (re)build the generated slides, keeping agent-written slides and their order |
| `report_get` | read | the report outline, or one slide |
| `report_upsert_slide` | write | add or replace a narrative slide (idempotent by slide id) |
| `report_remove_slide` | write | |
| `report_render` | write | write `index.html` and assets; returns problems from `validateReport` |

## Contracts used

`ArtifactRef`, `SourceRef`, `Anchor`, `StageMetrics`, `StatusReport`, `AnalysisSummary`/`AnalysisRun`,
`CheckResult`, `Review`, `DecisionEntry`, `GatePackage`/`GateDecision`, `AnalysisService`, `LibraryService`,
`CheckDefinition`, `EislerTool`, project paths.

## Acceptance (a fixture project directory written by the test: spec, one analysis with a run, check results,
reviews, decisions, metrics, a release manifest, fake services)

1. `buildSkeleton` yields at least one slide per section present in the fixture, and every fact block carries
   provenance pointing at an existing file.
2. `upsertSlide` twice is a no-op the second time; `report_skeleton` preserves an agent-written slide.
3. `renderReport` writes an `index.html` that contains no `http://`/`https://` resource reference, and loads in a
   headless DOM (`// @vitest-environment happy-dom` on that test file) with the first slide visible and keyboard navigation moving to the second.
4. `report.valid` passes on the fixture; fails when a provenance path is deleted, and fails when a `value` block is
   edited to disagree with its analysis output.
5. Open the rendered fixture report in a real browser once and record the result in the notes.

## Out of scope

Rendering KiCad files (kicad-runner tools, called by the agent); the application UI around the report (web embeds it
in an iframe); PDF export beyond the print stylesheet; writing the narrative (the agent, in the `report` stage).
