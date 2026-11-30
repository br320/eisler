# Context bounding and progress measurement: definitions

Written 2026-11-29 as the detail behind R1 (bound the generator's context) and R2 (stop when progress stops) of
`first-run-process-review.md`. Every threshold here is set from the first USB-PD run's data, and section B7 backtests
the stall rules against that run.

## Part A. Keeping compaction from hurting results

### A1. What the run shows

- **Five compactions.** Each cut a generator conversation from 950–970k tokens to 87–107k. pi's default summary
  (Goal, Constraints, Progress, Key Decisions, Next Steps, Critical Context) was 8–15k characters, about 2–4k
  tokens.
- **Behaviour after a compaction, in the next 80 tool calls:**
  - 1–5 identical re-reads, against 0–6 in the 80 calls before;
  - no call repeated that had failed before the compaction, apart from `analysis_run` re-runs, which were the normal
    edit-and-run loop;
  - tool error rates of 0–9%, with no consistent change from before.
- **Progress carried on.** The routing compaction in iteration 15 was followed by the attempt's largest drop: 53 → 42
  open connections.
- **What compaction does lose is exact identifiers.** The errors after a compaction were all of this kind:
  - a misspelt file name (`inputs.jso`);
  - a net name not on the board;
  - an internal-state path;
  - a footprint name that does not exist.

  Each cost one turn, because the tools answer with the way to recover ("use `pcb_describe` to list the nets").
- **The extreme case already happened four times.** Each routing retry started a new conversation, keeping nothing
  but the disk state and the brief. Each resumed progress after a stall: 99 → 76, 67 → 61, 40 → 27. The usb-pd-port
  retry passed in two rounds.
- **Context grows back fast.** After compacting to about 100k, conversations passed 200k again within 4–37 turns,
  which is 3–25k tokens per turn, mostly images and large tool output. A lower threshold without masking (A3.1)
  would compact every couple of dozen turns.

Conclusion: in this run, losing the context showed no measurable harm; long context did cost money. The risk worth
designing against is the loss of exact identifiers and of "what was tried and why it failed".

### A2. The rule: nothing the stage depends on may live only in the context

Every fact a generator needs belongs to one of these classes. Each has a home outside the conversation, and the
context is only a cache of it.

| Fact | Home | How it gets back into the context |
|---|---|---|
| Stage contract, required artifacts and checks | Stage table, brief | Brief, re-sent; continue message |
| Requirements and assumptions | `spec/` | Brief points to it; `read_file` |
| Failing checks, top items | `checks/<stage>/<NN>/` | Continue message, already done |
| Open blocking findings and the replies to them | `reviews/<stage>/<NN>/`, `responses.json` | Continue message, already done |
| Decisions, deviations and rejected alternatives logged in this stage | `decisions/log.jsonl` | State block (A2.1), new |
| Design state: board, schematic, analyses | The files | Tools |
| Exact identifiers: paths written, refs moved, nets routed, analysis ids, library items created this stage | Tool-call log in `run.sqlite` | State block, new |
| Tool calls that failed in this stage, deduplicated by tool and error | Tool-call log | State block, new |
| What the generator is doing, has tried and abandoned, and will do next | Progress note (A2.2) | State block includes it |
| Tool quirks learned by trial | Should be in the brief or tool description | Fix the brief; see A4.3 |

#### A2.1 The state block (harness-built, exact)

The harness builds this from disk and the tool-call log, never from the model's memory. An illustration, using this
run's values where they are known; the route keys are made up:

```
## Stage state (built by the harness from disk)
Stage routing, iteration 15 of 33. Progress: 53 open connections (best 53 at iteration 14; 67 → 61 → 53).
Decisions this stage: D-0204 decision "Re-map BB_EN and BB_ALERT_N on U3 ...", D-0205 ...
  Rejected alternatives: "Move U3 0.5 mm south" (re-routes 48 fan-out stubs), "Move J1" (locked by R-MEC-04)
Files written this stage: kicad/drone-usb-pd-source.kicad_pcb, kicad/drone-usb-pd-source.kicad_sch, reviews/routing/package.md
Identifiers in play: nets routed (keys) VBAT-main, SW1-loop, ...; parts moved R38, C65, C66, C40; analyses re-run pcb-net-widths
Tool calls that failed this stage: pcb_route "net not on the board" ×3 (use pcb_describe names, `{slash}` form); ...
Progress note: reviews/routing/progress.md (below)
```

- **It goes in two places:**
  - appended to every continue message, at the end of the context, where it does not disturb the cache;
  - placed directly after each compaction summary by the `beforeRequest` hook. The block is frozen per compaction, so
    the request prefix stays stable until the next one. (pi durable's `beforeCompact` hook could instead return a
    summary that already contains it.)
- **Size:** 1–3k tokens. It lists ids and names, not content. Each item says where to read more.

#### A2.2 The progress note (generator-written, persisted)

- **File:** `reviews/<stageKey>/progress.md`, at most one page.
- **Sections:**
  - **Now:** what I am doing.
  - **Tried and abandoned:** what, and why it failed.
  - **Next:** steps in order.
  - **For the critics and the owner:** open questions.
- **Enforcement:** a `harness.progress-note` check requires it to have changed since the previous round. It is the
  "progress file" of Anthropic's long-running harness. "Tried and abandoned" carries the negative knowledge a summary
  most often loses.

### A3. When the context is reduced

The principle: mask what can be fetched again; summarise only what cannot (the conversation and the reasoning).

1. **Masking, cache-aware, via pi durable's `beforeRequest` hook.** Stored history is unchanged.
   - **When:** at fixed ratchet points (context above 150k, then every further 100k), all eligible items are masked
     at once. Masking changes earlier messages, so it breaks the cache from the first change onwards. Doing it in
     batches means one rewrite per ratchet point, not one per turn. Masked items stay masked.
   - **Eligible:**
     - images, except the newest three per tool (`pcb_render`, `view_image`, `datasheet_page`);
     - tool results superseded by a later call to the same target (DRC, ERC, `pcb_describe`, the same
       `analysis_get` id, `read_file` of a path written since);
     - tool results over 4k tokens that are older than the last 40k tokens.
   - **Never masked:**
     - user messages (brief, continue messages, state blocks);
     - the generator's own text;
     - decision and review tool calls;
     - the newest 40k tokens.
   - **Stub:** `[masked: <tool> <arguments>, <size>; call it again to see the result]`. Every masked item is
     recoverable by definition.
2. **Reset at each iteration boundary.** When the gate sends the generator back, the harness resets the conversation
   (`reset(handoff)`) to the brief, the continue message, the state block and the progress note.
   - **Free on cache:** the gate round takes 8–23 minutes, so the cache has already expired. The old context would be
     rewritten in full (600–800k at 1.25×). The handoff is about 60k.
   - **Behaviour already observed:** critics already get a fresh conversation every round, and the three fresh routing
     retries show what this does.
3. **Compaction inside a long iteration.** Routing's longest iterations ran 87–171 turns.
   - **Thresholds:** background compaction from 200k, blocking at 250k (`reserveTokens: 750000`,
     `backgroundTokens: 50000` for 1M-window models); `keepRecentTokens: 40000`, which is about the last working group
     of 10–15 turns.
   - **Who triggers it:** the harness itself, with `compact(instructions)`. The automatic threshold stays as the
     backstop. The instructions ask for every exact path, net, reference and analysis id in use; every approach tried
     and abandoned, with the reason; and the current progress figure. The state block (A2.1) follows the summary.
   - **It pays for itself in about 10 turns (est.).** A compaction costs about 170k base-input-equivalents: a cached
     read of 250k, about 4k output, and a 100k fresh write. After it, each turn reads about 100–250k instead of
     250–950k. Without masking, routing grew 3–7k per turn (board-mechanics 25k). At that rate compactions come every
     20–50 turns, and masking stretches that.

### A4. Measuring that it does not hurt

#### A4.1 Online signals

For every compaction, reset or masking ratchet, compute these from `run.sqlite`. They need no extra model calls.

| Signal | Definition | This run's baseline | Alarm |
|---|---|---|---|
| Relearning errors | Tool error rate in the 80 calls after the event, against the 80 before | 0–9% after, no trend | More than 5 points above the before-rate |
| Retried known failures | Calls after the event identical (tool and arguments) to a call that failed before it, excluding analysis re-runs after an edit | 0 | Any |
| Identical re-reads | Read-tool calls after the event identical to one made before it | 1–5 per 80 calls | More than 10 per 80 calls |
| Progress continuity | Progress figure (Part B) at the first checkpoint after the event, against the best before it | 53 → 42 (routing, iteration 15) | Worse than the best before |
| Decision contradiction | A new decision whose `key` matches an earlier decision of the stage and does not cite it | Not measured | Any |

Record each event and its signals in `metrics/context-events.jsonl`. An alarm is a reason to read the transcript
around the event. The response:

- improve the state block, or raise the threshold, if the cause was lost state;
- fix the brief or the tool description, if it was a quirk.

#### A4.2 Fidelity probe (cheap eval)

`root.fork(entryId)` gives a conversation that sees exactly what the generator sees after the event. The harness
asks the fork ten questions it generates from disk and grades the answers itself. Example questions:

- the current progress figure;
- the decision ids logged this stage;
- the open findings and their state;
- an exact net or path written this stage;
- one item from "tried and abandoned";
- one requirement limit the stage depends on.

Pass mark: 9 of 10 exact. Each probe is one request at about 100k context, about a dollar. Run it on every event
while a new policy is evaluated, then on one event in five.

#### A4.3 Turn quirks into knowledge

Every relearning error after an event is a fact that lived only in the context. Examples: `{slash}` net names,
`fp_create` argument shapes, internal-state paths. Each one becomes a line in the brief or in the tool's description,
so the next event cannot lose it.

#### A4.4 Acceptance of the policy (A/B replay)

Replay a stage from its committed inputs under the old and the new context policy, for example routing from
placement's commit. Accept the new policy if all of these hold:

- the outcome is the same or better (passed, or a lower progress figure at the same round);
- critics raise no more blocking findings;
- no online signal alarms;
- cost is lower.

One routing replay is the real test. pcb-setup ($13 in this run) is a cheap smoke test.

## Part B. Measuring progress and detecting a stall

### B1. Two kinds of round

- **Checkpoint round:** the generator yields, checks run and at least one fails, so no critic runs (unless the owner
  override is set). Progress is mechanical and measurable.
- **Review round:** checks pass (or the override applies) and the critics run. Progress is the set of open blocking
  findings.

Each kind has its own measure, rules and limit. The per-stage `maxIterations` becomes two settings, configurable in
`eisler.config.json`:

- a review-round cap;
- a cost backstop (`limits.stageCostUsd` already exists).

### B2. The checkpoint measure: defects with identity

A defect is one error-severity item of a failing check, with a key that stays stable while the design changes. Counts
alone cannot tell "fixed one, broke another" from "nothing changed"; keys can.

| Check | Defect key |
|---|---|
| `kicad.drc`, `kicad.drc-placement` | violation type + its items' descriptions, with coordinates, lengths and UUIDs removed (references, pads, nets, layers) |
| `kicad.erc` | type + the pins' references |
| `library.lint` | code + item path |
| `verification.status` | item path + code |
| `sim.analyses` | analysis id + status |
| `parts.*` | code + IPN |
| `harness.*` | check id + code |

Warnings do not count, unless the stage owns that warning class. Example: placement would own `silk_*` under R12.

For round *i*, with defect set *Dᵢ*, compute:

| Quantity | Definition |
|---|---|
| `defects` | \|Dᵢ\| |
| `closed` | \|Dᵢ₋₁ \ Dᵢ\| |
| `opened` | \|Dᵢ \ Dᵢ₋₁\| |
| `net` | closed − opened |
| `churn` | closed + opened |
| `best` | the minimum of `defects` over the rounds so far, and `bestIteration`, the round that reached it |
| `changed` | whether the stage's artifacts changed since the last round (sha256 of the required artifacts and owned paths) |
| `turns`, `costUsd` | generator turns and cost in the round |

### B3. Classifying a checkpoint round

The improvement threshold is τ = max(1, 5% of the previous best).

| Class | Condition | Meaning |
|---|---|---|
| improving | `best` fell by at least τ | Keep going |
| flat, frozen | not improving, `churn` = 0 | The failing items were not touched: unfixable, mis-scoped, or not attempted |
| flat, churning | not improving, `churn` > 0 and `net` ≤ 0 | Fixing one thing breaks another |
| flat, slow | not improving, `net` > 0 but below τ | Diminishing returns |
| gave up | flat and `changed` = false | The generator handed back without changing the design. This run: routing iterations 11 and 12 were one turn each |
| regressed | `defects` > `best` | Allowed: a move that breaks routes before it enables them. `best` is kept |

### B4. Checkpoint stall rules

1. **Stall** when either holds:
   - two consecutive rounds are not improving;
   - one round is "gave up".
2. **Frozen and owner-only means escalate now.** When a stall is frozen and every remaining defect is of a class only
   the owner can settle (a verification the datasheet cannot settle, a waiver), escalate at once with the item list.
3. **Response ladder:**
   - **First stall,** or a stall after an improving round since the last injection: inject new information instead
     of repeating the same request. The critics review the failing state, briefed to find the causes of the stall and
     propose concrete fixes (what the owner's override does), and the generator's context is reset (A3.2).
     - **Why:** research says revision without new outside information adds nothing.
     - **This run:** each of the owner's retries gave a fresh context and resumed progress. The retry with critics at
       iteration 19 produced 40 → 27 → 24, and its critics found R9 parked 9 mm outside the board and a fragmented
       ground pour, which the DRC count did not show.
   - **A stall after an injection with no improving round since:** escalate. The injection failed, so the owner is
     needed.
4. **Cost backstop:** escalate when the stage's cost reaches `limits.stageCostUsd`, whatever the class.

Detection is cheap. The flat rounds in this run lasted 1–12 turns and cost $0.1–1.7 each, so waiting for two of them
costs a dollar or two.

### B5. Review-round measures and rules

A blocking issue is one blocking finding, deduplicated across both critics and across rounds.

- **The contract needs a field for this.** Today the critics mark restatements in free text: the blind critic writes
  "(was F-02)" in the title, and the design-review critic puts "iteration-1 F-01" in `relatesTo`. Add
  `restates?: { iteration: number; findingId: string }` to `Finding` (an integrator change; the critic already sees
  its earlier findings with their ids). Until then, match on shared requirement ids in `relatesTo`, which is noisy.
- **Recurrence** *r*(issue) is the number of consecutive rounds the issue has stayed blocking.

The rules:

1. **Pass:** no blocking issues (as today).
2. ***r* = 2:** the continue message requires a change of method for that issue. The response must say which:
   - a simulation instead of a hand model;
   - a circuit or layout change;
   - a deviation for the owner.
3. ***r* = 3:** escalate "finding not converging", naming the issue and both sides' latest positions. A disagreement
   that survives three rounds is where the owner's judgement is worth its cost; critics can be wrong too.
4. **Open blocking issues not falling for two review rounds, and none closed:** escalate.
5. **Review-round cap:** a cost backstop per stage, default 6, configurable in `eisler.config.json`.

### B6. What an escalation must say

- **The class:**
  - frozen, churning, slow or gave up;
  - finding not converging;
  - cost.
- **The best iteration:** its commit and its figure. Offer it as the version to accept or continue from; the last
  version is not always the best.
- **Defect clusters:** remaining defects grouped by the component or item they involve. For example, "33 open
  connections: U2 ×16, U1 ×6, Q3 ×3".
- **The generator's request:** any upstream change it wrote (D-0213), and the review-round history of a recurring
  issue.

### B7. Backtest on this run

The rules applied to the recorded series. The assumption: with A3.2 every round already starts from a fresh context,
so an injection is the critic review.

| Stage | Series | Rules fire | Rules' action | What happened |
|---|---|---|---|---|
| Routing | open connections 201, 161, 129, 117, 99, 99, 76, 70, 67, 67, 67, 67, 61, 53, 42, 40, 40, 40, 27, 24 | Stall at 10 (70 → 67 is below τ = 3.5, then flat). On the recorded counts, which stay at 67, a second stall at 12. Stall at 17 (42 → 40 below τ, then flat). | Critics at 10, change of method at 12. Progress resumed, so critics again at 17. No escalation. (Replayed in `packages/harness/test/progress.test.ts`.) | Count-cap escalations at 6, 12 and 18, each answered by the owner with a retry: a fresh context, and critics at 19. Progress resumed each time. |
| Placement | verification errors 12, 8, 8, 8, then 4, 3, 3, 3, then pass | Stall at 4, frozen (13 draft items each round, by count; item keys would confirm they are the same); stall at 8, frozen | Escalate at 4 and at 8, naming the items that need the owner's waiver | Count-cap escalations at 4 and 8. The owner-waiver feature was built and 3 items were waived, then pass at 9. Same timing, better ask. |
| Schematic | 34 defects ×4 (29 `lib.footprint.model-missing`, 5 verification) | Stall at 3, frozen; 29 of the 34 defects share one code | Escalate at 3: "29 footprints have no 3D model in `kicad/lib/3d/`; unchanged for 3 rounds; check likely mis-scoped for this stage" | Escalation at 4 with "did not converge". Accepted as is, so the schematic was never reviewed. |
| Concept: usb-pd-port | unique blocking issues 2, 1, 1, then 1 (new: R-PD-04), 0 | R-PD-05 at *r* = 2 in round 2, *r* = 3 in round 3 | Change-method instruction in round 2. Escalate in round 3, naming R-PD-05. | Count-cap escalation at 3, retry, then a new issue at 4 and pass at 5. Same escalation point; a method change asked one round earlier. |
| Intake, input-protection, buck-boost, board-mechanics, integration, pcb-setup | 1–4 blocking issues in round 1, 0–1 in round 2, 0 by round 3 | None (board-mechanics round 2 only if the critic marks it a restatement) | Pass as today | Passed in 2–3 rounds |

Summary of the backtest:

| | This run | Under the rules |
|---|---|---|
| Escalations | 7, all "did not converge" | 4, each with a cause and an ask |
| Routing | | 2 automatic injections, each one round before the owner's own equivalent action |

No converging stage would have been stopped early.

### B8. What has to exist to compute this

| Piece | Where | Size |
|---|---|---|
| Defect keys per check | `packages/harness/src/checks.ts` (or each check returns keyed items) | Small: one function per check family |
| Per-round progress record | `metrics/progress.jsonl`: stageKey, iteration, kind, defects, best, bestIteration, closed, opened, churn, class, changed, turns, costUsd, blocking issues, recurring issues, action | Small |
| Round kinds, rules and ladder | `gate-task.ts` `sendBackOrEscalate` and the `critic-done` phase | Medium: replaces the count check |
| Artifact fingerprint | Gate, at each check run | Small |
| `Finding.restates` | `packages/contracts/src/review.ts` (integrator) and the critic role prompts | Small |
| Escalation content (B6) | `contracts` `Escalation` and the web escalation view | Medium |
| State block, progress note, masking, reset, compaction instructions | `briefs.ts`, a new check, a `beforeRequest` hook, the gate's continue | Medium |
| Context-event signals and probe | A metrics pass over `run.sqlite` after each event; the probe as a gate-side task | Medium |
