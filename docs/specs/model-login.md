# Spec: model-login — sign in with a Claude subscription from the web UI

Owner request (2026-11-28): "let me login with claude in the browser. I'm not interested in the Claude API, I want to
login with my Claude subscription." This replaces "put an API key in the env file" as the primary way to configure
models. API keys stay supported but are not the default path.

Cross-cutting feature. No other builder is running, so you may edit `packages/app`, `packages/server`,
`packages/web`, `packages/contracts` (additive only), `deploy/` (docs and env example) and the notes files of each.
Keep changes minimal in each; record them in `docs/notes/model-login.md` and in each touched package's notes.

## What pi-ai provides (verified by the integrator in `node_modules/@earendil-works/pi-ai/README.md`, "OAuth Providers")

- `anthropicProvider()` carries an OAuth flow for the Claude Pro/Max subscription.
- `createModels({ credentials: store })` with a persistent `CredentialStore` (contract: `read`, `list`, `modify`,
  `delete`); `models.login('anthropic', 'oauth', { prompt, notify })` drives the flow and persists the credential;
  `notify` delivers `{ type: 'auth_url', url }`; `prompt` is called with `type: 'manual_code'` (the pasted code
  races a local callback server — a browser on another device cannot reach that callback, so the pasted code is the
  path that matters here). `models.logout('anthropic')`. Refresh is automatic under the store's lock.
- A stored credential owns its provider: env keys are consulted only when nothing is stored.
Read that section and the "Auth" / "Credential store" sections yourself before coding; check the real types in
`dist/`. Use only this public API. Do not hand-roll the OAuth flow, and do not alter or imitate client identity
headers — pi-ai sets what the provider requires.

## Behaviour

1. **Credential store.** A file-backed `CredentialStore` in `packages/app`: one JSON file at
   `~/.config/eisler/credentials.json` (override `EISLER_CREDENTIALS`), created mode 600 in a mode-700 directory,
   atomic writes, `modify` serialised in-process and guarded by a lock file across processes. Never logged, never
   returned by any API, never written into the workspace or git.
2. **Login flow over the API** (all routes require the Eisler token):
   - `POST /api/models/login { provider: "anthropic" }` → starts a login session, returns `{ loginId, authUrl }`.
   - `POST /api/models/login/:loginId/code { code }` → completes it; returns the new model status.
   - `DELETE /api/models/login/:loginId` → cancels. Sessions expire after 10 minutes; one active session per provider.
   - `POST /api/models/logout { provider }` → removes the stored credential.
   - `GET /api/models` → `{ providers: [{ id, configuredVia: "subscription" | "api-key" | null, problems: string[] }],
     roles: { <role>: { provider, modelId, thinkingLevel } }, available: [{ provider, modelId, name }] , runsCanStart }`.
   - `PUT /api/models/roles` → sets provider/model/thinking level per role; persisted in `eisler.config.json`.
   Failures return actionable messages (wrong or expired code, flow cancelled, refresh failed → sign in again).
3. **Applies without a restart.** After login, logout or a role change, new runs use the new state. A run that
   escalated with `agent-failure` because the credential was missing or expired can be retried from the UI.
4. **Defaults.** When a subscription credential exists and roles are unset, default every role to the most capable
   Claude model the pinned catalog lists for the `anthropic` provider with OAuth; the owner can change per role. Show
   real names from the catalog; do not hard-code ids that the catalog does not contain.
5. **Web UI.** A "Models" settings screen, linked from the "Models not configured" notice: "Sign in with Claude"
   button → shows the link to open (new tab) and a field to paste the code → signed-in state with sign out; per-role
   model pickers; plain statement of what is used ("Claude subscription" vs "API key from environment"). Same
   visual language as the rest of the app. The code field must not be echoed into logs or events.
6. **Usage limits.** Subscription rate limits will be hit during long runs. A rate-limit or usage-limit error must
   not fail a run: surface it in the run view ("waiting for the subscription limit to reset", with the reset time if
   the provider gives one) and continue when it clears. Use pi durable's retry/backoff settings and sleeping tasks
   where they already do this; read the harness notes first and say exactly what happens today before changing it.
7. **Service.** `eislerctl doctor` and `/api/health` report the subscription as a valid configuration. The deployed
   service on this desktop is rebuilt and restarted with the feature, and left running.

## Acceptance (lean)
- Unit-level: the credential store (mode, atomicity, concurrent modify), and the login routes driven with a fake
  provider that implements the same `OAuthAuth` protocol (auth URL → code → credential; wrong code; cancel; expiry).
- Through the running service: `GET /api/models` shows not configured; start a login and receive a real
  `authUrl` for claude.ai from the real provider; cancel it. The real sign-in itself needs the owner — do not
  attempt to complete it, and say so.
- The web screen checked in a browser (headless is fine): notice → Models screen → link and code field shown.
- Root `npx tsc -b` clean and the existing tests still pass.

## Out of scope
Other providers' subscription logins (keep the design provider-neutral so they can be added), multi-user accounts,
storing credentials anywhere but the local file.
