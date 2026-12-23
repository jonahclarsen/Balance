#!/usr/bin/env bash
# Installs the disk image CI just built over a copy of its own app through
# Balance's real macOS update code (src-tauri/src/macos_update.rs), then
# checks that a mismatched version is refused without touching the app. Then
# updates the previous release with the patch CI just made from it.
# Usage: macos-update-test.sh path/to/Balance.app path/to/Balance.dmg VERSION
set -euo pipefail

APP="$1"
DMG="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
VERSION="$3"
WORK="$(mktemp -d)"
trap 'hdiutil detach "$WORK/Applications/.Balance-update/mount" -force >/dev/null 2>&1 || true; hdiutil detach "$WORK/old" -force >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

mkdir "$WORK/Applications"
ditto "$APP" "$WORK/Applications/Balance.app"
rustc --edition 2021 --test src-tauri/src/macos_update.rs -o "$WORK/macos-update-test"
BALANCE_UPDATE_TEST_APP="$WORK/Applications/Balance.app" \
BALANCE_UPDATE_TEST_DMG="$DMG" \
BALANCE_UPDATE_TEST_VERSION="$VERSION" \
  "$WORK/macos-update-test" --ignored --nocapture installs_a_signed_release_over_the_running_copy

PATCHES=("$DMG".from-*.patch)
if [[ ! -f "${PATCHES[0]}" ]]; then
  echo "::warning::No update patches were made, so the patched update was not tested"
  exit 0
fi
PATCH="${PATCHES[${#PATCHES[@]}-1]}"
OLD_VERSION="${PATCH##*.from-}"
OLD_VERSION="${OLD_VERSION%.patch}"
gh release download "v$OLD_VERSION" --repo "$GITHUB_REPOSITORY" --pattern "$(basename "$DMG")" --dir "$WORK"
rm -rf "$WORK/Applications/Balance.app"
hdiutil attach -quiet -nobrowse -readonly -noautoopen -mountpoint "$WORK/old" "$WORK/$(basename "$DMG")"
# As dragging it to Applications would.
ditto "$WORK/old/Balance.app" "$WORK/Applications/Balance.app"
hdiutil detach -quiet "$WORK/old" -force
src-tauri/target/release/update-patch apply "$WORK/Applications/Balance.app" "$PATCH" "$WORK/Patched.app"
BALANCE_UPDATE_TEST_APP="$WORK/Applications/Balance.app" \
BALANCE_UPDATE_TEST_PATCHED="$WORK/Patched.app" \
BALANCE_UPDATE_TEST_VERSION="$VERSION" \
  "$WORK/macos-update-test" --ignored --nocapture installs_a_release_rebuilt_from_a_patch
echo "Updated $OLD_VERSION to $VERSION with $(basename "$PATCH")"
