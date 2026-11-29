# parallel-concept — notes (Part B of `docs/specs/model-switch-and-parallel-concept.md`)

The per-feature concept stages can run several at once. Cross-cutting: `contracts` (additive), `harness`, `app`,
`server`, `web`, `parts`, `sim`, `knowledge`. **Not deployed** (owner: deploy only once the concept stage is
complete). Part A (model switching) is in `docs/notes/model-switch.md`.

## Using it

- `eisler.config.json`: `"maxParallelAgents": 2` (integer 1 to `MAX_PARALLEL_AGENTS` = 64, default 1; the config file, the API and the UI
  share the bound). Models page: section "Design agents
  working at once" (`PUT /api/models/parallel` `{ maxParallelAgents }` → `ModelsStatus`, which now carries
  `maxParallelAgents`). Saved to the config file, applied without a restart the next time a feature finishes.
- `spec/features.json`: a feature may say `"dependsOn": ["other-id"]`; its concept starts after those passed.
  `harness.spec-shape` refuses a non-array, unknown ids, self-dependency and cycles (`invalid-dependency`). The
  intake brief tells the generator to use it only when really needed.
- Harness: `createHarness({ …, maxParallelAgents: 2 | () => n, ownedPaths: async (project, stageKey) => [...] })`.
  The app passes `() => setting.value` and, as `ownedPaths`, the `analysis/<id>` directories whose definition
  names that stage key.

## How it works (as built)

- **Only per-feature stages are batched.** When the run queue's head is a per-feature stage (`concept`), the run
  task (`eisler.run`) takes the consecutive entries of that stage (an entry without a feature means all features),
  builds a batch (`FeatureSlot[]`: feature, note, force, `after` = its dependencies inside the batch), and goes to
  the new phase **`features`**. Every other stage still goes through `next` → `collect`, strictly serial.
- **`features` phase** (scheduler): collects the feature tasks that ended; when all are done goes to `next` with the
  rest of the queue (so `concept-integration` starts only after every feature passed or was accepted); otherwise
  starts ready features (all `after` done) in `spec/features.json` order until `maxParallelAgents()` are working,
  and waits on the working ones with `policy: "any"`. The limit is read at each wake, so a changed setting applies
  when a slot frees up. No startable feature and nothing working (a dependency that cannot pass) fails the run
  with a message naming the features.
- **`eisler.feature`** (new task, `src/feature-task.ts`, version 1): one feature's slot. Runs `eisler.stage` as its
  child; on escalation it raises the escalation itself and sleeps on `eisler.escalation` (key = escalation id), so
  the other slots keep working. `retry` starts a new stage task with the retry note, `accept-as-is` marks the stage
  `accepted`, `stop` ends the slot `stopped`; the run task then aborts the other slots (`runtime.abortOwned`) and
  ends `stopped`. A faulted stage ends the run `failed` the same way.
- **An escalated feature keeps its slot** until the owner answers. That is what makes N = 1 behave exactly as
  before (nothing else starts while the one feature waits) and keeps N a hard cap on features in progress.
- **Escalations queue.** `RunState.escalation` is the one the owner is asked now; escalations raised meanwhile go
  to `RunState.escalationQueue` (contracts, additive) and are promoted one by one as each is resolved
  (`src/escalations.ts`: `raiseEscalation`, `takeEscalation`). The run document's escalation carries `taskId`
  (hidden from `RunState`); `resolveEscalation` signals that task, or the run task when absent (serial stages and
  every escalation stored by older code). The run status is `awaiting-human` while any escalation is open, even
  though other features keep working; `eisler.stage` no longer sets `running` while one is open.
- **Pending work** (`RunDoc.pending`) during a batch is the unfinished features (with their notes) plus the rest
  of the queue, so stop → start resumes the batch; passed features are skipped as before.
- **Critics are not pooled.** Each feature's generator has its own review gate, which creates its own blind and
  design-review critics when the generator answers, exactly as before.

### Shared state

- **Git.** Commits were already serialised per repository root inside the process (`store` `serialised`). Now a
  per-feature stage commits **only its own paths** (`ProjectContext.commitStage` → `versions.commit({ paths })`):
  its artifact root (`concept/<feature>`, from the stage's artifact patterns), `ownedPaths` (its analyses),
  `checks/<stage_dir>`, `reviews/<stage_dir>`, and the append-only logs `decisions/log.jsonl`,
  `metrics/stages.jsonl`, `feedback/` (whole lines only, so taking another feature's finished lines is harmless).
  Both the "checks pass" commit and the stage-end commit are scoped. `artifacts.json` (a whole-project manifest)
  and anything a concept generator writes outside its paths (e.g. `spec/`) wait for the next unscoped commit
  (`concept-integration`). Applied for N = 1 too (same order, smaller commits).
- **Reviews bind to the feature's own files**: `submit_review` records `versions.revision(scope.inputs)` (artifact
  root + analyses) instead of the whole project.
- **Critics of A do not see B's work in progress**: the built-in file tools refuse a critic of `concept:A` a path
  under another feature's artifact root whose stage has not passed or been accepted. `sim.analyses` no longer puts
  another feature's analyses (`concept:B`) in scope of `concept:A` (`sim/src/stages.ts`); `concept-integration`
  still checks all.
- **Parts library**: `parts_create` decides claim-or-reuse one call at a time (a promise queue per tool package),
  so two features creating the same specific part (same MPN) get one record; the second reuses it. Generic parts
  were already keyed by their computed IPN. Library items (symbols, footprints, models) are files keyed by name,
  written by create-or-replace; library commits were already serialised (`parts.recordChange` queue + store).
- Decision log, feedback ids: already serialised per project (`project-files.ts` queues); JSONL appends are queued
  per file (`store` `appendJsonl`). The KiCad runner keeps its own queue.
- **Feedback steering** picks the working stage whose artifact root contains the commented path, else the current
  stage, and also steers while the run is `awaiting-human` with other features working.

### UI

Run page: the escalation banner/modal shows whenever the run is active and has an escalation (not only in
`awaiting-human`), with "Then N more: …" for the queue; the limit poll and activity feed count a run that waits
on an escalation while agents work as running. The stage list and live panels already showed every stage and
every active conversation.

## Compatibility with the run in progress

No task or document changed shape incompatibly: task names and versions are unchanged; `eisler.run` gained a
phase (`features`) and kept every old phase, so stored checkpoints (`next`, `collect`, `resolved`, `decided`) are
read as before; `eisler.feature` is new; `RunDoc` got optional fields. A run whose queue still holds expanded
`concept:<feature>` entries (written by the old code) turns them into a batch when it reaches them.

### Compatibility check, 2026-11-28 (both parts)

Copy: `sqlite3 -readonly <live>/.eisler/run.sqlite ".backup <copy>"` + `rsync -a --exclude='.eisler/run.sqlite*'`
of `~/eisler-data/projects/drone-usb-pd-source/` into `.tmp/compat/workspace/projects/`. Opened with
`compose({ workspace, models: "faux", limits: { criticAttempts: 1, generatorContinues: 0 } }, { serve: false,
fauxBrains })` (script `.tmp/compat/run.mjs`, no API key in the environment), escalations answered `accept-as-is`
until `concept-integration` escalated. The live run was then at `concept:usb-pd-port`, `reviewing`, iteration 4
(old serial `collect` checkpoint). Result:

- open: `roles-followed: 2 live conversation(s) moved to their role's current model` (Part A: the reviewing
  critics moved from Fable to the faux models before resuming); state recognised (intake, input-protection,
  buck-boost passed; usb-pd-port reviewing).
- the old checkpoint continued: usb-pd-port's review finished and the stage passed; the remaining expanded queue
  entry `concept:board-mechanics` ran through the **new** `features` phase / `eisler.feature` task, escalated
  (E-0002, resolved through the feature task, stage `accepted`); `concept-integration` then ran serially and
  escalated (E-0003, run task).
- 0 reports of `task_outdated`, `migration_failed`, `orphaned`, `task_faulted`. Faux requests: generator 6,
  blind 1, design-review 1.
- The copy was deleted afterwards (`.tmp/compat/workspace`); the script and its log remain under `.tmp/compat/`
  (git-ignored).

## Contract changes (additive)

`FeatureEntry.dependsOn?`, `RunState.escalationQueue?`, `ModelsStatus.maxParallelAgents?`,
`SetMaxParallelAgentsRequest`, optional `ModelsService.setMaxParallelAgents?`, `MAX_PARALLEL_AGENTS`, route
`API_ROUTES.setMaxParallelAgents` (`PUT /api/models/parallel`). Recorded for the integrator in
`docs/contract-requests/model-switch-and-parallel-concept.md`.

## Tests

- `packages/harness/test/parallel.test.ts` (about 4 s, faux):
  - N = 2, three features (f3 depends on f1), f2 escalates on its first attempt: peak concurrency 2, f1 and f2
    overlap, f3 starts only after f1 passed and after f2 escalated, f3 passes while f2 waits for the owner,
    `concept-integration` starts after all three passed, no escalation left.
  - N = 1: start/end order strictly serial in `spec/features.json` order.
  - Path-scoped commit: while f2's half-written `concept/f2/wip.md` is untracked, no commit of `concept:f1` holds
    any `concept/f2/` path; f2's own commit later does.
- `packages/parts/test/parts.test.ts` (existing "ranks the used…" test, extended): two concurrent `parts_create`
  of the same new MPN create one record and reuse it once (fails without the claim queue: checked).

## Known limits

- An escalated feature occupies its slot until answered (see above); with N = 2 and both escalated, nothing else
  starts.
- A redirect at the gate that names some features only: dependencies on features outside the batch count as met.
- `RunState.currentStage` is the most recently started stage; with features in parallel it names one of them.
- A stop while a feature waits on its escalation drops that escalation, as for serial stages; the retry note of a
  feature retried within its slot is not kept across stop → start.
- `artifacts.json` is not part of per-feature commits (it lists the whole project); it stays dirty until the next
  full commit.
- A concept generator's writes outside its own paths (spec edits) are committed by the next unscoped commit.
- Library items with the same name created by two features with different content: the later write wins (the
  tools are create-or-replace by design).
