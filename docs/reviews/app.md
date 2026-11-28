# Review: app (wave 4)

Independent critic, 2026-11-28, dev host (KiCad 10.0.5, Node 26.13.1). Scratch files: `packages/app/.tmp/critic/`.
No feature code was edited.

**Verdict: pass with fixes.** The composition, the CLI, the fail-fast rules and the end-to-end demo do what the
spec asks, and I reproduced the demo and its outputs independently. No blocker. One major finding (no guard
against a second process on a live workspace) and several minor ones.

## What I ran

| What | Result |
|---|---|
| `npx tsc -b packages/app` | exit 0 |
| `npx vitest run packages/app` | 2 files, 6 tests passed, 116 s (demo test: SIGKILL in routing, second process finishes clean) |
| `eisler doctor` on a faux config | every line ok, `Ready.`, exit 0 |
| `doctor` with the README's example models, no keys, no token | one FAIL line per role naming the missing key, FAIL bind line, exit 1 |
| same with fake keys and a token | models line lists the five models (the README's ids resolve in the pinned catalog), bind `127.0.0.1, 100.x.y.z`, exit 0 |
| `doctor` with `kicad.cli` = `/usr/bin/kicad-cli` (KiCad 8) | `FAIL kicad KiCad 8.0.9 is too old`, exit 1 |
| `doctor` / `serve` with a workspace in `/tmp` | FAIL workspace line naming the sandbox; `serve` exit 1 |
| `serve` with an unknown provider | one line per role with the known provider list, exit 1 |
| `url` with and without `EISLER_TOKEN` (bind includes `tailscale`) | both URLs with `?token=`; without a token the bind refusal, exit 1 |
| `serve` (faux), `/api/health`, `project create` with the USB-PD brief, again (duplicate), with a missing brief file | health ok; project created and escalates `agent-failure` with the "No model is configured" text; duplicate → "The server refused (409)", exit 1; missing file → ENOENT message, exit 1 |
| `serve` + open SSE client + SIGTERM | exit 0 immediately, port freed |
| `compose` with configured models (fake keys), `serve: false` | builds and closes; `modelSetup.problems()` empty |
| Tool-policy matrix dumped from the real composition (`.tmp/critic/matrix.mjs`) | matches the spec table; every spec read tool has `effect: "read"`; `pcb_route/via/zone/fill_zones` withheld in pcb-setup only |
| `demo --auto-gate --keep-serving --port 18530` on a fresh workspace | completed, "No problems", 114 s including the revision run |
| `bin/kicad-cli sch erc --severity-all --exit-code-violations` on the demo's final schematic | 0 violations, exit 0 |
| `bin/kicad-cli pcb drc --schematic-parity --severity-all --exit-code-violations` on the final board | 0 violations, 0 unconnected, 0 parity issues, exit 0 |
| Demo release directory | 9 gerbers + job, PTH/NPTH drill + maps, position CSV, assembly and fab PDFs, schematic PDF, STEP, GLB, BOM CSV + json, D356, zip, manifest, status report |
| Demo server over HTTP | 401 without token (also `/api/health`), UI root 200 `text/html` with token; status report: 3 parts and 5 part-less items, all `datasheet-verified`; metrics: schematic 2 iterations (`kicad.erc` 1 failure), routing 2 iterations (blind: 1 major) |
| `serve` with a fake `tailscale` on PATH (fails, then an unbindable address, then a good one) | see finding 3 |
| A second `serve` on the demo's workspace while the demo run was in the concept stage | see finding 1 |

## Findings

### 1. Major — nothing stops a second process from opening a live workspace; the harness is created before the port is bound

`compose` calls `createHarness` (`packages/app/src/compose.ts:181`), which starts resuming runs at once, and only
then binds the port (`compose.ts:227`). There is no workspace lock anywhere (store's notes say so too).

Observed: while `eisler demo` was running the concept stage on workspace W (port 18530), I started
`eisler serve` with a config naming the same workspace and port — what happens when someone types `eisler serve`
beside the running service. The second process printed:

```
eisler: Could not bind 127.0.0.1:18530: listen EADDRINUSE: address already in use 127.0.0.1:18530
harness: storage_failed: ID 133 already belongs to entry
```

So before it failed on the port, the second harness had already picked up the live run and tried to write into
its durable conversation. In this trial the first process's run still completed with no problems. I did not
observe corruption, but the second process was demonstrably driving the same run; with real models it would
send paid model requests and run design-file tools against the same project. With a different port in the
second config nothing would stop it at all (not tried; it follows from the same ordering).

`compose` also leaves the harness and the parts database open when `startServer` throws (no cleanup on that
path); the CLI survives because the process exits.

Suggested fix: take an exclusive lock on the workspace (lock file with pid, checked for a live process) at the top
of `compose`, before `createHarness`; close what was built if a later step throws.

### 2. Minor — `library_verify` cannot be limited to the stages the spec's table gives it

The spec lists `library_verify` under concept / concept-integration (and the sets built on them). It is a
delegate, and the harness offers delegates to the generator in every stage without consulting `toolPolicy`
(`docs/notes/harness.md:244`), so it is also available in intake, release and report. The notes state this
plainly ("What the policy cannot narrow"). Needs a harness change (pass delegates through `toolPolicy`); the
integrator should decide whether it matters.

### 3. Minor — after one failed attempt to listen on the Tailscale address, `serve` never tries again

`compose.ts:238` clears the retry timer before `listen`; when `listen` throws, only a log line follows.
Observed with a fake `tailscale` that first fails, then returns `192.0.2.77`, then `127.0.0.2`: the log shows
"Could not listen on the Tailscale address 192.0.2.77 … EADDRNOTAVAIL", the command was never called again
(call counter stayed at 3 over the next 35 s) and only `127.0.0.1` was listening. If `tailscale ip -4` answers
before the address is bindable (boot ordering), the server stays localhost-only until restarted. Keep the timer
until a listen succeeds.

### 4. Minor — `doctor` and `url` create a config file (and directory) when `--config` names a missing path

`loadConfig` writes the faux default for every command (`packages/app/src/config.ts:190`); `doctor`'s doc comment
says "Starts nothing and writes nothing" (`src/doctor.ts:41`). Observed: `eisler doctor --config
.tmp/critic/typo/nope.json` created `typo/nope.json` and printed `Ready.`. A mistyped `--config` on `serve`
therefore silently starts a fresh faux workspace in a new directory instead of saying the file does not exist.
The spec asks for the default to be written when absent, so this is by the letter; restricting the write to
`serve` without `--config` (or logging "wrote a default config at …") would remove the surprise.

### 5. Minor — `serve` prints the auth token to stdout

`src/main.ts:49` logs `Eisler is listening on http://…/?token=<EISLER_TOKEN>`; observed
(`Eisler is listening on http://127.0.0.1:18540/?token=tok`). Under the systemd service this puts the secret in
the journal on every start. `eisler url` exists for exactly this; `serve` could print the bare URL.

### 6. Minor — `doctor` does not show the ngspice version

The line reads `ok    ngspice         ******` (the first non-empty line of `ngspice --version` is a row of
asterisks; `src/doctor.ts:57`). Acceptance 1 says doctor "prints versions"; `/api/health` already has the real
one (`ngspice-36`, from `sim.toolVersions()`). Related: `program()` treats any failure other than ENOENT as
"ok", so a program that exists but cannot run still passes.

### 7. Minor — without `--auto-gate` the demo gives the owner 25 minutes in total

`src/demo/run.ts:405`: one deadline (`started + 25 min`) covers the whole run, the wait for the owner's gate
decision included. Read from the code, not waited out: past it, `runDemo` reports "Timed out waiting for the run
to complete" although nothing is wrong. The gate wait should not count against the deadline when `autoGate` is off.

### 8. Minor (process) — the builder changed eight other packages

Listed in the notes under "Changes made in other packages" (contracts, harness, kicad-lib, parts, verification,
knowledge, web, root). I checked that harness, kicad-lib, parts and verification notes each record their change.
One of them is a real harness bug fix (raw KiCad report overwrote the `CheckResult`). AGENTS.md reserves
`packages/contracts` and root files for the integrator, so the integrator should confirm these were made with
that authority; the full root suite is reported green after them (I ran only this package's tests, as instructed).

## Checked and found in order

- Spec deviations that are documented and reasonable: mounting holes as non-BOM board features instead of an
  `MEC-…` part (integrator ruling); `Composition` carries more members than the spec's interface; one
  `startServer` for all addresses (the server takes a list now).
- Bind and token rules: refusal without a token for any non-loopback address, wildcard only when written, warning
  logged — as specified. Listening sockets match the config.
- Faux without scripts escalates instead of hanging (tested by the package and seen again by hand).
- Crash safety: the package's own test kills the demo with SIGKILL mid-routing and the second process finishes;
  it passed here.
- Configured-model path: resolves providers, models and keys; **no request has ever been sent to a real
  provider** (the notes and the example README say so clearly). That remains the largest unproven part of the
  system and is outside what this host can test.
- The placement stage is offered `pcb_route` / `pcb_via` / `pcb_zone` — that is what the spec's table says
  ("placement, routing: all `pcb_*`"), although the comment in `src/policy.ts:28` reads as if copper were
  withheld until placement is reviewed. Not a defect against the spec.

## Notes file

`docs/notes/app.md` is sufficient for the next builder (deploy): commands, exit codes, public API with examples,
wiring decisions, discovered facts, limits. Two additions would help: the single-process-per-workspace assumption
(finding 1) and that `/api/health` needs the token when one is set (deploy health checks must send it).

## Resolution

Fixer, 2026-11-28. Changes are in `packages/app` only (`src/lock.ts` new; `src/compose.ts`, `src/config.ts`,
`src/main.ts`, `src/doctor.ts`, `src/demo/run.ts`, `src/index.ts`, `test/app.test.ts`) and in
`docs/notes/app.md`. `npx tsc -b packages/app` clean; `npx vitest run packages/app`: 2 files, 7 tests passed
(115 s, the SIGKILL-resume demo included).

| # | Finding | Outcome |
|---|---|---|
| 1 | Major — no guard against a second process; harness created before the port is bound | **Fixed.** Reproduced first (two `compose` calls on one workspace both succeeded). `compose` now takes an exclusive workspace lock before `initWorkspace` / `createHarness`: a Linux abstract-namespace socket named after the workspace's real path, released by the kernel when the holder dies, so no stale lock and no start race. A second `serve` on a served workspace exits 1 with `The workspace … is already in use by another Eisler process (pid N)` — seen with the same port and with a different port; no `harness:` line appears. Every opened resource (lock, parts database, harness, servers) is closed when a later step throws; a test starts a composition on a taken port, expects `EADDRINUSE`, and then composes the same workspace again. The harness is still created before the listen (the server needs it as its controller); that window is now closed off from other processes by the lock and cleaned up on failure. Limit, in the notes: the lock is per host / network namespace and Linux only (a WARNING elsewhere). |
| 2 | Minor — `library_verify` cannot be limited per stage | **Still open.** Needs the harness to pass delegates through `toolPolicy`; not app's code. Recorded in the notes under "Issues for other owners" for the integrator. |
| 3 | Minor — Tailscale late-bind stops after one failed listen | **Fixed.** The timer stays until a listen succeeds; overlapping attempts are prevented; a failure is logged once per distinct message. Seen with a fake `tailscale` (fails, then `192.0.2.77` twice, then `127.0.0.2`): one "Could not listen … yet" line, then "Tailscale is up", both addresses in `ss -ltn`, and the command no longer called after success. |
| 4 | Minor — a missing `--config` path is silently created | **Fixed.** `loadConfig` takes `whenMissing` (`create` default, as the spec's signature; `defaults`; `fail`). The CLI creates the file only for `serve` on the default path (and says so); `doctor`, `url`, `project create` on a missing default file use the defaults in memory and write nothing; a missing `--config` file is an error for every command. Seen: `doctor --config …/typo/nope.json` → `the config file does not exist`, exit 1, no directory created (also a test). |
| 5 | Minor — `serve` prints the token | **Fixed.** `serve` logs the bare URL and, when a token is set, a line pointing at `eisler url`. |
| 6 | Minor — doctor shows no ngspice version; any non-ENOENT failure passes | **Fixed.** The line is now `ok    ngspice         ngspice-36 : Circuit level simulation program`. A program that exists but does not run (not executable, killed, timed out, failing with no output) is a FAIL line; a non-zero exit with output still passes, since some version flags exit that way. The "does not run" branch was not exercised against a real broken binary. |
| 7 | Minor — demo without `--auto-gate` gives the owner 25 minutes in total | **Fixed.** The wait for the owner's decision has no time limit and moves the deadline back; a "revise" that returns to the gate is waited for again. Seen: `runDemo` with `timeoutMs` 140 s, the gate approved over HTTP 100 s after it opened, completed in 213 s with no problems. The second-round path ("revise" at the gate) was not run. |
| 8 | Minor (process) — the builder changed eight other packages | **Still open — integrator's decision.** Nothing to change in app; restated in the notes under "Issues for other owners". The fixer touched nothing outside `packages/app` and `docs/`. |
| 9 | Minor — notes omissions | **Fixed.** The notes now state the one-process-per-workspace rule and how the lock works, that `/api/health` answers 401 without the token, who writes the config file, and what deploy must account for. |
