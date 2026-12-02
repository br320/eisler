# deploy — notes

`deploy/` (no npm package): installs and operates Eisler as a user-level systemd service. Operator documentation,
with the evidence of what was tested, is `deploy/README.md`; this file is for whoever changes the scripts.

**State on this desktop (2026-11-28): installed and running.** `http://100.x.y.z:8081/` (Tailscale),
`http://<host>.<tailnet>.ts.net:8081/`, `http://127.0.0.1:8081/`. Token: `~/.config/eisler/eisler.env` (mode 600);
`deploy/eislerctl url` prints the links with it. Data: `~/eisler-data`. No models are configured, so the UI says
so and runs are refused. **Whoever works on this next must leave the service installed and running**
(`deploy/eislerctl status`; after changing package source: `deploy/eislerctl update`).

## What exists

| File | Holds |
|---|---|
| `install.sh` | the whole install, idempotent; `--prebuilt <dir>`, `--restart` |
| `eislerctl` | `start`, `stop`, `restart`, `status`, `logs [-f]`, `url`, `doctor`, `update [--prebuilt <dir>]`, `uninstall` |
| `check-host.sh` | pass/fail table with timings; `--service-env`, `--only kicad\|http` |
| `kill-stray-kicad.sh` | the unit's `ExecStopPost`: kills Flatpak scopes that carry the unit's mark and outlived it (see Decisions) |
| `eisler.service.in` | unit template; `@REPO@`, `@NODE@`, `@NODE_BIN@`, `@MEMORY_HIGH@`, `@MEMORY_MAX@`; lines starting `# ` are dropped |
| `lib.sh` | sourced by the three scripts: paths, `find_node`, `load_env`, `eisler`, `bare_urls`, `config_port`, `build_fingerprint`, `wait_for_server`, `LOGIN_USER` (`id -un`; `$USER` is unset for cron-like callers) |
| `demo-board/` | the demo's finished KiCad project (status LED board, with its `lib/` snapshot), copied from a demo run (last: 2026-11-30, JLCPCB fab rules; DRC 0 violations); `check-host.sh` runs KiCad on a scratch copy |
| `kicad-remote/` | `kicad-cli`, `kicad-python`, `remote.sh`, `README.md`: KiCad over SSH. **Untested** |
| `README.md` | install, operate, back up, troubleshoot, Raspberry Pi, evidence |

## Using it, one example each

```sh
deploy/install.sh                          # install or repair; safe to repeat
EISLER_PORT=9000 deploy/install.sh         # choose the port (only when no config file exists yet)
deploy/install.sh --prebuilt ~/web-dist    # do not build the frontend here
deploy/eislerctl status                    # exit 0 when active
deploy/eislerctl url                       # prints the token: do not paste its output into logs or reports
deploy/eislerctl update                    # pull (when there is an upstream), rebuild, restart, check
deploy/check-host.sh --service-env         # KiCad part inside systemd-run --user, HTTP part from the shell
deploy/check-host.sh --only http           # after a restart
```

## Decisions and why

- **`update` is `git pull` + `install.sh --restart`.** One code path for install and update; `install.sh` is
  idempotent, so nothing is duplicated.
- **Restart only when needed**: `build_fingerprint` hashes every file under `packages/*/dist`,
  `packages/web/dist-static`, `package-lock.json` and the installed unit; the value the running service was
  started from is `~/.config/eisler/running-build.sha256`. A config or env change is not in it — `eislerctl
  restart`. The file list is sorted with `LC_ALL=C`: with the caller's collation the hash differed between a
  desktop terminal (`en_US.UTF-8`) and SSH/systemd (`C`), and `install.sh` restarted an unchanged service.
- **`npm ci` is skipped when `node_modules/.eisler-lock.sha256` equals the hash of `package-lock.json`** (it
  deletes and reinstalls `node_modules`, about a minute, and would make a second run change things). It runs
  under `flock .npm-install.lock`.
- **Port**: 8080 if free, else the next free one up to 8099, decided once when the config file is written.
  This desktop already has a program on `0.0.0.0:8080`, so the spec's 8080 was impossible here: **8081**.
- **`install.sh` prints addresses without the token** (the spec said it prints `eislerctl url`). Install output
  ends up in terminals, logs and reports; the token is one command away.
- **No `RestartPreventExitStatus`**; instead `StartLimitBurst=5` / `StartLimitIntervalSec=300`. A start that
  fails at boot for a passing reason is retried, a broken install stops after five tries. With the app change
  below, missing API keys no longer fail a start at all.
- **`KillMode=mixed`** (the spec's unit had the default): SIGTERM reaches only the server, so a `git commit` it
  is running is not killed under it; leftovers in the unit's control group are killed after `TimeoutStopSec=90`.
- **`ExecStopPost=deploy/kill-stray-kicad.sh` + `Environment=EISLER_UNIT=%n`.** KiCad from Flatpak is not in the
  unit's control group, so systemd's kill never reaches it (stop, timeout, crash, OOM alike) and it would keep
  writing project files under a resumed run. The script lists the running `app-flatpak-*.scope` units, reads
  each one's `cgroup.procs`, and sends SIGKILL to the whole scope when any process has `EISLER_UNIT=<this unit>`
  in `/proc/<pid>/environ`; it waits up to 5 s for the scope to empty and exits 1 (visible in the journal) when
  it cannot read a scope or the kill did not take. The mark, not the app id, decides: the owner's own KiCad and
  KiCad started by the demo or `check-host.sh` are untouched. It acts only when the unit stops.
- **`--prebuilt` is resolved and checked for `index.html` before anything is pulled or built**, in `eislerctl
  update` (against the caller's directory, before its `cd` to the repository) and in `install.sh`.
- **The node binary** is read back from the installed unit's `ExecStart` (`find_node`), so `eislerctl` works
  over SSH where `PATH` has no node; before a unit exists: `PATH`, then the newest `~/.local/node-v*/bin/node`.
- **`load_env` parses the env file, it does not source it**: same `KEY=value` subset systemd reads, nothing evaluated.
- **`eislerctl url` adds the MagicDNS link** itself (`tailscale status --json` → `Self.DNSName`); app's `url`
  prints addresses only.
- **Scratch files** of `check-host.sh` go to `deploy/.tmp/` (git-ignored, under `$HOME` for the Flatpak) and are removed.

## Changes made outside `deploy/` (allowed by the task; minimal)

The service has to start without API keys, show that, and refuse runs.

| Package | Change |
|---|---|
| app | `ModelSetup.problems()` now also reports faux mode without a scripted agent. `doctor`: model problems are `warn` (optional) lines, new `DoctorReport.runsCanStart`, last line distinguishes "Ready." from "Ready to serve. Design runs cannot start…". `compose`: computes `modelProblems` once, logs them, passes `runBlocked` and `modelProblems` to the server, exposes `Composition.modelProblems`. `serve` no longer exits on model problems. Test `app.test.ts` rewritten for the refusal (it used to assert that a run starts and escalates) |
| server | `ServerOptions.runBlocked`; 409 on create-and-start and on start; `health` passes `modelProblems` through |
| web | `Projects.tsx`: "Models not configured" badge, reasons, disabled "Create and start" |
| contracts | **not changed**: `docs/contract-requests/deploy.md` asks for `HealthResponse.modelProblems` |

Recorded in `docs/notes/app.md`, `server.md`, `web.md`. Rebuilt; tests rerun: app 7, server 10, web 21 pass.

## Facts discovered

- **A user service can run the KiCad Flatpak headless**, `pcb render` included: `systemd-run --user --wait
  --collect --pipe` with only the unit's `PATH` and env file. No `QT_QPA_PLATFORM`, no `xvfb-run`.
- **`/usr/bin/time` around `flatpak run` does not see the sandboxed process** (16 MB reported for a 400 MB
  allocation). Peak memory is measured with `resource.getrusage(RUSAGE_CHILDREN)` from KiCad's own Python
  (`bin/kicad-python`) running `kicad-cli` as its child: ERC 227 MB, DRC 268 MB, STEP 134 MB, render 302 MB on
  the demo board. KiCad from Flatpak also runs in its own systemd scope, outside the unit's `MemoryMax`.
- **`flatpak run` leaves the caller's control group**: the program lands in `app-flatpak-<app id>-<pid>.scope`
  (`<pid>` is the `flatpak run` process, which `bin/kicad-cli` execs into). `KillMode=` of the calling unit does
  not apply to it; it survives `systemctl --user stop` of the caller. The sandboxed process keeps the caller's
  environment and its `/proc/<pid>/environ` is readable; the two `bwrap` processes in the scope show none.
- **systemd expands `%n` in `Environment=`** in a unit file (the server sees `EISLER_UNIT=eisler.service`);
  `systemd-run -p Environment=…%n` does not.
- **`sort` without `LC_ALL=C` orders paths differently per locale** (`en_US.UTF-8` ignores punctuation on the
  first pass), so any hash over a sorted file list must fix the collation.
- **`ss -ltnH "sport = :PORT"`** prints the Tailscale listener as `100.x.y.z:PORT` for Node (no `%tailscale0`).
- **ngspice 36 batch output** of `.op` lists node voltages as `\tout    5.000000e+00`; `.print op v(out)` is
  rejected with a warning.
- **systemd 249** (Mint 21.3): `StartLimit*` belong in `[Unit]`; `loginctl show-user $USER -p Linger --value` works.
- **`npm ci` on this tree** reproduces `node_modules` from the lock (it warns that `protobufjs` has an install
  script not in `allowScripts`; nothing needed it).
- The repository has **no commits and no remote** yet: `git pull --ff-only` has never run; `eislerctl update`
  detects the missing upstream and says so.
- In token mode the server serves **static files without the token**; only `/api/*` is 401.

## Unfinished / known limits

- **Raspberry Pi: nothing tested** (no Pi; no qemu arm64 binfmt on this host, so not even a container run).
  KiCad 10 on arm64 and `build:web` on a Pi remain open (PLAN R4). `kicad-remote/` is untested.
- **`shellcheck` not run** (not installed; fetching its container image was not permitted in this session).
  `bash -n` passes and every branch listed in the README evidence was executed.
- **No reboot test**; **no access from a second tailnet device** (both need the owner).
- **Acceptance 4's demo-run restart under the service** was not done: the demo is a separate process and
  workspace; the service restart was tested idle, and the app's test covers kill-and-resume.
- `eislerctl update` has not exercised a real `git pull`.
- The fingerprint does not cover the env file or the config; `node_modules` changes are covered only through
  `package-lock.json`.
- `install.sh` checks for `apt` package names only (Debian, Ubuntu, Mint, Raspberry Pi OS).

## Issues for other owners

- **app / kicad-runner: a KiCad child is not ended when its caller goes away.** Under the service this is now
  cleaned up at unit stop (`kill-stray-kicad.sh`), but only there. Outside the unit (`npm run demo`, tests, a
  server started by hand) and while the service keeps running (a tool call that times out or is abandoned) a
  Flatpak `kicad-cli` / `kicad-python` can outlive its caller: killing the `flatpak run` process the runner
  spawned does not kill the sandboxed program reliably, because that lives in its own scope. Worth checking in
  kicad-runner's timeout/abort path: kill the scope (`systemctl --user kill app-flatpak-org.kicad.KiCad-<child
  pid>.scope`) or the process group, and on start of a resumed run make sure no earlier job is still writing.
- **server: the application shell is served without the token** (item 1 below; confirmed by the critic).

## For the integrator

1. **Static shell without token.** `GET /` answers 200 with the application shell to anyone on the tailnet; all
   data is behind `/api` (401). The owner's wording was "UI and API … refused without it". If the shell must be
   refused too, it is a small change in `packages/server/src/app.ts` (apply the token check to non-API paths,
   letting `/?token=` through); I did not make it because it changes the server's documented design.
2. **Contract request** `docs/contract-requests/deploy.md` (`HealthResponse.modelProblems`).
3. **Port 8081**, not the spec's 8080 (taken on this host).
4. **Which models** (PLAN D6) and the API keys are the owner's: `deploy/README.md`, "Models".
5. The installed unit differs from the spec's by `KillMode=mixed`, `StartLimit*`, `Environment=EISLER_UNIT=%n`
   and `ExecStopPost=` (reasons under Decisions).
6. `doctor` now exits 0 with unusable models (was 1). Anything that used that exit code to mean "a run can
   start" must read `runsCanStart` from `doctor --json`.

## Ideas, not built

- `eislerctl backup <dir>` (tar of the data directory and env file).
- A systemd timer that runs `check-host.sh --only http` and reports failures.
- `eislerctl token rotate`.

## Model sign-in (model-login builder, 2026-11-28)

- `deploy/README.md` "Models" rewritten: subscription sign-in from the web UI is the normal way; where the
  credential file is, limits, API keys as the alternative. `install.sh`: the env-file template's comment and the
  closing "no models" message point at the Models page (an existing env file is never rewritten). No script
  logic changed; the unit is unchanged.
- The service was rebuilt and restarted with `deploy/eislerctl update` and is running; nobody is signed in, so
  `eislerctl doctor` still ends "Ready to serve. Design runs cannot start until the models are configured."
- The credential file is not in the build fingerprint and needs no restart: sign-in applies at once.
- Backup: add `~/.config/eisler/credentials.json` only if the sign-in should be restored with the data.

## Android app and tailnet sign-in (added 2026-12-02)

- **`deploy/build-apk.sh [--if-sdk]`**: finds the SDK (`ANDROID_HOME`, `ANDROID_SDK_ROOT`, `~/Documents/android`,
  `~/Android/Sdk`; needs `platforms/android-34` + `build-tools/34.0.0`) and Java 17+ (`JAVA_HOME` or `java`). On
  first use creates `android/keystore/eisler-release.jks` (PKCS12, RSA 3072, alias `eisler`, 10 000 days) and
  `android/keystore/keystore.properties` with a random password (dir 700, files 600; git-ignored). Then
  `./gradlew --no-daemon -q assembleRelease`, `apksigner verify`, and copies to `android/dist/eisler.apk` only when
  the bytes differ. Idempotent: the build is reproducible (same SHA-256 from a clean `app/build`), the key is never
  regenerated; a `.jks` without its properties file is refused ("restore it from your backup"). `--if-sdk` exits 0
  with a note when the SDK or Java is missing. ~17 s the first time with Gradle 8.2.1 and AGP 8.2.1 cached in
  `~/.gradle`, ~10 s after.
- **`install.sh`** runs `build-apk.sh --if-sdk` after the web build; a failure is a `WARNING` line, not a failed
  install (the service does not need the APK). The APK is **not** in `build_fingerprint`: the server reads the file
  per request, so a rebuilt APK needs no restart.
- **The keystore must survive.** It is git-ignored, so it exists only where it was generated. Copy `android/keystore/`
  to every checkout that builds the APK, and back it up; a new key means the owner has to uninstall the app first.
- **`check-host.sh`** still reports "401 without token" on the Tailscale address: requests from this host's own
  Tailscale address are deliberately not let in by tailnet sign-in. Not re-run here (it would touch the live service).
- Tailnet sign-in itself: `docs/notes/server.md`. It is on in the installed config because `install.sh` writes
  `"bind": ["127.0.0.1", "tailscale"]`; nothing in the config file has to change.
