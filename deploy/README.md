# Deploying Eisler

Eisler runs as a **user-level systemd service** that listens on `127.0.0.1` and on the host's Tailscale address —
never on all interfaces — and is opened from your other devices over the tailnet with an access token. The same
install path serves the Linux desktop and a Raspberry Pi.

**What was tested where**

| Host | State |
|---|---|
| Linux desktop (x86_64, Linux Mint 21.3, Node 26.13.1, KiCad 10.0.5 Flatpak, Tailscale) | **Installed and running**, tested 2026-11-28 — evidence below |
| Raspberry Pi (arm64) | **UNTESTED.** No Pi and no arm64 emulation (no qemu binfmt) on the build host. See "Raspberry Pi" for the commands to run |
| `kicad-remote/` (KiCad over SSH) | **UNTESTED** (see `kicad-remote/README.md`) |
| `shellcheck` | **Not run**: it is not installed here. The scripts pass `bash -n` and were exercised as listed below |
| Reboot | **Not done** (the desktop was in use). The unit is enabled and linger is on; see "After a reboot" |
| A second tailnet device | **Not done** from this session. Open the link from `eislerctl url` on another device |

## Install

```sh
git clone <repository> ~/eisler && cd ~/eisler
deploy/install.sh
```

Run it as your login user. It never calls `sudo`; when something needs root it prints the command. It:

1. checks Node ≥ 24 (on `PATH` or under `~/.local/node-v*`), `git`, `curl`, `ss`, `ngspice`, `pdftotext`/`pdftoppm`,
   an SVG rasteriser and KiCad ≥ 10 through `bin/kicad-cli`; missing packages are listed as one `sudo apt install …` line;
2. runs `npm ci` (skipped when `node_modules` already matches `package-lock.json`), `npm run build` and
   `npm run build:web` — the frontend is built on the host so it cannot be stale relative to the server;
3. creates `~/eisler-data/` and `~/.config/eisler/eisler.env` (mode 600) with a random 32-byte `EISLER_TOKEN`;
4. writes `~/eisler-data/eisler.config.json` if there is none: no models, `bind: ["127.0.0.1", "tailscale"]`
   (only `127.0.0.1` when Tailscale is not installed), port 8080 **or the next free port up to 8099** — on this
   desktop 8080 belongs to another program, so Eisler uses **8081**. `EISLER_PORT=<n> deploy/install.sh` chooses one;
5. writes `~/.config/systemd/user/eisler.service` from `eisler.service.in`, enables and starts it, links
   `~/.local/bin/eislerctl`, and says so when lingering is off (`sudo loginctl enable-linger $USER`, once);
6. runs `check-host.sh --service-env` and prints the addresses.

Running it again keeps the token, the config and the data, and restarts the service only when the build output or
the unit changed. It never overwrites an existing env file or config file.

`install.sh` prints the addresses **without** the token (install logs get pasted around). The link that carries
the token comes from `deploy/eislerctl url`.

## Where things are

| What | Where |
|---|---|
| Code | this repository (the unit's `WorkingDirectory`) |
| Unit | `~/.config/systemd/user/eisler.service` (generated — edit `deploy/eisler.service.in` and re-run `install.sh`) |
| Secrets | `~/.config/eisler/eisler.env`, mode 600: `EISLER_TOKEN`, `EISLER_WORKSPACE`, provider API keys, optional `EISLER_KICAD_CLI` / `EISLER_KICAD_PYTHON` |
| Subscription sign-in | `~/.config/eisler/credentials.json`, mode 600, written by the Models page (`EISLER_CREDENTIALS` names another file) |
| Data | `~/eisler-data/`: `library/`, `projects/`, `eisler.config.json`. It must be under `$HOME` for the KiCad Flatpak |
| Logs | journald: `eislerctl logs`, `eislerctl logs -f` (`journalctl --user -u eisler`). The token is never logged |

**Backup** = copy `~/eisler-data/` (plain files and git repositories) and `~/.config/eisler/eisler.env`.

## Operate

```
eislerctl start | stop | restart
eislerctl status                     systemd state, listening addresses, server health
eislerctl logs [-f]
eislerctl url                        the links that open the UI — they carry the access token
eislerctl doctor                     environment checks
eislerctl update [--prebuilt <dir>]  git pull --ff-only, npm ci, build, build:web, restart, check-host
eislerctl uninstall                  stop, disable and remove the unit; data and env file stay
```

Every subcommand works over SSH without a terminal (`ssh host eislerctl status`). `update` on a checkout that has
no upstream branch pulls nothing and rebuilds what is there.

`deploy/check-host.sh` prints a pass/fail table with timings: doctor, `bin/kicad-cli version`, ERC, DRC with
schematic parity, STEP export and a 3D render on a copy of the demo board (`deploy/demo-board/`), KiCad's peak
memory, ngspice, then the listening addresses and, per address, 401 without the token / 200 with it / the built
frontend. `--service-env` runs the KiCad part inside a transient systemd user service with the unit's `PATH` and
env file — no display, no terminal — which is how the server runs KiCad.

### Access

- `eislerctl url` prints `http://127.0.0.1:<port>/?token=…`, `http://<tailscale-ip>:<port>/?token=…` and, when the
  tailnet has MagicDNS, `http://<node>.<tailnet>.ts.net:<port>/?token=…`. Opening one sets an `HttpOnly` cookie;
  after that the plain address works in that browser.
- Every `/api` route answers 401 without the token. The application shell (`/`, static JavaScript and CSS, no
  design data) is served without it and shows that the token is needed.
- **Your own devices need no token** (tailnet sign-in, on by default when `bind` includes `"tailscale"`): a
  request from a Tailscale address is let in when `tailscale whois` says the device belongs to the same Tailscale
  user as this host. Other users' devices, tagged devices, devices shared in from another tailnet, and this host's
  own Tailscale address still need the token; if Tailscale does not answer, the request is refused. Turn it off
  with `"tailnetSignIn": false` under `server` in `~/eisler-data/eisler.config.json` and `eislerctl restart`.
  Reasoning: `docs/notes/server.md`, "Tailnet identity sign-in".
- **Firewall**: nothing to open. `tailscale0` is its own interface and tailnet traffic does not pass the LAN
  rules. If `sudo ufw status` shows an active firewall with a default-deny on `tailscale0`, allow it with
  `sudo ufw allow in on tailscale0 to any port <port> proto tcp`.
- **Optional HTTPS name** (not required, not the default): `tailscale serve --bg <port>` proxies
  `https://<node>.<tailnet>.ts.net` to `127.0.0.1:<port>` (HTTPS must be enabled for the tailnet). `bind` can
  then be reduced to `["127.0.0.1"]`.
  Requests through `tailscale serve` arrive from `127.0.0.1`, so they need the token (no tailnet sign-in).
- **A LAN without Tailscale** (a Pi on a bench): put that interface's address in `server.bind` by hand. The
  token is then the only protection, over plain HTTP. `0.0.0.0` is never written by the installer.
- Tailscale starting after Eisler is fine: Eisler serves localhost at once and adds the Tailscale address when
  it appears (checked every 15 s).

### Android app

`deploy/build-apk.sh` builds `android/dist/eisler.apk` (about 30 KiB; `install.sh` runs it when the Android SDK is
present and only warns if it fails). The server offers it at `http://<node>.<tailnet>.ts.net:<port>/eisler.apk`
and the web UI's menu has "Get the Android app". On the phone: Tailscale on, open that link, allow the install.
The release key is `android/keystore/` (git-ignored): back it up, since an update signed with another key cannot
replace the installed app. Details: `android/README.md`.

### Models

A fresh install has **no models configured**. In that state the service runs, the Projects page shows a red
"Models not configured" badge with a "Set up models" button, "Create and start" is disabled, and the API refuses
to start a run (`409`). It does not fall back to scripted agents.

**Sign in with a Claude subscription (the normal way).** Open the web UI → **Models** → "Sign in with Claude".
The page shows a link to Claude's sign-in page (it opens in a new tab, on whichever device you are using) and a
field for the code that page shows afterwards. Paste the code, "Finish sign-in". Nothing is restarted: every
role starts on the most capable Claude model the subscription lists, the badge turns green ("Models: Claude
subscription"), and runs can start. The same page has a model picker per role and "Sign out".

- The sign-in is stored in `~/.config/eisler/credentials.json` (mode 600; the directory is set to 700). Another
  path: `EISLER_CREDENTIALS=<file>` in the env file. It is never written to the workspace, the journal or an API
  response. Include the file in a backup only if you want the sign-in restored with it; signing in again is
  the alternative.
- The token is renewed automatically. If a renewal fails (revoked, password changed), the Models page and
  `eislerctl doctor` say "sign in again", and a run that hit it stops at an escalation you can retry.
- A sign-in attempt expires after 10 minutes; a wrong or reused code needs a new attempt (new link, new code).
- **Usage limits**: when the subscription's rate or usage limit is reached during a run, the request is held and
  tried again when the limit should have reset. The Run page shows "Waiting for the subscription limit to reset".
  Stopping the run ends the wait. After a service restart the request is simply sent again.
- A stored sign-in owns its provider: with one present, `ANTHROPIC_API_KEY` in the env file is not used.
- Whether your subscription's terms cover use from a tool other than Anthropic's own apps is for you to check;
  Eisler uses the sign-in the model library (pi-ai) provides and adds nothing of its own to it.

**API keys (still supported).** Put the provider's key in `~/.config/eisler/eisler.env` (for example
`ANTHROPIC_API_KEY=…`), set `"models"` in `~/eisler-data/eisler.config.json`
(`packages/app/examples/usb-pd-source/README.md` shows the form), then `eislerctl restart` — the env file and a
hand-edited config are read at start. For Anthropic with a key in the environment, the Models page can set the
roles instead of editing the file.

`eislerctl doctor` names what is in use on its `models` line ("Anthropic: subscription sign-in — generator=…")
and ends with `Ready.` when runs can start. A wrong provider, model id or missing credential gives the "not
configured" state with the reason, not a service that fails to start. The scripted demo stays an explicit
command with its own workspace and port: `npm run demo` (it is not something the service does, and it never
reads the stored sign-in).

### The unit

`Restart=on-failure` with `RestartSec=5`, and `StartLimitBurst=5` in 300 s so a start that keeps failing (KiCad
gone, broken config) stops after five tries instead of looping. `KillMode=mixed` + `TimeoutStopSec=90`: SIGTERM
goes to the server, which finishes the commit it is making; what is left in the unit's control group after 90 s
is killed; unfinished runs resume on the next start.
`MemoryHigh` / `MemoryMax` are 60 % / 80 % of RAM. KiCad from Flatpak runs in its own systemd scope and is not
counted against them.

**KiCad from Flatpak is outside the unit's control group**: `flatpak run` moves it into
`app-flatpak-org.kicad.KiCad-<pid>.scope`, so stopping the unit, the kill after `TimeoutStopSec` and a crash of
the server do not end it by themselves. The unit therefore has `ExecStopPost=deploy/kill-stray-kicad.sh`, which
systemd runs after every stop (clean, timed out, crashed, OOM-killed) and before the next start. It kills the
Flatpak scopes that hold a process carrying the unit's mark (`EISLER_UNIT=eisler.service` in the environment,
set by the unit and inherited by everything the server starts) and says so in the journal. A KiCad you opened
yourself, or one started by `npm run demo` or `check-host.sh`, has no mark and is left alone. A native KiCad
(not Flatpak) stays in the unit's control group and is killed by systemd directly. Limit: this happens when the
unit stops, not while it runs — a KiCad job the server abandons without stopping is the server's to end.

## KiCad 10

- **Desktop**: the installed Flatpak (`org.kicad.KiCad` 10.0.5). `bin/kicad-cli` finds it. It starts from the
  service environment, including `pcb render` — **no display, offscreen variable or `xvfb-run` was needed**, so
  no wrapper for that exists under `deploy/`.
- **Peak memory** cannot be measured with `time` around `bin/kicad-cli`: that sees only the Flatpak launcher
  (16 MB for a process that allocated 400 MB). `check-host.sh` measures from KiCad's own Python as the parent
  of `kicad-cli` instead.

## Raspberry Pi — untested

Nothing below has run on a Pi. Run, in order, and record the output here:

```sh
uname -m && cat /etc/os-release | head -2
deploy/install.sh              # stops at the first missing prerequisite and prints what to install
deploy/check-host.sh --service-env
deploy/eislerctl status
```

Open questions, in the order `install.sh` meets them:

1. **Node**: the script prints the commands for the official arm64 tarball into `~/.local` when Node ≥ 24 is missing.
2. **KiCad 10 on arm64** (PLAN R4) — not verified. In order of preference: (a) `flatpak install --user flathub
   org.kicad.KiCad`, if Flathub has a 10.x aarch64 build — the wrappers work unchanged; (b) a distribution or
   backports `kicad` ≥ 10 — `bin/kicad-cli` prefers a native `kicad-cli` ≥ 10; set `"kicad": { "sandboxRoot":
   null }` in the config to lift the `$HOME` rule; (c) `deploy/kicad-remote/` — KiCad on the desktop over SSH.
3. **`npm run build:web`** on the Pi — not proven. If it fails, build on the desktop and install the result:
   `rsync -a packages/web/dist-static/ pi:eisler-web-dist/`, then on the Pi `deploy/install.sh --prebuilt
   ~/eisler-web-dist` (later: `eislerctl update --prebuilt ~/eisler-web-dist`). `--prebuilt` was tested on the desktop.
4. `check-host.sh` then gives the timings and peak memory for ERC, DRC, STEP and the 3D render on that hardware.

## Troubleshooting

| Symptom | Look at |
|---|---|
| The service is not running | `eislerctl status`, `eislerctl logs`. After five failed starts systemd gives up: fix the cause, `eislerctl start` |
| `eislerctl doctor` shows `FAIL` | the line says what is missing; the server does not start until it is fixed |
| "The workspace … is already in use by another Eisler process" | another `eisler serve` / `demo` uses `~/eisler-data`; stop it |
| The Tailscale address does not answer | `tailscale ip -4`; `eislerctl logs` shows "Tailscale has no address yet" until it is up |
| 401 in the browser | open the link from `eislerctl url` once in that browser |
| Port taken | change `server.port` in `~/eisler-data/eisler.config.json`, `eislerctl restart` |
| Changed the env file or the config | `eislerctl restart` (they are read at start) |
| New token | replace `EISLER_TOKEN` in the env file (`openssl rand -hex 32`), `eislerctl restart`, open the new link |

## After a reboot

Not tested here. The unit is `enabled` and `Linger=yes`, so systemd starts the user manager and Eisler at boot
without a login. After the next reboot, before logging in, from another device:
`curl -s -o /dev/null -w '%{http_code}\n' http://100.x.y.z:8081/api/health` should print `401` (the server is
up and wants the token).

## Evidence — this desktop, 2026-11-28

URL: `http://100.x.y.z:8081/` (also `http://<host>.<tailnet>.ts.net:8081/` and `http://127.0.0.1:8081/`); the token
is in `~/.config/eisler/eisler.env` (mode 600) and is printed only by `eislerctl url`.

**Install from a clean state** (no unit, no `~/eisler-data`, no env file; environment reduced to `HOME`, `USER`,
`PATH=/usr/local/bin:/usr/bin:/bin`): `deploy/install.sh` → exit 0; `npm ci`, both builds, "Port 8080 is in use by
another program on this host: Eisler will use 8081", unit written, service started.
**Second run**: exit 0; "npm ci skipped", env file and config "kept as it is", unit "up to date", "The service is
running the current build: not restarted" — same main PID before and after.

**`check-host.sh --service-env`** (KiCad part inside `systemd-run --user`):

```
check                             time  detail
doctor                   warn    0.6 s  ready to serve; models are not configured, so design runs are refused
kicad version            pass    0.2 s  KiCad 10.0.5
kicad erc                pass    0.3 s  Found 0 violations
kicad drc+parity         pass    0.7 s  Found 0 violations, Found 0 unconnected items, Found 0 schematic parity issues
kicad step               pass    0.4 s  STEP file 'status-led-board.step' created.; 78 kB
kicad 3d render          pass    0.9 s  Successfully created 3D render image; 21 kB
kicad peak memory        pass    2.5 s  erc 227 MB, drc 268 MB, step 134 MB, render 302 MB
ngspice                  pass    0.0 s  ngspice-36, divider gives v(out) = 5 V
check-host: kicad checks passed
Server checks from this shell:
listen addresses         pass    0.3 s  listening on 100.x.y.z:8081 127.0.0.1:8081
http 127.0.0.1:8081      pass    0.0 s  401 without token, 200 with it: KiCad 10.0.5, ngspice ngspice-36, models not configured; frontend served
http 100.x.y.z:8081  pass    0.0 s  401 without token, 200 with it: KiCad 10.0.5, ngspice ngspice-36, models not configured; frontend served
check-host: checks passed
```

**Listening sockets** — `ss -ltnH | grep ':8081'`:

```
LISTEN 0      511                             100.x.y.z:8081  0.0.0.0:*
LISTEN 0      511                                 127.0.0.1:8081  0.0.0.0:*
```

No `0.0.0.0:8081`, no `[::]:8081`. From this host, `curl http://<LAN address>:8081/api/health` (LAN address),
`http://172.17.0.1:8081` (docker bridge) and `http://[::1]:8081` all fail with "connection refused" (curl exit 7).

**HTTP**, the same on `127.0.0.1`, `100.x.y.z` and `<host>.<tailnet>.ts.net`, port 8081:

| Request | Answer |
|---|---|
| `GET /api/health` without a token | 401 |
| `GET /api/health?token=wrong` | 401 |
| `GET /api/health?token=<token>` | 200, `kicad 10.0.5`, `ngspice-36`, `models: "faux"` with `modelProblems` (not configured); sets the cookie |
| `GET /api/projects` with `Authorization: Bearer <token>` | 200, `{"projects":[]}` |
| `GET /` with the `eisler_token` cookie | 200, the built frontend |
| `GET /` without a token | 200, the static application shell only (every API call it makes is 401) |
| `POST /api/projects` (create and start) with the token | **409** "Design runs cannot start until the models are configured. …"; no project was created |

Headless Chromium on `http://100.x.y.z:8081/?token=…`: the Projects page renders with the badges "KiCad
10.0.5", "ngspice ngspice-36", a red "Models not configured", the reason in the New project panel and a disabled
"Create and start" button (screenshot looked at, not kept).

**Restart**: `systemctl --user restart eisler` → new main PID, `active`, `enabled`; journal: "SIGTERM: stopping
(waiting for running task code)", "Stopped", "Started", both "listening on" lines; `check-host.sh --only http`
passes afterwards. **Crash**: `kill -9` of the main PID → systemd restarted it within 9 s, checks pass.
The journal holds no token (`journalctl --user -u eisler | grep -c token=` → 0).

**eislerctl** with the reduced environment and no terminal: `status` (active, linger yes, both addresses, health),
`url` (three links), `doctor` ("Ready to serve. Design runs cannot start until the models are configured."),
`restart`, `logs`, `stop` (inactive, no listener on 8081), `start`, unknown command → usage, exit 2.
**`eislerctl update`** on the unchanged checkout: "no upstream branch: nothing pulled" (the repository has no
commits or remote yet, so `git pull` itself has not run), rebuild, restart (new PID), checks pass, exit 0.
**`eislerctl uninstall`** → unit gone, not listening; **`install.sh`** again → env file byte-identical, config
kept, library repository at the same commit, service `active` and `enabled`, checks pass.
**`install.sh --prebuilt <copy of dist-static>`**: exit 0, frontend installed from the copy, not restarted.

**Leftover KiCad after a stop** (added with the review fixes): a `flatpak run --command=sleep org.kicad.KiCad`
carrying the unit's mark, and one without it, running in their own scopes; `eislerctl restart` → journal
"kill-stray-kicad: app-flatpak-org.kicad.KiCad-<pid>.scope was started by eisler.service and outlived it: killing
it (5 processes)", the marked one gone, the unmarked one still running. Same result in transient units with the
service's `KillMode=mixed` for a stop and for `kill -9` of the main process; without the `ExecStopPost` the
processes survived the stop. **Locale**: `LC_ALL=C deploy/install.sh` then `deploy/install.sh` under
`en_US.UTF-8` → "not restarted" both times, same main PID.
**`eislerctl update --prebuilt web-dist`** (relative, from another directory): resolved against that directory,
exit 0; a directory without `index.html` is refused before anything is pulled or built.

**Not shown**: acceptance item 4's "restart during the faux demo run resumes the run" was not repeated under the
service — the demo is a separate command with its own workspace and process, not something the service runs.
The app's own test covers it (`packages/app/test/demo.test.ts`: SIGKILL during routing, restart, finishes clean;
passed 2026-11-28). No real run exists on this host to interrupt, because no models are configured.
