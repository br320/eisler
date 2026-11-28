# Spec: deploy

Wave 4 · owns `deploy/` (new top-level directory) · no npm package · depends only on the app's commands
(`node packages/app/dist/main.js serve | doctor | url`) and on the `bin/kicad-cli` / `bin/kicad-python` wrappers as
they are. Third-party npm dependencies: none. Tests: none under vitest (`shellcheck` if present).

## Purpose

Run Eisler as a service on **two kinds of host with one install path** (REQUIREMENTS §4):

1. the owner's **Linux desktop** — this development host: x86_64, Linux Mint 21.3, Node 26.13.1 under
   `~/.local/node-v26.13.1-linux-x64`, KiCad 10.0.5 as a Flatpak, Tailscale up (`<host>.<tailnet>.ts.net`,
   100.x.y.z, operator set to the login user), user systemd with linger enabled;
2. a **Raspberry Pi** (arm64, Raspberry Pi OS 64-bit).

On both, Eisler is a user-level systemd service that listens on localhost and on the host's Tailscale address,
never on all interfaces, and is reached from the owner's other devices over the tailnet with an access token.

## Deliverables

```
deploy/
  README.md            install, operate, update, back up, troubleshoot; what was tested on which host, with evidence
  install.sh           idempotent; run as the login user from the repository; no sudo except the two documented one-offs
  eislerctl            start | stop | restart | status | logs [-f] | url | doctor | update [--prebuilt <dir>] | uninstall
  eisler.service.in    user unit template (install.sh fills in paths)
  check-host.sh        doctor + KiCad smoke test + HTTP checks; prints a pass/fail table with timings
  kicad-remote/        fallback wrappers that run kicad-cli on another machine over SSH (Pi without a native KiCad 10)
```

## Layout on the host (the same on both)

| What | Where |
|---|---|
| Code | the cloned repository (wherever the owner put it; the unit's `WorkingDirectory`) |
| Unit | `~/.config/systemd/user/eisler.service` |
| Environment (secrets) | `~/.config/eisler/eisler.env`, mode 600: `EISLER_TOKEN`, `EISLER_WORKSPACE`, provider API keys (names only in the example), optional `EISLER_KICAD_CLI` / `EISLER_KICAD_PYTHON` |
| Data directory | `~/eisler-data/` (the workspace: `library/`, `projects/`, `eisler.config.json`). Under `$HOME`, which the KiCad Flatpak requires. |
| Config | `~/eisler-data/eisler.config.json` — created and owned by app; install.sh sets `server.bind` and `server.port` through `eisler` itself or by writing the file only when it does not exist |
| Logs | journald: `journalctl --user -u eisler` |

Backup = copy `~/eisler-data/` (plain files and git repositories) and `~/.config/eisler/eisler.env`.

## install.sh

1. Checks: Node ≥ 24 on `PATH` (prints how to install the official tarball into `~/.local` and stops, if not —
   on the Pi the arm64 tarball; no global npm installs); `git`; `ngspice`; `pdftotext`/`pdftoppm`; an SVG
   rasteriser (`rsvg-convert` or ImageMagick `convert`); `bin/kicad-cli version` ≥ 10. Missing system packages are
   listed with the exact `apt install` line — the script does not run sudo itself.
2. `npm ci`, `npm run build`, **`npm run build:web`** (decision D4: the frontend is built on the host at install
   and at every update, so it can never be stale relative to the server; `packages/web/dist-static/` is
   git-ignored). On a Pi this build is the one step not yet proven (memory): if it fails, the script says so and
   points to `eislerctl update --prebuilt <dir>`, which installs a `dist-static/` copied from the desktop.
3. Creates `~/eisler-data/` and `~/.config/eisler/eisler.env` (generates a 32-byte random `EISLER_TOKEN` if none
   exists; never overwrites an existing file).
4. Writes the default config if absent: `models: "faux"`, `server: { bind: ["127.0.0.1", "tailscale"], port: 8080 }`.
   When `tailscale` is not installed, `bind` is `["127.0.0.1"]` and the script says how to add it later.
5. Installs the unit, `systemctl --user daemon-reload`, `enable --now eisler`. Checks `loginctl show-user` for
   `Linger=yes` and prints the one-off `sudo loginctl enable-linger $USER` when it is off (already on here).
6. Runs `check-host.sh` and prints `eislerctl url`.

Running it again changes nothing that exists and restarts the service only if the build output changed.

## The unit

```
[Unit]
Description=Eisler PCB design agent
After=network-online.target
[Service]
WorkingDirectory=<repo>
EnvironmentFile=%h/.config/eisler/eisler.env
Environment=PATH=<node bin dir>:/usr/local/bin:/usr/bin:/bin
ExecStart=<node> packages/app/dist/main.js serve
Restart=on-failure
RestartSec=5
TimeoutStopSec=90
KillSignal=SIGTERM
MemoryHigh=<about 60 % of RAM>   MemoryMax=<about 80 %>      (leaves room for one KiCad process)
[Install]
WantedBy=default.target
```

A user unit cannot order itself after the system `tailscaled`; that is handled in app instead (it serves localhost
at once and adds the Tailscale address when it appears). SIGTERM lets the harness finish its commit; pi durable
resumes unfinished runs on the next start, and projects that were running resume by themselves.

## Network: bind addresses and access

**Chosen: listen on `127.0.0.1` and on the node's Tailscale IPv4 address; nothing else.** app resolves
`"tailscale"` with `tailscale ip -4` and refuses to listen on a non-loopback address without `EISLER_TOKEN`.

Why this and not `tailscale serve`: it needs nothing outside the host (no HTTPS-certificate setting in the tailnet
admin console, no serve configuration to keep in step with the service), it is plain to verify (`ss -ltn`, one
`curl`), and it fails closed — if Tailscale is down the address does not exist. The tailnet already encrypts and
authenticates the transport, so plain HTTP inside it is acceptable; the token is the second factor the
requirements ask for. Tailscale addresses are stable per node, and the start-order problem is solved in app.

- Access from another device: `eislerctl url` prints `http://<tailscale-ip>:8080/?token=<token>` and, when MagicDNS
  is on, the same with the node's DNS name. Opening it once sets a cookie; the token then disappears from the
  address bar.
- The README documents the optional HTTPS front for those who want a certificate and a clean name:
  `tailscale serve --bg 8080` (proxies `https://<node>.<tailnet>.ts.net` to `127.0.0.1:8080`; requires HTTPS to be
  enabled for the tailnet). With it, `bind` can be reduced to `["127.0.0.1"]`. Not the default, not required.
- `0.0.0.0` is never written by the installer. A LAN without Tailscale (a Pi on a bench) is an explicit edit of
  `bind` to that interface's address, documented with the warning that the token is then the only protection.
- Host firewall: nothing to open for tailnet access (`tailscale0` is its own interface); say so, and say how to
  check with `ufw status` when a firewall is active.

## KiCad 10

- **Desktop**: the Flatpak that is installed (`org.kicad.KiCad` 10.0.5, system installation). The `bin/` wrappers
  already find it. The Flatpak sandbox sees only `$HOME`, hence the data directory location. `install.sh` verifies
  `flatpak run --command=kicad-cli org.kicad.KiCad version` from inside a systemd user service context (no
  display, no session bus assumptions): `check-host.sh` is run through `systemd-run --user --wait` once to prove
  the service environment can start KiCad, including `pcb render` (3D render needs GL; if it fails headless, record
  the error and the working remedy — an offscreen platform variable or `xvfb-run` — in a wrapper under `deploy/`
  selected through `EISLER_KICAD_CLI`, not by changing `bin/`).
- **Raspberry Pi — risk, stated plainly**: whether KiCad 10 runs on arm64 Raspberry Pi OS was **not verified**
  (PLAN R4). In order of preference: (1) Flathub `org.kicad.KiCad` for aarch64, if a 10.x build exists — the
  wrappers then work unchanged; (2) a distribution or backports `kicad` ≥ 10 — the wrappers prefer a native
  `kicad-cli` of major version ≥ 10, and `kicad.sandboxRoot: null` in the config lifts the `$HOME` rule;
  (3) `kicad-remote/`: `EISLER_KICAD_CLI` / `EISLER_KICAD_PYTHON` wrappers that run the command over SSH on a host
  that has KiCad 10 (the desktop, over the same tailnet), with the data directory shared at the same path (sshfs)
  — documented with its limits. The README records which path was actually tested, on what hardware, with
  timings and peak memory for ERC, DRC, STEP export and a 3D render; anything not run on a real Pi is marked
  **untested** at the top with the commands the owner should run.

## eislerctl

`start`, `stop`, `restart`, `status` (systemd state, listening addresses from `ss`, `GET /api/health`), `logs
[-f]`, `url`, `doctor` (`eisler doctor`), `update` (`git pull --ff-only`, `npm ci`, `npm run build`, `npm run
build:web`, restart, `check-host.sh`; `--prebuilt <dir>` skips the web build and copies that directory to
`packages/web/dist-static/`), `uninstall` (stop, disable, remove the unit; leaves data and env file and says where
they are). Every subcommand works over SSH without a TTY.

## Acceptance

On **this desktop** (required — the integrator deploys here at the end):

1. `deploy/install.sh` from a clean state ends with the service `active (running)`; a second run changes nothing.
2. `ss -ltn` shows the port on `127.0.0.1` and on `100.x.y.z` only — not `0.0.0.0`, not `[::]`.
3. `curl -s http://100.x.y.z:8080/api/health` without a token is 401; with `?token=` it is 200 and reports
   KiCad 10.0.5 and ngspice; `GET /` with the token cookie returns the built frontend. Open the URL from a second
   tailnet device (or `tailscale ping` + `curl` from one) and record the result.
4. **Survives restart**: `systemctl --user restart eisler` during the faux demo run resumes the run. The service
   is enabled (`systemctl --user is-enabled eisler`) and linger is on (`Linger=yes`), so it starts at boot without
   a login; if the owner allows a reboot, confirm the UI is reachable at the tailnet address afterwards before
   anyone logs in. If no reboot is done, say so.
5. `check-host.sh` passes: `bin/kicad-cli version` ≥ 10 from the service environment; one ERC, one DRC with
   parity, one STEP export and one 3D render on a copy of the demo board, with timings; ngspice; health.
6. `eislerctl update` on an unchanged checkout rebuilds, restarts and passes the checks; `eislerctl uninstall`
   followed by `install.sh` brings the same data back.

On a **Raspberry Pi** (when one is available; otherwise lint with `shellcheck`, run `install.sh` in an arm64
container as far as it goes, and mark the rest untested): the same list, plus the measured answer to the KiCad
question and to whether `build:web` completes there.

## Out of scope

Container images; cloud hosting; TLS termination beyond the documented optional `tailscale serve`; multi-user
access control; changing `bin/` wrappers, root `package.json` or package source (request through the integrator).
