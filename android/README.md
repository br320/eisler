# Eisler for Android

A small native WebView wrapper around the Eisler web UI: Java, no AndroidX, no Kotlin, about 30 KiB.
Package `dev.eisler.android`, min SDK 29 (Android 10), target/compile SDK 34. One permission: `INTERNET`.

## Install on the phone

1. Tailscale on the phone, signed in as the same Tailscale user as the Eisler host.
2. Open `http://<host>.<tailnet>.ts.net:8081/eisler.apk` in the phone's browser (or "Get the Android app" in the web
   UI's menu), allow "install unknown apps" for the browser when Android asks, install.
3. Open Eisler. No token: the server recognises the phone through Tailscale (`docs/notes/server.md`,
   "Tailnet identity sign-in").

## What the app does

| Feature | How |
|---|---|
| Server address | default `http://<host>.<tailnet>.ts.net:8081/`; change it with a long-press on the launcher icon → "Server address", or "Change address" on the offline page |
| Cleartext | allowed only for `<host>.<tailnet>.ts.net` (generated at build time from `-PeislerHost`); WireGuard encrypts that path. Any other server needs `https://`, or a rebuild with `EISLER_APK_HOST` |
| Cookies | WebView `CookieManager`, flushed on pause and after each page; no third-party cookies |
| Back | goes back in the WebView's history, then leaves the app |
| Links | links to the server stay in the app (also `target=_blank` / `window.open`); other hosts (sign-in pages, datasheets) open in the phone's browser |
| Downloads | anything the WebView cannot show (release zips, PDFs, reports) goes to the system DownloadManager → Downloads, with the page's cookies |
| Pull to refresh | own `PullToRefreshLayout`; the page reports on each touch whether the touched content is scrolled to the top, and areas with `touch-action: none` (board, 3D viewers) never refresh |
| Offline page | when the main page cannot load: "Cannot reach Eisler — Tailscale must be on", the error, Try again, Change address |
| Theme | status and navigation bars in the web UI's surface colours, light and dark; accent `#2358C7` |
| Icon | adaptive vector icon, a chip glyph (`res/drawable/ic_launcher_foreground.xml`) |
| User agent | ends in `EislerAndroid/<version>`; the web UI hides its "Get the Android app" link when it sees it |

## Build

```sh
deploy/build-apk.sh            # → android/dist/eisler.apk, served by the server at /eisler.apk
```

Needs the Android SDK (`ANDROID_HOME`, default `~/Documents/android`: `platforms/android-34`,
`build-tools/34.0.0`) and Java 17. The Gradle wrapper fetches Gradle 8.2.1 and the Android Gradle Plugin 8.2.1 on
first use. By hand: `cd android && ./gradlew assembleRelease` (needs the keystore below).

Check a build:

```sh
BT=$ANDROID_HOME/build-tools/34.0.0
$BT/apksigner verify --print-certs android/dist/eisler.apk
$BT/aapt2 dump badging android/dist/eisler.apk | grep -E 'package|sdkVersion|uses-permission'
```

## The release key

`android/keystore/` (git-ignored, mode 700) holds `eisler-release.jks` and `keystore.properties`, which has the
password (`storePassword` = `keyPassword`, PKCS12, alias `eisler`). `deploy/build-apk.sh` creates both on first use
and never replaces them. **Back the directory up and copy it to any other checkout that builds the app**: Android
installs an update only when it is signed with the same key; with a new key the app must be uninstalled first
(which loses only the saved server address and cookies).

## Updating the app

Raise `versionCode` (and `versionName`) in `app/build.gradle`, run `deploy/build-apk.sh`, open `/eisler.apk` on the
phone again. Android refuses an APK whose `versionCode` is not higher than the installed one.

## Files

| File | Holds |
|---|---|
| `app/src/main/java/dev/eisler/android/MainActivity.java` | WebView, links, downloads, back, offline page |
| `…/PullToRefreshLayout.java` | the pull gesture and spinner |
| `…/Settings.java`, `…/SettingsActivity.java` | the server address and its screen |
| `app/build.gradle` (`writeEislerHostConfig`) | the default address and the cleartext exception, from `-PeislerHost` (`deploy/build-apk.sh` passes this machine's Tailscale name; `EISLER_APK_HOST` overrides). The repository names no host |
| `app/src/main/res/xml/shortcuts.xml` | the launcher long-press entry |

## Known limits

- Not tested on a device or emulator from here (no device attached by design; no emulator image installed). Built,
  signed and inspected with `aapt2`/`apksigner` and Android lint (0 errors; warnings left: JavaScript enabled,
  custom-view constructors, one concatenated string).
- No file upload (`<input type=file>`): the web UI has none.
- `blob:` and `data:` downloads are refused with a message; the web UI uses plain links for its files.
- The offline page shows only for failures of the main page; a server that answers with an error page is shown as is.
