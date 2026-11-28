# Review: deploy (wave 4)

Independent critic, 2026-11-28, on the desktop. Verdict: **pass with fixes**. The install path works here
and the acceptance items that can be done without the owner pass. Three defects were found by running the scripts;
none blocks other features. No feature code was edited. The service was left installed, enabled and running
(`active`, port 8081, stamp current).

## Findings

### 1. Major — the restart fingerprint depends on the caller's locale, so `install.sh` restarts a service whose build did not change
`deploy/lib.sh:93` pipes the file list through `sort -z` without fixing the collation. The order, and so the hash,
differs between locales:

```
LC_ALL=C            265ff10f…   (= ~/.config/eisler/running-build.sha256, written by the builder's reduced-env run)
LC_ALL=C.UTF-8      265ff10f…
LC_ALL=en_US.UTF-8  7d39070d…   (the desktop terminal's locale)
```

Observed: `LC_ALL=C deploy/install.sh` → "The service is running the current build: not restarted"; straight
after, `deploy/install.sh` in the normal terminal locale (nothing rebuilt differently, no file under
`packages/*/dist` or `dist-static` newer than the stamp) → "Restarted the service (the build or the unit
changed…)"; a third run in the same locale → "not restarted". So alternating between an SSH session without a
forwarded locale / a systemd context and the desktop terminal restarts the service each time, against the spec
("restarts the service only if the build output changed"). Fix: `LC_ALL=C sort -z` in `build_fingerprint`.

### 2. Major — KiCad started through the Flatpak is outside the unit's cgroup; it survives a stop, a timeout kill and a crash
The unit template says "what is left after 90 s is killed" (`deploy/eisler.service.in:17`), and the README repeats
it. That is not true for KiCad on this host. Observed with a transient unit using the same `KillMode=mixed`:
`flatpak run --command=sleep org.kicad.KiCad 97` started by the unit's main process lands in
`app-flatpak-org.kicad.KiCad-<pid>.scope`, not in the service's cgroup; after `systemctl --user stop` (unit
`inactive`) `bwrap … sleep 97` and `sleep 97` were still running. The notes mention the separate scope only for
memory accounting. Consequence: after `kill -9`, an OOM kill, or a stop that exceeds `TimeoutStopSec`, a
long-running `kicad-cli` / `kicad-python` (autoroute, export) keeps writing into the project while the restarted
service resumes the same run on the same files. `MemoryMax` likewise does not bound KiCad (that part is
documented). Not fixable in the unit alone; options: `ExecStopPost=` that kills leftover
`app-flatpak-org.kicad.KiCad-*.scope` units started by the service, or the app/kicad-runner terminating its
children on shutdown and checking for leftovers at start. At least correct the comment and README and pass it to
the kicad-runner/app owners.

### 3. Minor — `eislerctl update --prebuilt <relative dir>` resolves the directory against the repository, not the caller's directory
`deploy/eislerctl:58` does `cd "$REPO"` before handing `$2` unchanged to `install.sh` (`:54`, `:64`), which
resolves it with `readlink -f`. Observed from `deploy/.tmp/critic-cwd/` containing a valid `web-dist/`:
`eislerctl update --prebuilt web-dist` → after the full `tsc -b`, "eisler: --prebuilt
<repo>/web-dist has no index.html", exit 1. `install.sh --prebuilt` called directly
is fine. Fix: resolve the path before the `cd` (and check `index.html` before building).

### 4. Minor — `eislerctl status` aborts part of a line when `USER` is unset
`deploy/eislerctl:27` (and `install.sh:249`) use `$USER` under `set -u`. With `env -i HOME=… PATH=…` the status
output shows "USER: unbound variable" and an empty linger value. SSH sets `USER`, so this only affects cron-like
callers; `$(id -un)` avoids it.

### 5. Minor — the unprotected application shell needs an owner decision (already raised by the builder)
Confirmed: `GET /` and `/index.html` on `http://100.x.y.z:8081` answer 200 without a token; `/api/health` and
`/api/projects` answer 401. REQUIREMENTS §4 says access is limited to "the tailnet plus the server's auth token".
No design data is exposed. It is server behaviour, not deploy's; listed so the integrator does not lose it.

## What was verified and passed

| Item | How | Result |
|---|---|---|
| Acceptance 1, second run | `LC_ALL=C deploy/install.sh`, and two runs in `en_US.UTF-8` | exit 0; `npm ci` skipped, env and config kept, unit up to date; not restarted when the locale matches (finding 1) |
| Acceptance 2 | `ss -ltn`, `eislerctl status` | `127.0.0.1:8081` and `100.x.y.z:8081` only; LAN address and `[::1]` refuse connections |
| Acceptance 3 | `check-host.sh`, `curl` | 401 without token, 401 wrong token, 200 with it, KiCad 10.0.5, ngspice-36, frontend with cookie. Second tailnet device: not done (needs the owner) |
| Acceptance 4 | **done here, the builder had not**: `eisler demo --workspace deploy/.tmp/critic-demo --auto-gate --port 8097` as a transient user unit with the service's `KillMode`, `KillSignal`, `TimeoutStopSec`, `Restart`, PATH; `systemctl --user restart` 0.4 s into "stage routing: generating (iteration 1)" | stopped at once; new process: "Project status-led-board exists (run running, stage routing): continuing it" → all stages passed → "No problems: every stage ran, KiCad accepts the files…". `is-enabled` = enabled, `Linger=yes`. No reboot done |
| Acceptance 5 | `deploy/check-host.sh --service-env` | all pass (doctor is `warn`: no models): ERC 0, DRC 0 / 0 unconnected / 0 parity, STEP 78 kB, render 21 kB, peak 227/268/134/303 MB, ngspice 5 V; 6.8 s total |
| check-host detects failure | `EISLER_KICAD_CLI=<script that exits 1> check-host.sh --only kicad` | doctor and all five KiCad rows `FAIL`, exit 1 |
| Acceptance 6, uninstall/install | `eislerctl uninstall` → inactive, no listener, `restart` refuses with "not installed"; `install.sh` | unit rewritten, started, checks pass; env file and config byte-identical (sha256), data directory listing unchanged |
| No TTY, reduced environment | `env -i HOME USER PATH=/usr/local/bin:/usr/bin:/bin … </dev/null` for `status`, `url`, `doctor`, `logs`, unknown command | all work; `url` gives three links (loopback, Tailscale IP, MagicDNS); unknown command → usage, exit 2 |
| Memory limits | `systemctl --user show`, cgroup files | `memory.high` / `memory.max` are applied to the service cgroup |

Not verified by me: install from a truly clean state (would delete `~/eisler-data` and the token), `eislerctl
update` with a real `git pull` (no upstream exists), `shellcheck` (not installed), Raspberry Pi, `kicad-remote/`,
reboot, second device. The README and notes mark all of these as untested, which is accurate.

## Notes file

`docs/notes/deploy.md` is sufficient to operate and extend the scripts. Two things to add when fixing: the
fingerprint's locale dependence (finding 1) and that Flatpak KiCad survives the unit being stopped (finding 2);
the present text mentions the separate scope only for memory. The deviations from the spec (port 8081,
`install.sh` not printing the token, `KillMode=mixed`, `StartLimit*`, changes in app/server/web and `doctor`
exit code) are all recorded there for the integrator.

## Commands run

`deploy/check-host.sh --service-env`; `deploy/install.sh` ×4 (one after uninstall); `deploy/eislerctl status | url
| doctor | logs | bogus | restart (uninstalled) | uninstall | update --prebuilt web-dist`; `build_fingerprint`
under four locales; `systemd-run --user` for the orphan test and the demo restart test; `curl` against loopback,
Tailscale, LAN and `[::1]`; `systemctl --user show eisler`. Scratch files were under `deploy/.tmp/` and removed.

## Resolution

Fixer, 2026-11-28, on the same desktop. Changes are in `deploy/` only. The service is installed with the new
unit, enabled and `active` on port 8081; `check-host.sh --service-env` passes (all rows, doctor `warn`: no models).

| # | Finding | State | What was done / why |
|---|---|---|---|
| 1 | Fingerprint depends on the locale | **fixed** | Reproduced (265ff10f… under `C`, 7d39070d… under `en_US.UTF-8`). `build_fingerprint` now uses `LC_ALL=C sort -z`; the three locales give the same hash. `LC_ALL=C deploy/install.sh` followed by `deploy/install.sh` in `en_US.UTF-8`: "not restarted" both times, same main PID |
| 2 | Flatpak KiCad survives stop, timeout kill and crash | **fixed in the unit**; the part that belongs to app/kicad-runner is **open** and handed over | Reproduced with a transient `KillMode=mixed` unit (`bwrap` and `sleep` alive after `inactive`). New `deploy/kill-stray-kicad.sh` as the unit's `ExecStopPost`, plus `Environment=EISLER_UNIT=%n` as the mark: after every stop (clean, timeout, crash, OOM) and before the next start it SIGKILLs the `app-flatpak-*.scope` units holding a process with this unit's mark in its environment. Verified: transient unit stop and `kill -9` of the main process → scope killed; on the installed service, `eislerctl restart` killed a marked Flatpak process and left an unmarked one (standing in for the owner's own KiCad) running; journal line recorded in the README. Comment in `eisler.service.in`, README "The unit" and the notes corrected. Still open, not deploy's: KiCad children abandoned while the service keeps running, or started outside the unit (demo, tests) — written to `docs/notes/deploy.md`, "Issues for other owners" |
| 3 | `eislerctl update --prebuilt <relative dir>` | **fixed** | The path is resolved before the `cd` and checked for `index.html` before the pull and the build (also checked at argument parsing in `install.sh`). `eislerctl update --prebuilt web-dist` from another directory: exit 0, checks pass; `--prebuilt empty`: refused at once, exit 1 |
| 4 | `$USER` under `set -u` | **fixed** | `LOGIN_USER="$(id -un)"` in `lib.sh`, used by `eislerctl status` and `install.sh`. `env -i HOME=… PATH=… eislerctl status` prints "linger: yes", no unbound-variable message |
| 5 | Application shell served without the token | **still open** — server behaviour, integrator/owner decision | Not a deploy defect and outside deploy's directories; kept in the notes under "For the integrator" item 1 and "Issues for other owners" |
| 6 | Acceptance items not verified | **still open** | Unchanged: Raspberry Pi install, KiCad 10 on arm64, `build:web` on a Pi, `kicad-remote/`, `shellcheck` (not installed; `bash -n` passes on all scripts), reboot, second tailnet device, `eislerctl update` with a real `git pull`. All need hardware or the owner |

Commands run: `build_fingerprint` under `C`, `C.UTF-8`, `en_US.UTF-8`; `systemd-run --user` orphan tests with
and without `ExecStopPost`; `eislerctl update --prebuilt web-dist` (full `npm run build`, unit rewritten, restart,
`check-host.sh --service-env` pass); `install.sh` ×2 in two locales; `eislerctl restart` with marked and unmarked
Flatpak processes; `eislerctl status` under `env -i`; `check-host.sh --only http`. No vitest tests exist for this
feature (spec). Scratch files under `deploy/.tmp/` removed; no test process or transient unit left behind.
