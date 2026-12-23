#!/usr/bin/env bash
# Makes the small patches Balance's updater downloads instead of a full
# release: one from each of the last few releases to the build in NEW.
# NEW is the signed APK, or on macOS the notarized Balance.app.
# Usage: make-update-patches.sh ASSET NEW OUTPUT_DIR
#   ASSET is the release file the patches stand in for (balance-arm64.apk or
#   Balance-macos-arm64.dmg).
set -euo pipefail

: "${GITHUB_REPOSITORY:?}"
ASSET="$1"
NEW="$2"
OUT="$3"
# Someone further behind downloads the full release.
KEEP=5

cargo build --release --locked --manifest-path src-tauri/Cargo.toml \
  -p update-patch --features create
TOOL=src-tauri/target/release/update-patch
mkdir -p "$OUT"
WORK="$(mktemp -d)"
trap 'hdiutil detach "$WORK/mount" -force >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

TAGS="$(gh release list --repo "$GITHUB_REPOSITORY" --exclude-drafts --exclude-pre-releases \
  --limit 20 --json tagName --jq '.[].tagName')"
made=0
for tag in $TAGS; do
  # A rerun can find its own release already published.
  [[ "$tag" == "${GITHUB_REF_NAME:-}" ]] && continue
  # Nightly releases can lack a Mac app.
  gh release download "$tag" --repo "$GITHUB_REPOSITORY" --pattern "$ASSET" \
    --dir "$WORK" --clobber || continue
  # Balance asks for this name: see asset_name in src-tauri/update-patch.
  patch="$OUT/$ASSET.from-${tag#v}.patch"
  if [[ "$ASSET" == *.dmg ]]; then
    hdiutil attach -quiet -nobrowse -readonly -noautoopen -mountpoint "$WORK/mount" "$WORK/$ASSET"
    "$TOOL" create "$WORK/mount/Balance.app" "$NEW" "$patch"
    hdiutil detach -quiet "$WORK/mount" -force
  else
    "$TOOL" create "$WORK/$ASSET" "$NEW" "$patch"
  fi
  made=$((made + 1))
  [[ "$made" == "$KEEP" ]] && break
done
echo "Made $made update patches for $ASSET"
