#!/usr/bin/env bash
# Installs the disk image CI just built over a copy of its own app through
# Balance's real macOS update code (src-tauri/src/macos_update.rs), then
# checks that a mismatched version is refused without touching the app.
# Usage: macos-update-test.sh path/to/Balance.app path/to/Balance.dmg VERSION
set -euo pipefail

APP="$1"
DMG="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
VERSION="$3"
WORK="$(mktemp -d)"
trap 'hdiutil detach "$WORK/Applications/.Balance-update/mount" -force >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

mkdir "$WORK/Applications"
ditto "$APP" "$WORK/Applications/Balance.app"
rustc --edition 2021 --test src-tauri/src/macos_update.rs -o "$WORK/macos-update-test"
BALANCE_UPDATE_TEST_APP="$WORK/Applications/Balance.app" \
BALANCE_UPDATE_TEST_DMG="$DMG" \
BALANCE_UPDATE_TEST_VERSION="$VERSION" \
  "$WORK/macos-update-test" --ignored --nocapture
