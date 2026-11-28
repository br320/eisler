# Contract request: deploy

## `HealthResponse.modelProblems`

**What**: an optional field on `HealthResponse` (`packages/contracts/src/api.ts`):

```ts
/** Why no design run can start (unusable or missing models), one line each. Absent or empty when one can. */
readonly modelProblems?: readonly string[];
```

and a corrected comment on `models`: `"faux"` means scripted agents (the demo, or a served workspace with no
model at all — then `modelProblems` says so); `"configured"` means the config names real providers, which may
still be unusable (`modelProblems`).

**Why**: the service must start without API keys, show that models are not configured, and refuse runs
(deploy task, 2026-11-28). The UI needs the reason from the server.

**Meanwhile** (local adapters, no change in `packages/contracts`):
- server: `ServerOptions.health` may return `modelProblems`; the health route passes it through.
- web: `screens/Projects.tsx` reads it through a local `Health = HealthResponse & { modelProblems? }` type.
- deploy: `check-host.sh` reads it from the health JSON.

When granted, delete the local type in `Projects.tsx` and the intersection in `ServerOptions.health`.
