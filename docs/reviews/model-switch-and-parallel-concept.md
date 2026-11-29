# Review: model switch mid-run (Part A) and parallel concept agents (Part B)

Independent critic, 2026-11-28. Worktree `eisler-wt-concept`, branch `feat/opus-switch-parallel-concept`,
uncommitted diff on `cfd2009`. Spec: `docs/specs/model-switch-and-parallel-concept.md`. I did not edit code.

**Verdict: fail, one blocker.** Part B works. Part A works for ordinary generation requests, but a
conversation that is **compacting** when the owner switches stays on the old model. That is likely to happen in
the run in progress (see B1), and it is exactly the case Part A exists for.

## What I ran

| Check | Result |
|---|---|
| `npx tsc -b --force` | clean |
| `npx vitest run` (whole suite) | 28 files, 217 tests pass (130 s) |
| Compatibility, copy 1 of the live run (`sqlite3 -readonly … .backup` + `rsync` of project and library) | stalled on the compaction bug (B1) |
| Compatibility, copy 2 (fresh backup, about 15:40) | run recognised and continued to the `concept-integration` escalation; 0 `task_outdated` / `migration_failed` / fault reports |
| Offline Anthropic request for `claude-opus-5-5` built from real Fable history taken from the copy | Fable thinking blocks and signatures dropped, tool-use ids kept, every `tool_result` has its `tool_use` |
| Scratch tests (under `.tmp/review-compat/t/`, outside the suite): two escalations at once with N = 3; stop and start while one feature is escalated and one is running | both pass |

Both copies were deleted afterwards. My scripts and logs remain in `.tmp/review-compat/` (git-ignored):
`run.mjs`, `run.log`, `run1-stalled.log`, `convert.mjs`, `t/esc.test.ts`.

### The model-switch check against the live run's real state

Unlike the builders' check, which used scripted `models: "faux"`, my `run.mjs` used **config roles**: every
role on faux provider `old`, which stands in for Fable and refuses with an Anthropic 429. Then it called
`setRoles` to move every role to faux provider `new`. That goes through `createModelSetup`, `announce`,
`harness.rolesChanged` and `LimitWaits.release`, the same path the Models page uses.

The copies held a `pi.generation` in phase `request` with model `anthropic/claude-fable-5-2` (the
design-review or blind critic of `concept:usb-pd-port`, iteration 4). That is the "in flight at deploy" case.
On open:
- `followRoles` moved 2 live conversations to `old`;
- the interrupted request prepared again on `old` and was held;
- the switch released the hold.

## Blocker

### B1. A compaction does not follow a role switch; the conversation stays on the old model

`packages/app/src/limits.ts:242` (release), `packages/harness/src/project.ts:562` (`followRoles`),
`docs/notes/model-switch.md:101` (the claim "Compaction requests use the conversation's model via pi durable").

pi durable's compaction task fixes its model when it is created and never looks it up again:
- `node_modules/@earendil-works/pi-durable/dist/harness/compaction.js` l. 63–101 resolves the agent once and
  stores `model` in the `summarize` checkpoint;
- its `retry` phase (l. 166–178) goes back to `summarize` with `...request`, so it uses the same model.

`configure()` therefore does not reach it. A released hold returns a retryable error, the compaction retries on
the same old model, and the wrapper holds it again.

Seen on copy 1, after the switch:

```
5333 pi.generation  waiting  {"phase":"prepare","attempt":2,"compacted":5335,"threshold":true}
5335 pi.compaction  running  {"phase":"summarize","attempt":2,"model":{"provider":"old","modelId":"old-1"},...}
log: models: old/old-1 reached a provider limit; holding the request and trying again in 30 s   (after the switch)
```

The run made no progress for more than 10 minutes and I stopped it. Copy 2, where `old` refuses only its first
request, logged `[OLD-AFTER-SWITCH 4.1s] agent request on old, 2 messages, tools=0`: a summarize request sent to
the old model two seconds after the switch.

**How likely this is.** In both copies, the live critic's interrupted request turned into a blocking threshold
compaction as soon as it was opened. The run's conversations are long, so compactions are frequent.

**What the owner would see.** Once Fable's allowance is gone, a conversation that is compacting stays on a
Fable hold for up to `GIVE_UP_AFTER_MS` (6 h). Its retries then fail, and the generation ends `model_error`
(`generation.js` l. 60–63). The harness's continue/critic budget then applies or the stage escalates. Hours are
lost and an escalation may follow, even though the owner has already switched.

The same applies to:
- a compaction whose checkpoint names Fable when the service is redeployed;
- background compactions.

**A simple fix.** The wrapper already sees every request. After a switch, send requests for a model that no
role uses any more to the role's new model, at least for compactions; or substitute the model inside the
released hold. Another option: `followRoles` aborts the running `pi.compaction` tasks of the conversations it
moves, so the generation prepares again and starts a new compaction on the new model. Correct the note at
`docs/notes/model-switch.md:101` either way.

The acceptance test (`packages/app/test/model-switch.test.ts`) does not cover this: its conversations never
reach the compaction threshold.

## What works (verified)

**Part A**
- **Held request.** The held request is released at once and the generator's next request goes to the new
  model: `model-switch.test.ts`, and copy 2 (first `new` request 2 s after the switch). No hold is left
  afterwards.
- **Mixed history.** `convert.mjs` used a real context of 9 messages taken from the copy (two Fable
  assistant turns with signed thinking and tool calls). pi-ai's Anthropic adapter, with model
  `claude-opus-5-5` and the fetch captured, sent:
  - no `thinking` blocks;
  - the tool-use ids unchanged (`toolu_…`), with every `tool_result` matched to its `tool_use`;
  - `thinking.block_binding.prefix_mismatch_behavior = "drop_block"`.

  The thread prefix hash includes `params.model` (`anthropic-messages.js` l. 213), so a switch starts a new
  thread rather than continuing a Fable one. This agrees with the builders' analysis.
- **Not provable offline.** Only a real request can prove that Opus 5.5 accepts this request under the
  subscription, as the notes say. `claude-opus-5-5` is in pi-ai's Anthropic catalog, with thinking levels
  low to max; the live config uses `high`.
- **Decision log, metrics, banner.** Decision log entries and per-model usage lines: asserted by
  `model-switch.test.ts`. The limit banner names the limited model and links to the Models page
  (`packages/web/src/components.tsx`).

**Part B**
- **Scheduling.** N = 2 with a dependency, `concept-integration` waiting for every feature, and N = 1 strictly
  serial: `packages/harness/test/parallel.test.ts` passes.
- **Path-scoped commits.** Feature B's untracked file stays out of feature A's commits (same test). Only one
  commit runs at a time per repository (`packages/store/src/git.ts:183`); every call site of the unscoped
  `commitRepository` runs while no feature is in progress (stage end of serial stages, and gate,
  `run-task.ts:362`).
- **Escalation queue.** With N = 3, f1 and f2 escalated at the same time and f3 kept generating. The second
  escalation waited in `escalationQueue`, and resolving it before the open one was refused (`not_found`). After
  the first was resolved the queued one became current, the retry passed and the run completed.
- **Stop and start.** A stop while one feature was escalated and one was running ended `stopped` with no
  escalation left. Starting again finished all features and the run completed.
- **Old checkpoints.** A pre-existing `collect` checkpoint and an escalation without `taskId` (E-0002 on
  `concept:usb-pd-port`, raised through the old serial path) were resolved through the run task on the copy. The
  queued `concept:board-mechanics` entry ran through the new `features` phase and `eisler.feature` task.
- **Parts claim queue.** `packages/parts/test/parts.test.ts` passes. I did not re-run it without the queue.

## Minor

- **M1.** `maxParallelAgents` has no upper bound in `packages/app/src/config.ts:142`, while the server and the
  UI cap it at 64 (`packages/server/src/validate.ts`). A hand-edited config of 500 is accepted.
- **M2.** Raising N while a batch runs starts the extra feature only when a running one ends: the scheduler
  sleeps on `policy: "any"`. That matches the spec's wording ("the next time a slot frees up"), but an owner who
  raises N from 1 to 2 mid-feature might expect a second agent at once. Worth one line on the Models page.
- **M3.** No contracts notes were updated. The additive contract changes are listed only in
  `docs/notes/parallel-concept.md`, and the integrator owns `packages/contracts`.

## For the integrator / owner

- **Before deploying:** fix B1 and re-run `.tmp/review-compat/run.mjs` on a fresh copy, with
  `OLD_REFUSES_ALL=1` in its environment. The run must leave the hold within seconds of the switch, and no
  `[OLD-AFTER-SWITCH]` line may appear.
- **First request on Opus:** watch it after the deploy. Offline it is well formed; acceptance under the
  subscription is unproven.

## Resolution (fixer, 2026-11-28)

### B1: fixed

Reproduced first: with the hook removed, the new test below times out with the request held on `old` again.
I confirmed the reason in `pi-durable/dist/harness/compaction.js`: `select` pins the model, and `retry` keeps it.

I did not choose to abort the compaction: the generation that waits on it then ends `model_error` with
"Compaction was aborted" (`generation.js` l. 60–63). The fix is in the wrapper instead:
- `createLimitWaits` takes a `retarget(model)` hook (`packages/app/src/limits.ts`).
- `createModelSetup` (`packages/app/src/models.ts`) passes a hook that sends a request for a real model that no
  role uses any more to the model a role moved to from it. It takes the first role that moved, generator first,
  recorded by `announce` before the listeners run. If no role moved from that model (roles changed while the
  service was down, or a checkpoint naming Fable at redeploy), it uses the generator's model.
- The hook does nothing for scripted or "nothing configured" roles, or for a model some role still uses.
- Each redirected pair is logged once.

The released hold still answers with a retryable error. The compaction's retry names the old model, and the
wrapper sends it to the new one. This covers blocking and background compactions, and checkpoints left over
from before a restart.

Verification:
- New test in `packages/app/test/model-switch.test.ts`. A request pinned to `old` is held, the roles are
  switched, and the same request sent again is answered by `new`. The test fails without the hook.
- Compatibility re-run on a fresh copy of the live run (backup at 15:56), with `.tmp/review-compat/run.mjs` and
  `OLD_REFUSES_ALL=1`. Log: `.tmp/compat-fix/run.log`.
  - On open the copy's generator (`concept:usb-pd-port`, generating) started a blocking threshold compaction
    (task 5460). Its summarize request was held on `old` at 2.6 s.
  - The switch at 2.7 s released the hold. The retry was redirected ("a request for old/old-1, which no role uses
    any more, is sent to new/new-1"), and the compaction completed 2.2 s after it started.
  - The run continued to the `concept-integration` escalation (E-0004) at 9.7 s.
  - `old` saw 1 request, `new` saw 9 (2 of them with Fable history). No `[OLD-AFTER-SWITCH]` line, no hold
    left, 0 suspicious reports. The copy was deleted.
- I corrected the wrong claim in `docs/notes/model-switch.md` and added its limits there (the redirect cannot
  tell roles apart; a model some role still uses is never redirected).

### M1: fixed
`MAX_PARALLEL_AGENTS = 64` (contracts, additive) is now the one bound used by `config.ts`, `parallel.ts`,
`server/src/validate.ts` and the Models page.

### M2: no change needed
The Models page already says: "A change applies the next time a feature finishes; nothing running is
stopped." The behaviour matches the spec.

### M3: fixed
The additive contract changes are recorded for the integrator in
`docs/contract-requests/model-switch-and-parallel-concept.md`, and `parallel-concept.md` links to it.

### Build and tests
- `npx tsc -b --force`: clean.
- `vite build` (web): ok.
- `npx vitest run`: 28 files, 218 tests pass.
