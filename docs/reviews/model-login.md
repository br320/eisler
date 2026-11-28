# Review: model-login (independent critic, 2026-11-28)

Verdict: **pass with fixes**. The sign-in path, the credential file, the routes, the live role switch and the
limit wait all work as the spec describes on everything that can be exercised without the owner's account.
One spec item is not met in practice (the reset time of a real Anthropic limit is never read); the rest is minor.
No feature code was edited.

## What I ran

- `npx tsc -b packages/app` and root `npx tsc -b`: clean.
- `npx vitest run packages/app/test/models.test.ts`: 9/9. `packages/web/test/app.test.tsx` + `packages/server`: 29/29.
  The full root suite was not rerun (other agents are editing the tree).
- A private `compose` instance (port 0, credential file and workspace under `packages/app/.tmp/`, no token) with
  the **real** `anthropicProvider()`:
  - `GET /api/models` unconfigured: `rolesFrom: "none"`, `runsCanStart: false`, Anthropic `canSignIn: true`.
  - `POST /api/models/login` → 201, `https://claude.ai/oauth/authorize`, redirect
    `https://platform.claude.com/oauth/code/callback`, PKCE challenge present, expiry 10 min ahead. `ss -ltnp`
    showed no extra listening socket (the copy-code method is taken; no loopback callback server).
  - Code with a foreign state → 409 "belongs to a different sign-in"; same session again → 409 "already failed";
    code part empty → 409 "No code was found"; empty body code → 400; cancel → 200, second cancel → 409, unknown
    id → 404; unknown provider on login/logout → 400. These paths send nothing to Anthropic. No bogus code was
    posted to the real token endpoint and the real sign-in was not attempted.
  - A stored `oauth` credential + restart: `rolesFrom: "subscription-default"`, every role
    `anthropic/claude-fable-5-2` thinking `high`, 18 models available, health `models: "configured"`,
    `modelsVia: ["subscription"]`. `PUT /api/models/roles` with one role → 200, config file rewritten with all
    five roles; logout → credential file `{}`, runs refused with an actionable line.
  - Credential file 600; an existing 775 directory named `eisler` became 700; no lock or temp file left.
- `mostCapable` on the pinned catalog: `claude-fable-5-2` (top-priced line "Claude Fable", highest id).
- **Limit wait through the real harness** (not covered by the feature's tests): a compose instance whose scripted
  generator always answers with Anthropic's 429 `rate_limit_error` text. The run stayed `running` in `intake`
  with one entry in `waiting` and exactly one model request in 10 s (no pi durable retry burn, no escalation);
  `POST …/stop` ended the wait at once (`stopped`, `waiting: []`); a restarted run was held again;
  `composition.close()` during a hold took 82 ms; after a restart the request was sent once more and held again.
- The limit classifier and `limitResetAt` on the message the Anthropic SDK really produces for a 429
  (`Anthropic.APIError.generate(429, body, undefined, headers)` with `retry-after` and
  `anthropic-ratelimit-unified-reset` headers), and on a set of other error texts.
- Live service (pid on 127.0.0.1:8081): `GET /api/models` 401 without the token, `/models` 200, journal shows
  "sign-in started" lines without link or code, `deploy/eislerctl doctor` names the sign-in on its `models` line.
  I did not start a sign-in on the live service (a new start replaces a session the owner may have open).
- Not rerun: the headless-browser flow. I looked at `packages/web/docs/screenshots/models-signin-dark.png` and
  read `Models.tsx`; the web test covers notice → Models → link and code field → signed in.

## Findings

### Major

1. **The reset time of a real Anthropic limit is never read, so spec item 6 ("with the reset time if the provider
   gives one") cannot happen for the one provider this feature targets.**
   `limitResetAt` (`packages/app/src/limits.ts:27-35`) parses only the error *message*. pi-ai's Anthropic adapter
   sets `errorMessage` to the SDK error text (`anthropic-messages.js:811`), which for a 429 is
   `429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account's rate limit. Please try again later."}}`
   — the reset is only in the response headers (`retry-after`, `anthropic-ratelimit-unified-reset`). Observed:
   `isLimitError` → true, `limitResetAt` → `undefined` for that message built with those headers.
   Effect: the hold works, but always on the blind schedule (30 s, 1, 2, 5 min, then a request every 10 minutes
   for the whole window), and the Run page can only say when the next try is, never when the limit resets.
   pi-ai offers the headers: `streamOptions.onResponse({ status, headers }, model)` is called for error
   responses too (`provider-retry.js` `onErrorResponse`); the wrapper in `limits.ts:149` could chain it.
   The notes say the formats were not observed live, but do not say that the documented Anthropic format carries
   no time in the message.

### Minor

2. **A matching error that never clears is retried without end, and the match is wider than rate limits.**
   `limits.ts:6` also matches `limit (reached|exceeded)`; there is no cap on tries (`limits.ts:116`). Observed:
   132 attempts in 0.7 s at a 5 ms delay with no surfacing; `isLimitError` is true for
   `"413 request_too_large: … size limit exceeded"` and `"400 invalid_request_error: tools: tool limit exceeded"`
   (texts I wrote, not captured from Anthropic). A 429 that is not a window limit (for example an account
   that is not entitled to the request) would show "Waiting for the subscription limit to reset" forever. The
   owner can stop the run and the provider text is shown next to the banner, so it is recoverable. Suggest:
   restrict to status 429 / `rate_limit_error` / "usage limit", and after some hours without a stated reset turn
   the hold into the normal `agent-failure` escalation.

3. **A refresh that fails for a network reason is reported as a dead sign-in.** `models.ts:205-207` maps every
   `ModelsError` code `oauth` to "no longer works … sign in again". Observed with a stand-in provider whose
   `refresh` throws `TypeError("fetch failed")`: `runsCanStart: false`, "sign in again on the Models page",
   while the stored credential is intact and would work once the network is back. Misleading rather than
   harmful (signing in again also fails offline).

4. **`waiting` is global, the Run page shows it per run.** `ModelLimitWait` carries no project or conversation
   (`contracts/src/models.ts:33-44`), and `Run.tsx:460` shows `models.data.waiting` on any running project. With
   two projects running, both pages show the banner when one request is held.

5. **Roles follow a stored sign-in only after an in-process sign-in or a restart.** A credential that appears in
   the file from elsewhere (observed by writing it with a second `FileCredentialStore`) gives
   `configuredVia: "subscription"`, 18 models `available`, but `rolesFrom: "none"` / `runsCanStart: false` until
   the service restarts, because `refresh()` runs only at start, login, logout and `setRoles`
   (`models.ts:340`, `:331-335`). Only matters if an `eisler login` CLI (listed under ideas) is added.

6. **Saving one role pins all five.** Changing only `generator` wrote the four defaulted roles into
   `eisler.config.json` as explicit ids (observed). After that the roles are `config`: a newer catalog no longer
   moves the default, and sign-out leaves roles that name a provider without credentials (reported correctly).
   The notes mention the write; the consequence for later defaults is not stated.

## Things that are right and worth knowing

- The limit wait behaves correctly inside a real run, including stop, shutdown and restart (see above). The
  feature's own tests only cover the wrapper on a bare pi-ai collection; the harness path above is the important
  behaviour and is currently unguarded by a test.
- Refusal messages never contained the pasted code or the provider's error body in anything I sent.
- The auth URL's `state` is pi-ai's PKCE verifier (pi-ai's design); it is returned only by the token-protected
  route and is not logged.
- Not verifiable by anyone but the owner: the real code exchange, whether the default model id is accepted for the
  owner's plan, and what a real subscription limit error looks like. The notes state all three.

## Notes file

Sufficient to use and extend the feature: files, routes, precedence of roles, the reasoning for the in-process
wait, and the open items are all there. Add: the fact in finding 1 (Anthropic's reset time is in headers, and
`onResponse` exposes them), and the consequence in finding 6.

## Resolution (fixer, 2026-11-28)

Changed: `packages/app/src/limits.ts`, `packages/app/src/models.ts`, `packages/app/src/index.ts` (one export),
`packages/app/test/models.test.ts`, `docs/notes/model-login.md`. Nothing outside the feature's directories, no
new dependency. `npx tsc -b packages/app` clean; `npx vitest run packages/app`: 3 files, 20 tests pass (models 13,
app 6, demo with SIGKILL 1; 116 s). The server and web packages were not touched and their tests not rerun. The
running service was **not** redeployed: it still has the earlier build.

1. **Reset time of a real Anthropic limit — fixed.** Reproduced in the new test: pi-ai's real Anthropic adapter,
   pointed at a local server answering 429 with Anthropic's body, yields a message for which `limitResetAt` is
   `undefined`. The wrapper now chains `streamOptions.onResponse` and reads the refused response's headers
   (`limitResetFromHeaders`: `retry-after-ms`, `retry-after`, then `anthropic-ratelimit-unified-reset`); the
   same test shows `waiting[0].resetAt` equal to the header's time and the caller's own `onResponse` still
   called. The notes now state that the message carries no time. Still unobserved: a live subscription 429, and
   so the value format of `anthropic-ratelimit-unified-reset` (Unix seconds assumed, ISO accepted).
2. **Endless retry, wide match — fixed.** The wording match no longer includes `limit reached/exceeded` or
   `exceeds your … limit`; when the adapter reported the error response, only status 429 is held. The reviewer's
   two texts are now not limits (test). A hold is given up after 6 hours when the provider still refuses and
   names no reset that is still ahead; the error is delivered with the hold time in its message and pi durable's
   retries of it pass through for 5 minutes, so the stage escalates `agent-failure` (test at 60 ms scale; the
   escalation itself was reasoned from the harness code, not run).
3. **Network failure reported as a dead sign-in — fixed.** A refresh whose cause reads as unreachable (fetch
   failed, timeout, connection codes, 5xx) and carries no 4xx status now says the provider could not be reached
   and the stored sign-in is kept; a 4xx / `invalid_grant` keeps "no longer works … sign in again" (test with
   the stand-in provider, both cases). Runs are still refused while it lasts.
4. **Banner is global — still open.** Not cheap: pi durable gives `models.streamSimple` nothing that identifies
   the project, so the wait cannot be attributed in this feature's directories. Recorded in the notes under
   known limits and as a request to the harness owner.
5. **Roles follow a stored sign-in only after a restart — fixed.** While roles are neither chosen nor scripted,
   status and the problems check re-read the store; a credential written by a second `FileCredentialStore`
   gives `rolesFrom: "subscription-default"` on the next `status()` (test).
6. **Saving one role pins all five — not changed, documented.** The config holds a model for every role or
   none; a per-role "default" marker is a config schema change, not a cheap fix. The consequence and the way
   back are in the notes.
7. **Limit wait in a real run unguarded — fixed.** New test through `compose` with a scripted generator that
   always answers Anthropic's 429 text: one held request, run stays `running`, exactly one model request in
   1.5 s, `POST …/stop` empties `waiting` and the run is `stopped`, a new start is held again, `close()` during
   the hold returns within 5 s.
