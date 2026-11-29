# model-switch — notes (Part A of `docs/specs/model-switch-and-parallel-concept.md`)

Switching a role's model (Models page, `PUT /api/models/roles`, a sign-in or sign-out that moves the default)
now reaches work already running. Cross-cutting: `packages/harness`, `packages/app`, `packages/web`. No contract
change. **Not deployed** (owner: deploy only once the concept stage is complete).

## What happens on a switch (as built)

1. `ModelSetup` (`app/src/models.ts`) updates `roles` in place, as before, then `announce()` computes the
   `RoleChange[]` (`{ role, from, to }`, only between real models: `config` / `subscription-default`, never to or
   from scripted or "nothing configured") and awaits every `onRolesChanged` listener. The HTTP answer to
   `PUT /api/models/roles` waits for this.
2. `compose` registers `harness.rolesChanged(changes)` as the listener. The harness walks every project whose run
   is active (opening one that is not open yet) and calls `ProjectRuntime.followRoles(changes, at)`:
   - in one commit, every conversation the run document lists as `active` (generator, critics, delegates such as
     the library verifier) whose `pi.agent` model or thinking level differs from its role's current one gets
     `configure(tx, id, { model, thinkingLevel })` (only those two fields; tools, extensions, prompt unchanged),
     and its `eisler.agent.model` is updated so authorship from then on names the new model;
   - each change is logged as a **human** decision: title `generator switched from old/old-1 to new/new-1`,
     decision `… at stage <currentStage>`, key `model-switch:<role>:<from>-><to>:<time>`.
3. Only then `limitWaits.release(models left)` ends every limit hold of a model a role moved away from. The held
   request is answered with a retryable error ("… provider rate limit (429) of X: the role was switched …"), so pi
   durable sleeps its retry backoff (2 s on attempt 1) and **prepares again**, which resolves the conversation's
   agent anew → the new model.
4. **Requests whose model pi durable fixed earlier are retargeted.** `createLimitWaits` takes a `retarget`
   hook; `createModelSetup` passes one that sends a request for a real model **no role uses any more** to the
   model a role moved to from it (first role in `AGENT_ROLES` order, generator first, recorded by `announce`
   before the listeners run), or to the generator's model when none did (roles changed while the service was
   down). Logged once per pair: `models: a request for old/old-1, which no role uses any more, is sent to
   new/new-1`. Not applied for scripted or "nothing configured" roles, nor for faux role providers. This is
   what moves a **compaction**: see below.
5. `ProjectRuntime.open` also calls `followRoles()` (no log): roles changed while the project was closed or the
   service was down are applied before the run resumes. A failure there is reported (`roles-follow-failed`), it
   does not keep the project from opening.

Metrics needed no change: `StageMetrics.usage` is per role **and** model, from pi durable's `UsageDoc`, keyed
`${message.provider}/${message.model}` of each answered message (`pi-durable/dist/harness/generation.js:1074`),
so a stage that used two models has a line for each (test asserts it).

UI: `LimitWaitBanner` (`web/src/components.tsx`) names the limited model(s) and, on the Run page, links to the
Models page ("switch the roles to another model; waiting requests move to it at once"); on the Models page it
says the same without the link.

## Verified: how pi durable 1.7.0 picks the model of an attempt

`node_modules/@earendil-works/pi-durable/dist/harness/generation.js`:
- `prepare` (l. 41–120) resolves `runtime.agent(context)` (l. 46) and takes `agent.model` (l. 47); it writes it
  into the `request` checkpoint (l. 109–118). README "Per-Conversation Agent": "The model, prompt, and offered
  tools of a request are fixed when it is prepared; a change applies from the next request."
- `request` (l. 124–160) uses the **checkpoint's** model (l. 128, 138), not the agent. So a request held inside
  `streamSimple` stays on its model until it returns.
- Every way out of a failed attempt goes back through `prepare`: a retryable error → `classify` writes phase
  `retry` (l. 670–695) → `retry` writes `{ phase: "prepare", attempt + 1 }` (l. 179–180). A host restart while
  the request was in flight → `interrupted` (l. 391–420) → `retry` → `prepare`. A non-retryable error or
  exhausted retries ends the run (`model_error`); the harness continues the generator (a new run, new prepare)
  or escalates. Only `poll` (deferred responses) reuses the checkpoint model; Anthropic does not defer.
- Therefore: configure first, then fail the held attempt with a retryable error. A request already streaming
  finishes on the old model; its next request is on the new one. A checkpoint naming the old model after a
  restart is an interrupted attempt and re-prepares.
- `configure()` (`dist/harness/agent.js` l. 66, `applyChange` l. 103) sets only the fields given; `undefined`
  keeps the stored value, `null` clears it.
- Cost of the release: it uses one attempt of `settings.retry` (default 3). A request released at attempt > 3 ends
  `model_error` and the harness's `generatorContinues` (or `criticAttempts`) take over — still on the new model.

## Verified: compactions keep their model (why the retarget exists)

`node_modules/@earendil-works/pi-durable/dist/harness/compaction.js`: `select` (l. 63–101) resolves the agent
once and stores `model` and `thinkingLevel` in the `summarize` checkpoint; `retry` (l. 166–178) goes back to
`summarize` with the same request. `configure()` therefore never reaches a running `pi.compaction`, and a
released hold would just be held again on the old model (found by the review, reproduced on a copy of the live
run: a blocking threshold compaction stayed on `old` for more than 10 minutes). Aborting the compaction instead
is no fix: the generation waiting on it then ends `model_error` ("Compaction was aborted", `generation.js`
l. 60–63). With the retarget, the released compaction's retry goes to the new model. The summary request keeps
the old checkpoint's `thinkingLevel` and `maxTokens` (pi-ai caps them to the target model).

## Verified: how pi-ai 1.7.0 converts history from another model

`node_modules/@earendil-works/pi-ai/dist/api/transform-messages.js`, called by the Anthropic adapter
(`api/anthropic-messages.js` l. 991) for every request:
- "same model" = same `provider`, `api` and `model` of the stored assistant message (l. 87). pi durable stores
  those fields with every assistant entry, so a Fable turn is recognised as Fable.
- Thinking blocks of another model are **dropped** (l. 92–95), signatures and redacted blocks included. Text is
  kept (stripped of provider metadata). Tool calls keep their ids, lose a foreign `thoughtSignature` (l. 116),
  and are normalised to `[a-zA-Z0-9_-]{1,64}` for Anthropic (`anthropic-messages.js` l. 1131); tool results
  follow the mapping. Errored and aborted assistant messages are skipped (l. 178), so the error the release
  appends, and aborted partials, are never replayed.
- So no Eisler change was needed for mixed history.
- Anthropic's documented rule (claude-api skill, model-migration / preserved-thinking causes): a block the
  current model cannot read is dropped by the API, not rejected, and a model switch by itself never fails the
  prefix check. Fable 5.2 blocks are not readable by Opus 5.5, so the API would drop them anyway; pi-ai drops
  them client-side, consistently on every Opus request, so Opus's own later blocks see a stable prefix.

**Only a real request can prove:** that Opus 5.5 accepts, with thinking on, a request whose *current* tool loop
began with a Fable assistant message whose thinking pi-ai removed (the old "final assistant message must start
with a thinking block" rule; current docs say unreadable blocks are dropped silently, which implies it is
accepted, but it was not observed); that `claude-opus-5-5` is accepted with the owner's subscription; and that a
switch back to Fable later reads its own blocks again (the docs say it does when history is intact; pi-ai keeps
Fable's own blocks).

## Test

`packages/app/test/model-switch.test.ts` (about 3 s): providers `old` and `new` (faux), roles from config on old,
real `createModelSetup` + `createLimitWaits` + harness. The generator's second request on old is refused with an
Anthropic 429 and held (retry in 60 s); `setRoles` to new; the run completes within seconds. Asserts: old saw
exactly two generator requests, new saw the generator and the blind critic (created after the switch), no hold
left, `StageMetrics.usage` = generator on both models + critic on new, a human decision per role. Checked that it
fails (run stays `running`) with the harness listener removed.

Second test (under 1 s): a request pinned to old (as a compaction's checkpoint pins it) is held, the roles move
to new, the held request is released, and the same request sent again names old but is answered by new; old saw
one request. Checked that it fails (held again, times out) without the `retarget` hook.

## Known limits

- A release cannot tell roles apart: holds of a model are released when **any** role leaves it. A role that
  still uses that model re-prepares on it and is held again (one retry attempt spent). The wrapper sees only the
  provider session id, not the conversation.
- Conversations not listed `active` in the run document are not reconfigured (they are finished). A stage
  retried after an escalation creates new conversations, which are configured from the roles as before.
- A sign-out moves the roles to "nothing configured", which is not announced: running conversations keep the
  model whose credentials are gone and fail as before.
- The decision is logged in runs that are active at the moment of the switch; a run not active then is not told.
- The retarget cannot tell roles apart either: if roles left one model for different models, every stale
  request of it goes to the first role's new model (generator first). A summary is fine on any chosen model.
- A model that some role still uses is never retargeted, so a compaction of a role that left it, while another
  role stayed on it, keeps running on it (it is not held unless that model is limited).
