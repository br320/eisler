# Agent memory and harness evaluation: Eisler against two current approaches

Written 2026-12-06 at the owner's request. They pointed to two sources and asked two things:
- How does Eisler's way of storing information and making it available to agents compare?
- How can we judge how much each part of the harness actually helps technically, and improve it, using capable
  models (Opus 5.5, Fable 5.2) to do much of the work?

Status: discussion document. Nothing here is decided or built.

## The two sources, in short

**"The bitter lesson for agent memory"** (hatchery.build, 2026-12-02).
- **The argument:** memory systems that compress at write time lose information that matters later. That covers
  fact extraction into a vector store, rolling summaries and compaction, and wikis prepared in advance. They try to
  guess future questions.
- **The proposal:** keep a verbatim, append-only event log, for example in SQLite. Give the agent tools to list
  sessions, search them full-text (FTS5), read a verbatim window and run read-only SQL. Compression happens at
  query time, chosen by the agent ("closed-loop"), not by the harness ("open-loop").
- **The results:** the raw log plus search beat every packaged memory system on the author's benchmark, at a
  fraction of the cost (85.7% at $4.73 against 65–84% at $12–143).
  - A wiki written by a separate "dreamer" agent helped weaker models (Sonnet, Haiku: +0.13 to +0.23 reward).
  - The same wiki was neutral or slightly negative for the strongest models (Opus 5.5: −0.011).
- **Caveats:**
  - The benchmarks are conversational memory and question answering, not long engineering tasks.
  - The benchmark is partly the author's own, and some competitor figures are self-reported.
  - The proposed cache and index hierarchy over the log is not built or tested.

**Harness² (google-research/harness2, paper arXiv 2610.14224).**
- **What it does:** improves a harness, not the model, automatically.
- **The harness is eight editable files:** system prompt, guardrails, memory, skills, tool guidance, scripts,
  subagents and middleware.
- **Each task runs Propose → Probe → Compose:**
  - an editor model proposes a generic and a domain-specific change;
  - both are run on the same task beside a reference run;
  - edits are kept only where the behavioural contrast supports them.
- **What it keeps:** lessons go into a per-domain "improvement library", each with an EXPERIENCE.md, and only when
  backed by an execution contrast. Later tasks reuse entries selectively; they do not inherit them wholesale.
- **The results:**
  - Up to +11.8 points from one step.
  - Another +3 to +7 points from five parallel candidates.
  - A weaker model with an improved harness beat a stronger model on the base harness.
  - Retrieval memory (ReasoningBank) sometimes made things worse.
- **Caveats:**
  - Contrasts are noisy ("execution stochasticity and shared model biases").
  - Selection can pick weaker candidates.
  - Every step costs extra full executions.

## How Eisler handles information today

From the code (`packages/harness/src/context.ts`, `project.ts`, `briefs.ts`, `gate-task.ts`, `builtin-tools.ts`)
and run 2's metrics.

| Concern | Eisler today | In the post's terms |
|---|---|---|
| Long conversations | One generator conversation per stage attempt, kept across rounds. Old images and superseded or very large tool results are masked per request (stored history untouched). Compaction toward 600k keeps 80k verbatim, plus a compaction at round boundaries when the context is ≥400k | Open-loop compression |
| What an agent is handed | The brief injects the stage brief, open findings, the gate decision (3000 chars) and `spec.md` (first 4000 chars). Each round's message injects a state block: the last 25 decisions, the last 40 files written, the top 12 tool errors and `progress.md` (3000 chars) | Harness-chosen top-k with truncation |
| Notes the agent keeps | `progress.md` (checked), `notes.md` (prompt only), `package.md`, `decisions/log.jsonl` | An agent-written wiki |
| Verbatim history | Exists: pi-durable stores every conversation in `.eisler/run.sqlite`. No agent can query it | The raw log exists but has no tools |
| Agent-driven retrieval | `read_file` (60k chars, paged), `list_files`, `view_image`. No search over project files, transcripts or findings. `kb_search` is keyword scoring over the design-rules reference only | Very thin closed loop |
| Critics | A fresh conversation every round; they read the artifacts with tools | Closed-loop, but no search |
| Memory across runs | Only the shared library and part usage counts. No lessons from past runs; run 1 was archived wholesale | None |

What run 2 shows (`metrics/stages.jsonl`, $1183, 22 stage attempts):
- **Re-reading context dominates.** Agents read 1,726M cached tokens against 19M output tokens, over about 15.6k
  tool calls: on the order of 110k tokens of context re-read per tool call.
- **Generators carry the cost:** 86% of it.
- **Most expensive stages:** the concept features (each one long conversation of 800–2400 calls, $53–234) and
  library (14 rounds, 2363 calls, $131).
- **Compaction:** it happened 13 times. The earlier 250k setting thrashed (15 compactions in 421 calls); raising
  the target to 600k fixed the thrash but kept every call large.

Reading: the post's argument applies to Eisler. The harness compresses for the agent twice: by injecting clipped
summaries, and by compacting. The verbatim record exists, but the agent cannot search it. Eisler runs only
frontier models, so the post's wiki result (neutral for the strongest models) suggests that much of the
hand-curated injection could give way to better retrieval tools. The cost profile suggests the same, because
long conversations are what make each call expensive.

The caveat matters: a PCB stage is a long, stateful construction task, not question answering over past chats.
The post's evidence does not prove that shorter conversations plus search work as well here. That has to be
measured; see below.

## Possible memory changes, for discussion

Cheapest first. Each one is a candidate to evaluate, not a decision.

1. **Search tools over what already exists.**
   - `project_search` (full text over project files, findings, check results and the decision log) and
     `project_query` (read-only SQL over an index of them).
   - `transcript_search` and `transcript_read` over this run's pi-durable conversations, and over archived runs
     once they are indexed.
   - These cost little, change no workflow and serve the side chat (see `docs/notes/run-observations.md`) and the
     critics as well.
2. **Inject less, point more.** Replace clipped injections (spec 4000 chars, `progress.md` 3000 chars, the last 25
   decisions) with a short index of what exists and where, and let the agent pull what it needs.
   - The post's Opus result predicts no loss.
   - A probe (below) would show whether that holds here.
3. **A fresh conversation per round instead of one long one.**
   - The generator starts each round from the brief, its own `progress.md` and the round's findings.
   - It reaches earlier rounds through the transcript tools, verbatim.
   - This removes compaction and the 110k re-read per tool call. It is the biggest potential cost change, and the
     riskiest, because the generator loses its working memory of why things are as they are unless it searches
     well.
4. **Memory across runs.** Index archived runs (run 1, run 2) so a new project can search how a past design
   handled the same part, rule or review finding.
   - Lessons as a curated file only if a probe shows they help.
   - Harness² keeps lessons only with execution evidence, and the post found wikis neutral for the strongest
     models.

## Evaluating what the harness parts are worth

What is missing today: Eisler records cost, tokens, iterations, check failures and finding counts per stage. It
records nothing that says whether a given check, critic, tool, prompt section or injected block changed the
outcome.
- Tool use is not broken down per tool.
- No record links a finding to the change it caused.
- The context-event log, fidelity probe and A/B replay designed in `context-and-progress-rules.md` (A4) were never
  built.
- There is no replay and no ablation.
- A full run costs about $1.2k and three days, so full-run A/B tests are not practical.

A plan in three layers, from no extra run cost to some:

**Layer 1: attribution from the logs we already have (no new runs).**
- **Per-tool stats:** calls, errors, latency, result tokens, and how often a result is masked before it is read
  again.
- **What each finding did:** link each finding to its response (fixed or deviation), the files then changed and
  whether a check or the other critic confirmed it.
  - Count per critic and per checklist item: findings that led to a real change, ones overruled by the arbiter,
    and ones restated across rounds.
- **What each check did:** failures, failures fixed in the next round, failures waived, and failures that only
  repeated.
  - A check that never fails, or fails and is always waived, is a candidate for removal or rewriting.
- **Run it as an analysis agent:** an Opus or Fable agent reads a finished run's store and metrics and writes the
  attribution report, with a fixed output schema. Run it on run 1 and run 2 now.

**Layer 2: stage replays (a probe, the Harness² way).**
- **Snapshot inputs:** snapshot a project at a stage boundary (the files plus the run state). Runs 1 and 2 give
  real inputs for every stage.
- **Replay the stage with a variant:**
  - a prompt or brief change;
  - a check removed;
  - injection replaced by search tools;
  - a fresh conversation per round;
  - the design-review critic off;
  - a different model per role.
- **Compare against a reference replay of the same snapshot:** cost, calls, rounds, checks passed, findings, and a
  blind judge comparing the two outputs against the stage's checklist and the spec, without knowing which is
  which.
- **Repeats:** at least two replays per arm, because single runs are noisy (Harness² says so as well).
- **Small benchmark projects:** two or three cheap ones (for example an LDO breakout and a small buck) so whole
  runs can be repeated cheaply, beside the USB-PD snapshots for depth.
- **Cost:** a schematic or placement replay is about $25–80 per arm in run 2's terms. The concept features are
  dearer.

**Layer 3: an improvement loop (later, owner-gated).**
- **The harness engineer:** an agent that reads Layer 1 reports, proposes a specific edit (prompt, checklist,
  check, tool description or tool), runs Layer 2 probes and writes the evidence.
- **Keep only what the evidence supports:** an edit is kept only with its probe evidence, recorded in an
  experience file per stage, Harness² style.
- **The owner deploys:** the loop proposes and proves; the owner decides what reaches the deployed service. Under
  the standing rule, a new harness is never deployed without asking.
- **What it can edit:** Eisler's editable surface maps onto Harness²'s components:
  - role and stage prompts and critic checklists (`packages/knowledge/content/`);
  - check ids and thresholds;
  - tool descriptions;
  - context limits and injection;
  - models per role.

## Suggested order

1. **Layer 1** attribution on runs 1 and 2, plus per-tool stats in the metrics. Cheap, and it tells us where to
   look.
2. **Memory change 1** (search tools). Little risk, and the side chat needs it anyway.
3. **Stage snapshot and replay (Layer 2).** Then probe memory changes 2 and 3 against it, on the schematic and
   concept stages first, because concept is the most expensive and its depth is already a known problem.
4. **Layer 3** once Layer 2 replays are trusted.

## Questions for the owner

- **Budget:** what can be spent on evaluation per change, for example a few hundred dollars of stage replays?
- **The judge:** is a blind model judge acceptable as the comparison, with the owner spot-checking a sample, or
  must the owner judge every probe?
- **Small benchmark projects:** may we add two or three beside the USB-PD snapshots?
- **The owner's separate tests:** should their results feed into this plan, and in what form?
