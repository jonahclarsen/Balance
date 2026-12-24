#!/usr/bin/env bash
# Checks the Mac bridge against synthetic apps: browser return, quiz closing and late links.
# It brings windows forward, so run it on CI rather than a desktop in use.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
fixtures="$repo/.github/scripts/fixtures/situate"
work="$(mktemp -d)"
trap 'pkill -f "$work/" || true; rm -rf "$work"' EXIT
# Record quiz links instead of opening them in an installed Balance.
sed 's/NSWorkspace.shared.open(quiz)/harnessOpened.append(quiz.absoluteString)/' "$repo/src-tauri/macos/SituateBridge.swift" > "$work/Bridge.swift"
grep -q harnessOpened "$work/Bridge.swift"
swiftc -parse-as-library "$fixtures/BridgeStubApp.swift" -o "$work/stub"
swiftc -parse-as-library "$fixtures/BridgeTest.swift" "$work/Bridge.swift" -o "$work/test"
make_app() {
  mkdir -p "$work/$1.app/Contents/MacOS"
  cp "$work/$3" "$work/$1.app/Contents/MacOS/$1"
  /usr/libexec/PlistBuddy -c "Add CFBundleIdentifier string $2" -c "Add CFBundleExecutable string $1" \
    -c "Add CFBundleName string $1" -c 'Add CFBundlePackageType string APPL' "$work/$1.app/Contents/Info.plist" >/dev/null
  codesign -s - "$work/$1.app"
}
make_app Browser com.brave.Browser.synthetic stub
make_app Blocked test.synthetic.blocked stub
make_app BridgeTest test.synthetic.bridge test
touch "$work/out" "$work/err"
open -n --stdout "$work/out" --stderr "$work/err" "$work/BridgeTest.app" --args "$work"
for _ in $(seq 90); do grep -q '^DONE' "$work/out" && break; sleep 1; done
cat "$work/out" "$work/err"
grep -q '^DONE' "$work/out" && ! grep -q '^FAIL' "$work/out"
