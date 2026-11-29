# Spec: switch models mid-run, and parallel concept agents

Owner request, 2026-11-28. Two changes, built in this worktree (`../eisler-wt-concept`, branch
`feat/opus-switch-parallel-concept`). The deployed service runs from the main checkout and has a real run in
progress; nothing here may touch it.

## Part A: switching models mid-run must just work

The owner will switch every role from Claude Fable 5.2 to Claude Opus 5.5 in the middle of a run, because the
subscription's Fable allowance will run out and will not come back for days. After a switch:

1. **Every conversation follows the new role model from its next request**, including conversations that already
   exist and are mid-stage: the running generator, critics, delegates (library verifier). Today the harness stores
   the model per conversation at creation (`configure(... project.agentChange(role, stage))`, `pi.agent`), so a
   running stage keeps the old model. Fix: when roles change, reconfigure every live conversation whose role
   changed (pi durable `configure()` applies from the next request; verify that in the pi durable README / dist,
   "Per-Conversation Agent").
2. **A request held waiting for a usage limit is not stuck on the old model.** Today the wait lives in
   `packages/app/src/limits.ts` (a wrapper around `Models`) and retries the same request with the same model.
   After a role change the held request must be retried with the new model promptly (not after the old model's
   reset time). Also: a request already in flight, and a generation whose checkpoint names the old model
   (`pi.generation` checkpoint holds `model`), must end up on the new model at the next attempt. Find out from
   pi durable's code exactly how an attempt picks its model, then choose the simplest correct mechanism (for
   example: abort the held wait with a retryable error so the generation re-prepares, if a retry re-resolves the
   agent; or substitute the model inside the wrapper). State what you verified.
3. **Mixed history is safe.** A conversation whose earlier turns came from Fable (with thinking blocks and their
   signatures) must continue on Opus without a provider error. Check how pi-ai converts an assistant message from
   one model for a request to another model (thinking blocks, signatures, tool-call ids); if it does not handle
   it, handle it at the narrowest point. Record what you verified and what only a real request can prove.
4. **Optional per-role switch without touching others** keeps working (UI role pickers). A role change is logged
   in the decision log as a human decision ("generator switched from X to Y at stage S") so the report and the
   capability assessment can tell which model did what. Stage metrics already record model per usage line; make
   sure a stage that used two models reports both.
5. **When a usage limit is hit, the UI tells the owner they can switch.** The limit-wait notice on the Run page and
   Models page says which model is limited and offers the switch (link to the Models screen).

## Part B: parallel concept agents

1. New setting `maxParallelAgents` (integer ≥ 1, default 1) in `eisler.config.json`, editable on the Models screen
   (label it as "design agents working at once"), applied without a restart the next time a slot frees up.
2. **Only the per-feature concept stages run in parallel.** The run starts up to N `concept:<feature>` stage tasks;
   whenever one passes, the next ready feature starts in its slot (pi durable: a task waiting on its children with
   `policy: "any"`; see README "Child Tasks"). Every other stage stays strictly serial. `concept-integration` starts
   only after every feature's concept has passed. N = 1 must behave exactly as today.
3. **Critics are not pooled or capped.** Each feature's stage keeps its own review gate and spawns its own
   independent critics when its generator submits work, exactly as now. No shared critic scheduling.
4. **Dependencies (optional).** If `spec/features.json` gives a feature `dependsOn: [featureId]`, that feature's
   concept starts only after those have passed. Absent: features are independent. Update the intake brief and the
   `harness.spec-shape` check to accept (not require) it, and reject cycles / unknown ids.
5. **Shared state under concurrency** (the real work in this part):
   - Git: commits to the project repository are serialized, and each stage commits only its own paths
     (`concept/<feature>/`, its `checks/`, `reviews/`, analyses it defined, decision log lines) so one feature's
     commit never sweeps up another's half-written files. Reviews of a stage must bind to a revision in which that
     stage's own files are what the critic reads.
   - Critics of feature A judge feature A's artifacts; they must not fail A because of B's in-progress files.
   - Parts library: two features selecting the same part must not create two library items or two part records
     (claim-or-reuse under a lock; the second finds the first). Library commits serialized.
   - Decision log, usage history, metrics: appends are safe from concurrent stages.
   - KiCad runner and ngspice: keep the runner's queue; fine if work waits for it.
6. **Escalation in one feature does not stop the others.** The escalated feature waits for the owner; other
   features continue; concept-integration waits for all. If the run state can only hold one escalation, queue them
   so the owner resolves them one at a time, each shown in the UI.
7. **UI**: the Run page shows all concept features running at once, each with its live panel (the live-activity
   work already supports several conversations). Stage list shows each feature's status.

## Compatibility with the run in progress (hard requirement)

The deployed service will be updated to this code *while a real run is in progress* (at the moment it enters
`concept-integration`). The new code must open that run's existing pi durable state and continue it:
- Task definitions keep their names; if a task's state shape changes, bump its `version` and supply a migration
  (pi durable `defineTask` migration, see README) or keep the old shape readable. No `task_outdated` /
  `migration_failed` on the existing run.
- Prove it: make a consistent copy of the live project with the SQLite online backup
  (`sqlite3 -readonly <live>/.eisler/run.sqlite ".backup <copy>"`, plus a `cp -r` of the project's files, from
  `~/eisler-data/projects/drone-usb-pd-source/`), open the copy with the new code in a scratch workspace under
  this worktree's `.tmp/` using the faux provider, and show the run is recognized and continues (it will get
  scripted answers; that is fine). Never open the live database for writing. Delete the copy afterwards; it holds
  real design work and must not be committed.

## Acceptance (lean)
- Part A: a test with two faux providers ("old" and "new"): start a stage on old, put a request into a limit wait,
  switch the role, and see the held request and the next generator request go to new; a critic created after the
  switch uses new; metrics list both models; the decision log has the switch.
- Part B: with N = 2 and three features (one depending on another), stage start/finish order respects N and the
  dependency, concept-integration waits for all, and N = 1 reproduces serial order. One test for the git
  path-scoped commit (feature B's untracked file not in A's commit) and one for the library claim.
- The compatibility check above, on the copy of the live run.
- Root `npx tsc -b` clean and the full suite passes in this worktree.
