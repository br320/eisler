#!/usr/bin/env bash
# Installs Eisler as a user-level systemd service on this host (desktop or Raspberry Pi). Run it as the login
# user from the cloned repository. It never runs sudo; what needs root is printed as a command for you to run.
# Safe to run again: it keeps the token, the config and the data, and restarts the service only when what the
# service loads has changed.
#
#   deploy/install.sh [--prebuilt <dir>] [--restart]
#     --prebuilt <dir>   do not build the frontend here; install this copy of packages/web/dist-static
#     --restart          restart the service even when nothing changed (eislerctl update uses it)
set -euo pipefail
# shellcheck source=deploy/lib.sh
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib.sh"

PREBUILT=""
FORCE_RESTART=0
while (($# > 0)); do
	case "$1" in
		--prebuilt)
			[[ $# -ge 2 ]] || die "--prebuilt needs a directory"
			PREBUILT="$(readlink -f -- "$2")"
			[[ -f "$PREBUILT/index.html" ]] || die "--prebuilt $PREBUILT has no index.html: copy packages/web/dist-static from a host that built it"
			shift 2
			;;
		--restart)
			FORCE_RESTART=1
			shift
			;;
		-h | --help)
			sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
			exit 0
			;;
		*) die "unknown option \"$1\" (see --help)" ;;
	esac
done

step() { printf '\n== %s\n' "$*"; }

# ── 1. prerequisites ────────────────────────────────────────────────────────────────────────────────────────
step "Checking prerequisites"

node_instructions() {
	local arch
	case "$(uname -m)" in
		aarch64 | arm64) arch="arm64" ;;
		x86_64) arch="x64" ;;
		*) arch="$(uname -m)" ;;
	esac
	cat >&2 <<EOF
Node $MIN_NODE_MAJOR or newer was not found (not on PATH, not under ~/.local/node-v*).
Install the official build into ~/.local (no sudo, no global npm installs):

  mkdir -p ~/.local && cd ~/.local
  NODE_TARBALL=\$(curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | grep -o 'node-v[0-9.]*-linux-$arch\\.tar\\.xz' | head -n 1)
  curl -fsSLO "https://nodejs.org/dist/latest-v24.x/\$NODE_TARBALL" && tar -xJf "\$NODE_TARBALL" && rm "\$NODE_TARBALL"

Then run deploy/install.sh again (it finds ~/.local/node-v*/bin/node by itself).
EOF
}

NODE="$(find_node)" || {
	node_instructions
	exit 1
}
NODE_BIN="$(dirname "$NODE")"
export PATH="$NODE_BIN:$PATH"
echo "node      $("$NODE" --version) ($NODE)"

missing_packages=()
need() { # need <command> <apt package>
	if command -v "$1" >/dev/null 2>&1; then
		echo "$(printf '%-9s' "$1") found"
	else
		echo "$(printf '%-9s' "$1") MISSING"
		missing_packages+=("$2")
	fi
}
need git git
need curl curl
need ss iproute2
need ngspice ngspice
need pdftotext poppler-utils
need pdftoppm poppler-utils
if command -v rsvg-convert >/dev/null 2>&1; then
	echo "svg       rsvg-convert"
elif command -v convert >/dev/null 2>&1; then
	echo "svg       ImageMagick convert (rsvg-convert gives sharper text: sudo apt install librsvg2-bin)"
else
	echo "svg       MISSING (rsvg-convert or ImageMagick convert)"
	missing_packages+=(librsvg2-bin)
fi
if ((${#missing_packages[@]} > 0)); then
	mapfile -t unique < <(printf '%s\n' "${missing_packages[@]}" | sort -u)
	echo >&2
	echo "Missing system packages. Install them, then run deploy/install.sh again:" >&2
	echo "  sudo apt install ${unique[*]}" >&2
	exit 1
fi

load_env
kicad_version="$("$REPO/bin/kicad-cli" version 2>/dev/null | head -n 1 || true)"
if [[ ! "${kicad_version%%.*}" =~ ^[0-9]+$ || "${kicad_version%%.*}" -lt 10 ]]; then
	cat >&2 <<EOF
KiCad 10 was not found through bin/kicad-cli (it answered: "${kicad_version:-nothing}").
Eisler needs KiCad 10. In order of preference:
  1. Flatpak:  flatpak install --user flathub org.kicad.KiCad      (check that it offers a 10.x build for $(uname -m))
  2. a native kicad >= 10 on PATH (distribution or backports package)
  3. KiCad on another machine over SSH: deploy/kicad-remote/README.md
EOF
	exit 1
fi
echo "kicad     $kicad_version (bin/kicad-cli)"

# ── 2. build ────────────────────────────────────────────────────────────────────────────────────────────────
step "Installing dependencies and building"
cd "$REPO"
lock_hash="$(sha256sum package-lock.json | cut -d' ' -f1)"
lock_stamp="node_modules/.eisler-lock.sha256"
if [[ -f "$lock_stamp" && "$(cat "$lock_stamp")" == "$lock_hash" ]]; then
	echo "node_modules matches package-lock.json: npm ci skipped"
else
	# The lock file keeps this from colliding with another npm run on the same tree.
	flock "$REPO/.npm-install.lock" npm ci --no-audit --no-fund
	echo "$lock_hash" >"$lock_stamp"
fi
npm run build
if [[ -n "$PREBUILT" ]]; then
	if [[ "$PREBUILT" != "$(readlink -f packages/web/dist-static 2>/dev/null || true)" ]]; then
		rm -rf packages/web/dist-static.new
		cp -r "$PREBUILT" packages/web/dist-static.new
		rm -rf packages/web/dist-static
		mv packages/web/dist-static.new packages/web/dist-static
	fi
	echo "Frontend installed from $PREBUILT (not built here)"
elif ! npm run build:web; then
	cat >&2 <<EOF

The frontend build failed on this host. On a small machine (Raspberry Pi) build it on the desktop instead:
  desktop$  npm run build:web && rsync -a packages/web/dist-static/ <this host>:eisler-web-dist/
  here$     deploy/install.sh --prebuilt ~/eisler-web-dist
EOF
	exit 1
fi
# The Android app (/eisler.apk) is optional: no SDK → a note; a failed build → a warning, the service still installs.
if ! "$DEPLOY_DIR/build-apk.sh" --if-sdk; then
	echo "WARNING: the Android app could not be built (see above); /eisler.apk answers 404 until deploy/build-apk.sh succeeds" >&2
fi

# ── 3. data directory, token, config ────────────────────────────────────────────────────────────────────────
step "Data directory, environment file, config"
mkdir -p "$CONFIG_DIR"
if [[ -f "$ENV_FILE" ]]; then
	echo "$ENV_FILE exists: kept as it is"
else
	token="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
	(
		umask 077
		cat >"$ENV_FILE" <<EOF
# Eisler service environment. Mode 600: it holds secrets. One KEY=value per line, no quotes, no spaces around "=".
# After a change: deploy/eislerctl restart
EISLER_TOKEN=$token
EISLER_WORKSPACE=$HOME/eisler-data

# Models: the normal way is to sign in with a Claude subscription on the Models page of the web UI; nothing is
# set here for that (the sign-in is kept in ~/.config/eisler/credentials.json, mode 600).
# EISLER_CREDENTIALS=
# API keys are the alternative: uncomment the ones the "models" section of eisler.config.json names.
# ANTHROPIC_API_KEY=
# OPENAI_API_KEY=
# GEMINI_API_KEY=
# OPENROUTER_API_KEY=

# Optional: another KiCad 10 than the one bin/kicad-cli finds (see deploy/kicad-remote/README.md).
# EISLER_KICAD_CLI=
# EISLER_KICAD_PYTHON=
EOF
	)
	echo "Wrote $ENV_FILE with a new random access token"
fi
chmod 600 "$ENV_FILE"
load_env
[[ -n "${EISLER_TOKEN:-}" ]] || die "$ENV_FILE has no EISLER_TOKEN line; add one (for example: EISLER_TOKEN=\$(openssl rand -hex 32))"

WORKSPACE="$(workspace_dir)"
mkdir -p "$WORKSPACE"
case "$WORKSPACE/" in
	"$HOME"/*) ;;
	*) echo "NOTE: $WORKSPACE is outside \$HOME. The KiCad Flatpak cannot see it; with a native KiCad set \"kicad\": { \"sandboxRoot\": null } in the config." ;;
esac

port_in_use() { ss -ltnH "sport = :$1" 2>/dev/null | grep -q .; }
CONFIG_FILE="$WORKSPACE/eisler.config.json"
if [[ -f "$CONFIG_FILE" ]]; then
	echo "$CONFIG_FILE exists: kept as it is"
else
	port="${EISLER_PORT:-}"
	if [[ -z "$port" ]]; then
		for port in $(seq 8080 8099); do
			port_in_use "$port" || break
		done
		port_in_use "$port" && die "no free port between 8080 and 8099; choose one with EISLER_PORT=<n> deploy/install.sh"
		[[ "$port" == 8080 ]] || echo "Port 8080 is in use by another program on this host: Eisler will use $port"
	fi
	if command -v tailscale >/dev/null 2>&1; then
		bind='["127.0.0.1", "tailscale"]'
	else
		bind='["127.0.0.1"]'
		echo "Tailscale is not installed: Eisler will listen on 127.0.0.1 only."
		echo "  After installing Tailscale, set \"bind\": [\"127.0.0.1\", \"tailscale\"] in $CONFIG_FILE and run deploy/eislerctl restart."
	fi
	cat >"$CONFIG_FILE" <<EOF
{
  "models": "faux",
  "server": { "bind": $bind, "port": $port }
}
EOF
	echo "Wrote $CONFIG_FILE (port $port, bind $bind, no models configured)"
fi

# ── 4. the unit ─────────────────────────────────────────────────────────────────────────────────────────────
step "systemd user unit"
memory_kb="$(awk '/^MemTotal:/ { print $2 }' /proc/meminfo)"
unit="$(sed \
	-e "s|@REPO@|$REPO|g" \
	-e "s|@NODE_BIN@|$NODE_BIN|g" \
	-e "s|@NODE@|$NODE|g" \
	-e "s|@MEMORY_HIGH@|$((memory_kb * 60 / 100 / 1024))M|g" \
	-e "s|@MEMORY_MAX@|$((memory_kb * 80 / 100 / 1024))M|g" \
	-e '/^# /d' "$DEPLOY_DIR/eisler.service.in")"
mkdir -p "$(dirname "$UNIT_FILE")"
if [[ -f "$UNIT_FILE" && "$(cat "$UNIT_FILE")" == "$unit" ]]; then
	echo "$UNIT_FILE is up to date"
else
	printf '%s\n' "$unit" >"$UNIT_FILE"
	echo "Wrote $UNIT_FILE"
fi
systemctl --user daemon-reload
systemctl --user enable "$UNIT_NAME" >/dev/null 2>&1
if [[ -d "$HOME/.local/bin" && ! -e "$HOME/.local/bin/eislerctl" ]]; then
	ln -s "$DEPLOY_DIR/eislerctl" "$HOME/.local/bin/eislerctl"
	echo "Linked ~/.local/bin/eislerctl"
fi

fingerprint="$(build_fingerprint)"
if ! systemctl --user is-active --quiet "$UNIT_NAME"; then
	systemctl --user reset-failed "$UNIT_NAME" 2>/dev/null || true
	systemctl --user start "$UNIT_NAME"
	echo "Started the service"
elif ((FORCE_RESTART)) || [[ ! -f "$RUNNING_STAMP" || "$(cat "$RUNNING_STAMP")" != "$fingerprint" ]]; then
	systemctl --user restart "$UNIT_NAME"
	echo "Restarted the service (the build or the unit changed, or --restart was given)"
else
	echo "The service is running the current build: not restarted"
fi
echo "$fingerprint" >"$RUNNING_STAMP"

if [[ "$(loginctl show-user "$LOGIN_USER" -p Linger --value 2>/dev/null)" != "yes" ]]; then
	cat <<EOF
NOTE: lingering is off, so the service stops when you log out and does not start at boot. Turn it on once:
  sudo loginctl enable-linger $LOGIN_USER
EOF
fi

if ! wait_for_server 120; then
	echo >&2
	echo "The service did not come up. Last log lines:" >&2
	journalctl --user -u "$UNIT_NAME" --no-pager -n 30 >&2 || true
	exit 1
fi

# ── 5. checks ───────────────────────────────────────────────────────────────────────────────────────────────
step "Host checks (KiCad runs inside a systemd user service, as the server runs it)"
checks=0
"$DEPLOY_DIR/check-host.sh" --service-env || checks=$?

step "Done"
echo "Eisler is installed. It listens on:"
bare_urls | sed 's/^/  /'
echo "Open it with the link that carries the access token (sets a cookie, then leaves the address bar):"
echo "  deploy/eislerctl url"
echo "The token is in $ENV_FILE (mode 600). Data: $WORKSPACE. Logs: deploy/eislerctl logs"
if ! eisler doctor --json | grep -q '"runsCanStart": true'; then
	cat <<EOF

No models are configured yet: the UI works and says so, and design runs are refused.
  Open the web UI, go to "Models" and sign in with your Claude subscription; nothing has to be restarted.
  (With API keys instead: the key in $ENV_FILE, "models" in $CONFIG_FILE, then deploy/eislerctl restart.)
EOF
fi
exit "$checks"
