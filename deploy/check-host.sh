#!/usr/bin/env bash
# Checks that this host can run Eisler: doctor, KiCad 10 on a copy of the demo board (ERC, DRC with schematic
# parity, STEP export, 3D render), ngspice, and the running server over HTTP. Prints one line per check with
# its time; exit 0 when nothing failed.
#
#   deploy/check-host.sh [--service-env] [--only kicad|http]
#     --service-env   run the KiCad checks inside a transient systemd user service with the unit's environment
#                     (no display, no terminal) — the proof that the installed service can start KiCad
#     --only kicad    just doctor, KiCad and ngspice          --only http    just the checks of the running server
set -uo pipefail
# shellcheck source=deploy/lib.sh
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib.sh"

SERVICE_ENV=0
ONLY=""
while (($# > 0)); do
	case "$1" in
		--service-env) SERVICE_ENV=1 ;;
		--only)
			ONLY="${2:-}"
			shift
			;;
		-h | --help)
			sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
			exit 0
			;;
		*) die "unknown option \"$1\" (see --help)" ;;
	esac
	shift
done
[[ -z "$ONLY" || "$ONLY" == kicad || "$ONLY" == http ]] || die "--only takes kicad or http"

NODE="$(find_node)" || die "node >= $MIN_NODE_MAJOR not found (run deploy/install.sh)"
load_env
failures=0

row() { printf '%-24s %-5s %7s  %s\n' "$1" "$2" "$3" "$4"; }
now_ms() { date +%s%3N; }

# check <name> <command...>: the command prints one line of detail; its exit status decides pass / FAIL.
# Exit status 3 is "warn": worth saying, not a failure.
check() {
	local name="$1" started detail status
	shift
	started="$(now_ms)"
	detail="$("$@" 2>&1)"
	status=$?
	local elapsed=$(($(now_ms) - started))
	local time
	time="$(printf '%d.%01d s' $((elapsed / 1000)) $((elapsed % 1000 / 100)))"
	detail="$(printf '%s' "$detail" | tail -n 1)"
	case "$status" in
		0) row "$name" "pass" "$time" "$detail" ;;
		3) row "$name" "warn" "$time" "$detail" ;;
		*)
			row "$name" "FAIL" "$time" "$detail"
			failures=$((failures + 1))
			;;
	esac
}

# ── doctor, KiCad, ngspice ──────────────────────────────────────────────────────────────────────────────────
SCRATCH="$DEPLOY_DIR/.tmp/check-host"
KICAD="$REPO/bin/kicad-cli"
BOARD="status-led-board"

# Runs a KiCad command in the scratch copy, through bin/kicad-cli as the server does; prints the lines of its
# output that match <summary>.
kicad_step() {
	local summary="$1" output found
	shift
	output="$(cd "$SCRATCH" && "$KICAD" "$@" 2>&1)" || {
		printf '%s\n' "$output" | grep -v '^[[:space:]]*$' | tail -n 3 | tr '\n' ' '
		echo
		return 1
	}
	found="$(printf '%s\n' "$output" | grep -E "$summary" | tr '\n' ',' | sed 's/,$//; s/,/, /g')"
	echo "${found:-ok}"
}

# Peak resident memory of kicad-cli for the four operations. Measured from KiCad's own Python, as the parent of
# kicad-cli: GNU time around bin/kicad-cli would see only the Flatpak launcher, not the sandboxed process.
peak_memory_check() {
	[[ -z "${EISLER_KICAD_CLI:-}" ]] || {
		echo "not measured: EISLER_KICAD_CLI is set, so KiCad's Python cannot stand in for the wrapper"
		return 3
	}
	(cd "$SCRATCH" && "$REPO/bin/kicad-python" - "$BOARD" <<'PYTHON'
import resource, subprocess, sys
board = sys.argv[1]
steps = {
    "erc": ["sch", "erc", "-o", "peak-erc.rpt", board + ".kicad_sch"],
    "drc": ["pcb", "drc", "--schematic-parity", "-o", "peak-drc.rpt", board + ".kicad_pcb"],
    "step": ["pcb", "export", "step", "--force", "-o", "peak.step", board + ".kicad_pcb"],
    "render": ["pcb", "render", "-o", "peak.png", board + ".kicad_pcb"],
}
parts = []
for name, args in steps.items():
    # ru_maxrss of RUSAGE_CHILDREN is the largest child so far, so each step runs in its own measuring child.
    code = "import resource,subprocess,sys; r=subprocess.run(sys.argv[1:],capture_output=True); print(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss); sys.exit(r.returncode)"
    done = subprocess.run([sys.executable, "-c", code, "kicad-cli", *args], capture_output=True, text=True)
    if done.returncode != 0:
        print(f"kicad-cli {name} failed under measurement")
        sys.exit(1)
    parts.append(f"{name} {int(done.stdout.strip().splitlines()[-1]) // 1024} MB")
print(", ".join(parts))
PYTHON
	)
}

doctor_check() {
	local report
	report="$(eisler doctor 2>&1)" || {
		printf '%s\n' "$report" | grep '^FAIL' | tr '\n' ' '
		echo
		return 1
	}
	if printf '%s\n' "$report" | grep -q '^Ready\.$'; then
		echo "Ready."
		return 0
	fi
	echo "ready to serve; models are not configured, so design runs are refused"
	return 3
}

kicad_version_check() {
	local version
	version="$("$KICAD" version 2>&1 | head -n 1)"
	echo "KiCad $version"
	[[ "${version%%.*}" =~ ^[0-9]+$ && "${version%%.*}" -ge 10 ]]
}

output_exists() { # output_exists <file> <command...>
	local file="$SCRATCH/$1" detail
	shift
	detail="$("$@")" || {
		echo "$detail"
		return 1
	}
	[[ -s "$file" ]] || {
		echo "KiCad reported success but wrote no $(basename "$file")"
		return 1
	}
	echo "$detail; $(($(stat -c %s "$file") / 1024)) kB"
}

ngspice_check() {
	local netlist="$SCRATCH/divider.cir" output
	printf '%s\n' "* divider" "V1 in 0 DC 10" "R1 in out 1k" "R2 out 0 1k" ".op" ".end" >"$netlist"
	output="$(ngspice -b "$netlist" 2>&1)" || {
		printf '%s\n' "$output" | tail -n 1
		return 1
	}
	printf '%s\n' "$output" | grep -qE '^[[:space:]]*out[[:space:]]+5\.0+e\+00' || {
		echo "ngspice ran but did not report v(out) = 5 V"
		return 1
	}
	echo "$(ngspice --version 2>&1 | grep -m 1 -o 'ngspice-[0-9.]*'), divider gives v(out) = 5 V"
}

kicad_checks() {
	rm -rf "$SCRATCH"
	mkdir -p "$SCRATCH"
	cp -r "$DEPLOY_DIR/demo-board/." "$SCRATCH/"
	check "doctor" doctor_check
	check "kicad version" kicad_version_check
	check "kicad erc" kicad_step 'violations' sch erc --severity-error --exit-code-violations -o erc.rpt "$BOARD.kicad_sch"
	check "kicad drc+parity" kicad_step 'violations|unconnected|parity' pcb drc --schematic-parity --severity-error --exit-code-violations -o drc.rpt "$BOARD.kicad_pcb"
	check "kicad step" output_exists "$BOARD.step" kicad_step 'created' pcb export step --force -o "$BOARD.step" "$BOARD.kicad_pcb"
	check "kicad 3d render" output_exists "$BOARD.png" kicad_step 'Successfully' pcb render -o "$BOARD.png" "$BOARD.kicad_pcb"
	check "kicad peak memory" peak_memory_check
	check "ngspice" ngspice_check
	rm -rf "$SCRATCH"
}

# ── the running server ──────────────────────────────────────────────────────────────────────────────────────
http_status() { curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@"; }

listen_check() {
	local port expected actual
	port="$(config_port)"
	expected="$(bare_urls | sed -E 's|^http://||; s|/$||' | sort | tr '\n' ' ' | sed 's/ $//')"
	actual="$(ss -ltnH "sport = :$port" | awk '{ print $4 }' | sed 's/%[^:]*//' | sort | tr '\n' ' ' | sed 's/ $//')"
	echo "listening on ${actual:-nothing}"
	[[ -n "$actual" && "$actual" == "$expected" ]] || {
		echo "listening on ${actual:-nothing}, expected exactly $expected"
		return 1
	}
}

address_check() { # address_check <base url>
	local base="$1" status health page
	status="$(http_status "$base/api/health")"
	[[ "$status" == 401 ]] || {
		echo "GET /api/health without the token answered $status, expected 401"
		return 1
	}
	status="$(http_status "$base/api/health?token=wrong")"
	[[ "$status" == 401 ]] || {
		echo "GET /api/health with a wrong token answered $status, expected 401"
		return 1
	}
	health="$(curl -s --max-time 30 -H "Authorization: Bearer $EISLER_TOKEN" "$base/api/health")"
	printf '%s' "$health" | "$NODE" -e '
		let text = "";
		process.stdin.on("data", (chunk) => (text += chunk)).on("end", () => {
			const health = JSON.parse(text);
			const major = Number((health.kicad.version ?? "0").split(".")[0]);
			if (!health.ok || !health.kicad.available || major < 10 || !health.ngspice.available) {
				console.log(`health is not ok: ${text}`);
				process.exit(1);
			}
			const models = (health.modelProblems ?? []).length > 0 ? "models not configured" : `models ${health.models}`;
			console.log(`KiCad ${health.kicad.version}, ngspice ${health.ngspice.version}, ${models}`);
		});
	' >"$SCRATCH_HTTP" 2>&1 || {
		cat "$SCRATCH_HTTP"
		return 1
	}
	page="$(curl -s --max-time 20 -H "Cookie: eisler_token=$EISLER_TOKEN" "$base/")"
	printf '%s' "$page" | grep -q '<div id="app"' || {
		echo "GET / with the token cookie did not return the built frontend"
		return 1
	}
	echo "401 without token, 200 with it: $(cat "$SCRATCH_HTTP"); frontend served"
}

http_checks() {
	if ! systemctl --user is-active --quiet "$UNIT_NAME"; then
		row "service" "FAIL" "-" "the $UNIT_NAME service is not running (deploy/eislerctl status)"
		failures=$((failures + 1))
		return
	fi
	[[ -n "${EISLER_TOKEN:-}" ]] || die "$ENV_FILE has no EISLER_TOKEN"
	SCRATCH_HTTP="$(mktemp)"
	check "listen addresses" listen_check
	local base
	while IFS= read -r base; do
		check "http ${base#http://}" address_check "$base"
	done < <(bare_urls)
	rm -f "$SCRATCH_HTTP"
}

# ── main ────────────────────────────────────────────────────────────────────────────────────────────────────
if [[ "$ONLY" != http ]]; then
	if ((SERVICE_ENV)); then
		[[ -f "$UNIT_FILE" ]] || die "$UNIT_FILE is not installed (run deploy/install.sh)"
		unit_path="$(sed -n 's/^Environment=PATH=//p' "$UNIT_FILE")"
		echo "KiCad checks inside a systemd user service (the unit's PATH and environment file):"
		systemd-run --user --wait --collect --pipe --quiet \
			-p "WorkingDirectory=$REPO" -p "EnvironmentFile=$ENV_FILE" -p "Environment=PATH=$unit_path" \
			"$DEPLOY_DIR/check-host.sh" --only kicad || failures=$((failures + 1))
	else
		row "check" "" "time" "detail"
		kicad_checks
	fi
fi
if [[ "$ONLY" != kicad ]]; then
	((SERVICE_ENV)) && echo "Server checks from this shell:"
	http_checks
fi

if ((failures > 0)); then
	echo "check-host: ${ONLY:+$ONLY checks }FAILED"
	exit 1
fi
# With --service-env --only kicad the run inside the service has already said so.
if ! ((SERVICE_ENV)) || [[ "$ONLY" != kicad ]]; then echo "check-host: ${ONLY:+$ONLY }checks passed"; fi
exit 0
