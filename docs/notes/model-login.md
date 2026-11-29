# model-login — notes

Sign in with a Claude subscription from the web UI (`docs/specs/model-login.md`). No package of its own: the
code is in `packages/app` (credential file, sign-in sessions, live model setup, limit waiting), `packages/server`
(routes), `packages/web` (Models screen), `packages/contracts` (types, additive) and `deploy/` (documentation).

**State on this desktop (2026-11-28): deployed, service running, nobody signed in.** The owner signs in at
`<Eisler URL>/models` → "Sign in with Claude". The real sign-in was not completed by the builder (it needs the
owner's account); everything up to the real `claude.ai` link was exercised on the running service.

## What exists

| File | Holds |
|---|---|
| `packages/contracts/src/models.ts` | `ModelsStatus`, `ModelProviderStatus`, `RoleModel`, `AvailableModel`, `ModelLimitWait`, `ModelLogin`, request bodies, `ModelsService`, `ModelsServiceError` |
| `packages/contracts/src/api.ts` | six routes in `API_ROUTES`; `HealthResponse.modelProblems?`, `.modelsVia?` |
| `packages/app/src/credentials.ts` | `FileCredentialStore`, `credentialsPath` |
| `packages/app/src/login.ts` | `createLoginManager`: sign-in sessions over pi-ai's `models.login` |
| `packages/app/src/limits.ts` | `createLimitWaits`, `isLimitError`, `limitResetFromHeaders`, `limitResetAt`: holds requests refused for a provider limit |
| `packages/app/src/models.ts` | `createModelSetup` (rewritten): one model collection, roles that change while the server runs, `ModelsService`, `mostCapable` |
| `packages/app/src/config.ts` | `saveModelRoles` |
| `packages/app/test/models.test.ts` | 13 tests: credential file, the routes with a stand-in provider, a sign-in stored by another process, limit waiting (bare collection, the real Anthropic adapter against a local 429, a held run through compose), default model |
| `packages/server/src/app.ts`, `validate.ts` | the `/api/models…` routes and their body validation |
| `packages/web/src/screens/Models.tsx` | the Models screen; `LimitWaitBanner` is in `components.tsx` |
| `packages/web/dev/flows-models.mjs` | browser steps: notice → Models → link and code field |

## API (all under the Eisler token, like every `/api` route)

| Route | Body → answer |
|---|---|
| `GET /api/models` | → `ModelsStatus { providers[{ id, name, configuredVia: "subscription"\|"api-key"\|null, canSignIn, problems[] }], roles, rolesFrom, available[{ provider, modelId, name }], runsCanStart, problems[], waiting[] }` |
| `POST /api/models/login` | `{ provider: "anthropic" }` → 201 `{ loginId, provider, authUrl, instructions?, expiresAt }` |
| `POST /api/models/login/:login/code` | `{ code }` → `ModelsStatus` |
| `DELETE /api/models/login/:login` | → `{ accepted: true }` |
| `POST /api/models/logout` | `{ provider }` → `ModelsStatus` |
| `PUT /api/models/roles` | `{ roles: { <role>: { provider, modelId, thinkingLevel? } } }` (any subset once roles exist) → `ModelsStatus` |

Refusals: 400 (unknown provider / model / role, bad body), 404 (unknown sign-in id), 409 (wrong or used code,
expired, cancelled, replaced by a newer sign-in, scripted demo). Messages say what to do next and never repeat
the code or the provider's raw error text.

```ts
import { FileCredentialStore, compose, createModelSetup, createLimitWaits, saveModelRoles } from "@eisler/app";

const store = new FileCredentialStore();                       // ~/.config/eisler/credentials.json, or $EISLER_CREDENTIALS
const app = await compose(config, { credentials: store, configFile });   // what `eisler serve` does
const setup = await createModelSetup("faux", { credentials: store });    // roles follow the stored sign-in
const login = await setup.service.startLogin("anthropic");               // { loginId, authUrl, expiresAt }
await setup.service.completeLogin(login.loginId, pastedCode);            // → ModelsStatus; throws ModelsServiceError
await setup.service.setRoles({ generator: { provider: "anthropic", modelId: "<catalog id>", thinkingLevel: "high" } });
const waits = createLimitWaits(models); waits.models; waits.list();      // wrap any pi-ai Models
```

## How it works, and why

- **pi-ai does the OAuth.** `models.login("anthropic", "oauth", { prompt, notify, signal })` with
  `createModels({ credentials: FileCredentialStore })`. Nothing of the flow is re-implemented and no header or
  client identity is set by Eisler. Refresh is pi-ai's, inside the store's `modify`.
- **The sign-in is a held question.** pi-ai's flow calls `notify({ type: "auth_url" })` and then awaits
  `prompt({ type: "manual_code" })`. A session keeps that pending promise; `POST …/code` resolves it. Sessions:
  one per provider (a new start replaces the old), 10 minutes, ended sessions are remembered (32) so a late
  request is told why. A failed exchange ends the session (the flow's verifier is spent): the UI starts again.
- **Credential file**: one JSON object `{ <providerId>: Credential }`, mode 600; writes go to a temporary file in
  the same directory, `fsync`, `rename`. `modify`/`delete` run one at a time in the process and hold
  `credentials.json.lock` (created with `wx`, holds `<pid> <nonce>`) against other processes; a lock whose pid
  is gone, or older than 60 s, is taken over. A directory the store creates is 700; an existing directory named
  `eisler` is tightened to 700 (this host's `~/.config/eisler` was 775 and becomes 700 on the first sign-in),
  any other existing directory is left alone. Error messages name the file, never its content.
- **Tests and the demo never see the owner's sign-in.** `compose` and `createModelSetup` default to an
  in-memory store; only the CLI's `serve` and `doctor` pass the file store.
- **Applies without a restart.** The harness reads `options.roles[role]` every time it configures a
  conversation and keeps one `Models` object, so `ModelSetup.roles` is one object updated in place and the
  collection is never replaced. Order of precedence: scripted agents installed (demo) → roles from the config /
  set in the UI → a stored subscription sign-in (default model for every role) → nothing (runs refused).
  `runBlocked` and health now ask the setup each time (problems are remembered for 10 s).
  Since the model-switch change, a conversation that already exists is moved to its role's new model too
  (`docs/notes/model-switch.md`); a retried stage and every new critic are configured anew as before.
- **Default model** (`mostCapable`): the catalog has no ranking, so: the model line with the highest list price
  is the top tier, and within that line the highest version (natural order of ids) is taken. On the pinned
  catalog that is `claude-fable-5-2` ("Claude Fable 5.2"); nothing in the code names an id. Thinking level
  `high` when the model reasons. It is a default, shown as such; saving in the UI writes the roles to
  `eisler.config.json` (other keys untouched, `maxTurns` of a role kept).
- **Providers in the collection**: the per-role faux providers, `anthropic` always, and whatever else the config
  names (from `builtinProviders()`, loaded only then). The UI can pick only among those. Another vendor's model
  still needs the config file and an API key, as before.
- **Roles follow the credential file, not only this process.** While no roles are chosen (config) and nothing
  is scripted, every status request and every problems check (uncached, 10 s) re-reads the store: a sign-in
  written or removed by another process applies without a restart (logged once: "the stored sign-ins changed
  outside this server").
- **Saving any role pins all five.** `eisler.config.json` holds a model for every role or none, so the first
  save from the UI writes the defaulted roles as explicit ids too. From then on `rolesFrom` is `config`: a newer
  catalog no longer moves the default, and signing out leaves roles that name a provider without credentials
  (reported as "no credentials for provider … sign in"). To return to the moving default, set `"models": "faux"`
  in the config file and restart. A per-role "use the default" marker would need a config schema change.
- **A refresh that cannot reach the provider is not a dead sign-in.** pi-ai wraps every refresh failure as
  `ModelsError` code `oauth`, with the provider's error as `cause`; Anthropic's refresh folds the fetch failure
  into that cause's message (`details=TypeError: fetch failed; …`, or `HTTP request failed. status=400; …` when
  the token endpoint answered). `models.ts` reads the cause chain as text: network / timeout / 5xx wording
  without a 4xx status → "could not be renewed because the provider could not be reached … the stored sign-in
  is kept"; anything else → "no longer works … sign in again". Runs are refused in both cases (a run would fail).
- **A stored sign-in owns its provider** (pi-ai): with one present `ANTHROPIC_API_KEY` is not consulted, and a
  failed refresh does not fall back to it. Sign out to use the key again.

## Provider limits: what happened before, what happens now

Before (read from pi durable 1.7.0 `dist/harness/generation.js`, `agent.js` and pi-ai `utils/retry.js`; the
harness passes no `settings.retry`): a 429 / rate-limit error counts as retryable, pi durable retries the request
3 times with sleeps of 2, 4 and 8 s (durable sleeping tasks), then the generation ends `model_error`; the harness
continues the generator `generatorContinues` (2) times and then escalates the stage `agent-failure`. So a
subscription window that is used up for hours escalated to the owner after well under a minute. The run did not
fail, but it did not wait either.

Now (`limits.ts`): the `Models` handed to the harness is wrapped. `streamSimple` / `completeSimple` (the two
calls pi durable makes) look at the first event of a response; when it is an error for a rate or usage limit and
no content has been produced, the request is held and sent again: at the provider's reset time when it states
one (plus 5 s, at most 6 h ahead), otherwise after 30 s, 1, 2, 5 minutes and then every 10 minutes.
`GET /api/models` lists the held requests in `waiting`; the Run page polls it every 20 s while the run is running
and shows "Waiting for the subscription limit to reset" with the reset or next-try time. Stopping the run aborts
the wait (the limit error is then delivered). Every other error passes through and stays under pi durable's
retry policy.

- **What counts as a limit.** The wrapper chains pi-ai's `streamOptions.onResponse({ status, headers }, model)`,
  which adapters call for every HTTP response, refusals included (`utils/provider-retry.js` `onErrorResponse`;
  the caller's own `onResponse` is still called). When an error response was reported, its status decides: 429
  is a limit, anything else is not. When none was (faux providers, adapters that report nothing), the wording
  decides: `rate limit`, `usage limit`, `too many requests`, a free-standing `429`. Billing / credit / quota
  wording is never held. "limit exceeded" alone is no longer enough (size and tool-count limits read like that).
- **Where the reset time is.** Anthropic's 429 text is
  `429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account's rate limit. Please try again later."}}`
  — **no time in it**. The time is in the response headers, read by `limitResetFromHeaders` in this order:
  `retry-after-ms`, `retry-after` (seconds or an HTTP date) — when the provider takes the request again — then
  `anthropic-ratelimit-unified-reset` (the end of the subscription window; taken as Unix seconds, an ISO time
  is accepted too). The per-resource `anthropic-ratelimit-*-reset` headers are on every response and do not say
  which limit refused, so they are not read. The message is parsed only as a fallback (`limitResetAt`).
  Verified with pi-ai's real Anthropic adapter against a local server answering 429 with those headers (test);
  the value format of `anthropic-ratelimit-unified-reset` is from memory of Anthropic's clients, not observed.
- **A hold ends.** When a request has been held for 6 hours (`LimitWaitOptions.giveUpAfterMs`) and the provider
  still refuses it without naming a reset that is still ahead, the error is delivered with "The provider still
  refuses this request after Eisler held it for …" in front. For the next 5 minutes limit errors of that model
  pass straight through, so pi durable's 3 retries and the harness's continues end in the normal
  `agent-failure` escalation within about a minute instead of nine more holds. A stated reset further ahead
  than 6 h (a weekly limit) keeps the hold: the request is tried every 6 h until that time has passed.

Why not `settings.retry`: it is the mechanism the spec names, but it is set in `packages/harness` (outside this
feature's directories), and it is one budget for every transient error — it cannot hold for hours on a limit
without also holding for hours on a broken connection. See "Issues for other owners".

Limits of this: the wait is in process memory, not a pi durable sleep. A service restart during a wait sends the
request again on start (pi durable's normal behaviour for a request a close interrupted), so nothing is lost,
but the "waiting since" time starts over (and so does the 6-hour give-up clock). The header names and the limit
wording are written from what pi-ai and Anthropic document; **no real limit error from a subscription has been
observed on this host**.

## Decisions

- `rolesFrom` (`config` / `subscription-default` / `scripted` / `none`) and `waiting` are in `ModelsStatus`
  beyond the spec's shape, so the UI can say where the roles come from and show a limit wait.
- The sign-in method is chosen for the owner: Anthropic's flow offers "browser" (redirect to a loopback port on
  the server) and "copy code"; the browser is usually on another device, so "copy code" is always taken.
- `ModelsService` and its error class live in contracts so the server does not depend on app.
- The code field is a plain text input (`autocomplete="off"`), cleared the moment it is sent. The server keeps the
  code in the request handler only; neither it nor the token appears in a log line (tested).
- `HealthResponse.modelProblems` is now in the contract (this settles `docs/contract-requests/deploy.md`);
  `modelsVia` says "subscription" / "api-key" for the providers the roles use.
- `ServerOptions.runBlocked` may return a promise.

## Verified (2026-11-28, this host)

- `npx tsc -b` (root) clean; `npm run typecheck -w @eisler/web` clean.
- `npx vitest run` (root): 25 files, 207 tests pass (126 s), including the demo with SIGKILL (the scripted run
  goes through the new setup and the limit wrapper) — 10 of them new (`packages/app/test/models.test.ts` 9,
  `packages/web/test/app.test.tsx` "models" 1).
- Running service after `deploy/eislerctl update` (rebuilt, restarted, host checks pass): `GET /api/models`
  401 without the token; with it `rolesFrom: "none"`, `runsCanStart: false`, Anthropic `canSignIn: true`;
  `POST /api/models/login` → 201 with a real `https://claude.ai/oauth/authorize` link (redirect
  `https://platform.claude.com/oauth/code/callback`, PKCE challenge present); `DELETE` → 200; a code posted to the
  cancelled session → 409 "This sign-in was cancelled. Start it again."; the journal has "sign-in started" and
  neither the code nor the link. `eislerctl doctor`: the `models` line names the sign-in as the first option.
- Browser (headless Chromium 158, `packages/web/dev/check-app.mjs --steps dev/flows-models.mjs` against the
  service, dark theme): Projects shows the notice and a disabled "Create and start"; "Set up models" opens
  `/models` without a reload; "Sign in with Claude" shows the link (`target=_blank`, `rel="noopener
  noreferrer"`, `claude.ai/oauth/authorize`) and the empty code field; no console error, no off-origin request.
  Screenshots: `packages/web/docs/screenshots/models-dark.png`, `models-signin-dark.png` (looked at).

## Not done / known limits

- **The real sign-in was not completed** and no request has been sent to Anthropic with a subscription token.
  First use will show whether the default model id is accepted for the owner's plan; the pickers allow another.
- No subscription limit has been hit for real (see above). The wait is tested on a pi-ai collection, through
  pi-ai's Anthropic adapter against a local 429, and inside a composed run (hold, stop, start again, close).
- The limit banner is not per project: `ModelLimitWait` has no project or conversation, because pi durable
  calls `models.streamSimple` with nothing that identifies the Eisler project (only a provider session id).
  With two projects running, both Run pages show the banner while one request is held. Attributing it needs the
  harness to tag requests (see "Issues for other owners") and a field in the contract.
- The fixes of 2026-11-28 (review resolution) are built and tested in the tree but **not deployed**: the running
  service still has the earlier build until `deploy/eislerctl update` is run.
- Retrying an `agent-failure` escalation after signing in again is the existing retry path with the roles read
  anew; it was reasoned from the harness code, not run with an expired credential.
- A refresh that fails is noticed when something resolves auth: a model request (stage escalates
  `agent-failure` with pi-ai's message) or the Models page / health / doctor ("sign in again"). There is no push
  notification.
- Other vendors' subscription sign-ins are not offered. The login manager and the status are provider-neutral
  (`canSignIn` = the provider has `auth.oauth`); a device-code flow (`notify` type `device_code`) is not handled.
- The Models page cannot enter an API key or add a provider; that stays in the env file and the config.
- The Run page learns of a wait by polling (20 s), not from the event stream.
- ~~Changing roles while a stage runs affects the next conversation only.~~ Fixed: live conversations and held
  requests follow a switch (`docs/notes/model-switch.md`; `ModelSetup.onRolesChanged`, `LimitWaits.release`).

## Issues for other owners

- **harness**: `Harness.open(... settings: { extensions })` passes no `retry`, so pi durable's default (3 tries,
  2 s base) applies to every transient error. Consider exposing `HarnessOptions.retry` (→ `settings.retry`) so
  ordinary provider hiccups get a longer durable backoff, and surfacing `pi.live.generation.retry` as a run
  event. With that, the in-process wait in `app/src/limits.ts` could become a durable one.
- **harness**: nothing in a model request identifies the project (pi durable passes `sessionId`, a provider
  session id). If the harness exposed which project a conversation / session id belongs to, `limits.ts` could
  put the project into `ModelLimitWait` and the Run page could show only its own waits.
- **harness**: an `agent-failure` escalation's summary carries the model error text; for an auth failure it
  would help the owner if the UI linked to the Models page (web could match on the text; not done).
- **owner**: whether a Claude subscription's terms cover use from a tool that is not Anthropic's own is the
  owner's call. Eisler uses pi-ai's Anthropic sign-in unchanged; pi-ai sends the client identity it has fixed
  for that flow.

## Ideas, not built

- `eisler login` on the command line for a headless first install.
- Show the subscription account (pi-ai's credential carries no profile; would need another call).
- A "test this model" button that sends one tiny request.
