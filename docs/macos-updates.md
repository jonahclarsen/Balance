# macOS in-app updates

On Apple silicon Macs, the update banner and Settings → About install a newer
release in place, then restart Balance on it. Android's flow is in
[android-signing.md](android-signing.md#in-app-updates).

- `check_for_update` offers a Mac update only once the release has
  `Balance-macos-arm64.dmg`; nightly releases publish with the APK and attach
  the Mac app later.
- `install_update` saves pending changes, downloads that disk image into
  `.Balance-update` beside the running app, copies `Balance.app` out of it and
  swaps it in. `request_restart` then reopens Balance from the new bundle.
- Trust comes from Apple signing, as on Android: the new app must have the
  expected version, meet the running app's designated requirement (bundle ID
  and Developer ID team) and pass `spctl`. Ad-hoc builds, such as local
  `tauri build` output, refuse to update themselves.
- It needs write access to the folder holding Balance. A copy macOS runs from
  a read-only location (for example, straight from the disk image) shows the
  error and keeps running.

The code is `src-tauri/src/macos_update.rs`. It is std-only so the macOS
release workflow can run its ignored test with plain `rustc --test`:
`.github/scripts/macos-update-test.sh` installs the disk image CI just built
over a copy of the same app and checks that a wrong version is refused. It
never touches an installed copy.
