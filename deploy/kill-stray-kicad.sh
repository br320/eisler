#!/usr/bin/env bash
# ExecStopPost of the Eisler unit: kills KiCad processes the stopped service left behind.
#
# `flatpak run` moves the program it starts into a systemd scope of its own (app-flatpak-<app>-<pid>.scope),
# outside the service's control group, so neither a stop, nor the kill after TimeoutStopSec, nor a crash of the
# server ends it. A long kicad-cli / kicad-python job would go on writing project files while the restarted
# service resumes the same run. systemd runs this after every stop of the service, whatever the reason, and
# before the next start.
#
# Only scopes holding a process whose environment carries this unit's mark (EISLER_UNIT=<unit>, set by the unit
# and inherited by everything the server starts) are killed: a KiCad the owner opened by hand, or one started
# by another Eisler process (the demo, check-host.sh), is not touched.
set -uo pipefail

[[ -n "${EISLER_UNIT:-}" ]] || {
	echo "kill-stray-kicad: EISLER_UNIT is not set; this script is meant to run as the unit's ExecStopPost" >&2
	exit 1
}
MARK="EISLER_UNIT=$EISLER_UNIT"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
CGROUP_ROOT="/sys/fs/cgroup"

scope_processes() { # scope_processes <scope>: its process ids, one per line; fails when they cannot be read
	local group
	group="$(systemctl --user show "$1" -p ControlGroup --value 2>/dev/null)"
	[[ -n "$group" && -r "$CGROUP_ROOT$group/cgroup.procs" ]] || return 1
	cat "$CGROUP_ROOT$group/cgroup.procs" 2>/dev/null
}

started_by_this_unit() { # started_by_this_unit <pid>...
	local pid
	for pid in "$@"; do
		if tr '\0' '\n' <"/proc/$pid/environ" 2>/dev/null | grep -qxF -- "$MARK"; then return 0; fi
	done
	return 1
}

wait_until_empty() { # wait_until_empty <scope>: up to 5 s
	local tries
	for tries in $(seq 50); do
		[[ -n "$(scope_processes "$1")" ]] || return 0
		sleep 0.1
	done
	return 1
}

status=0
while IFS= read -r scope; do
	[[ -n "$scope" ]] || continue
	if ! processes="$(scope_processes "$scope")"; then
		echo "kill-stray-kicad: cannot read the processes of $scope (no cgroup v2 at $CGROUP_ROOT?): not checked" >&2
		status=1
		continue
	fi
	# shellcheck disable=SC2086  # one argument per process id
	started_by_this_unit $processes || continue
	echo "kill-stray-kicad: $scope was started by $EISLER_UNIT and outlived it: killing it ($(echo $processes | wc -w) processes)"
	systemctl --user kill --signal=SIGKILL "$scope" 2>/dev/null || true
	if ! wait_until_empty "$scope"; then
		echo "kill-stray-kicad: $scope still has processes after SIGKILL" >&2
		status=1
	fi
done < <(systemctl --user list-units --type=scope --state=running --plain --no-legend 'app-flatpak-*.scope' 2>/dev/null | awk '{ print $1 }')
exit "$status"
