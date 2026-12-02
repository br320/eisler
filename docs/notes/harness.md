# harness — notes

Package `@eisler/harness` (`packages/harness/`). The design-run state machine on pi durable 1.7.0: stage order,
review gate (checks → blind critic → design-review critic), the single human gate, escalation, feedback routing,
decision log, per-stage metrics, and the contract `RunController`. No domain knowledge: tools, checks and the
stage table are injected. Depends on `@eisler/contracts`, `@eisler/store`, `@eisler/knowledge` and the pinned pi
packages; no dependency was added.

Build `npx tsc -b packages/harness`; test `npx vitest run packages/harness` (12 tests, about 20 s, faux providers only).

## What exists

| File | Holds |
|---|---|
| `src/harness.ts` | `createHarness` — the `RunController`; one `ProjectRuntime` per project, opened on first use |
| `src/project.ts` | `ProjectRuntime`: assembles tools, tasks and extensions for one project, opens the pi durable harness, turns document changes into `RunEvent`s, start / stop / gate / escalation / feedback / transcript |
| `src/run-task.ts` | `eisler.run` — walks the stage queue, human gate, escalations, release stamp |
| `src/stage-task.ts` | `eisler.stage` — one generator conversation, brief, settle, metrics, manifest, commit |
| `src/gate-task.ts` | `eisler.review-gate` (the `onYield` hook task) and `eisler.budget-guard` (`afterTools`) |
| `src/builtin-tools.ts` | `read_file`, `list_files`, `view_image`, `write_file`, `log_decision`, `resolve_feedback`, `stage_status`, `run_checks`, `submit_review` |
| `src/adapter.ts` | `toPiTool`, `defaultToolPolicy`, `ToolResult` → pi result, image loading |
| `src/delegates.ts` | `AgentDelegate` → parking tool |
| `src/checks.ts` | the six `harness.*` checks, `runStageChecks`, `stageCheckIds` |
| `src/briefs.ts` | pure text builders: `blindBrief`, `designReviewBrief`, `continueMessage`, `stageBriefMessage` |
| `src/stages.ts` | `DEFAULT_STAGES` (PLAN §3.2), pattern expansion and matching, artifact presence |
| `src/docs.ts` | pi durable documents (`eisler.run`, `eisler.agent`) and signals (`eisler.gate`, `eisler.escalation`) |
| `src/project-files.ts` | reviews, check results, decision log, feedback files |
| `src/live.ts` | `summarizeLive` (a `pi.live` document → phase + bounded content) and `LiveTracker` (one conversation: throttled `live` events, `tool-start` / `tool-end` / `text` activity) |
| `test/` | `loop`, `run`, `feedback` tests and `helpers.ts` (scripted faux agents) |

## Public API, one example each

```ts
import { createHarness, DEFAULT_STAGES, harnessChecks, createHarnessChecks, defaultToolPolicy, toPiTool,
         blindBrief, designReviewBrief, continueMessage } from "@eisler/harness";

const harness = await createHarness({
  workspace: workspacePaths("/abs/workspace"),
  models,                                   // pi-ai Models, or () => Models
  roles: { generator: { model: { provider: "anthropic", modelId: "…" }, thinkingLevel: "high", maxTurns: 200 },
           "blind-critic": …, "design-review-critic": …, "library-verifier": …, "report-critic": … },
  toolPackages: [schTools, partsTools],     // contract ToolPackage[]: tools and delegates
  checks: [...kicadChecks, ...partsChecks], // contract CheckDefinition[]; harness.* checks are added
  // optional: stages, toolPolicy, limits { stageCostUsd, criticAttempts, generatorContinues,
  //           compactionModelOverrides }, storage: "memory", now, onReport
});
const project = await harness.createProject({ name: "USB-PD source", brief: "…" });   // slug from the name
const stop = harness.subscribe(project.slug, (event) => …);   // RunEvent; also opens the project
await harness.startRun(project.slug);                          // no-op while a run is active
await harness.getRun(project.slug);                            // RunState
await harness.getGate(project.slug);                           // gate/package.json + open feedback, or undefined
await harness.decideGate(project.slug, { round: 1, action: "approve" });   // { accepted, reason? }
await harness.resolveEscalation(project.slug, { escalationId: "E-0001", action: "retry", note: "…" });
await harness.submitFeedback(project.slug, { target: { path: "spec/spec.md" }, text: "…" });
await harness.listStageMetrics(project.slug);                  // metrics/stages.jsonl, lines unchanged
await harness.transcript(project.slug, conversationId, { limit: 50 });     // oldest first; assistant items also carry `thinking`, `interrupted`, `error`
(await harness.getRun(project.slug)).live;                     // AgentLive[]: what each working agent does right now (see "Live state")
await harness.stopRun(project.slug); await harness.startRun(project.slug); // resumes at the first unpassed stage
await harness.startRun(project.slug, { fromStage: "schematic" });          // revision run
await harness.rolesChanged([{ role: "generator", from, to }]);  // after options.roles changed in place: live conversations follow, decision logged
await harness.close();
```

- `harnessChecks` is `createHarnessChecks(DEFAULT_STAGES)`; `createHarness` builds its own set for the stage table it
  is given, so nobody has to pass them in `checks`.
- `toPiTool(tool, resolve)` adapts one contract tool; `resolve(api, context)` returns the `ToolContext` fields and an
  `onResult` sink (`ToolContextResolver`). The harness's own resolver reads the `eisler.agent` document.
- `getGate` returns `gate/package.json` with `feedback` = every feedback item of the project whose status is
  `open` (posted while `awaiting-gate`, or still open from earlier); `[]` when there is none. Nothing is written
  into `gate/package.json`.
- Stage statuses: after `resolveEscalation(accept-as-is)` the stage is `accepted`, not `passed`. `hasPassed(status)`
  (`src/stages.ts`, internal) is the one place that says `passed` or `accepted` lets the run move on.
- `StageMetrics.outcome` values written: `passed`, `escalated` (also for a stage later accepted as is) and
  `stopped` (an attempt the owner stopped).
- `Feedback.deliveredTo` is the stage key the item was delivered to (steer, gate `continue`, or a stage brief).
- `CheckContext.iteration` is set for gate rounds and for `run_checks` (the generator's current iteration).
- `toPiTool`: a tool with `dataSchema` is registered with `structuredOutputSchema` and its `data` is returned as
  `structuredOutput` as well as `details.data`.
- `decideGate` / `resolveEscalation` reasons: `wrong-round`, `no-gate`, or pi durable's signal result
  (`duplicate`, `closed`, `not_found`, `invalid`).

## How a run works (as built)

- **Run queue.** `eisler.run` holds a queue of `{ stage, item?, note?, force? }` and a gate `round`. A per-feature
  stage is expanded from `spec/features.json` when it reaches the head of the queue. `gate` sleeps on
  `eisler.gate` key `gate-<round>`; a redirect logs a human decision, increments the round and puts
  `concept` (the named features, or all), `concept-integration`, `gate` back at the head.
- **Pending work is in the run document.** `RunDoc.pending = { queue, round }` (harness bookkeeping, stripped from
  `RunState`) is rewritten in every commit that changes the queue or the round; the stage in progress stays at its
  head until it is collected. `startRun` on a stopped or failed run starts the new run task from it, so a redirect's
  rework (stages, redirect note, round + 1) and a retry's note survive stop → start. It is deleted on completion.
- **Stage.** `eisler.stage` creates the generator conversation (owned by the task), configures it, submits the brief
  with `notify`, sleeps on `SubmissionSettled`, then writes one `metrics/stages.jsonl` line, `artifacts.json` and the
  commit `stage(<key>): <outcome>`. A stopped attempt (abort) also writes its metrics line, with outcome `stopped`,
  and adds its cost to `RunState.costUsd`. The brief of a later attempt lists the blocking findings of the stage's
  last reviewed round (they need answers in `responses.json`); a retry's brief also carries the escalation's reason,
  summary and open paths with the owner's note. An unanswered run is continued `generatorContinues` (2) times, then the stage
  escalates `agent-failure` with the model error in the summary.
- **Review gate.** Each time the generator answers, `onYield` starts `eisler.review-gate`. Phases: `checks` →
  `critic` → `critic-submit` → `critic-done` (once per critic, blind first) → `decide`. It completes with
  `{ continue }` (send back, iteration + 1) or `null` (answer stands: `passed`, or `escalated` at the cap).
- **Iterations never restart.** A retry after an escalation, a redirect, or a revision run continues the numbering
  (`maxIterations` = last iteration + the stage's cap), so `checks/<stage>/NN/` and `reviews/<stage>/NN/` are never
  overwritten. `StageMetrics.iterations` counts the rounds of that attempt only (`iteration - firstIteration + 1`
  from the `eisler.agent` document), like the other counters of the line; `StageState.iteration` is the running
  number. A stage that fails on checks has no `reviews/<stage>/NN/` for that iteration.
- **State.** Session document `eisler.run` is the live `RunState`; every change is turned into `run`, `stage`,
  `gate`, `escalation` events and written to `.eisler/run-state.json` (what `listProjects` reads without opening).
  Conversation document `eisler.agent` holds role, stage, iteration, status, held feedback and the metric counters.
- **Restart.** On `createHarness` with SQLite storage, projects whose snapshot says `running` are opened and
  resumed in the background; others open on first use. Runs waiting at the gate or an escalation need no process.

## Decisions and why

- **Built-in file tools apply their rules to the real path, not the spelling.** `locate()` in `builtin-tools.ts`
  normalises the model's path (`.`, `..`, doubled slashes), refuses absolute paths and paths that climb out, and
  follows symlinks in the existing part; the blind / design-review denials, the `.eisler` / `.git` rule and
  `write_file`'s allow-list all run on the result (the normalised path and the real path are both checked for reads).
- **`gate/decision.json` `decidedAt`** is memoised per round (`decidedAt-<round>`), so it is stable across reruns of
  the phase but differs between rounds.
- **`stampRelease` reports instead of skipping silently**: an unreadable manifest, an unreadable release directory
  or no manifest at all goes to `onReport` as `release-stamp`. The stage still passes (the owner sees the report).

- **One set of tasks, tools and extensions per project**, closed over that project's paths. Simpler than routing
  through documents, and each project has its own pi durable harness anyway.
- **Gate phases are generic** (`critic` / `critic-submit` / `critic-done` with the critic kind in the checkpoint)
  instead of the spec's `blind` / `blind-done` / `review` / `review-done`. Same behaviour, half the code. The
  critic's brief is kept in the checkpoint so a rerun submits the same text.
- **Tool data always goes in `details`** (`{ changed, data? }`), and also in `structuredOutput` when the tool
  declares `dataSchema`. pi durable rejects `structuredOutput` from a tool without `structuredOutputSchema`, and
  requires it from a successful call of a tool with one — so a tool that declares `dataSchema` and returns no
  `data` without `isError` gets an error result ("declares dataSchema but returned no data") instead of a task
  fault. pi durable validates the data against the schema. No domain tool declares one yet; the feedback test's
  `test_wait` does, so the path is exercised.
- **`harness.review-package` takes the iteration from `CheckContext.iteration`**: blocking findings of the last
  reviewed round before it need responses. Without it (a check run outside the harness) it falls back to the
  round after the newest `reviews/<stage>/NN/`.
- **`harness.feedback-resolved` = no feedback item is `delivered` with `deliveredTo` equal to the stage being
  checked.** A `delivered` item without `deliveredTo` is not counted (the harness always writes the field). Held
  items stay `open` until the gate's next `continue` message delivers them. `stage_status` lists the same items.
- **`harness.spec-shape` matches an assumption to the log** when a decision of kind `assumption` has the
  assumption id as its `key`, or names the id in its title or decision text.
- **Delegates are offered to the generator only.** The delegate conversation gets exactly `delegate.tools` (names
  resolved among all registered tools; an unknown name is reported, not fatal).
- **`accept-as-is` sets the stage `accepted` in the run state**; the metrics line keeps `outcome: "escalated"` and
  the decision log has the human decision. `accepted` counts as passed wherever the run asks (stop → start resume
  skips it, a stop does not reset it, the run completes). A revision run forces its stages, so it reruns an
  accepted stage like a passed one.
- **Budget guard.** The `afterTools` hook reads cost itself and starts `eisler.budget-guard` only when the stage's
  cost (generator plus finished critics) has reached `limits.stageCostUsd` (`>=`, so a budget of 0 stops after the
  first tool round — that is what the test uses, because the faux provider always reports zero cost).
- **A second consecutive `error` of the same check escalates `check-error`** in the round it happens, without
  another send-back.
- **Model failure of the generator escalates (`agent-failure`), it does not fail the run.** The spec says both;
  escalation lets the owner retry. The run goes `failed` only when a stage task itself faults or ends without an
  outcome, or the run task faults.
- **Design-review critic cannot read `reviews/**/blind.json`** (added to the spec's blind-critic denials), and the
  blind denial follows the critic kind, so a `report-critic` acting as blind critic is covered.

## Facts discovered about pi durable 1.7.0

- A value assigned into a document draft is not itself a draft: `const c = (doc.map[k] ??= {}); c.x = 1` loses
  `x`. Build the object first, then assign it.
- A task-owned conversation copies its owner conversation's agent **including selected extensions**, so a critic
  created by a hook task of the generator would inherit the `onYield` hook. Always pass an explicit `extensions`
  array to `configure`.
- `runtime.commit(() => undefined)` commits document changes without changing the task state — usable mid-phase.
- The creating commit (`tx.createConversation` + `configure` + documents + next checkpoint) is atomic, so no
  `scanConversations` lookup is needed in tasks; the parking delegate tool does need it (it reruns).
- `harness.observeDoc` returns `undefined` for a document that does not exist yet; touch it in a commit first.
- A gate decision sent again after the run moved on is not `delivered` (tested: `accepted: false`; which of
  `duplicate` / `closed` pi durable answers was not recorded).
- `harness.abortTask(runTask)` aborts bottom-up: generation, tool and hook tasks end, then `eisler.stage`'s abort
  handler, then `eisler.run`'s. A hanging model request is cancelled through `options.signal`.
- Closing while a model request is in flight and reopening sends the request again (not a failed attempt).
- A `{ terminate: true }` from an `afterTools` task ends the run without another model request and without
  `onYield` (tested through the budget guard; the stage task reads the `escalated` status the guard set).
- The faux provider overwrites `usage.cost` with zeros whatever the model definition says; tokens are estimated.
- Tool declarations reach providers inside system messages of `context.messages` (there is no `context.tools`).

## Known limits and unfinished

- **A steer admitted just as the generator answers** makes pi durable drop the gate's `{ continue }` (a queued user
  message wins). The commit-time `run.yield` check closes most of the window; if it happens, the gate round's
  iteration was still counted and the next answer is reviewed again. Not reproduced in tests.
- **Feedback posted while the run waits at the gate stays `open`**: `getGate` returns it in `feedback` (every `open`
  item of the project, so also ones left open from earlier stages), and it is listed in the brief of the next stage
  that starts (delivered there, `deliveredTo` = that stage). It is not passed to the run as part of the gate decision; the owner repeats in the decision's notes what
  should steer a redirect. `getGate` reads the files on each call; there is no event for "gate feedback changed"
  beyond the ordinary `feedback` event.
- **Feedback posted between two stages** stays `open` and goes into the next stage's brief.
- `Feedback.routedTo` holds the owning stage **id** (`concept`, not `concept:<feature>`).
- `resumeRunning` after a restart relies on `.eisler/run-state.json`; if that file is lost the project resumes on
  first use instead.
- Critic independence is enforced for the built-in file tools only. A domain read tool that opens arbitrary project
  files could show a blind critic the decision log; tool packages should not offer such a tool to critics.
- Agent activity events are a log of finished steps: tool start/end from `pi.live` slots and one `text` line per
  finished answer (its first 500 characters). What is in flight is the live state, below.
- `view_image` and tool images check PNG dimensions only (JPEG size is limited by bytes alone); nothing resizes.
- The stop → start resume skips stages the run document shows `passed` or `accepted`; it does not re-validate their artifacts.
- A stop that lands between a forced stage (retry, redirect, revision run) passing and the run task collecting it
  leaves that stage at the head of `pending`, so the next start runs it once more. Unforced stages are skipped.
- A `metrics/stages.jsonl` line with outcome `stopped` is an attempt the owner stopped; sum it for cost, do not
  count it as a stage result. (Lines written before plan revision 3 say `pending` for the same thing.)
- The escalation context in a retry brief comes from `RunState.escalation`; a run stopped while awaiting the
  resolution drops the escalation (as before), and the restarted stage gets the open findings but not that summary.
- No test covers a crash (as opposed to a close) mid-phase; phases were written to be rerun (files are rewritten
  with the same content, ids come from documents or memos, submissions carry `requestId`s).
- Old scratch directories from development runs may remain under `packages/harness/.tmp/` (git-ignored); the
  tests now remove what they create.

## Issues for other owners

- **server / web**: `getGate` now returns the open feedback in `GatePackage.feedback`; feedback posted while
  `awaiting-human` (an escalation) still just stays `open` for the next stage's brief. Show stage status `accepted`
  as done-with-a-caveat. `resumeRunning` now reports each project that fails to open
  (`onReport` kind `resume-failed`, message `<slug>: …`) and continues with the others.
- **store**: a SIGKILL during an atomic write can leave `.<name>.<pid>.<id>.tmp` beside the target (seen under
  `reviews/<stage>/NN/`); it is committed unless `PROJECT_GITIGNORE` covers it.
- **app**: after `createHarness`, nothing is needed to resume interrupted runs, but `subscribe` must be called per
  project to receive events. In faux mode remember one provider per role.
- **all tool packages**: tools offered to critics should not read `reviews/**` or `decisions/**` on a model-given
  path (see limits above).
- **knowledge**: the generator must use the assumption id as the `log_decision` key (or name it in the title) for
  `harness.spec-shape`; `write_file` is the tool for `spec/**`, `concept/**`, `gate/package.json`, `pcb/*.md` and the
  review package / responses files.

## For the integrator

1. Add `{ "path": "packages/harness" }` to the root `tsconfig.json` references.
2. Contract requests: all four were granted in plan revision 3 and are in use (`docs/contract-requests/harness.md`).
3. Decide whether a generator model failure should fail the run instead of escalating (see decisions).
4. `stageCostUsd` uses `>=`; with real prices that is indistinguishable from `>`.

## Wave-4 integration (changes made by the app builder, 2026-11-28)

- **Bug fixed: the raw tool report overwrote the check result.** The gate copied `CheckResult.rawReport` into
  `checks/<stage>/<NN>/` under its own base name. kicad-runner's raw reports are `.eisler/kicad/<checkId>.json`,
  so the copy replaced `checks/<stage>/<NN>/kicad.erc.json` (and `kicad.drc*.json`) — the `CheckResult` — with
  KiCad's JSON; the server's checks route then skipped it and the report lost it. Now the raw report is frozen as
  `<checkId>.raw<ext>` and the stored result's `rawReport` is that project-relative copy (`src/gate-task.ts`).
  Guarded by the app's demo (it requires the failing and the passing `kicad.erc` results in `GET …/checks`).
- `owningStage` is exported from the package index; app uses it as the server's `stageOf`.
- Proven by the app's demo test, through the composed application: a process killed with **SIGKILL** in the
  middle of a generator's round of tool calls continues the stage on restart and the run completes (the
  "no test covers a crash mid-phase" limit above now has one, in `packages/app/test/demo.test.ts`).
- Still as built: delegates are offered to the generator in every stage without consulting `toolPolicy`.

## Role switches reach running work (added 2026-11-28, see `docs/notes/model-switch.md`)

- `EislerHarness.rolesChanged(changes)` (`RoleChange` exported) and `ProjectRuntime.followRoles`: every
  conversation listed `active` in the run document is `configure`d to its role's current model and thinking
  level (applies from its next request), `eisler.agent.model` follows, and each change is a human decision in
  every active run. Also run on project open, without logging. Idempotent.
- Earlier text saying a conversation keeps the model it was created with is no longer true for live conversations.

## Live state (added 2026-11-28, after "the run view looks dead while the model thinks")

**The bug.** `#watchConversation` turned `pi.live` into events only for tool slots and for content parts of type
`text`. A model that reasons for minutes streams `thinking` parts only, so the harness emitted nothing at all,
`RunState.updatedAt` stood still (the run document does not change during a request), and the transcript route
returns committed entries only. Reproduced with a faux provider at 50 tokens/s: 3.5 s into a thinking stream the
subscriber had received `run stage run stage run` and nothing else. Two smaller holes: the value a conversation
watch has when it attaches was ignored (after a restart nothing was said until the next commit of that
conversation — never, for a parked tool or a held request), and `idle` always said `generator`.

**As built.**
- `RunState.live?: AgentLive[]` and `RunState.lastActivityAt` (contracts, additive) are added on the way out
  (`ProjectRuntime.state`, every `run` event); they are never stored: `.eisler/run-state.json` and the change
  detection in `#flush` use the run document alone (`#stored()`).
- `AgentLive.phase` is read from the conversation's `pi.live` (`summarizeLive`), in this order: no `run` → `idle`;
  a tool slot not `done` → `tool` (names; `sleeping`/`waiting` slots are `parked`); `generation.retry` →
  `retrying`; a partial `generation.message` → `thinking` or `writing` by its newest part (a tool call being
  written is `writing` with the tool's name); `run.yield` / `run.afterRun` → `waiting` (the review gate is
  deciding); a blocking compaction → `compacting`; otherwise `requesting`.
- `thinking` / `text` are the last 1500 characters (`LIVE_TAIL_CHARS`) with `thinkingChars` / `textChars` as the
  full length. `since` is when the phase began in this process, `lastActivityAt` the last commit of the conversation.
- Event `{ type: "live", live }`: sent at once when the phase changes, otherwise at most once per second per
  conversation (`LIVE_INTERVAL_MS`, trailing timer, unref'd), however often pi durable commits the partial
  (every 100 ms). One `idle` live event when the conversation stops being active; none when the harness closes.
- `ProjectRuntime.open` waits for the watches of the active conversations to attach and applies the value found,
  so the first `getRun` after a restart already lists the resumed request (as `requesting`, or with the partial
  pi durable had stored).
- A held request (the app's provider-limit wait) is `requesting` here; the harness does not know why. The web app
  combines it with `GET /api/models` `waiting`.
- `transcript`: an assistant item carries `thinking`, `interrupted` (`stopReason: "aborted"` — the partial pi durable
  keeps when a request is cut off by a stop or a restart) and `error`; items carry `at` from the message
  timestamp; an entry whose message has no text falls back to the entry kind instead of an empty string.

**Facts.** `observeConversation` hands back the view at attachment (`observation.value`); a change can arrive
before the promise resolves, and then that newer value is the one to use. After close-and-reopen during a
stream the request is sent again from the start and the partial of the first attempt is an entry with
`stopReason: "aborted"` (usually thinking only). pi durable clears a tool slot's `output` when it is done, so
`tool-end` summaries are usually empty (as before).

**Test.** `test/live.test.ts`: a slow thinking stream gives 2–6 `live` events in 3.5 s, `getRun` shows `thinking`
with content and a moving `lastActivityAt`; after close and reopen mid-stream the state is live again, the
transcript has the interrupted thinking-only item, and the run ends with an `idle` event and an empty `live`.

**Limits.** `since` restarts when the process restarts. `lastActivityAt` falls back to the run document's
`updatedAt` until the first commit after a restart. Transcript `thinking` is not bounded (the route is paged).

## Parallel concept stages (added 2026-11-28, see `docs/notes/parallel-concept.md`)

- `HarnessOptions.maxParallelAgents` (number or function, default 1) and `ownedPaths(project, stageKey)`.
- `eisler.run` gained phase `features` (old phases unchanged, version still 1): a per-feature stage at the queue
  head becomes a batch run by new task `eisler.feature` (`src/feature-task.ts`), up to N at once, honouring
  `FeatureEntry.dependsOn`; everything else stays serial. Each feature task handles its own escalation.
- Escalations: `RunDoc.escalationQueue`, `escalation.taskId` (hidden); `src/escalations.ts` raises/takes them.
  `resolveEscalation` signals `escalation.taskId ?? runTaskId`. The run is `awaiting-human` while one is open.
- Per-feature stages commit only their own paths (`ProjectContext.commitStage` / `stageScope`); reviews record
  the revision of the feature's own inputs; critics may not read another unfinished feature's artifact root.
- `harness.spec-shape` validates `dependsOn` (array of ids, known, no self-dependency, no cycle).
- Feedback steers the working stage whose artifact root holds the commented path, also while `awaiting-human`.
- Test: `test/parallel.test.ts` (3 tests). The test count in the header above is now 15 + the live tests.

## Owner waivers of library items (added 2026-11-29, fix/library-gate)

- `EislerHarness.waiveLibraryItem(slug, { target: { kind, name, contentHash }, reason, decidedBy? })` (contract
  `RunController.waiveLibraryItem`, optional there) logs a human `exclusion` decision with `waives` and key
  `waiver:<kind>:<name>:<hash>` and emits a `decision` event. Idempotent per item and hash; throws on an empty
  reason, a malformed hash, or a key already taken by a non-waiver entry. It does not steer the generator: the
  next `run_checks` / gate shows the item as a warning.
  `await harness.waiveLibraryItem("demo", { target: { kind: "footprint", name: "XT30", contentHash }, reason: "polarity from a sample" })`
- `log_decision` refuses keys starting `waiver:` and says only the owner can accept a library item; its
  description says so too. No task, tool name or durable document changed, so a restarted service resumes runs
  started by the previous build (checked on a copy of a live placement run, see verification notes / report).

## Review even when checks fail (added 2026-11-29, feat/review-despite-checks)
Owner override per stage: a round whose checks fail still goes to the critics. Stored on the stage entry of the run
document (`StageDocState.reviewDespiteChecks = { reason, decidedBy?, since }`, contract `StageState.reviewDespiteChecks`),
so it survives restarts and holds for the current attempt and every retry until turned off. No task, signal or doc
version changed: the field is optional, so old run documents load and a gate task in flight resumes unchanged.
- Set only by `EislerHarness.setReviewDespiteChecks(slug, { stageKey, enabled, reason?, decidedBy? })` (server route
  `POST /api/projects/:project/review-despite-checks`) or by `resolveEscalation({ …, action: "retry", reviewDespiteChecks: true, decidedBy })`,
  which turns it on for the escalated stage before signalling. Each real change logs a human decision
  (key `review-despite-checks:<stageKey>:on|off:<time>`, author name = `decidedBy`); asking for the current state logs nothing.
  Example: `await harness.setReviewDespiteChecks("board", { stageKey: "routing", enabled: true, reason: "DRC stuck", decidedBy: "BR" })`.
- Gate, phase `checks`: the override is read after the checks run. With it on and every failing check `fail`
  (none `error`), the round is not sent back: the stage commit is `stage(<key>) i<n>: checks fail (<ids>), reviewed by owner override`,
  the package is frozen and the critics run in their usual order. `error` keeps today's path (send back, `check-error` on a repeat).
- Briefs: `buildCriticBrief` reads the iteration's stored check results; failing ones get a "Deterministic checks that
  still fail" section asking for causes and concrete fixes. The blind critic may read `checks/` anyway; its other denials stand.
- Phase `decide` now always reads the stored checks: a failing check sends back even with no blocking findings, and
  the `continue` message carries checks and findings (`reviewedDespiteChecks` changes the heading). Escalation `open`
  lists the failing check files first. Iteration cap and escalation are unchanged.
- `retryNote` adds `REVIEW_DESPITE_CHECKS_NOTE` when the retried stage has the override on (run task and feature task).
- Test: `test/review-override.test.ts` (override off: no critic, escalation; retry with override: critics run on failing
  checks, a clean review with a failing check still sends back, pass once the check passes; on/off decisions).

### Waiving single check issues (not built; how it could work)
Like library waivers: an owner decision of kind `exclusion` with a new optional `waivesCheckIssue: { checkId, code, fingerprint }`
written only through a harness method and a server route (agents' `log_decision` refuses the key prefix). The fingerprint
would be the issue's stable identity (KiCad DRC: violation type plus the sorted item UUIDs; ERC likewise), so a moved or
changed item is no longer waived. `runStageChecks` would then mark matching issues `excluded: true` with the decision id
and recount, so a check whose remaining errors are all waived passes; the stored result and the report show each waived
issue and who waived it. The web would offer "Waive this issue" beside each issue on the checks screen, with a reason.

## Harness v2: no round limits, stall handling, upstream reopen, context policy (2026-11-30)

The owner's requirements of 2026-11-30 (REQUIREMENTS §1, §2, §6): no maximum rounds, a person only at the gate,
library work earlier, human-readable files. The design is `docs/reviews/context-and-progress-rules.md`; this is
what was built.

| File | Holds |
|---|---|
| `src/progress.ts` | pure: `defectKey`, `defectsOf`, `classifyRound`, `isStall`, `stallAction`, `afterAction`, `trackIssues`, `issueOf`, `recurring`, `raisedEffort` |
| `src/context.ts` | pure: `maskStaleContext` (the `beforeRequest` masking), `maskCut`, `messageTokens`, `DEFAULT_CONTEXT_TARGET_TOKENS` |
| `src/gate-task.ts` | the review gate: progress per round, the stall ladder, review modes, recurrence, the `arbiter*` phases, reopen |
| `src/run-task.ts` | `reopenQueue`: an upstream change puts the earlier stage, the stages between and the asking stage back on the queue |
| `src/builtin-tools.ts` | `request_review`, `request_upstream_change`, `submit_arbitration`; `restates` on `submit_review` findings |
| `src/checks.ts` | `harness.progress-note` (listed explicitly in every stage of `DEFAULT_STAGES` except the gate) |

### How a round ends now

1. **The checks run.** An upstream request recorded with `request_upstream_change` ends the stage first: the
   agent's status becomes `reopened`, the stage task returns `outcome: "reopened"` with the `UpstreamChange`, and
   the run task queues `[target (force, note), …stages between, asking stage (force, note), …rest]`.
2. **Progress is classified.** The failing items of the round are keyed (`defectKey`: coordinates, lengths, UUIDs
   removed) and compared with the previous round's. A stage fingerprint (sha256 of the required artifacts plus every
   file the stage's tools changed) tells "gave up" (nothing changed) apart from "frozen".
3. **Who reviews.**
   - All checks pass: the critics run (mode `full`).
   - Checks fail (`fail`, not `error`) and either the owner's override is on (`override`), the generator called
     `request_review` (`milestone`), or the stage stalled and has critics (`diagnose`): the critics run with a brief
     saying why.
   - Otherwise the generator continues. A stall's action comes from the ladder: critics → change method → effort
     (thinking raised once, to `high`) → around again.
4. **After the critics** (`concludeReview`), blocking findings are tracked as issues across rounds (a finding with
   `restates` joins its issue).
   - Open two review rounds: the continue message demands a change of method.
   - Open three rounds: an arbiter runs. It is a fresh `design-review-critic` conversation with
     `EislerAgentState.arbitration` set, `arbitrationBrief`, finishing with `submit_arbitration` into
     `reviews/<stage>/<NN>/arbitration.json`. An overruled issue stops blocking and is never open again; an upheld
     one carries the arbiter's requirement into every later continue message.
   - Review rounds that stop improving climb the same ladder (without critics).
5. **Continue messages** carry the round (no cap), the progress line, the action's instructions, and the state block
   (`stateBlock`: decisions of this stage, files changed, distinct failed tool calls, the progress note). When the
   generator's latest request was over 400k tokens, the gate asks pi durable to compact it with
   `COMPACTION_INSTRUCTIONS` (through `ProjectContext.compact`).
6. **Escalation** remains only for:
   - a check whose result is `error` three rounds in a row (`check-error`);
   - a critic or the generator producing nothing (`agent-failure`);
   - the configured cost cap (`budget`).

Every round appends a `ProgressRecord` to `metrics/progress.jsonl`, sets `StageState.progress`, and emits
`{ type: "progress" }`. `StageMetrics` gains cache tokens, `progress`, `stallActions` and `compactions`.

### Context

- **Compaction thresholds:** for every catalog model whose window is larger than the target plus 32k, compaction
  runs at the target (default 600 000; 250 000 until 2026-12-01, when it made features that inherit much upstream work compact every ~28 calls, `limits.contextTargetTokens`) with a background start 60k earlier. Configured
  `compactionModelOverrides` win. `keepRecentTokens` is 80 000. Running generators are brought onto the current policy when the service starts (`followRoles`). Generators keep extracted facts in `reviews/<stage>/notes.md` as they go.
- **Masking** (`maskStaleContext` in the generator extension's `beforeRequest`, stored history untouched):
  - nothing happens below 150k;
  - above it, at ratchet levels of 100k, everything older than the newest ~60k is eligible: images become a stub;
    a result superseded by a later call with the same arguments (judged among the masked part only) becomes a stub;
    results over 16k characters keep their first 2k;
  - error results, user messages and the model's own text are never touched;
  - between two ratchet levels the masked prefix is identical, so the prompt cache holds (tested).
- **Failed calls and changed files** go into `EislerAgentState.recentErrors` / `written` (`noteToolResult`). The
  adapter's `onResult` passes the first 400 characters of an error.

### Facts discovered (pi durable 1.7.0)

- Documents must be plain JSON types: an `interface`, or a contract type with `readonly` arrays, in a document
  field fails `JsonObject` with dozens of follow-on errors. The progress and upstream types are `type` aliases
  (`ProgressState`, `IssueTrack`, `UpstreamDocState`).
- `TaskRuntime.conversation()` returns a `ConversationHandle` (submit/admit/abort/waitForIdle) without `compact()`
  or `reset()`. Those are on `Harness.conversation()`'s `Conversation`, so the project context exposes
  `compact(conversationId, instructions)` over the opened harness.
- `beforeRequest(request: { messages }) → { messages } | undefined` replaces one request's messages.
- After a round is tracked, an issue's `latest` moves to that round's finding. Resolve a finding by "is it already
  some issue's latest?" first, or it splits from its issue when looked up again (the arbitration test found this).

### Tests

`npx vitest run packages/harness` (25 tests, ~45 s):

- `progress.test.ts` replays the first run's routing series: stalls at rounds 10, 12 and 17. It also covers the
  ladder, round classes, defect keys, recurrence and masking cache stability.
- `stall.test.ts`: arbitration, and an upstream reopen.
- `review-override.test.ts`: an automatic stall diagnosis, and the owner override.
- `run.test.ts`: escalation only through `check-error`, retry with open findings, stop and resume.
