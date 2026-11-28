# Spec: harness

Wave 2 · owns `packages/harness/` · package `@eisler/harness` · depends on `@eisler/contracts`, `@eisler/store`,
`@eisler/knowledge`, and the pinned pi packages already in `packages/harness/package.json`
(`@earendil-works/pi-durable`, `pi-ai`, `pi-schema`, `chord`, all exactly 1.7.0 — do not change the versions).

## Purpose

The runtime that turns a brief into a finished design: the design-run state machine on pi durable (PLAN §3). It owns
the tasks, hooks, signals, documents and conversations; adapts contract `EislerTool`s to pi durable tools; runs the
deterministic checks and the two critics for each stage; implements the single human gate, escalation, the decision
log, per-stage metrics and feedback routing; and exposes all of it as the contract `RunController`.

It contains **no domain knowledge**: tools and checks are injected, stage requirements are a data table, prompts
come from `@eisler/knowledge`, and it does not know whether models are real or faux.

Third-party dependencies: none beyond the pinned pi packages. Tests: vitest, node environment.
Wave-1 packages are built; use them as `docs/notes/store.md` and `docs/notes/knowledge.md` describe
(`stageBriefVariables(stage)` tells you which variables each brief needs: `slug`, `stageKey`, and `item` for
`concept`; `openVersionStore(root)` needs `init()` first; `buildManifest` returns the manifest and you write it).

Read first: PLAN §2.1 (verified pi durable facts) and §3 (the design), then
`node_modules/@earendil-works/pi-durable/README.md` sections Signals, Tools that park, Hooks, Abort and Subagents,
Child Tasks, Your Own State, and examples 43 (subagent waits), 45 (review on yield), 46 (after-tools terminate) in
that package's repository if available.

## Public API

```ts
import type { Models } from "@earendil-works/pi-ai";
import type { AgentRole, CheckDefinition, RunController, StageId, StageRequirement, ToolPackage, WorkspacePaths, AnyEislerTool } from "@eisler/contracts";

export interface RoleConfig { model: { provider: string; modelId: string }; thinkingLevel?: "off" | "low" | "medium" | "high"; maxTurns?: number }

export interface HarnessOptions {
  workspace: WorkspacePaths;
  models: Models | (() => Models);
  roles: Record<AgentRole, RoleConfig>;
  toolPackages: readonly ToolPackage[];          // domain tools (kicad-sch, parts, sim, …)
  checks: readonly CheckDefinition[];            // domain checks; the harness adds its own
  stages?: readonly StageRequirement[];          // default DEFAULT_STAGES (PLAN §3.2)
  /** Which tools a role is offered in a stage. Default: `defaultToolPolicy`. */
  toolPolicy?: (role: AgentRole, stage: StageId, tool: AnyEislerTool) => boolean;
  limits?: { stageCostUsd?: number; criticAttempts?: number; generatorContinues?: number };
  storage?: "sqlite" | "memory";                 // memory for tests
  now?: () => number;
  onReport?: (report: { kind: string; message: string }) => void;
}

export interface EislerHarness extends RunController { close(): Promise<void> }
export function createHarness(options: HarnessOptions): Promise<EislerHarness>;

export const DEFAULT_STAGES: readonly StageRequirement[];
export const harnessChecks: readonly CheckDefinition[];   // harness.artifacts, harness.spec-shape, harness.budgets, harness.gate-package,
                                                          // harness.review-package, harness.feedback-resolved
export function defaultToolPolicy(role: AgentRole, stage: StageId, tool: AnyEislerTool): boolean;
export function toPiTool(tool: AnyEislerTool, resolve: ToolContextResolver): ToolRegistration; // the adapter, exported for tests
```

`createHarness` opens projects lazily: one pi durable `Harness` per project on
`openNodeSqliteStorage(project.runDatabase)`, opened on first use, `resume()`d, and kept in a map; `close()` closes
all. `listProjects` works without opening them (reads `project.json` and the last persisted `RunState` snapshot at
`.eisler/run-state.json`, which the harness rewrites on every run-state change).

## Design

### pi durable objects

| Object | Definition | Notes |
|---|---|---|
| `RunDoc` | `defineDoc<RunState-like>({ kind: "eisler.run", scope: "session", history: "latest", fork: "initial" })` | The live `RunState`. Every change also emits a `run`/`stage` event. |
| `AgentDoc` | conversation-scoped doc `eisler.agent`: `{ role, stageKey, iteration, status, held feedback ids }` | Set in the commit that creates a conversation. Tools and hooks read it to learn role and stage. |
| `GateSignal` | `defineSignal({ name: "eisler.gate", version: 1, schema: <GateDecision> })` | key `gate-<round>` |
| `EscalationSignal` | `defineSignal({ name: "eisler.escalation", … schema: <EscalationResolution> })` | key = escalation id |
| `RunTask` | `defineTask` `eisler.run`, owner: root conversation | phases below |
| `StageTask` | `eisler.stage`, owner: `RunTask` | |
| `ReviewGateTask` | `eisler.review-gate`, created by the `onYield` hook via `hookTask` | result type `YieldDecision \| null` |
| `BudgetGuardTask` | `eisler.budget-guard`, created by `afterTools` | result `AfterToolsDecision \| null` |
| Extensions | `eisler-workflow` (tasks + built-in tools), `eisler-domain` (adapted domain tools), `eisler-generator` (the two hooks) | Pass `settings.extensions` so `eisler-generator` is **not** selected by default; add it only on generator conversations with `configure(tx, id, { extensions: { add: [GeneratorExt] } })`. |

All task definitions must be in an installed extension's `tasks` or pending tasks will not resume after a restart.

### RunTask phases

After any stage passes the task continues with the next; after the **`release`** stage passes it also reads the
newest `release/*/manifest.json` (contracts `ReleaseManifest`), and if `commit` is null writes the hash of the
stage commit into it, commits that one file (`release(<revision>): record commit`) and tags `release-<revision>`
(`VersionStore.tag` never moves a tag; an existing tag on another commit is reported as a warning, not an error).
This is the only place the manifest's `commit` is set.

`{ phase: "next", index }` → pick the next stage instance (expanding per-feature stages from `spec/features.json`),
create a `StageTask` child and commit `{ status: "waiting", on: [id], policy: "allSettled", checkpoint: { phase:
"collect", … } }` → `collect`: read the outcome; `passed` → `next`; `escalated` → write the `Escalation`, set run
`awaiting-human`, commit `sleeping` on `EscalationSignal.key(id)` → `resolved`: `retry` re-creates the stage with
the note and a fresh iteration budget, `accept-as-is` logs a human decision and moves on, `stop` ends the run.
The `gate` entry in the stage list is handled inline: set `awaiting-gate`, sleep on `GateSignal.key("gate-<round>")`
(no `until`) → `decided`: write and commit `gate/decision.json`, tag; `approve` → `next`; `redirect` → log a human
decision, `round + 1`, and re-run `concept` for the features named by the changed items (`GateItem.feature`) — all
features when a changed item names none or only a general note was given — then `concept-integration`.

Every phase is re-entrant: it must produce the same files and child tasks when run twice (use `runtime.memo` for
generated ids; find an existing child with `runtime.ownedTasks` before creating one).

### StageTask phases

`start`: in one commit create the generator conversation (`tx.createConversation({ ownership: { kind: "task",
taskId } })`; reuse an existing one found with `tx.scanConversations({ ownerTaskId })`), `configure` it (role
model, `thinkingLevel`, `maxTurns`, `tools` = the names allowed by `toolPolicy`, extensions including
`eisler-generator`, `instructions` = `rolePrompt("generator")`, and the compaction settings below), write `AgentDoc`. Then submit the stage brief
(`stageBrief(stage, vars)` plus: spec summary, gate decision, open feedback for this stage, retry note) with
`requestId: "stage:<taskId>"` and `notify: { taskId, key: "settled-<n>" }`, and commit `sleeping` on
`SubmissionSettled.key("settled-<n>")`.

`settled`: read the signal. `done` → outcome is `AgentDoc.status` (`passed` or `escalated`, set by the gate).
`unanswered` (`turn_limit`, `model_error`, `interrupted`, …) → up to `limits.generatorContinues` (default 2) times
submit `{ type: "continue" }` with a new notify key; after that outcome `escalated` with reason `agent-failure`.
Finally: collect `StageMetrics` (usage from `harness.snapshot(UsageDoc, conversationId)` of the generator and each
critic conversation; counts kept in `AgentDoc`), append to `metrics/stages.jsonl`, rebuild `artifacts.json`
(`buildManifest`), commit the project repository (`stage(<key>): <outcome>`), complete.

### ReviewGateTask phases (the heart)

Input: none (it reads `AgentDoc` of `runtime.conversationId`). Phases: `checks` → `blind` → `blind-done` →
`review` → `review-done` → `decide`. Behaviour exactly as PLAN §3.3:

- `checks`: first set `AgentDoc.status = "checking"` (this also re-opens a stage that had `passed` and was
  continued by a late steer). Verify required artifacts (patterns expanded with `{slug}`, `{item}`), run every
  check named by the stage **plus** `harness.feedback-resolved` and, when the stage has a design-review critic,
  `harness.review-package`. Write each `CheckResult`, with `stageKey` and `iteration` filled in, to
  `checks/<stageKey>/<iteration>/<checkId>.json` (copy `rawReport` beside it). Any `fail`/`error` → complete with
  `{ continue: <failure message> }` and `iteration + 1`. All pass → copy `reviews/<stageKey>/package.md` and (if present) `reviews/<stageKey>/responses.json` into
  `reviews/<stageKey>/<iteration>/`, commit the project repository, go on.
- `blind` / `review`: create a critic conversation owned by this task (fresh — never `fork`), configure role model,
  read-only tools, `instructions` = role prompt; write its `AgentDoc`; submit the critic brief with `notify`, sleep
  on the signal. `*-done`: read `reviews/<stageKey>/<iteration>/<critic>.json` (written by the `submit_review`
  tool). Missing or invalid → resubmit once ("you must call submit_review"), then count as `agent-failure`.
- `decide`: blocking findings or held feedback → `{ continue: <findings message> }`, `iteration + 1`; otherwise set
  `AgentDoc.status = "passed"` and complete with `null`. When `iteration + 1 > maxIterations` instead set
  `status = "escalated"` and complete with `null` (the answer stands so the submission settles).
- The continue message lists each failing check (id, summary, first 10 issues with anchors, path of the full
  result) or each blocking finding (id, severity, title, detail, anchors) and tells the generator to fix or to log a
  `deviation`, then finish again. Keep it under ~6 kB; point to files for the rest.
- Critic briefs are built by pure functions `blindBrief(…)` / `designReviewBrief(…)` so tests can assert what each
  critic is and is not given (PLAN §3.3 table). **From iteration 2 on, each brief includes that critic's own
  blocking findings from earlier iterations and the generator's `FindingResponse` to each** (matched by `critic`,
  `iteration`, `findingId`; for a `deviation`, the text of the one cited decision), with the instruction "confirm
  fixed, accept the deviation, or restate with reasons". A blocking finding with no response is listed as
  "unanswered". Nothing else from the decision log or the other critic reaches the blind critic.
- The blind critic of a stage runs under `StageRequirement.blindRole ?? "blind-critic"` (the `report` stage sets
  `report-critic`); its review is still stored as `blind.json` with `critic: "blind"`.
- Every `continue` message starts with a short fixed header — the stage's requirement summary (artifacts and
  check ids), the iteration `n / max`, the current check status — before the failures or findings, so the facts
  the stage depends on survive compaction.

### Tool adapter and context

`toPiTool` maps `EislerTool` → `defineTool`: `parameters` passed through; `replay: "safe"` for every tool (write
tools are idempotent by contract); **`executionMode: "sequential"` for every `effect: "write"` tool and for every
delegate** — pi durable runs a round's calls in parallel by default (PLAN §2.1) and the write tools are
load-modify-save on one file, so without this a turn with ten `sch_add_symbol` calls loses nine of them (one
sequential call makes its whole round sequential, which is the wanted behaviour); `execute` builds a `ToolContext` (project and library paths, `stageKey` and
`caller` from `AgentDoc`, `delegatedBy` when the conversation is a delegate's — the identity of the agent whose
tool call created it, stored in the delegate's `AgentDoc`, `signal`, `progress` → `api.output`), calls the tool, converts `ToolResult` to
`{ output: [{ type: "text", text }, …images], structuredOutput?: data, isError, details: { changed } }`, emits an
`artifacts` event for `changed`, and counts the call (and errors) in `AgentDoc` for metrics. Images are read from
`ToolImage.path` and attached as pi-ai image content (confirm the `ImageContent` shape in `pi-ai` types; keep each
under the README's 2000×2000 / 4.5 MB limits). A tool that throws becomes an error result naming the tool.

`defaultToolPolicy`: `effect: "read"` tools → every role unless `roles` excludes it; `effect: "write"` tools →
`generator` only unless `roles` lists others. Critics therefore cannot change the design.

### Built-in tools (extension `eisler-workflow`)

| Tool | Roles | Behaviour |
|---|---|---|
| `read_file`, `list_files` | all | Project- or `library:`-relative; `resolveInside`. For `blind-critic`: `reviews/**` and `decisions/**` are denied (it gets approved gate decisions in its brief). Text is truncated with a note; PDFs and images are refused with a pointer to the right tool. |
| `view_image` | all | Returns a PNG/JPEG file as an image. |
| `write_file` | generator | Atomic write of project text artifacts under `spec/`, `concept/`, `gate/package.json`, `pcb/*.md`, `reviews/<own stage>/package.md` and `reviews/<own stage>/responses.json` (the stable working copies; iteration directories are written only by the gate). Everything else (notably `kicad/**`, `analysis/**`, `checks/**`, `decisions/**`, `release/**`, `report/**`, `sources/**`) is refused with the name of the tool family to use. Idempotent. |
| `log_decision` | generator | Appends a `DecisionEntry` (id `D-nnnn`, the next number after the last line of the log — safe because write tools run one at a time); same `key` twice returns the first entry. Emits a `decision` event. |
| `resolve_feedback` | generator | Sets a routed item `addressed` / `declined` with a note. |
| `stage_status` | generator | What the gate will require: each required artifact (present / missing) and each check with its last result. |
| `run_checks` | generator | Runs the stage's deterministic checks now and returns the summaries, without advancing the iteration. |
| `submit_review` | critics | Validates and writes the `Review` (reviewer identity filled in by the harness); returns `control: { terminate: true }`. Second call in one conversation replaces the file. |

### Delegates (independent agents on demand)

For each `AgentDelegate` in `toolPackages[].delegates` the harness registers a parking tool with the delegate's
name and parameters (README "Tools that park", example 43). `execute`: on a fresh call, create a conversation owned
by the tool call (`ownership: { kind: "task", taskId: api.taskId }`; reuse via `scanConversations` on rerun),
configure it with the delegate role's model and prompt and exactly `delegate.tools`, write its `AgentDoc`, submit
`await delegate.brief(args, ctx)` with `notify: { taskId: api.taskId, key: "done" }`, and return
`{ kind: "sleep", signals: [SubmissionSettled.key("done")] }`. On wake, call
`delegate.collect(args, ctx, { role, model, conversationId })` and return its result. The delegate conversation
never sees the caller's transcript. Its usage is added to the stage's metrics under the delegate's role. This is how
`library_verify` (verification package) runs an independent datasheet check from inside any stage.

### Harness checks

File shapes are the contracts types in `project-files.ts`; validate against them (hand-written validators or
pi-schema), and name the offending path and field in each issue.

- `harness.artifacts`: every required pattern of the stage matches at least one non-empty file.
- `harness.spec-shape` (intake): `spec/assumptions.json` is `SpecAssumption[]`, each with a matching `assumption`
  entry in the decision log; `spec/questions.json` is `IntakeQuestion[]` with at most 3 items, each with a
  non-empty `default`; `spec/features.json` is a non-empty `FeatureEntry[]` with unique kebab-case ids.
- `harness.budgets` (concept-integration): `concept/budgets.json` validates as `Budgets`; `cost.estimatedUnit`
  equals `concept/bom.json` `totals.unitCost` plus `cost.otherUnit` (within 0.01) and uses the same currency and
  quantity; `area.requiredMm2 <= area.availableMm2`; every id in `thermal.analyses` is an analysis in the project
  whose latest `result.json` has `status: "ok"`; when `cost.targetUnit` is given and exceeded, that is a
  **warning** naming both numbers (the owner decides at the gate), not an error.
- `harness.gate-package`: `gate/package.json` validates as `GatePackage`; every item has a non-empty `proposal`
  (so nothing is an open-ended question); each intake question without an `answer` appears as an item; every
  `feature` named by an item exists in `spec/features.json`; the `bom` path exists; there is a `budget` item.
- `harness.review-package` (stages with a design-review critic): `reviews/<stageKey>/package.md` exists, is not
  empty, and contains at least one decision id (`D-` + digits) that exists in `decisions/log.jsonl`. From
  iteration 2 on it also requires `reviews/<stageKey>/responses.json` to be a `FindingResponse[]` with one entry
  for every blocking finding of the previous iteration, each `deviation` naming an existing decision of kind
  `deviation`.
- `harness.feedback-resolved`: no feedback delivered to the stage is `open` or `delivered`.

### Compaction

Generator conversations: automatic compaction **on**, set per conversation with `configure({ compaction: { enabled:
true, keepRecentTokens: 40000 } })` (other values pi durable's defaults; `modelOverrides` come from
`HarnessOptions.limits` if app supplies them). Critic and delegate conversations are short: leave the defaults.
Images returned by tools (renders) are the main context cost in the PCB stages; the continue-message header above
is what guarantees the stage's requirements are always in recent context.

### Events

`subscribe` listeners receive `RunEvent`s produced from: `RunDoc` changes (`harness.observeDoc`), `AgentDoc`
changes, tool adapter callbacks, decision/feedback writes, and generator/critic conversation watches turned into
coarse `AgentActivity` (assistant text deltas throttled to ≥ 250 ms, tool start/end with a one-line summary). The
harness must not block on listeners.

### Feedback

`submitFeedback` implements PLAN §3.6: while a run is active every item is delivered to the **current** stage
(the owning stage is recorded in `Feedback.routedTo` and named in the message). A steer is admitted inside a
`harness.commit` that (1) reads the generator conversation's `LiveDoc` and requires `run` to be set and
`run.yield` to be unset, (2) calls `conversation.admit(tx, { type: "input", whenBusy: "steer", whenIdle: "reject",
… })`, (3) marks the item `delivered`. If the commit refuses (`ConversationIdle`, or a pending yield), the item is
held in `AgentDoc` for the gate's next `continue` message instead. With no active run the item stays `open`.
`transcript` pages a conversation's entries into `TranscriptItem`s (`conversation.entries`), text only.

## Verified starting point

This probe ran successfully on 2026-11-27 (Node 26.13.1, run from a file inside `packages/harness/`). It shows the
exact shapes for the faux provider, the `onYield` → `hookTask` → `{ continue }` loop and SQLite storage:

```js
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, Harness, defineExtension, defineTool, defineTask, hook, hookTask, GenerationTask, AssistantEntry } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, str } from "@earendil-works/pi-schema";

const faux = fauxProvider({ provider: "faux-gen" });
const models = createModels(); models.setProvider(faux.provider);
let rounds = 0;
const Gate = defineTask({ name: "probe.gate", version: 1, initial: () => ({ phase: "check" }),
  phases: { check: async (task, rt, c) => { rounds++;
    await rt.commit(() => ({ status: "terminal", outcome: { status: "completed",
      result: rounds < 2 ? { continue: "Checks failed: fix R1." } : null } }), c); } },
  abort: (t, rt, c) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), c) });
const echo = defineTool({ name: "echo", description: "echo", parameters: obj({ text: str() }), replay: "safe",
  execute: async (a) => ({ output: [{ type: "text", text: a.text }] }) });
const ext = defineExtension({ name: "probe", tools: [echo], tasks: [Gate],
  hooks: [hook(GenerationTask, { onYield: async () => ({ kind: "tasks", tasks: [hookTask(Gate, null)] }) })] });
const registry = createRegistry(); registry.install(ext);
const harness = await Harness.open(await openNodeSqliteStorage(".tmp/probe.sqlite"), { models, registry }, ctx);
const root = await harness.root(ctx, { agent: { model: { provider: "faux-gen", modelId: faux.getModel().id } } });
faux.setResponses([
  fauxAssistantMessage([fauxToolCall("echo", { text: "hi" })], { stopReason: "toolUse" }),
  fauxAssistantMessage([fauxText("done v1")]),
  (context) => fauxAssistantMessage([fauxText("done v2 after: " + JSON.stringify(context.messages.at(-1).content))]),
]);
const settled = await (await root.submit({ type: "input", content: "do it" }, ctx)).wait(ctx);
// settled.status === "done"; answer text is "done v2 after: \"Checks failed: fix R1.\""; rounds === 2; faux.state.callCount === 3
```

Facts that follow from it and from the type files: `onYield` must return `kind: "tasks"`; task phase handlers are
`(task, runtime, context)`; a hook task's completed `result` is the decision; `harness.usage(ctx)` gives totals.
Use one faux provider id per role in tests (`faux-generator`, `faux-blind-critic`, …) — a handle's queue is consumed
in request order, so concurrent conversations must not share one.

## Edge cases that matter

- **Restart anywhere.** Kill-and-reopen between any two commits must neither duplicate a conversation, a review, a
  decision id nor lose a gate decision. Check files before writing; derive ids with `runtime.memo`.
- **Signals are one-shot per key.** A second `decideGate` for the same round returns `{ accepted: false, reason:
  "duplicate" }` (map `SignalResult` `duplicate`/`closed`/`not_found` to reasons); a redirect uses a new round key.
- **A queued user message beats `{ continue }`** — never submit feedback to a conversation whose stage is
  `checking`/`reviewing` or that has a pending yield; hold it in `AgentDoc` (PLAN §3.6 and "Feedback" above).
- **`nextId` in store is not a reservation.** Decision, feedback and escalation ids are safe only because the
  harness is the single writer and write tools are sequential; allocate them inside the tool call, never ahead.
- **`onYield` continuations reset the turn count**; the iteration cap is the loop bound. `BudgetGuardTask` reads
  the conversation's `UsageDoc` after each tool round and completes `{ terminate: true }` when
  `limits.stageCostUsd` is exceeded, marking the stage `escalated` (`budget`).
- **Check `error`** twice in a row for the same check id → escalate `check-error` (an environment problem the
  generator cannot fix).
- **Stop.** `stopRun` aborts the root conversation's work (`root.abort`), sets status `stopped`; `startRun` on a
  stopped run resumes from the first stage that has not passed.
- **Revision runs.** `startRun({ fromStage })` on a completed run creates a new `RunTask` that treats earlier
  stages as passed.
- Model errors with no retries left surface as run `failed` with `detail`; nothing is swallowed.

## Contracts used

`RunController` and everything in `run.ts`; `EislerTool`, `ToolContext`, `ToolResult`, `ToolPackage`;
`CheckDefinition`, `CheckResult`; `Review`, `Finding`, `AgentRole`, `AgentIdentity`; `DecisionEntry`; `Feedback`;
workspace paths; `VersionStore` (from `openVersionStore`).

## Acceptance (all with faux providers, `storage: "memory"` unless stated; a two-stage test flow with a fake tool
package and fake checks defined in the test)

1. **Loop.** A stage whose fake check fails once and whose blind critic returns one `major` finding once passes on
   iteration 3. On disk: `checks/<stage>/01..03/`, `reviews/<stage>/02..03/{blind,design-review}.json`, one
   `metrics/stages.jsonl` line with `iterations: 3`, the right failure and finding counts, and token usage > 0.
   Events arrive in a sensible order (`generating` → `checking` → `reviewing` → … → `passed`).
2. **Independence.** The blind critic's conversation contains no entry of the generator's. In **iteration 1** its
   brief contains neither the review package path nor any decision-log text; the design-review brief contains the
   package. In iteration 2 each critic's brief contains its own earlier blocking finding and the generator's
   response to it (for a deviation, that decision's text and no other decision), and not the other critic's
   findings. Reviews record distinct conversation ids.
3. **Gate.** The run stops at `awaiting-gate`; `decideGate(approve)` continues it; in a second run
   `decideGate(redirect)` re-enters concept with `round: 2`; a repeated decision is refused.
4. **Restart.** With SQLite storage under `packages/harness/.tmp/`: close the harness while the blind critic is
   pending, reopen with a fresh faux script, and the run completes with exactly one review per critic per iteration.
5. **Escalation.** A stage that never passes escalates at its cap; `resolveEscalation(retry)` runs it again;
   `accept-as-is` logs a human decision and continues.
6. **Feedback.** Feedback posted while `generating` appears as a steer in the generator transcript; feedback posted
   while `reviewing` is held and appears in the next continue message; `harness.feedback-resolved` blocks until
   `resolve_feedback` is called. Feedback on an artifact owned by an already-passed stage, posted while
   a later stage is generating, is steered to that later stage with the owning stage named.
7. **Tools.** A fake write tool is offered to the generator and not to critics; `write_file` refuses `kicad/x`.
   Two calls to a fake write tool (each appends a line to one file after a short await) in **one** faux assistant
   message run in order and both lines are present.
8. **Review package and budgets.** A stage whose generator never writes `reviews/<stage>/package.md` is sent back
   by `harness.review-package`; `harness.budgets` fails when the estimated cost differs from the BOM total.
9. **Release stamp.** After a fake `release` stage that leaves a manifest with `commit: null`, the manifest holds
   the stage commit, a second commit exists and the tag `release-<revision>` points at it.

## Out of scope

Any KiCad, parts, simulation or report logic; the HTTP server; reading `eisler.config.json` (app passes
`HarnessOptions`); choosing real models; faux scripts for a full design (app owns the demo); the content of prompts
(knowledge).
