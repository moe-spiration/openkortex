---
title: Install the apps
description: Get the Windows app, the Android app and the browser extension, and connect each of them to your server.
---

# Install the apps

The apps come from the [releases](https://github.com/moe-spiration/openkortex/releases) of the repository.
None of them has a built-in server: each one asks for the address of yours on first start. Use the same
address you gave `init.mjs` (see [Self-hosting](index.md)).

## Web app

Nothing to install: open your server's address in a browser. On https (or localhost) the browser can also
install it as an app.

## Windows app

1. Download `OpenKortex_<version>_x64-setup.exe` and run it. The installer is not signed yet, so Windows
   SmartScreen asks once (*More info*, *Run anyway*).
2. On first start the settings window asks for your server address and checks it.
3. Connect your account: in the web app open Settings, Connectors, and choose *Connect Windows app*. The
   browser hands a token to the app through a `kortex://` link; confirm it in the app. You can also paste a
   personal token or sign in with email and password in the app.
4. Optional: choose a vault folder (Settings, Vault folder) to keep a Markdown copy on the PC.

## Android app

1. Download `OpenKortex_<version>_android.apk` on the phone and open it. Android asks once to allow
   installs from that source.
2. Enter your server address, then sign in with your email and password.
3. Optional: add the widgets to the home screen.

There are no store listings. Updates of the app's JavaScript arrive over the air for builds that are set up
for it; a new native version comes as a new APK.

## Browser extension

1. Download the extension zip and unpack it.
2. Chrome or Edge: open `chrome://extensions`, turn on *Developer mode*, choose *Load unpacked* and select
   the unpacked folder. For Firefox, build it from source (`pnpm --filter @kortex/extension build:firefox`)
   and load it from `about:debugging`.
3. The options page opens by itself. Enter your server address (the browser asks for access to it).
4. In the web app create a personal token (Settings, Connectors, Personal API tokens), paste it into the
   options page and click *Test connection*. The options page then shows *Live*.

Until a token is set, the extension stays in a local mode and nothing leaves the browser.

## Verify a download

Every release carries a `SHA256SUMS` file. Compare the checksum of what you downloaded with it, for example
with `sha256sum` on Linux, `shasum -a 256` on macOS or `Get-FileHash` in PowerShell.
