# Observations from the first real run (USB-PD source)

Things the owner noticed while watching, to evaluate once the run is complete. Workflow changes wait until then.

The run's data (cost, context size, cache misses, critic findings, escalations) is analysed against these notes, and
against current agent and electronics-design practice, in `docs/reviews/first-run-process-review.md` (2026-11-29).
That review ranks recommendations and marks which are safe during the freeze.

## Schematic: one sheet per concept feature (2026-11-28)

The schematic has a sheet for every concept feature, including `board-mechanics`, which holds no circuit and does
not need a sheet.

- **Pushed by the harness, not chosen by the model.** The schematic brief says so in two places
  (`packages/knowledge/content/prompts/stages/schematic.md`): step 1, "One sheet per feature; the root sheet is the
  board's block diagram", and the required artifacts, "one sheet per functional block". Features come from intake
  (`spec/features.json`) and are concept units, not necessarily circuit blocks.
- **To check after the run:** did either critic flag the empty or mechanical sheet? If not, the critics' checklists
  may be anchored on the same brief.
- **Possible change:** let the brief say "one sheet per functional circuit block; mechanical-only features get no
  sheet", or let intake mark which features carry circuitry.

## Revision-round limits should be configurable per stage (2026-11-28)

The owner wants to keep a limit on review rounds, but make it customisable per stage, since some stages need more
rounds than others.

- **Today:** each stage's limit is hard-coded as `maxIterations` in `DEFAULT_STAGES`
  (`packages/harness/src/stages.ts`): intake, concept, concept integration, pcb-setup, release and report 3;
  schematic and placement 4; routing 6, raised to 15 on 2026-11-29 at the owner's request. Nothing in `eisler.config.json`
  or the UI can change it.
- **In this run:** `concept:usb-pd-port` hit its limit and escalated to the owner, then passed at iteration 5 after a
  retry (iteration numbers carry on across retries).
- **Possible change:** per-stage limits in `eisler.config.json` (with the current values as defaults), editable in
  the UI, applied to stages that have not started yet. Look at each stage's iteration counts from this run
  (`metrics/stages.jsonl`) before choosing new defaults.

## Schematic layout needs real design standards, checked visually by critics (2026-11-28)

The owner wants proper standards for schematic layout: good visual layout and flow, verified by the critics.

- **Today:**
  - The only layout guidance is a few lines in `packages/knowledge/content/iec/conventions.md`: signal flow left to
    right, supplies up and ground down, one function per sheet region, text not overlapping graphics or wires.
  - The schematic brief adds "Draw in signal-flow order".
  - There is no schematic layout checklist: `packages/knowledge/content/checklists/` covers library symbols,
    footprints and 3D models only.
  - The blind critic's role prompt tells it to look at renders, but nothing defines what a good sheet looks like, so
    a critic has nothing to judge layout against.
  - Tool limits that affect layout (`docs/notes/kicad-sch.md`): reference and value text positions are computed and
    cannot be moved by the agent, overlap warnings are estimates, and moving a symbol drags wire ends without
    re-routing.
- **Possible change:**
  - A written schematic layout standard in the knowledge base, covering:
    - sheet structure and what goes on the root sheet;
    - signal and power flow direction;
    - grouping of a functional block with its support parts (decoupling beside its pin, feedback network beside its
      IC);
    - spacing and alignment to grid;
    - wire routing (no crossings where a label reads better, no wires through symbols);
    - label and net-name placement;
    - text that never overlaps;
    - sheet size and fill;
    - title block.
  - A schematic layout checklist that both critics must answer item by item, from rendered images of every sheet.
  - Tooling the agent needs to meet it: movable reference/value text, real overlap detection from the rendered sheet,
    wire re-routing on move.
- **After the run:** look at the finished sheets and the critics' reviews of the schematic stage to see what they
  caught and what they let through.

## Concept stage goes too deep: block diagrams drawn like circuits (2026-12-01)

Observed by the owner on the second run (`usb-pd-source`, harness v2). Not acted on yet: a candidate change.

- **What the owner wants from concept:** flesh out ideas and settle the general architecture (blocks, the
  interfaces between them, the key parts and the numbers that decide feasibility, cost and size). It is not
  the place to design the circuit.
- **What happens:** the agents build most of the design in concept. Its block diagrams read like schematics:
  - `concept/usb-pd-port/block-diagram.mmd` (59 lines) names reference designators and transistor part
    numbers (`Q14 SS8550 Y2`);
  - it gives individual resistor and capacitor values (`R47 10 Ω`, `R44 4.7 MΩ`, `C54 47 pF C0G`);
  - it carries decision ids and analysis results such as "hard-short peak 260.9 A ≤ 336 A".

  The five feature diagrams total 193 lines. The same depth shows in cost and time: concept took about $600 and
  more than a day before concept integration.
- **Likely causes:**
  - The concept brief and the critics' concept checklist ask for worst-case numbers at every corner, transient
    and ESD proof for every input, lifecycle, errata and derating for every part. That can only be met by
    designing the circuit.
  - The block-diagram artifact is described only as "a Mermaid block diagram of the feature and its interfaces",
    with no limit on its level.
- **Possible change, for later:**
  - **Block diagrams:** blocks and interfaces only (one box per function, arrows with the signal or power and its
    rating); no reference designators, no passive values; at most about 10–15 boxes per feature.
  - **What the concept must prove:** only what decides architecture, cost and size: topology choice against a real
    alternative, key ICs, power and thermal budget, area. Move the circuit-level proofs (protection details,
    gate-drive networks, divider values, per-part derating) to the schematic stage, where the schematic critics
    already check them.
  - **Critics:** narrow the concept checklist to match, so they stop asking for circuit detail.
  - **A check:** for example `harness.block-diagram` (node count, no reference designators), if the brief alone does
    not hold.

## Web UI needs a major overhaul; the gate repeats itself (2026-12-01)

Observed by the owner on the second run (`usb-pd-source`). Not acted on yet: candidates for a later change.

- **UI in general:** a major UX overhaul is wanted. Example: opening an analysis shows two separate scrollable
  containers, so parts of it cannot be seen easily. Nested scroll areas and content hidden behind them are a
  pattern to remove across the app, not only on that page.
- **Navigation across the app.** Most of the app makes it hard to get to the information the owner wants to
  review.
  - **Agent conversations:** one long scrolling page.
  - **Checks and reviews:** one long page of every stage's results. To review a later concept feature, the owner
    collapses every open check above it or scrolls for a long time.
  - **Wanted:** a structure that lets the owner go straight to one thing. For example:
    - pick a stage, feature and round from a side list or index, and see only that;
    - a summary row per stage (status, failing checks, open findings) that opens into detail;
    - collapsed by default, with jump links;
    - in conversations, jump to a round or a tool call, and filter by kind (answers, tool calls, check results).
- **The gate repeats information.**
  - This run's gate package has 27 items: 10 decisions, 6 assumptions, 6 risks, 3 questions, the BOM and the
    budget, plus a 1000-character summary.
  - The owner found much of it overlapping: the same fact appears as a decision, an assumption and a risk, and
    again in the summary.
  - This is partly a harness matter. The concept-integration brief and `harness.gate-package` let the generator
    list every decision it logged.
- **Possible change, for later:**
  - The gate package states each fact once: one item per thing the owner decides, related decisions,
    assumptions and risks folded into it, and a cap of about 10–12 items.
  - The page groups the items by what the owner must decide, not by kind.
  - The check rejects near-duplicate items.
  - A UI pass with one scroll area per page.

## Side chat: discuss a proposal, question or review before answering it (2026-12-06)

Requested by the owner after the second run. Not acted on yet: a candidate change.

- **What the owner wants:** before answering an agent's proposal, question or review finding, talk it through in
  depth in a side chat. The side chat is an independent agent, not the stage's generator. It indexes the
  information it needs (the item, its evidence, the decisions, analyses, requirements and datasheets behind it) and
  can answer questions about it. The owner gives the actual answer only afterwards.
- **Today:**
  - The owner reaches agents three ways only: artifact feedback (steered into the running generator, or added to
    the next stage's brief), the gate decision, and escalation notes. The API has no ask or chat route
    (`packages/contracts/src/api.ts`); conversation transcripts are read-only.
  - Gate items are "approved or redirected… never an open-ended question" (`GateItem`,
    `packages/contracts/src/run.ts`). No agent runs at the gate. A comment on the gate package stays open and lands
    in the next stage's brief, so the owner cannot ask about an item before deciding it.
  - Intake questions are answered through their defaults on the gate. Nothing writes `IntakeQuestion.answer`.
  - Every role gets the read tools: `read_file`, `list_files`, `view_image`, `kb_search`, `parts_*`,
    `datasheet_*`, `analysis_*`, `library_status`, `report_get` and others. But nothing searches across a project's
    files. `kb_search` covers only the design-rules reference, and the decision log is a JSONL file read whole.
- **Possible change, for later:**
  - A "Discuss" action on a gate item, a review finding, a stage proposal or an intake question opens a side chat
    anchored to it. It is a separate pi durable conversation with read tools only. Its brief is seeded with the
    item, its evidence refs, the decisions and analyses it cites and the requirement rows it touches.
  - The side chat never steers the running generator and never changes the design. When the owner is done, it
    offers a drafted answer (approve, change with a note, or feedback), and the owner sends that through the
    normal path. The chat is saved and linked from the answer, so the generator can read why.
  - A project index or search tool (files, decisions, analyses, findings, requirements) for this agent. Critics
    would benefit from it too.
  - Decide whether a side chat may run analyses (`analysis_rerun`) or only read, and which model it uses.

## Review packages: organized, purposeful, visual, tied to requirements, per audience (2026-12-06)

Requested by the owner after the second run. Not acted on yet: a candidate change.

- **What the owner wants:** information presented for review is far too wordy and unorganized. A good review
  package, as the owner builds one for a real design review:
  - has a clear purpose: what this review is for and what the reviewer is asked to judge;
  - tells the story of how the concept or design got to its current state;
  - presents organized information without biasing the reviewer;
  - respects the reviewer's time. The reviewer can ask questions about what is presented (see "Side chat" above);
  - uses plenty of visuals for what the reviewer cares about;
  - relates the content to the project's requirements;
  - fits its audience. A customer review shows only the higher-level requirements and information, not
    engineering-level requirements. An engineering review goes deeper.
  - Eisler needs a way to build such a package and present it both to agents (critics) and to people (the owner
    at the gate, a customer).
- **Today:**
  - **Critic package.** The generator's `package.md` (`packages/knowledge/content/prompts/stages/_review-package.md`)
    lists artifacts, decisions with alternatives (D-ids), analyses, the requirement rows closed, assumptions and
    risks. The design-review critic reads it as "a set of claims" to test.
    - `harness.review-package` checks only that the file is non-empty and cites one existing D-id. The requirement
      rows are not enforced.
    - There is no purpose statement and no visuals requirement.
    - The story is explicitly excluded: the generator is told it belongs in `progress.md`.
  - **Gate package.** It is meant to put "every decision and assumption" before the owner, as typed items with
    evidence refs only. The second run's had 27 overlapping items (see "the gate repeats itself" above).
    - `harness.gate-package` checks schema, ids and the presence of budget, BOM and question items, not
      organization or length.
    - Gate items have no requirement field. The UI shows an untyped `requirements` extra if present.
  - **Report.** Only the report (a slideshow with visuals, provenance, a requirements matrix and run history) has
    the qualities wanted. It comes at the end, for the owner only, and is reviewed by one blind critic.
  - No contract carries an audience. "Customer" appears only as a metaphor in the intake brief, and the
    requirements have no level such as customer-facing or engineering.
- **Possible change, for later:**
  - **One review-package format** shared by critic packages, the gate and customer reviews. It has:
    - a purpose and the questions the reviewer is asked to answer;
    - a short story of how the design got here, with its main turns and reopenings;
    - sections per topic, each tied to the requirement ids it addresses;
    - a visual where one explains better than text (block diagram, render, plot, table);
    - evidence links;
    - open items last.
  - Build it on the report's slide and block schema (`packages/report/src/types.ts`) so visuals and provenance
    come for free, and the web renders it the same way at the gate and in critic views.
  - **An `audience` field** (`critic`, `owner`, `customer`) that selects the depth.
  - **Requirement levels in the spec** (customer-facing vs engineering, or a parent-child trace), so a customer
    package can filter to what a customer cares about.
  - **Checks:** a word or item budget per section, every section citing a requirement, no section without a
    visual where the template expects one, and no near-duplicate items. Together with the gate de-duplication
    change above.
  - **Neutral presentation:** the package states facts, alternatives and evidence. Conclusions are the reviewer's,
    so the blind/non-blind critic split stays meaningful.

## Revisit agent memory, and measure what each part of the harness is worth (2026-12-06)

The owner pointed to "The bitter lesson for agent memory" (hatchery.build) and Harness² (google-research/harness2).
They want to revisit how information is stored and made available to agents, and to find a better way to evaluate
how much each element of the harness helps technically, using capable models to do much of that work. The
comparison and a three-layer evaluation plan are in `docs/reviews/agent-memory-and-harness-evaluation.md`. In
short:
- Eisler compresses for the agent: clipped injections and compaction.
- Its verbatim record (`run.sqlite`) is not searchable by agents.
- Re-reading context dominates run 2's cost.
- Nothing measures whether a check, critic or tool changed an outcome.
