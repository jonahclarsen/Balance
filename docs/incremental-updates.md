# Incremental updates

Updating from a recent release downloads a patch of a few megabytes instead of
the whole app. v0.6.105 to v0.6.106 took 2.8 MB instead of 42 MB on Android and
1.2 MB instead of 26 MB on macOS.

- Each release carries patches from the five releases before it, named
  `<asset>.from-<version>.patch`. `.github/scripts/make-update-patches.sh` makes
  them in the Android and macOS release builds. If that step fails, the release
  still publishes and updates download in full.
- The updater asks for the patch from its own version. If there is none, or
  anything about it fails, it downloads the full APK or disk image.
- A patch holds the SHA-256 of the file it rebuilds, so the result is byte for
  byte the published release or it is thrown away. Android's installer and the
  macOS signature checks then treat it like a full download.
- The macOS patch covers the files inside `Balance.app`, not the disk image,
  whose compression hides what stayed the same.

The format (bsdiff inside zstd) and the command-line tool are in
`src-tauri/update-patch`. The app only applies patches; the `create` feature
adds making them. A change to the format must keep released versions working:
give new patches a new file name, and older versions fall back to the full
download.
