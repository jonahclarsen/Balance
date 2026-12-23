//! One-tap macOS updates: puts the notarized app from a release disk image in
//! place of the running copy. As on Android, trust comes from platform signing:
//! the new app must meet the running app's own designated requirement (same
//! bundle ID and Developer ID team) and pass Gatekeeper.
//!
//! Std only, so CI can test the real install path with `rustc --test`
//! (`.github/scripts/macos-update-test.sh`).

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The `.app` bundle this executable runs from.
pub fn running_bundle() -> Result<PathBuf, String> {
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    match executable.ancestors().nth(3) {
        Some(bundle) if bundle.extension() == Some(OsStr::new("app")) => Ok(bundle.to_path_buf()),
        _ => Err("Balance isn't running from an app bundle, so it can't update itself.".into()),
    }
}

/// An empty folder beside the bundle, so the final rename stays on one volume.
/// Fails before any download when Balance can't write there.
pub fn staging_dir(bundle: &Path) -> Result<PathBuf, String> {
    let parent = bundle
        .parent()
        .ok_or("Balance isn't running from an app bundle, so it can't update itself.")?;
    let staging = parent.join(".Balance-update");
    // Left behind by an update that was interrupted.
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir(&staging).map_err(|error| {
        format!(
            "Balance can't write to {} ({error}). Move Balance to Applications, or download the update from GitHub.",
            parent.display()
        )
    })?;
    Ok(staging)
}

/// Copies Balance.app out of `dmg` and installs it: see `install_staged`.
pub fn install_dmg(bundle: &Path, dmg: &Path, staging: &Path, version: &str) -> Result<(), String> {
    let mount = staging.join("mount");
    fs::create_dir(&mount).map_err(|error| error.to_string())?;
    run(
        "hdiutil",
        &[
            OsStr::new("attach"),
            OsStr::new("-nobrowse"),
            OsStr::new("-readonly"),
            OsStr::new("-noautoopen"),
            OsStr::new("-mountpoint"),
            mount.as_os_str(),
            dmg.as_os_str(),
        ],
    )
    .map_err(|error| format!("Could not open the downloaded update: {error}"))?;
    let staged = staged_app(staging);
    // The disk image's Finder layout adds metadata `codesign --strict` rejects;
    // the signature covers file contents, not extended attributes.
    let copied = run(
        "ditto",
        &[
            OsStr::new("--norsrc"),
            OsStr::new("--noextattr"),
            OsStr::new("--noacl"),
            mount.join("Balance.app").as_os_str(),
            staged.as_os_str(),
        ],
    );
    let _ = run(
        "hdiutil",
        &[OsStr::new("detach"), mount.as_os_str(), OsStr::new("-force")],
    );
    copied.map_err(|error| format!("Could not unpack the downloaded update: {error}"))?;
    install_staged(bundle, staging, version)
}

/// Where the new app goes before `install_staged`.
pub fn staged_app(staging: &Path) -> PathBuf {
    staging.join("Balance.app")
}

/// Checks the staged app and swaps it in for `bundle`. The running process
/// keeps working from the replaced files until it restarts. The caller deletes
/// `staging`, which ends up holding the old app.
pub fn install_staged(bundle: &Path, staging: &Path, version: &str) -> Result<(), String> {
    let staged = staged_app(staging);
    verify(&staged, &designated_requirement(bundle)?, version)?;

    let old = staging.join("Balance-old.app");
    fs::rename(bundle, &old)
        .map_err(|error| format!("Could not move the current Balance aside: {error}"))?;
    if let Err(error) = fs::rename(&staged, bundle) {
        let _ = fs::rename(&old, bundle);
        return Err(format!("Could not put the update in place: {error}"));
    }
    Ok(())
}

/// The running app's designated requirement. Ad-hoc builds have none worth
/// trusting, so they can't update themselves.
fn designated_requirement(bundle: &Path) -> Result<String, String> {
    let output = Command::new("codesign")
        .args(["-d", "-r-"])
        .arg(bundle)
        .output()
        .map_err(|error| error.to_string())?;
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    text.lines()
        .find_map(|line| line.trim().strip_prefix("designated => "))
        .filter(|requirement| requirement.contains("anchor apple generic"))
        .map(str::to_owned)
        .ok_or_else(|| {
            "This copy of Balance isn't signed with a Developer ID, so it can't update itself. Download the update from GitHub."
                .into()
        })
}

fn verify(app: &Path, requirement: &str, version: &str) -> Result<(), String> {
    let found = run(
        "/usr/libexec/PlistBuddy",
        &[
            OsStr::new("-c"),
            OsStr::new("Print :CFBundleShortVersionString"),
            app.join("Contents/Info.plist").as_os_str(),
        ],
    )
    .map_err(|error| format!("Could not read the downloaded update's version: {error}"))?;
    if found.trim() != version {
        return Err(format!(
            "The downloaded update is version {}, not {version}.",
            found.trim()
        ));
    }
    let requirement = format!("={requirement}");
    run(
        "codesign",
        &[
            OsStr::new("--verify"),
            OsStr::new("--deep"),
            OsStr::new("--strict"),
            OsStr::new("-R"),
            OsStr::new(&requirement),
            app.as_os_str(),
        ],
    )
    .map_err(|error| format!("The downloaded update isn't signed by Balance's developer: {error}"))?;
    run(
        "spctl",
        &[
            OsStr::new("--assess"),
            OsStr::new("--type"),
            OsStr::new("execute"),
            app.as_os_str(),
        ],
    )
    .map_err(|error| format!("macOS rejected the downloaded update: {error}"))?;
    Ok(())
}

fn run(program: &str, args: &[&OsStr]) -> Result<String, String> {
    let output = Command::new(program)
        .args(args)
        .output()
        .map_err(|error| format!("{program}: {error}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(format!(
            "{program} failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

/// Run by `.github/scripts/macos-update-test.sh` against the signed,
/// notarized app CI just built; never against an installed copy.
#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::MetadataExt;

    fn env(name: &str) -> PathBuf {
        PathBuf::from(std::env::var_os(name).unwrap_or_else(|| panic!("{name} is not set")))
    }

    fn executable_inode(bundle: &Path) -> u64 {
        fs::metadata(bundle.join("Contents/MacOS/Balance")).unwrap().ino()
    }

    #[test]
    #[ignore = "needs a signed Balance disk image"]
    fn installs_a_signed_release_over_the_running_copy() {
        let bundle = env("BALANCE_UPDATE_TEST_APP");
        let dmg = env("BALANCE_UPDATE_TEST_DMG");
        let version = std::env::var("BALANCE_UPDATE_TEST_VERSION").unwrap();
        let before = executable_inode(&bundle);

        let staging = staging_dir(&bundle).unwrap();
        let wrong = install_dmg(&bundle, &dmg, &staging, "0.0.0");
        fs::remove_dir_all(&staging).unwrap();
        assert!(wrong.unwrap_err().contains("not 0.0.0"));
        assert_eq!(executable_inode(&bundle), before, "a rejected update must leave the app alone");

        let staging = staging_dir(&bundle).unwrap();
        install_dmg(&bundle, &dmg, &staging, &version).unwrap();
        fs::remove_dir_all(&staging).unwrap();
        assert_ne!(executable_inode(&bundle), before, "the app was not replaced");
        run(
            "codesign",
            &[OsStr::new("--verify"), OsStr::new("--deep"), OsStr::new("--strict"), bundle.as_os_str()],
        )
        .unwrap();
    }

    /// The script puts an earlier release at `bundle` and the app that
    /// `update-patch` rebuilt from it at `BALANCE_UPDATE_TEST_PATCHED`.
    #[test]
    #[ignore = "needs a signed Balance rebuilt from a patch"]
    fn installs_a_release_rebuilt_from_a_patch() {
        let bundle = env("BALANCE_UPDATE_TEST_APP");
        let version = std::env::var("BALANCE_UPDATE_TEST_VERSION").unwrap();
        let before = executable_inode(&bundle);

        let staging = staging_dir(&bundle).unwrap();
        fs::rename(env("BALANCE_UPDATE_TEST_PATCHED"), staged_app(&staging)).unwrap();
        install_staged(&bundle, &staging, &version).unwrap();
        fs::remove_dir_all(&staging).unwrap();
        assert_ne!(executable_inode(&bundle), before, "the app was not replaced");
    }
}
