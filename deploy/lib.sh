# Shared by install.sh, eislerctl and check-host.sh (sourced, not run).
# shellcheck shell=bash

DEPLOY_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
REPO="$(dirname "$DEPLOY_DIR")"
UNIT_NAME="eisler"
UNIT_FILE="$HOME/.config/systemd/user/$UNIT_NAME.service"
CONFIG_DIR="$HOME/.config/eisler"
ENV_FILE="$CONFIG_DIR/eisler.env"
# What the running service was started from (see build_fingerprint).
RUNNING_STAMP="$CONFIG_DIR/running-build.sha256"
MAIN_JS="$REPO/packages/app/dist/main.js"
MIN_NODE_MAJOR=24
# USER is not set for cron-like callers.
LOGIN_USER="$(id -un)"

# `systemctl --user` over SSH without a login session needs this.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

die() {
	echo "eisler: $*" >&2
	exit 1
}

node_major() {
	"$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

# Prints the node binary to use: the one the installed unit runs, else a node >= 24 on PATH, else the newest
# official tarball unpacked under ~/.local. Fails (prints nothing) when there is none.
find_node() {
	local candidate
	if [[ -f "$UNIT_FILE" ]]; then
		candidate="$(sed -n 's/^ExecStart=\([^ ]*\) .*/\1/p' "$UNIT_FILE" | head -n 1)"
		if [[ -n "$candidate" && -x "$candidate" && "$(node_major "$candidate")" -ge "$MIN_NODE_MAJOR" ]]; then
			echo "$candidate"
			return 0
		fi
	fi
	candidate="$(command -v node 2>/dev/null || true)"
	if [[ -n "$candidate" && "$(node_major "$candidate")" -ge "$MIN_NODE_MAJOR" ]]; then
		echo "$candidate"
		return 0
	fi
	while IFS= read -r candidate; do
		if [[ -x "$candidate" && "$(node_major "$candidate")" -ge "$MIN_NODE_MAJOR" ]]; then
			echo "$candidate"
			return 0
		fi
	done < <(ls -d "$HOME"/.local/node-v*/bin/node 2>/dev/null | sort -rV)
	return 1
}

# Exports the KEY=value lines of the service's environment file (the same subset of syntax systemd reads:
# no quoting, no expansion). Nothing is evaluated.
load_env() {
	[[ -f "$ENV_FILE" ]] || return 0
	local line key
	while IFS= read -r line || [[ -n "$line" ]]; do
		[[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
		key="${line%%=*}"
		[[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
		export "$key=${line#*=}"
	done <"$ENV_FILE"
}

workspace_dir() {
	echo "${EISLER_WORKSPACE:-$HOME/eisler-data}"
}

# Runs the eisler CLI with the service's node. Needs NODE set (see find_node).
eisler() {
	"$NODE" "$MAIN_JS" "$@"
}

# The server's URLs without the token, one per line.
bare_urls() {
	eisler url | sed 's|/?token=.*$||'
}

config_port() {
	"$NODE" -e '
		const fs = require("node:fs");
		const file = process.argv[1] + "/eisler.config.json";
		const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
		console.log(config.server?.port ?? 8080);
	' "$(workspace_dir)"
}

# One hash over everything the service loads at start: the built packages, the frontend, the unit.
# The file order must not depend on the caller's locale (a terminal, SSH and systemd differ), hence LC_ALL=C.
build_fingerprint() {
	(
		cd "$REPO" || exit 1
		{
			find packages/*/dist packages/web/dist-static -type f -print0 2>/dev/null | LC_ALL=C sort -z | xargs -0 -r sha256sum
			sha256sum package-lock.json
			[[ -f "$UNIT_FILE" ]] && sha256sum <"$UNIT_FILE"
		} | sha256sum | cut -d' ' -f1
	)
}

# Waits until the server answers on loopback (any HTTP status), up to $1 seconds.
wait_for_server() {
	local port deadline
	port="$(config_port)"
	deadline=$((SECONDS + ${1:-90}))
	while ((SECONDS < deadline)); do
		if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$port/api/health"; then return 0; fi
		if ! systemctl --user is-active --quiet "$UNIT_NAME"; then
			systemctl --user is-failed --quiet "$UNIT_NAME" && return 1
		fi
		sleep 1
	done
	return 1
}
