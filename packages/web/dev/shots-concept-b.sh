#!/bin/bash
# The polished concept B screenshots (docs/concepts/b/polished/): desktop 1440x900 and phone 390x844, light and dark.
# Needs three Vite dev servers (no build): real data through the read-only snapshot server, the same with the
# gate shown open, and the mock backend:
#   node dev/serve-snapshot.ts --port 8093 &
#   node dev/serve-snapshot.ts --port 8094 --gate-open --workspace <copy without gate/decision.json> &
#   EISLER_SERVER=http://127.0.0.1:8093 npx vite --port 5190 & EISLER_SERVER=http://127.0.0.1:8094 npx vite --port 5192 &
#   npx vite --mode mock --port 5191 &
# then: dev/shots-concept-b.sh [out-dir]
set -u
cd "$(dirname "$0")/.."
out=${1:-docs/concepts/b/polished}
S=/projects/usb-pd-source
K=$S/stages/concept%3Amechanics-thermal
REAL=(1-overview=$S 2-stage-summary=$K 3-stage-checks=$K/checks 4-stage-reviews=$K/reviews?round=4 5-stage-conversation=$K/conversation
	6-analysis=$S/analyses/mt-thermal 7-analyses=$S/analyses 8-live=$S/live 9-artifacts=$S/artifacts 10-artifact=$S/artifacts/concept/mechanics-thermal/proposal.md
	11-decisions=$S/decisions 12-metrics=$S/metrics 13-feedback=$S/feedback 14-library=/library 15-projects=/)
GATE=(20-gate-open=$S/gate 21-gate-change=$S/gate)
MOCK=(30-models=/models 31-report=/projects/usb-pd-source/report 32-live-running=/projects/usb-pd-source/live 33-projects=/ 34-gate-mock=/projects/bench-supply/gate)
PHONE_ONLY=(40-more=$S)
shoot() { # url device theme dir routes...
	local url=$1 device=$2 theme=$3 dir=$4; shift 4
	node dev/check-app.mjs --url "$url" --device "$device" --scale "$([ "$device" = phone ] && echo 2 || echo 1)" --theme "$theme" --wait 4500 \
		--steps dev/flows-concept-b.mjs --out "$dir" "$@" | grep -v '^ok'
}
for theme in light dark; do
	for device in desktop phone; do
		dir=$out/$device
		shoot http://127.0.0.1:5190 $device $theme $dir "${REAL[@]}"
		shoot http://127.0.0.1:5192 $device $theme $dir "${GATE[@]}"
		shoot http://127.0.0.1:5191 $device $theme $dir "${MOCK[@]}"
	done
	shoot http://127.0.0.1:5190 phone $theme $out/phone "${PHONE_ONLY[@]}"
done
rm -rf "$out"/*/profile-*
