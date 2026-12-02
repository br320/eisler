#!/usr/bin/env bash
# Builds the signed Android app into android/dist/eisler.apk, which the server offers at /eisler.apk.
# Creates the release key in android/keystore/ on first use (git-ignored: back it up; an app signed with another
# key cannot update the installed one). Safe to run again: the key is kept and Gradle rebuilds only what changed.
#
#   deploy/build-apk.sh [--if-sdk]
#     --if-sdk   exit 0 with a note when the Android SDK or Java 17+ is missing (install.sh uses it)
#
# Environment: EISLER_APK_HOST (default: this machine's Tailscale name), EISLER_APK_PORT (default 8081),
# ANDROID_HOME (default: ~/Documents/android, then ~/Android/Sdk), JAVA_HOME (default: java on PATH).
set -euo pipefail
# shellcheck source=deploy/lib.sh
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib.sh"

IF_SDK=0
case "${1:-}" in
	"") ;;
	--if-sdk) IF_SDK=1 ;;
	-h | --help)
		sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
		exit 0
		;;
	*) die "unknown option \"$1\" (see --help)" ;;
esac

ANDROID_DIR="$REPO/android"
KEYSTORE_DIR="$ANDROID_DIR/keystore"
KEYSTORE_PROPS="$KEYSTORE_DIR/keystore.properties"
KEYSTORE_FILE="eisler-release.jks"
KEY_ALIAS="eisler"
OUT="$ANDROID_DIR/dist/eisler.apk"
BUILT="$ANDROID_DIR/app/build/outputs/apk/release/app-release.apk"
BUILD_TOOLS_VERSION="34.0.0"

missing() {
	if ((IF_SDK)); then
		echo "Android app not built: $* (deploy/build-apk.sh builds it once that is fixed)"
		exit 0
	fi
	die "$*"
}

find_sdk() {
	local candidate
	for candidate in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$HOME/Documents/android" "$HOME/Android/Sdk"; do
		if [[ -n "$candidate" && -d "$candidate/platforms/android-34" && -d "$candidate/build-tools/$BUILD_TOOLS_VERSION" ]]; then
			echo "$candidate"
			return 0
		fi
	done
	return 1
}

java_major() {
	"$1" -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.specification.version = \([0-9]*\).*/\1/p'
}

[[ -d "$ANDROID_DIR" ]] || die "$ANDROID_DIR is missing"
SDK="$(find_sdk)" || missing "no Android SDK with platforms/android-34 and build-tools/$BUILD_TOOLS_VERSION (set ANDROID_HOME)"
export ANDROID_HOME="$SDK"
JAVA_BIN="${JAVA_HOME:+$JAVA_HOME/bin/}java"
command -v "$JAVA_BIN" >/dev/null 2>&1 || missing "no java (install JDK 17 or set JAVA_HOME)"
(("$(java_major "$JAVA_BIN")" >= 17)) || missing "$JAVA_BIN is older than Java 17"
KEYTOOL="$(dirname "$(readlink -f "$(command -v "$JAVA_BIN")")")/keytool"
APKSIGNER="$SDK/build-tools/$BUILD_TOOLS_VERSION/apksigner"

# ── the release key, once ───────────────────────────────────────────────────────────────────────────────────
if [[ ! -f "$KEYSTORE_PROPS" ]]; then
	[[ ! -e "$KEYSTORE_DIR/$KEYSTORE_FILE" ]] || die "$KEYSTORE_DIR/$KEYSTORE_FILE exists but keystore.properties (its password) does not: restore it from your backup"
	mkdir -p "$KEYSTORE_DIR"
	chmod 700 "$KEYSTORE_DIR"
	password="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
	# PKCS12 has one password for the store and the key.
	"$KEYTOOL" -genkeypair -noprompt -keystore "$KEYSTORE_DIR/$KEYSTORE_FILE" -storetype PKCS12 \
		-storepass "$password" -keypass "$password" -alias "$KEY_ALIAS" -keyalg RSA -keysize 3072 -validity 10000 \
		-dname "CN=Eisler" >/dev/null
	(umask 077 && cat >"$KEYSTORE_PROPS") <<EOF
# Release signing key of the Eisler Android app (deploy/build-apk.sh). Keep this file and $KEYSTORE_FILE together
# and backed up: updates of the installed app must be signed with the same key.
storeFile=$KEYSTORE_FILE
storePassword=$password
keyAlias=$KEY_ALIAS
keyPassword=$password
EOF
	chmod 600 "$KEYSTORE_DIR/$KEYSTORE_FILE" "$KEYSTORE_PROPS"
	echo "Created the release key: $KEYSTORE_DIR (password in keystore.properties). Back up that directory."
fi

# ── the server the app opens: this machine on the tailnet ───────────────────────────────────────────────────
HOST="${EISLER_APK_HOST:-}"
if [[ -z "$HOST" ]] && command -v tailscale >/dev/null 2>&1; then
	HOST="$(tailscale status --json --peers=false 2>/dev/null | sed -n 's/^ *"DNSName": *"\([^"]*\)".*/\1/p' | head -1)"
	HOST="${HOST%.}"
fi
[[ -n "$HOST" ]] || missing "no server host: Tailscale did not give this machine's name (set EISLER_APK_HOST)"
PORT="${EISLER_APK_PORT:-8081}"

# ── build, check, publish ───────────────────────────────────────────────────────────────────────────────────
echo "Building the Android app (Gradle; the first run downloads Gradle and the Android plugin)"
(cd "$ANDROID_DIR" && ./gradlew --no-daemon --console=plain -q assembleRelease -PeislerHost="$HOST" -PeislerPort="$PORT")
[[ -f "$BUILT" ]] || die "Gradle finished but $BUILT is missing"
"$APKSIGNER" verify "$BUILT" >/dev/null || die "$BUILT does not pass apksigner verify"

mkdir -p "$(dirname "$OUT")"
if ! cmp -s "$BUILT" "$OUT"; then
	cp "$BUILT" "$OUT.new"
	mv "$OUT.new" "$OUT"
fi
echo "Android app: $OUT ($(du -k "$OUT" | cut -f1) KiB), served at /eisler.apk; opens http://$HOST:$PORT/"
