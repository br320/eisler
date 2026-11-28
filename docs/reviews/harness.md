# Review: harness (wave 2)

Reviewer: independent critic, 2026-11-28. Verdict: **pass with fixes** — no blocker; three major findings.

## What I ran

- `npx tsc -b packages/harness` — clean. `npx vitest run packages/harness` — 9/9 pass (about 5 s).
- Probe tests against `src/` with the package's own faux helpers, and a SIGKILL crash driver against `dist/`
  (scripts kept in the git-ignored `packages/harness/.tmp/critic/`: `probe3.test.ts`, `crash-child.mjs`,
  `crash-driver.mjs`, run with `npx vitest run --config packages/harness/.tmp/critic/vitest.config.ts` and
  `node packages/harness/.tmp/critic/crash-driver.mjs packages/harness/.tmp/critic <kill delays ms…>`).
  Earlier probe files (path traversal, gate rounds, revision runs, stop during redirect, gate-task fault) were
  removed after use; their observations are quoted below.

## What holds up

- **Crash safety.** Two-stage run, both critics, one blocking finding per stage (so 2 iterations each), SQLite
  storage, process killed with SIGKILL 7–8 times at 250–900 ms in three different sequences, then reopened. Every
  time the run completed with exactly one `blind.json` and `design-review.json` per iteration, decision ids
  `D-0001`, `D-0002` with no duplicates, one metrics line per stage (`toolCalls` identical to the uninterrupted
  run), and the same seven commits as the uninterrupted run.
- Gate approve / redirect / repeated decision, escalation retry / accept-as-is / stop, revision runs
  (`startRun({ fromStage })` before and across the gate: round goes to 3, iteration numbering continues),
  duplicate `createProject` with another brief is refused with a clear error.
- A faulting review-gate task (role without a model) does not hang the run: the stage escalates `agent-failure`
  and the cause reaches `onReport`.

## Findings

### Major

1. **`write_file` and the read tools match their path rules on the un-normalised path; `..` walks around all of
   them.** `locate()` (`src/builtin-tools.ts:75-89`) and `writableReason()` (`:178-186`) test the model-given
   string, then `resolveInside` normalises it. Observed with a scripted generator:
   - `write_file { path: "spec/../kicad/evil.kicad_sch" }` → `Wrote spec/../kicad/evil.kicad_sch (21 bytes)`; the
     file exists in `kicad/`. Acceptance 7 ("`write_file` refuses `kicad/x`") holds only for the literal spelling.
   - `write_file { path: "spec/../decisions/log.jsonl", content: "" }` → accepted; the decision log was emptied
     (the stage then failed `harness.review-package` for three iterations and escalated).
   - `read_file { path: "spec/../.eisler/run-state.json" }` → returned the internal state file.
   Fix: normalise first (e.g. `path.posix.normalize`, or derive `relative` from the resolved absolute path) and
   run every rule on the result.

2. **Critic independence is bypassed the same way.** Observed with a scripted blind critic in iteration 1:
   `read_file "reviews/intake/package.md"` is refused, but `"spec/../reviews/intake/package.md"` and
   `"././reviews/intake/package.md"` returned the review package, `"spec/../decisions/log.jsonl"` returned the
   decision log, and `list_files "spec/../reviews/intake"` listed the directory. The design-review critic read
   `"spec/../reviews/intake/01/blind.json"`. This is the owner requirement "a blind critic that never sees the
   generator's reasoning"; the test in `test/loop.test.ts` only tries the literal paths. Same fix as 1; add the
   `..` spelling to that test.

3. **A gate redirect is lost when the run is stopped and started during the rework.** `ProjectRuntime.start()`
   (`src/project.ts:408-425`) rebuilds the queue from the stage table with `skipPassed`, and reads the round from
   `run.gate.round`, which still holds the old round. Observed: features `a`, `b`; `decideGate(redirect, note)`
   with no items (so all features re-run); `stopRun` while `concept:a` was being redone; `startRun`. Result:
   only `concept:a` ran again (without the redirect note in its brief), `concept:b` and `concept-integration`
   were skipped as `passed`, and the gate re-opened as **round 1** with the old package. The same loss applies to
   an escalation `retry` note when the run is stopped during the retry. Fix: persist the pending rework (queue
   and round) in the run document, or mark the redirected stages `pending` and store the new round in `run.gate`
   in the `decided` commit.

### Minor

4. **`gate/decision.json` `decidedAt` is wrong from round 2 on.** `runtime.memo("decidedAt", …)`
   (`src/run-task.ts:220`) uses one key for the whole run task. Observed with an advancing `now`: round 1 redirect
   `2026-01-01T18:16:00Z`, round 2 approve a simulated day later, also `2026-01-01T18:16:00Z`. Use
   `decidedAt-<round>`.

5. **`StageMetrics.iterations` is cumulative across attempts while every other counter is per attempt.**
   (`src/stage-task.ts:110`.) Observed: three metrics lines for `concept:power` after a redirect and a revision
   run with `iterations` 1, 2, 3 and `checkRuns` 2 each; each attempt ran one round. Summing lines for the
   capability assessment over-counts. Record rounds of this attempt (the cumulative number can stay in
   `RunState`).

6. **A retried stage is not told what was unresolved.** After an `iteration-limit` escalation with a blocking
   blind finding, `resolveEscalation(retry)` starts a fresh generator conversation whose brief contains the owner
   note but neither the open finding nor the need for `responses.json`. Observed: the first round of the retry
   failed `harness.review-package` ("responses.json must be a FindingResponse[] answering the 1 blocking
   finding(s) of iteration 1"), using one iteration of the fresh budget. Put `Escalation.open` (paths) and the
   open findings into the retry brief (`buildBrief`, `src/stage-task.ts:40-67`). The second escalation's summary
   also said "did not converge in 2 iteration(s)" for a retry budget of 1.

7. **A stopped attempt leaves no metrics line**, so its tokens and cost are missing from `metrics/stages.jsonl`
   and `RunState.costUsd` (the stage task's abort handler, `src/stage-task.ts`, only resets the status). Read
   from code; not exercised with non-zero cost because the faux provider reports none.

8. **Release stamp fails silently on an unreadable manifest.** `stampRelease` (`src/run-task.ts:69-95`) turns a
   `readJson` error into "no manifest" and returns without a report: the release stage passes with no commit
   recorded and no tag. Report it (it is the only place `commit` is set). Read from code.

9. **`resumeRunning` stops at the first project that fails to open** (`src/harness.ts:70-75`): the `await open`
   throws out of the loop, so later running projects are not resumed until first use. Read from code.

10. **Feedback posted at the gate** stays `open` and goes to the brief of the first stage after the gate
    (PLAN §3.6 says it is attached to the gate package). The notes say so; the server/web owner needs to know
    they must list `open` feedback beside the gate package themselves.

11. A SIGKILL during `submit_review` left `reviews/intake/01/.blind.json.<pid>.<id>.tmp` beside the review (the
    store's atomic-write temp file). Harmless to the run; it will be committed unless the project `.gitignore`
    covers it. For the store owner.

## Deviations from the spec that the notes explain (no action needed beyond the integrator's decision)

- Tool `data` goes to `details.data`, not `structuredOutput` (pi durable rejects it without a schema).
- Gate phases are `critic` / `critic-submit` / `critic-done` instead of `blind` / `review` pairs.
- A generator model failure escalates `agent-failure` instead of failing the run.
- Delegates are offered to the generator only.

## Notes file

Sufficient to use and extend the package. Add: paths given to built-in tools are matched literally (until 1/2
are fixed), `iterations` in metrics is cumulative, and stop/start during a redirect or retry loses the rework.

## Resolution

Fixer, 2026-11-28. Each finding was reproduced with a test before the change, except where noted. After the fixes:
`npx tsc -b packages/harness` clean; `npx vitest run packages/harness` 11/11 pass (three runs); the critic's crash
driver (`node packages/harness/.tmp/critic/crash-driver.mjs packages/harness/.tmp/critic 300 450 600 350 800 500 700`)
still completes with one review per critic per iteration, `D-0001`/`D-0002`, one metrics line per stage and the
same seven commits as the uninterrupted run.

1. **Path rules on the un-normalised path — fixed.** Reproduced in `test/loop.test.ts` (the generator's
   `write_file "spec/../decisions/log.jsonl"` emptied the log and the stage escalated, as reported). `locate()`
   (`src/builtin-tools.ts`) now normalises first, refuses absolute and climbing paths, follows symlinks, and every
   rule (`write_file` allow-list included) runs on the resulting path. The test now writes
   `spec/../kicad/evil.kicad_sch` and `spec/../decisions/log.jsonl` and reads `spec/../.eisler/run-state.json`; all
   three are refused and the file is absent.
2. **Critic independence bypass — fixed** (same change). The loop test's critics now try `..`, `././`, doubled
   slashes, a path through a nonexistent directory and a symlink (`spec/peek -> ../decisions`) in both review
   rounds; every one is refused, and no blind-critic request contains the decision text.
3. **Redirect / retry note lost on stop and start — fixed.** Reproduced with a new test in `test/run.test.ts`
   (gate re-opened as round 1). The run task now keeps `pending = { queue, round }` in the run document in every
   commit that changes either, and `start()` resumes from it. The test stops during the redone `concept:a`,
   restarts, and sees `concept:a`, `concept:b`, `concept-integration` each with the redirect note, then the gate
   at round 2; a stop and start at the gate re-opens round 2 without repeating the rework. Remaining window: a
   stop between a forced stage passing and the run task collecting it reruns that one stage (noted).
4. **`decidedAt` reused — fixed.** Memo key is `decidedAt-<round>`; the gate test asserts round 2 is later than
   round 1 (it failed with equal timestamps before).
5. **`StageMetrics.iterations` cumulative — fixed.** The agent document records `firstIteration`; the metrics line
   holds the rounds of the attempt. The escalation test asserts 2, 1, 1 (was 2, 3, 1).
6. **Retried stage not told about open findings — fixed.** The brief of any later attempt lists the blocking
   findings of the last reviewed round with the `responses.json` obligation, and a retry's note carries the
   escalation reason, summary and open paths. The iteration-limit summary now counts the attempt's own budget
   ("did not converge in 1 iteration(s) (stopped at iteration N)"). New test "a retried stage is told the blocking
   findings…".
7. **Silent or lossy paths — fixed, all three.** (a) The stage task's abort handler writes the attempt's metrics
   line (outcome `pending`) and adds its cost to the run; asserted in the stop test (with the faux provider's zero
   cost, so the cost addition itself is exercised only as code). (b) `stampRelease` reports `release-stamp` for an
   unreadable manifest, an unreadable release directory, or no manifest; not exercised by a test. (c)
   `resumeRunning` reports a project that fails to open and continues; not exercised by a test.
8. **Feedback at the gate not attached to the gate — still open (integrator / server / web).** Behaviour
   unchanged; it needs a decision on PLAN §3.6 or a contract field. Written up for the server and web owners in
   the notes ("Issues for other owners").
9. **Store temp file after SIGKILL (review item 11) — still open, store owner.** Not in this package; recorded in
   the notes under "Issues for other owners".

