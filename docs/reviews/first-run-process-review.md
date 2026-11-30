# Process review after the first real run (USB-PD source)

Written 2026-11-29, while the run's routing retry (iteration 19 of 33) was still going. Inputs:

- The owner's notes in `docs/notes/run-observations.md`.
- The run's data in `~/eisler-data/projects/drone-usb-pd-source`: `metrics/stages.jsonl`, `.eisler/run.sqlite` (every
  model call with its usage), `checks/`, `reviews/` and `decisions/log.jsonl`.
- Two research passes: current practice for running agents (section 4) and how professional teams run electronics
  design (section 5).

The workflow freeze stands (no workflow changes until the first run is finished). Section 7 marks each recommendation
as one of two kinds:

- **fix**: safe to do now; it changes cost or control, not the stage order.
- **after the run**: a workflow change.

Costs are what the API would have charged (pi-ai's `usage.cost`). On the subscription they stand for usage-limit
consumption, not money, but the ratios hold.

## 1. Summary

The run produced good concept work. The critics caught real engineering errors there, but tokens were lost in two
ways:

1. **Context too long.** Generator conversations grew to about 950k tokens before their first compaction. The average
   model call re-read about 290k tokens. A 200k ceiling would have halved the input-side tokens of the whole run. Every
   wait over 5 minutes (critic reviews, library verification) let the cache expire, and the 32 full rewrites that
   followed cost $116.
2. **Problems found late, then loops that cannot converge.** Each of these was found a stage or two after the cheap
   moment to find it:
   - **Library verification ran inside schematic and placement.** It caused one escalation in schematic and two in
     placement, and it stopped the schematic from ever being reviewed by a critic.
   - **Placement passed review without a routability check.** Routing then spent 18 iterations and $136 to reach
     "the remaining 40 connections are blocked by placement" (D-0213). The harness has no path back to placement.

   Stage attempts that ended in escalation cost $355 of $774, which is 46%.

Professional practice orders these differently:

- the library before or alongside schematic;
- the schematic reviewed before layout;
- a floorplan with fan-out and escape checked before placement is committed;
- an engineering change order (ECO) path back from layout to schematic and placement.

The highest-value changes, in order:

1. Bound the generator context: compaction near 200–250k, old images masked, or a reset with a handoff note at each
   iteration.
2. Separate checkpoint rounds from review rounds, and stop on lack of progress, not on a count.
3. Add an "upstream change request" escalation: routing → placement, placement → schematic.
4. Make routability a placement-stage check plus a placement-critic checklist.
5. Move library creation and verification out of the schematic's critical path.
6. Give critics written checklists per stage (schematic layout first; the owner's note 3).
7. Batch mechanical tool work: Code Mode for routing and placement edits.
8. Use a cheaper model or lower effort for the library verifier and other checkable work.

## 2. What the run shows

### 2.1 Spend by stage

| Stage attempt | Outcome | Iterations | Cost | Hours | Tool calls | What failed |
|---|---|---|---|---|---|---|
| intake | passed | 2 | $16 | 0.6 | 157 | |
| concept: input-protection | passed | 2 | $58 | 1.6 | 484 | |
| concept: buck-boost | passed | 2 | $101 | 2.7 | 597 | |
| concept: usb-pd-port | escalated | 3 | $65 | 1.8 | 395 | iteration limit |
| concept: usb-pd-port (retry) | passed | 2 | $62 | 2.2 | 230 | |
| concept: board-mechanics | passed | 3 | $103 | 2.7 | 335 | |
| concept-integration | passed | 2 | $62 | 1.5 | 334 | |
| schematic | escalated, then accepted by the owner | 4 | $87 | 1.6 | 1513 | library.lint ×4, verification.status ×4 |
| pcb-setup | passed | 2 | $13 | 0.4 | 211 | |
| placement | escalated | 4 | $46 | 1.7 | 824 | verification.status ×4 |
| placement (retry) | escalated | 4 | $21 | 0.7 | 402 | verification.status ×4 |
| placement (retry) | passed | 2 | $5 | 0.2 | 117 | |
| routing | escalated | 6 | $69 | 3.1 | 917 | kicad.drc ×6 |
| routing (retry) | escalated | 6 | $19 | 0.9 | 277 | kicad.drc ×6 |
| routing (retry) | escalated | 6 | $48 | 2.0 | 453 | kicad.drc ×6 |
| **Total** | | | **$774** | **23.9** | **7246** | |

Iteration numbers carry on across retries, so routing's third attempt ended at iteration 18.

### 2.2 Where the tokens go

- **By role:**

  | Role | Cost | Share |
  |---|---|---|
  | Generators | $602 | 78% |
  | Critics (blind and design-review) | $126 | 16% |
  | Library verifier | $46 | 6% |

- **By kind:**

  | Kind | Cost |
  |---|---|
  | Cache writes | $297 |
  | Output | $282 |
  | Cache reads | $188 |
  | Uncached input | about zero |

  Caching works: almost nothing is sent uncached. Cache writes cost the most for two reasons:

  - **Every tool result is new context,** and much of it is large.
  - **Waits outlast the cache.** 32 model calls (1% of calls) found the cache empty (`cacheRead: 0`) and rewrote
    their whole context, 120k to 790k tokens each. Each followed a gap of more than 5 minutes, the cache lifetime pi-ai
    uses by default. The gaps were gate rounds (checks then critic reviews, 8–23 min), `library_verify` delegates
    (6–16 min) and long analysis runs. These 32 calls cost $116: 39% of all cache-write spend and 15% of the run.
- **Context length is the multiplier.** About 3,300 model calls averaged about 290k tokens of context. 782 calls ran
  above 500k and 194 above 800k. The run had only 4 compactions. The generator sets only `keepRecentTokens: 40_000`
  and leaves the threshold at pi durable's setting, which sits just under the window. The observed peak was 968k, so
  on a 1M-window model compaction starts only near 1M.
  - Capping every call at 200k would have cut the run's input-side tokens from 978M to 467M.
  - Capping at 400k would have cut them to 739M.

  This is an upper bound: each compaction costs a summary and a fresh cache write.
- **Turns, not tool calls, set the cost.** 7,246 tool calls ran in about 3,300 model turns, about 2.2 per turn.
  Every turn re-reads the whole context, so a routing conversation of 283 turns that reached 957k context is
  where the money goes. Fewer, larger turns (batched edits) save as much as a shorter context does.
- **Images are heavy and stay.** `datasheet_page` and `pcb_render` returned 370 images, about 131 MB of base64
  between them. The largest single `pcb_render` result was 1.9 MB. Each image stays in context until a compaction
  that, in practice, never comes.
- **Thinking.** 57% of output tokens were thinking (5.0M of 8.8M) at `thinkingLevel: medium` for every role.
- **Tool errors.** 271 of 7,246 calls failed. The largest groups:
  - **`source_fetch`**: 71 of 269 calls failed, 404 or 403 from guessed datasheet URLs. There is no distributor API
    (open decision D3).
  - **`library_verify`**: 48 of 111 calls failed on real library errors.
  - **`analysis_run`**: 27 of 110 calls failed on script errors.

### 2.3 What the critics bought

Critics cost 16% and found real faults, mostly in concept. A sample of the blocking findings:

- **Input protection:** VBAT_SENSE was Kelvin-returned to the XT30 − pad with a single-ended consumer, so ground offset
  enters ×11. Both critics found it.
- **Input protection:** inrush current assumed perfect sharing between three capacitors behind one resistor.
- **Buck-boost:** the RT6190 was used with 3–4 mΩ shunts against the datasheet's 10 mΩ "for correct operation".
- **Buck-boost:** an efficiency pass rested on typical values and a model changed after the fact.
- **USB-PD port:** the hard-short case exceeded the FET pulse rating by up to 2×.
- **USB-PD port:** an 85 °C receptacle sat on a board the spec estimates at 73 °C, with nothing sensing it.
- **Intake:** an input capacitor rated at 35 V or more was below the spec's own 36 V transient.
- **Board mechanics:** the ratings did not hold over the ambient range. The re-stated continuous ratings came from
  this.

Three patterns:

- **The two critics overlap heavily.** VBAT_SENSE and R-PD-05 were each found by both. Each critic also found faults
  the other missed: inrush and cost by the blind critic, the shunt value by the design-review critic. Two critics
  are worth it at concept.
- **One finding took three rounds.** R-PD-05 (the hard short at the receptacle) came back in usb-pd-port iterations
  1, 2 and 3. The generator kept the architecture and patched a hand model that was not valid at the computed
  currents. Each round the critics showed the model wrong. A finding that recurs should force a change of method:
  simulate in ngspice, or change the circuit. A third round of the same method does not help.
- **Later stages were barely reviewed:**
  - **schematic:** no critic review at all (section 2.4);
  - **placement:** one blocking finding;
  - **routing:** no critic review yet, because DRC never passed.

  The board, where most first-spin failures are made, has had the least review.

### 2.4 Schematic: never reviewed

The schematic (142 components, 55 part numbers, 30 new symbols, 30 new footprints) escalated at its iteration limit.
`library.lint` reported 29 errors and `verification.status` found 35 of 60 items still draft. The owner accepted it
as it was, so the stage ended `accepted` with `reviews: []`. The design review a professional team treats as the
most valuable one never ran.

Two things combined:

- The schematic stage also creates and verifies the library.
- Critics run only when every check passes.

A library check therefore blocked the circuit review. The owner override (review despite failing checks) came the
day after.

### 2.5 Placement passed with a board that cannot be routed

- **What review accepted.** At placement iteration 10 both critics accepted deviation D-0181. It leaves U3's top pin
  row 0.448 mm from the J1.2 pad (XT30 minus). The design-review critic measured that gap with `pcb_measure`, and both
  critics judged it a hand-solder clearance question.
- **What routing found.** Nobody asked whether U3's pins can still be routed out. U3 pins 19–24 sit under the J1.2
  pad, and no track or via fits on any layer.
- **What routing did about it.** The generator re-mapped two MCU pins (D-0204): a schematic change made inside
  routing, with no schematic re-review. It then stopped at 40 open connections and wrote a change list for
  placement (D-0213):
  - rotate U2;
  - move D7, RT2, Q9, R33 and R45;
  - give R7, R9 and C38 sites next to their ICs.
- **What is missing in the harness.** No stage checks routability: the placement brief says "the board can be
  routed", but no check, checklist or knowledge-base section covers fan-out, escape routing or channel capacity.
  There is also no mechanism to act on D-0213. Escalation offers retry, accept or stop, so routing was retried in
  place twice more.
- **The density figure.** The 75% courtyard-fill criterion the concept stage used to choose 36 × 44 mm (D-0094,
  D-0106, approved at the gate) was the generator's own. The knowledge base has no density rule. Courtyard fill
  measures whether parts fit, not whether the board routes.

### 2.6 Iterations are checkpoints, not review rounds

Only 161 of about 3,300 model calls ended with `stop`; the rest ended in tool calls. In routing each "iteration" is
the generator choosing to hand back for a DRC run after partial progress, for example "54 unconnected, down from 61".

- **The count was wrong as a limit.** The iteration limit counted these checkpoints as review rounds. The third
  attempt made progress for four rounds, by the generator's own counts:

  > 68 → 61 → 54 → 42 → 40 open connections

  Then it made none for two ("this iteration closed nothing"). A count limit treats both phases the same.
- **The progress signal was ignored.** The harness had no rule that used the progress figure. It should have kept
  going during the first phase and escalated with "stalled at placement" after the second.

### 2.7 Other findings

- **Deviations are the release valve, but requirements did not drift after the gate.** The decision log holds 40
  deviations and 9 exclusions among 215 entries.

  | When logged | Deviations | Citing an owner requirement (`R-…`) |
  |---|---|---|
  | Before the gate | 19 | 19 (the owner saw these at the gate) |
  | After the gate | 21 | 2, both about library release status |

  16 of the post-gate deviations were in placement. Post-gate deviations depart from the plan or knowledge-base
  rules, which critics may accept with evidence. Research on critic sycophancy (section 4) still says to watch the
  pattern: count deviations accepted with no change to the artifact.
- **Silkscreen debt.** Placement passed with 278 DRC warnings (152 `silk_overlap`, 119 `silk_over_copper`). Routing
  carries about 264. Silkscreen is a placement-time job in practice, cheaper before tracks surround the parts.
- **Switching models mid-conversation re-writes the cache.** The schematic generator moved from Fable to Opus mid-stage.
  A cache belongs to one model, so the switch pays a full cache write of the context. That is minor here, but a
  reason to switch only at stage boundaries.
- **`board-mechanics` is a concept feature with no circuit.** It cost $103, the most of any concept feature, mostly
  thermal capability work. The work had value (it re-stated the ratings), but as a "feature" it also produced an
  empty schematic sheet (the owner's note 1).

## 3. The owner's three notes

### 3.1 One sheet per concept feature

Agreed, with the cause as the note states it: intake's features are concept units, and the schematic brief maps them
one to one onto sheets.

- **Fix:** intake marks each feature `circuit: true | false`. The schematic brief says "one sheet per functional circuit
  block; features without circuitry get no sheet; the root sheet is the block diagram".
- **The note's question.** "Did either critic flag the empty sheet?" cannot be answered: no critic reviewed the
  schematic (section 2.4).
- **Cause.** Restoring the schematic review (recommendations R5 and R6) is the prerequisite for this class of finding
  to be caught at all.

### 3.2 Per-stage round limits

Agreed that limits should be per stage and configurable, but a count is the wrong control on its own. The data
argue for three changes:

- **Count two kinds of round separately:**
  - **checkpoint rounds:** checks fail and no critic runs; they are cheap and progress is measurable;
  - **review rounds:** critics run; they are expensive and research says most of their gain comes in the first two.
- **Stop on lack of progress.** For checkpoint rounds, continue while the failing-check measure falls:
  - DRC errors and unconnected items;
  - lint errors;
  - draft library items.

  Escalate after two flat rounds, whatever the count.
- **Stop review rounds on recurrence, not on a count.**
  - A blocking finding restated in a second round gets a "change method" instruction.
  - Restated in a third round, it escalates.
  - A per-stage round cap remains only as a cost backstop.

  The exact rules and a backtest on this run are in `context-and-progress-rules.md`.

The observed rounds needed are a starting point for defaults:

| Stage | Rounds needed |
|---|---|
| Intake and concept | 2–3 |
| Concept: usb-pd-port | 5, on one finding |
| Placement | 10, mostly library |
| Routing | more than 18 and not converging |

With progress-based stopping the hard cap matters less. Keep it as a cost backstop, configurable in
`eisler.config.json` as the note proposes.

### 3.3 Schematic layout standards, checked visually by critics

Agreed, and this is the cheapest high-value review content to add. Section 5 lists what professional schematic-review
checklists cover. Three points the note does not have:

- **Separate the checklist from the critic's own judgement.** Research on judges finds YES/NO checklists with
  "cannot determine" allowed and evidence cited per item beat free-form review. Give each item a pass/fail/n.a. and
  a sheet reference.
- **Put the mechanical part in a check.** Text overlap, wires through symbols, off-grid pins, labels not attached to a
  wire end and sheet fill can be measured from the file or the SVG export. A `sch.layout` check makes the
  critic's job judgement only: flow, grouping, readability.
- **The tooling gap decides how good this can get.** Computed text positions, estimated overlaps and wires that drag
  without re-routing (`docs/notes/kicad-sch.md`) mean the generator cannot meet a strict standard yet. Start with
  movable reference and value text and real overlap detection, before writing the standard to a level the tools
  cannot reach.

## 4. Research: running agents well (2025 to late 2026)

Condensed from a research pass over primary sources. Figures from 2026 preprints and vendor self-reports are
marked as weaker evidence. Each item says what it means for Eisler.

1. **One writer per dependent chain, read-only helpers around it.**
   - **Evidence:**
     - Multi-agent systems use about 15× the tokens of chat and pay off for breadth-first, parallel work, not for
       work with shared context ([Anthropic, multi-agent research](https://www.anthropic.com/engineering/multi-agent-research-system)).
     - "Writes stay single-threaded"; a coder plus a reviewer works ([Cognition, 2026](https://cognition.com/blog/multi-agents-working)).
   - **Eisler:** one generator per stage is right. Parallelise what is independent: concept features, which the
     harness already does, and library items, which it does not yet.
2. **A separate evaluator pays at the edge of what the model does reliably alone.** A model judging its own work
   praises mediocre output; a standalone sceptical evaluator is "far more tractable". Anthropic's full harness cost
   about 20× a solo run, and with a stronger model the evaluator shrank to one final pass
   ([harness design for long-running apps](https://www.anthropic.com/engineering/harness-design-long-running-apps)).
   - **Eisler:** keep two critics where they find blocking faults (concept, schematic, placement).
   - **Measure it:** count blocking findings per stage that the generator had to act on. Where that count stays
     near zero across runs (pcb-setup had 1), one critic or a single final pass is enough.
3. **Deterministic checks first; turn repeated critic findings into checks.**
   - **Evidence:**
     - Self-correction without external feedback does not improve results and often worsens them
       ([arXiv 2310.01798](https://arxiv.org/abs/2310.01798), [2406.01297](https://arxiv.org/abs/2406.01297)).
     - A sound verifier with plain re-prompting keeps most of the gain ([2402.08115](https://arxiv.org/abs/2402.08115)).
     - Agents grounded in KiCad's own engine beat open-loop baselines ([2607.05915](https://arxiv.org/abs/2607.05915),
       preprint).
     - OpenAI's harness-engineering write-up turns recurring review comments into lints whose messages say how to fix
       them ([OpenAI](https://openai.com/index/harness-engineering/)).
   - **Eisler:** the order (checks → blind → design review) is right. The gap is which checks exist: routability,
     schematic layout and silkscreen are left to critics or to nobody.
4. **The blind critic must stay blind, and informed critics can be swayed.**
   - **Evidence:** LLM judges show three biases:
     - authority and "refined answer" bias ([2410.02736](https://arxiv.org/html/2410.02736));
     - sycophancy when told who wrote the work ([2310.13548](https://arxiv.org/abs/2310.13548));
     - a preference for their own model's text ([2404.13076](https://arxiv.org/abs/2404.13076)).
   - **Eisler:** keep `package.md` factual (decisions, numbers, alternatives), never advocacy or "verified" claims. Ask
     the design-review critic to recompute key numbers from sources; its brief already tells it to re-run analyses.
5. **Critics give way under rebuttal.** Models changed about 46% of answers when merely asked "are you sure?"
   ([2311.08596](https://arxiv.org/abs/2311.08596)).
   - **Eisler:** from iteration 2 each critic reads the generator's response to its finding. Track how often a
     blocking finding is closed by accepting a deviation with no change to the artifact (40 deviations in this run).
     The owner can then spot-check that set.
6. **Checklists with thresholds, "cannot determine" allowed, one judge per dimension.**
   - **Evidence:**
     - YES/NO checklists raised judge–human agreement and improved checklist-guided revision
       ([2410.03608](https://arxiv.org/abs/2410.03608)).
     - Anthropic calibrates evaluators with few-shot score breakdowns and hard per-criterion thresholds, and fixes
       leniency by reading logs where the evaluator "talks itself into" approving.
     - "A reviewer that's asked to find problems will always find something", so ask for correctness gaps and say
       what is out of scope ([Claude Code best practices](https://code.claude.com/docs/en/best-practices)).
   - **Eisler:** the only checklists today are for library items. Write checklists for each stage, with each item
     citing where its evidence lives: schematic review, schematic layout, placement (including routability), routing
     and release.
7. **Few rounds; stop when progress stops.**
   - **Evidence:**
     - Most self-repair gain comes in the first two rounds ([2604.10508](https://arxiv.org/abs/2604.10508), preprint).
     - Without new outside information, revision adds about nothing ([2607.28908](https://arxiv.org/abs/2607.28908),
       preprint).
     - An imperfect verifier caps accuracy however many retries run ([2411.17501](https://arxiv.org/abs/2411.17501)).
     - Anthropic's evaluator loop plateaued, and a middle iteration was sometimes the best.
   - **Eisler:** this is section 3.2. Escalate on two flat rounds, and offer the best committed revision, not the
     last one.
8. **Small, high-signal context; paths, not contents.**
   - **Evidence:** accuracy falls as input grows, even on simple tasks
     ([Chroma, context rot](https://www.trychroma.com/research/context-rot)). Load "the smallest set of high-signal
     tokens" and fetch by path when needed
     ([Anthropic, context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)).
   - **Eisler:** generators at 500–950k context are well past where this bites. It costs quality as well as
     tokens.
9. **Clear stale tool output before summarising.**
   - **Evidence:**
     - Masking old tool observations halved cost and matched LLM summarisation ([2508.21433](https://arxiv.org/abs/2508.21433)).
     - Anthropic's context editing reports 84% fewer tokens over 100 turns
       ([context management](https://claude.com/blog/context-management)).
   - **Eisler:** pi durable's `beforeRequest` hook can replace the messages of one request without touching storage.
     Mask what the request no longer needs:
     - images older than the last few;
     - check results a later run superseded;
     - file reads of files written since.
   - **Already right:** re-stating the requirement and open findings in every continue message. Manus calls this
     "recitation".
10. **Keep state in structured files, one file per item.**
    - **Evidence:**
      - Anthropic's long-running harness used a JSON feature list, a progress log, git, and one feature at a time
        ([effective harnesses](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)).
      - Agents writing to one shared file kept 41 of 57 facts; one page per item kept all 57
        ([components of agent memory](https://www.anthropic.com/research/components-of-agent-memory)).
    - **Eisler:** the decision log, check results and review files already work this way. This is what makes a
      context reset at each iteration (R1) safe: the state the generator needs is on disk.
11. **Write prompts so they cache.**
    - **Evidence:** keep the prefix stable, append only, serialise deterministically, and keep the tool set fixed per
      conversation ([Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)). A
      change of tools, or of model, invalidates the cache
      ([prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)).
    - **Eisler:** caching already works (input at about zero cost). Switch models only at stage boundaries.
12. **Tool output short, named, actionable; full detail on disk.**
    - **Evidence:**
      - Return names, not UUIDs; offer concise and detailed modes; make errors specific
        ([writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)).
      - The C-compiler harness printed a few lines and kept the rest in files: "the task verifier [must be] nearly
        perfect, otherwise Claude will solve the wrong problem" ([building a C compiler](https://www.anthropic.com/engineering/building-c-compiler)).
    - **Eisler:** DRC feedback already gives counts by rule. Two changes:
      - Default renders to a cropped, lower-resolution region and return the full image only on request.
      - The continue message lists `unconnected_items` with their coordinates. Grouped by blocking component, they
        would show the placement cause directly ("U3 pins 19–24: no escape").
13. **Try lower effort before a smaller model; compare cost per completed stage.**
    - **Evidence:**
      - Running everything at low effort and re-running only failures higher was about 40% cheaper at the same
        pass rate ([cost and intelligence guide](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence)).
      - Smaller models suit "high-volume … work with checkable outputs" (same guide).
      - High effort for planning and verification with lower effort for building beat high effort throughout
        ([LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering), vendor report).
    - **Eisler:** the library verifier's output is checkable (lint, a checklist of datasheet facts), and so are
      routing's mechanical edits. Raise effort on the retry after a failed review round, not everywhere.
14. **Show the agent its budget.**
    - **Evidence:** budget and time awareness made agents finish and verify (same sources).
    - **Eisler:** continue messages already say "iteration k / N". Add the measure that matters (open connections,
      draft items) and the remaining progress budget.
15. **Trace everything; test the harness with frozen reference runs.**
    - **Evidence:** start with 20–50 tasks taken from real failures, grade the end state, and keep regression suites
      separate from capability suites
      ([demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)). "Every component
      in a harness encodes an assumption about what the model can't do on its own"; re-test those assumptions after
      model upgrades.
    - **Eisler:** see section 8. This run's failures are the first eval cases:
      - the U3/J1 escape;
      - the R-PD-05 model loop;
      - the 35 V capacitor.
16. **Approve the plan, escalate on thresholds, keep gates few.** Plan approval moves oversight "from the individual
    step to the overall strategy" ([trustworthy agents](https://www.anthropic.com/research/trustworthy-agents)).
    Escalate when retries run out and before irreversible actions.
    - **Eisler:** the single concept/BOM gate matches this. The owner's rulings on escalations are calibration data
      for the critics; record them as such.

## 5. Research: how professional teams run electronics design

Condensed from a research pass over:

- **Process references:** NASA NPR 7123.1D, Siemens' and Altium's process and checklist material, and
  azonenberg's open PCB checklists.
- **Vendor design notes:** TI layout notes for buck-boost converters (SLVAER0, SNVA803) and ADI notes on
  hot-plug and MLCC behaviour.
- **AdvancedPCB:** the Aurora facility capability sheet.

Numbers marked (est.) are first-order estimates from that pass.

### 5.1 The phase sequence and its gates

The usual industry flow ([Siemens](https://blogs.sw.siemens.com/electronic-systems-design/2022/09/06/what-is-the-pcb-design-process/)):

1. Specification.
2. In parallel: **libraries, stackup and simulation models**.
3. Simulation and schematic, with review loops.
4. Placement, then a **stakeholder placement review**.
5. **Critical routing, then a review**.
6. Remaining routing and drawings.
7. A final DFM/DFA review with all stakeholders.
8. Release.

NASA's gate logic ([NPR 7123.1D](https://explorers.larc.nasa.gov/APSMEX25/SMEX/pdf_files/NASA02_NPR_7123_1D.pdf))
adds three disciplines:

- **Requirements gate.** Every requirement is a quantified "shall", traceable, with a verification method: test,
  analysis, inspection or demonstration.
- **Preliminary design review (PDR, the concept gate).** The design is expected to meet requirements "at an
  acceptable level of risk", with margins shown.
- **Critical design review (CDR, the release gate).** The design meets them "with adequate margins".

Review mechanics worth copying:

- Success criteria are agreed before the review.
- Findings are logged and closed, or given a closure plan, before the next gate.
- Deviations become formal waivers, approved by an authority rather than by the reviewers.

### 5.2 Reviews, and the items most often missed

- **Concept review:**
  - every part active (not end-of-life, not "not recommended for new designs") and in stock;
  - every regulator input inside its operating range;
  - total load analysed.

  Sources: [Altium schematic checklist](https://resources.altium.com/p/schematic-review-checklist).
- **Schematic review, before layout, by a peer plus a subject specialist.** A documented case: a peer-only review
  missed a power-sequencing fault that a specialist would have caught, at the cost of two respins
  ([I-Connect007](https://iconnect007.com/article/125571/oops-i-did-it-again-survey-details-most-common-design-errors/125574/design)).
  Often-missed items:
  - **errata** read for every major device;
  - exposed pads on the right net, which is not always ground;
  - MLCC capacitance derated on its DC-bias curve: an 0805 kept about 33% of its value at 12 V
    ([ADI](https://www.analog.com/en/resources/technical-articles/temperature-and-voltage-variation-ceramic-capacitor.html));
  - the current-sense resistor outside the switching loop;
  - stability of each switcher simulated across load;
  - gate and enable pins in a defined state at power-up;
  - external power outputs current-limited and every external pin ESD-protected;
  - a test point on every rail, and 0 Ω links to isolate stages;
  - symbol pinouts checked against the datasheet even for "trusted" parts.

  Sources: [azonenberg checklists](https://github.com/azonenberg/pcb-checklist).
- **Library review:**
  - top versus bottom view of the pinout;
  - 3D model against the footprint;
  - 1:1 print against the real part;
  - mask opening on every pad.
- **Placement review, with mechanical and manufacturing present:**
  - screw-head and washer clearance;
  - enclosure and stack fit from the STEP model;
  - MLCCs away from flex points and mounting holes;
  - hot loops placed first.

  Sources: [Altium layout checklist](https://resources.altium.com/p/pcb-design-and-review-checklist).
- **Layout review:**
  - width and via count of each high-current path against its calculation;
  - unbroken ground under the hot loops;
  - Kelvin sense lines as a coupled pair;
  - analogue and power ground joined at one net tie;
  - no plane slots cut by via antipads.
- **Final DFM, DFA and DFT review:**
  - rules within fab capability;
  - finish specified;
  - fiducials;
  - QFN exposed-pad paste segmented to 50–80% coverage;
  - no uncapped vias in pads;
  - probe access to test points.
- **Gerber review:**
  - re-run DRC and the zone fill before export;
  - inspect the output in a viewer;
  - AdvancedPCB's [FreeDFM](https://www.advancedpcb.com/en-us/tools/free-dfm-filecheck/) checks mask, drill, width,
    spacing and annular ring.

### 5.3 Where real teams iterate

- **Budgets change the spec,** and those changes go back to the owner before schematic. Eisler's gate does this.
- **Mechanical first:** outline, holes, connectors and height are fixed before placement; changing them later is
  expensive.
- **Stackup and fab rules before placement,** because widths, vias and layer use depend on them. Copper weight then
  feeds back into package choice. At AdvancedPCB, 2 oz outer copper needs 10/10 mil trace and space, which conflicts
  with 0.5 mm-pitch pads; the usual answer is 1 oz outer and 2 oz inner
  ([Aurora capabilities](https://www.advancedpcb.com/getmedia/6c0a8498-98c6-46f5-98c3-897a1d259dd0/AdvancedPCB_Aurora-Facility-Capabilities-2026-Final.pdf)).
- **Footprints verified before they are placed.**
- **Placement feeds back into the schematic by back-annotation** (pin and gate swaps, added test points, DNP
  pads). The schematic stays the master. This is what D-0204 did informally.
- **Critical nets routed first and reviewed on their own.**
- **Thermal and loss estimates redone** after placement, after fab DFM feedback, and after the first build.

### 5.4 Power-converter specifics for this board

- **"30×30" is a hole pattern, not an outline.** Typical FPV boards on a 30.5 mm pattern are near 40 × 40 mm (a
  [SpeedyBee F405 V4](https://betaflight.com/docs/wiki/boards/current/SPEEDYBEEF405V4) is 41.6 × 39.4 mm). The run's
  36 × 44 mm outline with the hole pattern kept is in line with practice.
- **100 W at 8 V in is about 13 A input (est.).** Vendor reference designs rate 20 V / 5 A only from about 12 V in.
  Plan the offered power profiles (PDOs) against input voltage; the run did, with ratings "from 12 V" in concept.
- **20 V / 5 A needs an e-marked cable.** The source supplies VCONN and reads the cable's marker, otherwise 3 A. VBUS
  stays off until attach and is discharged on detach ([TI](https://www.ti.com/document-viewer/lit/html/SLYY228/GUID-28DC92F2-46CF-4D09-9D51-770D02D4DFC2)).
  The run covered VCONN and discharge.
- **Thermal (est.).** At 95–97% efficiency the loss is 3–5 W at 100 W.
  - **Still air:** about 16 W/m²K (convection plus radiation) over both faces of a 36 × 44 mm board gives about
    20 K/W. A 100 W continuous rating in still air at 45 °C ambient is therefore not credible, which is where the
    board-mechanics stage ended up.
  - **The spec should say:** the cooling assumption (airflow from props) and a derating curve.
  - **Datasheet θJA:** does not transfer to this board
    ([TI SPRA953](https://www.ti.com/lit/SPRA953)).
- **Copper (est.).** By IPC-2221, 13 A on an outer layer at a 20 °C rise needs about 3.3 mm of 2 oz copper or
  6.7 mm of 1 oz. IPC-2152 credits planes and is less conservative. Finished traces etch up to about 20% thinner.
- **Stackup and loops.**
  - **Layers:** four, with solid ground on L2 under both hot loops (buck leg and boost leg) and a thin L1–L2
    dielectric.
  - **Loop geometry:** TI measured a vertically stacked loop at about 2 mm² and under 500 pH, against about 20 mm²
    and over 1 nH side by side, with about 4 V less overshoot ([SNVA803](https://www.ti.com/lit/pdf/snva803)).
  - **Switch node:** keep the copper small, route each gate drive beside its return, and put thermal vias on PGND and
    VOUT ([SLVAER0](https://www.ti.com/lit/pdf/slvaer0)).
- **Input capacitors.** Ceramic-only inputs ring to about twice the input on hot-plug, so add damped bulk
  capacitance ([ADI AN-88](https://www-cce.cldnet.analog.com/media/en/technical-documentation/application-notes/an88f.pdf)).
  The run has `hotplug-transient` and `bus-spike-stress` analyses.

### 5.5 First-spin failures and the step that catches them

| Failure | Caught by | Eisler today |
|---|---|---|
| Wrong or mirrored footprint, pin map | Library review, 1:1 print, 3D check | Verifier with checklists; 35 of 60 items still draft at schematic |
| Obsolete or unavailable part | Lifecycle check at concept and release | Not checked: no lifecycle field, no distributor API |
| Thermal failure, θJA misused | Concept budget, re-check after placement | Strong at concept; analyses tied to revisions |
| Ringing or EMI from loop area or switch-node pour | Placement review | `pcb/plan.md` loops; no loop-geometry check |
| Over-voltage from hot-plug or ESC spikes | Schematic review, bring-up | Concept analyses; schematic never reviewed |
| MLCC capacitance collapse | Derating calculation | Covered in concept |
| Sequencing, misapplied reuse | Specialist review, simulation | Partly (concept analyses) |
| Mechanical tolerance chain, MCAD drift | Placement review with STEP | No 3D or stack-height item in any checklist |
| Board never negotiates 5 A | Spec review | Covered (e-marker, VCONN) |
| Copper weight against pad pitch | Fab rules in DRC, FreeDFM | `pcb.fab-rules`; stackup is a placeholder (D8) |
| QFN voids, floating parts | DFA review | Library style covers paste; no DFA checklist |
| Board cannot be debugged | DFT review | Test points exist; no DFT checklist |
| Errata ignored | Schematic review | Not mentioned anywhere in the run |

The concept stage compares well with professional practice. The weak part is everything from library onwards:
reviews that never ran, checklists that do not exist, and no route back upstream.

## 6. Eisler against professional practice

| Professional practice | Eisler today | Gap |
|---|---|---|
| Requirements with a verification method each, traced to the stage that closes them | Spec with `R-…` ids, assumptions, three questions or fewer | No verification method or matrix (R10) |
| Concept review with budgets, trades, lifecycle, floorplan, risk | Per-feature concept, integration, budgets, gate | Strong. Missing lifecycle, errata, a density figure that predicts routability |
| Library, stackup and models in parallel after the spec | Library built and verified inside schematic and placement | R5 |
| Schematic review, peer plus specialist, before layout | Critics only once every check passes; skipped this run | R5, R6 |
| Layout setup: outline, stackup confirmed with the fab, rules loaded | pcb-setup with fab rules | Stackup is a placeholder (D8) |
| Placement review: mechanical, manufacturing, 3D fit | Placement critics; no routability or 3D item | R4, R6 |
| Back-annotation and ECO from layout to schematic | No path; routing re-mapped MCU pins unreviewed | R3 |
| Critical routing, then a review, then the rest | One routing stage; critics only after a clean DRC | R7 |
| Final DFM/DFA/DFT review | Release stage with checks and critics | Needs a checklist (R6). FreeDFM is a manual step for the owner before ordering |
| Findings closed before the next gate; waivers approved by an authority | Findings, responses, deviations accepted by critics | Acceptable after the gate, since requirements did not drift (2.7). Track it (R13) |
| Verification matrix run at bring-up | Report | R10 gives the report a bring-up test plan |

## 7. Recommendations, ranked by tokens saved and quality gained

**Fix** means safe during the freeze: it changes cost or control, not the stage order. **After the run** means a
workflow change, collected here for the post-run decision.

### R1. Bound the generator's context (fix)

Expected effect: about half the input-side tokens (section 2.2) and better attention late in long stages.
`context-and-progress-rules.md` Part A defines what must survive a compaction, where each fact lives, and how to
measure that results are not hurt. Three layers, cheapest first:

1. **Compaction threshold from config.** The harness already passes `limits.compactionModelOverrides` to pi durable,
   but `packages/app/src/config.ts` does not read it from `eisler.config.json`. Expose it, then set for each 1M-window
   model:

   | Setting | Value | Effect |
   |---|---|---|
   | `reserveTokens` | `750000` | blocking compaction from about 250k |
   | `backgroundTokens` | `50000` | background compaction from about 200k |
   | `keepRecentTokens` | `40000` | today's value |

2. **Mask what the next request no longer needs, using pi durable's `beforeRequest` hook.** Stored history is
   unchanged. Replace with a one-line stub that says how to get the content back:
   - images older than the last three;
   - check results a later run superseded;
   - reads of files written since.
3. **Reset at each iteration boundary.** Use `reset(handoff)` with the stage brief, the continue message and a short
   generator-written `progress.md` per stage. Critics already get a fresh conversation every iteration; the generator
   would get the same. This is the long-running-harness pattern (state on disk, fresh context). Eisler's state is
   already on disk, so the cost is small.

Risk: a summary or reset loses a detail the generator needed. Mitigations: the continue message re-states the facts;
the files, decision log and checks are on disk.

### R2. Count checkpoint rounds and review rounds separately; stop when progress stops (fix)

This is the owner's note 2, with the control changed. The exact measures, thresholds, response ladder and a backtest
on this run are in `context-and-progress-rules.md` Part B.

- **Checkpoint rounds** (checks fail, no critic) do not use up review rounds. They continue while a progress figure
  falls:
  - errors plus unconnected items;
  - lint errors;
  - draft library items.

  Defects carry keys, so "nothing touched" and "fixing one broke another" can be told apart. Two flat rounds are a
  stall. The response ladder:

  1. Critics review the failing state, and the generator's context is reset.
  2. If that brings no progress, escalate, naming the best committed iteration.
- **Review rounds:**
  - A blocking finding restated in a second round sends a continue message that requires a change of method:
    simulate, change the circuit, or log a deviation for the owner.
  - A third time escalates.
  - A per-stage round cap in `eisler.config.json` (default 6) is only a cost backstop.

The R-PD-05 loop (section 2.3) and routing (section 2.6) are the cases this fixes.

### R3. Upstream change requests (after the run; a manual version works now)

A generator can raise a structured change request against an earlier stage (routing → placement, placement →
schematic): items, evidence and the decision id. The escalation then offers "re-open placement with these items"
beside retry, accept and stop.

Changes of the back-annotation class may be made in place, and then trigger ERC plus a one-critic review of the
schematic diff:

- pin or gate swaps;
- added test points;
- DNP pads.

**For this run, now:** post D-0213's list as feedback on the board, then start a revision run from placement
(`POST …/run { fromStage: "placement" }`, which is `startRun(slug, { fromStage: "placement" })`). This is already
supported, and is more likely to converge than more routing retries at the same placement. The routed copper stays
in the board, so expect the re-entered routing stage to repair the tracks around the parts that moved.

### R4. Make routability part of placement (after the run)

The U3/J1 case would have been caught by any of these.

- **A deterministic `pcb.escape` check** (kicad-python): for each pad of a fine-pitch part, can a minimum-width track
  plus clearance leave it on some layer, or reach a via site within a few millimetres? Report blocked pads by
  reference and pin. A ratsnest-congestion figure per region is a second, rougher signal.
- **A fan-out plan in `pcb/plan.md`:** escape direction and layer for each IC, via sites for each decoupling group.
  Critics check the board against it.
- **A placement checklist item:** no locked connector pad shadows IC pins; each dense group has a channel out.
- **A knowledge-base section `design.routability`:**
  - density heuristics: courtyard fill is not enough, so count pins per area and channels;
  - escape patterns;
  - via-in-pad policy and cost at AdvancedPCB.

A trial autoroute used only as a probe would also detect this. The owner ruled out pushing models toward
autorouters, so it is listed for the owner's decision and not recommended here.

### R5. Take library work off the schematic's critical path (after the run)

- **Start a library track right after the gate.** Parts are known from the BOM. Run items in parallel: they are
  independent, which is where multiple agents pay off.
- **Schematic critics review the circuit even while some symbols are draft.** Their brief lists the draft items.
- **Change what verification status blocks:**

  | Item | Must be verified before |
  |---|---|
  | Symbols | Placement |
  | Footprints and 3D models | They are placed |
  | Everything | Release |

  The professional rule is "verify a footprint before placing it".
- **Try a cheaper verifier.** Its output is checkable, so test it against this run's 60 items first. A wrong pinout
  is a classic first-spin failure, so prove the cheaper one on known cases.

In this run the stage attempts that escalated on library checks cost $154: schematic $87, placement $46 and $21.
They also stopped the schematic review. Waiting on `library_verify` was also one cause of the cache misses in
section 2.2.

### R6. A written checklist for each stage, for critics (after the run; content work)

Each item is pass, fail, n.a. or cannot-determine, with an evidence path. Contents, from section 5.2:

- **Schematic review:**
  - errata read;
  - exposed-pad nets;
  - MLCC derating;
  - sense resistor outside the loop;
  - stability simulated;
  - defined states at power-up;
  - current limit and ESD on external pins;
  - test points and isolation links;
  - pinouts against the datasheet.
- **Schematic layout** (the owner's note 3), with a `sch.layout` check for what is measurable.
- **Placement:**
  - hot-loop geometry;
  - routability (R4);
  - STEP and stack-height fit;
  - MLCCs away from mounting holes;
  - silkscreen.
- **Routing:**
  - width and via count against each calculation;
  - unbroken ground under the hot loops;
  - Kelvin pairs;
  - net tie;
  - plane slots.
- **Release (DFM, DFA, DFT):**
  - fiducials;
  - paste;
  - via-in-pad;
  - probe access;
  - finish and fab notes;
  - FreeDFM as an owner step.

Give the design-review critic the specialist checklists (power at concept, schematic and placement; DFM at release)
rather than adding critics: same tokens, the specialist coverage a peer-only review lacks.

### R7. Split routing into critical routing (reviewed) and completion (check-gated) (after the run)

- **Critical routing:** power, hot loops and sense nets first, reviewed by both critics. The most important copper
  on this board is reviewed early, instead of never while DRC still fails.
- **Completion:** gated by DRC, with progress-based stopping (R2). It is mechanical, so it can run at lower effort,
  in Code Mode (R8).

### R8. Batch mechanical edits (fix)

Every turn re-reads the whole context, so turns multiply cost: routing made 548 `pcb_route` calls in 683 model
turns, at 300–950k context. Enable pi durable's Code Mode for placement and routing generators. A script makes many tool calls and only
its printed summary reaches the model, so a group of routes and its DRC delta take one turn. A simpler first step is
a list-taking `pcb_route`.

### R9. Model and effort per role (fix: config)

Every role runs at `medium` thinking on the top model; 57% of output was thinking. Measure before changing:

- the library verifier and report critic at lower effort or on a smaller model;
- higher effort only for concept generators and critics, where the blocking findings come from;
- higher effort on the retry after a failed review round.

Switch models only at stage boundaries (cache).

### R10. A requirements verification matrix (after the run)

Intake gives each requirement:

- a verification method: analysis, inspection, test or demonstration;
- the stage that closes it.

Each stage's critics check the requirements their stage owns. The report presents the matrix with evidence links,
which is the owner's "every result is verifiable". Unclosed rows become the bring-up test plan. The cost is small
and it focuses review.

### R11. Part lifecycle and errata (after the run)

- **Part records** gain lifecycle status and an errata document, checked at concept and at release.
- **A distributor API (open decision D3)** fixes this and datasheet fetching together. `source_fetch` failed 71 of
  269 times, mostly on guessed URLs.

### R12. Silkscreen at placement (after the run)

Make `silk_overlap` and `silk_over_copper` placement-exit items, with a threshold or a checklist item. It is cheaper
before tracks surround the parts; 278 warnings were carried into routing.

### R13. Watch deviations (fix: metrics)

- **Count:** deviations accepted with no change to the artifact, per critic and stage.
- **Escalate:** a post-gate deviation against an owner requirement is a non-convergence on that requirement. Only 2
  in this run, so cheap.

### R14. Image economy (fix)

- **Renders:** `pcb_render` defaults to a cropped region at modest resolution, full board on request.
- **Datasheets:** `datasheet_page` returns text where the page has it and the image only when asked.
- **Old images:** masked together with R1.2.

### R15. Cache misses on long waits (fix, after R1)

Every wait over 5 minutes cost a full rewrite of the generator's context (section 2.2): $116 in this run.

- **A one-hour lifetime does not help on its own.** pi-ai's `cacheRetention: "long"` (or `PI_CACHE_RETENTION=long`)
  makes every ordinary cache write cost 2× base instead of 1.25×. On this run's numbers that adds about $110 and
  saves about $116, so it roughly breaks even.
- **The structural fixes are better:**
  - with R1 the context a miss must rewrite is 200k, not 800k;
  - with R5 the generator no longer waits on `library_verify`.
- **What remains is the critic phase.** pi-ai ships cache-warming helpers (`cache-warming.js`: a refresh at 90% of
  the lifetime, when it pays for itself). pi durable does not schedule them, so the harness would. For a 700k context
  a refresh is a cache read of about 0.1× base each, against a 1.25× rewrite.

## 8. What to measure, and how to test the harness cheaply

- **Extend `metrics/stages.jsonl`.** `run.sqlite` already holds per-call usage. Add per stage:
  - cache-read and cache-write tokens;
  - largest context;
  - turns;
  - images in context;
  - compactions;
  - the progress figure per iteration.
- **Extend the reviews data:**
  - blocking findings acted on, against those closed by deviation;
  - findings restated across rounds;
  - overlap between the two critics.
- **Record the owner's rulings on escalations and overrides** as labels for critic calibration.
- **Critic replay evals.** Freeze this run's artifacts at the moment each known fault existed, and run only the critic
  on them. Each case is one critic conversation, a few dollars, not a stage re-run. Cases:

  | Fault | Stage |
  |---|---|
  | The 35 V capacitor | Intake |
  | The VBAT_SENSE ×11 | Concept: input-protection |
  | The U3/J1 escape | Placement iteration 10 |
  | The empty `board-mechanics` sheet | Schematic |

  A checklist or prompt change must still catch them. This is the regression suite the agent research recommends,
  sized for a hobby budget.
- **Stage replay.** For control changes (R1, R2, R8), replay one stage from its committed inputs, for example the
  routing stage from placement's commit, and compare cost and outcome.

## 9. Decisions for the owner

1. **Current run:** continue the routing retry as it is, or re-run from placement with D-0213's change list (R3,
   manual).
2. **Fixes during the freeze:** apply R1, R2, R8, R9, R14 and R15 before finishing the run, or keep the run's settings as
   the baseline and apply them to the next run. Applying R1 mid-run changes nothing upstream, but makes routing's cost
   incomparable with this run's.
3. **Routability probe:** allowed or not. A trial autoroute used only as a check (R4) is the most reliable detector,
   but it conflicts with the "no autorouter" stance.
4. **Distributor API (D3)** for lifecycle, stock and datasheet URLs (R11).
5. **After the run,** which workflow changes to make: R3–R7 and R10–R12 change the stage table or the briefs.
