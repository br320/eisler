# Shared by the kicad-cli and kicad-python wrappers in this directory (sourced).
# shellcheck shell=bash

: "${EISLER_KICAD_REMOTE:?set EISLER_KICAD_REMOTE=user@host (the machine that has KiCad 10) in eisler.env}"
# The Eisler checkout on the remote machine; its bin/ wrappers find KiCad there. Default: the same path as here.
LOCAL_REPO="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.." && pwd)"
REMOTE_REPO="${EISLER_KICAD_REMOTE_REPO:-$LOCAL_REPO}"

# remote_exec <wrapper relative to the repo> <args...>: same working directory, same arguments, stdin, stdout,
# stderr and exit status as a local run. Paths must mean the same on both machines (see README.md).
remote_exec() {
	local wrapper="$1" command
	shift
	command="cd $(printf '%q' "$PWD") && exec $(printf '%q' "$REMOTE_REPO/$wrapper")"
	local argument
	for argument in "$@"; do command+=" $(printf '%q' "$argument")"; done
	exec ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 "$EISLER_KICAD_REMOTE" "$command"
}
