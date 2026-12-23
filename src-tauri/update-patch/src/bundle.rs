//! Lays a macOS app bundle out as one run of bytes, so a single patch covers
//! every file in it. Only names, contents, links and the executable bit count;
//! those are what the code signature covers.

use std::fs;
use std::io::{self, ErrorKind, Read};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Component, Path, PathBuf};

const FILE: u8 = b'f';
const EXECUTABLE: u8 = b'x';
const LINK: u8 = b'l';

/// The same bundle always gives the same bytes, wherever it is installed.
pub fn pack(bundle: &Path) -> io::Result<Vec<u8>> {
    let mut paths = Vec::new();
    collect(bundle, &mut paths)?;
    paths.sort();
    let mut packed = Vec::new();
    for path in paths {
        let metadata = fs::symlink_metadata(&path)?;
        let (kind, contents) = if metadata.is_symlink() {
            (LINK, fs::read_link(&path)?.into_os_string().into_vec())
        } else if metadata.permissions().mode() & 0o100 != 0 {
            (EXECUTABLE, fs::read(&path)?)
        } else {
            (FILE, fs::read(&path)?)
        };
        let name = path.strip_prefix(bundle).unwrap().as_os_str().as_bytes();
        packed.push(kind);
        for field in [name, &contents] {
            packed.extend_from_slice(&(field.len() as u64).to_le_bytes());
            packed.extend_from_slice(field);
        }
    }
    Ok(packed)
}

fn collect(directory: &Path, paths: &mut Vec<PathBuf>) -> io::Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            collect(&entry.path(), paths)?;
        } else {
            paths.push(entry.path());
        }
    }
    Ok(())
}

/// Writes a packed bundle to `bundle`, which must not exist yet.
pub fn unpack(mut packed: &[u8], bundle: &Path) -> io::Result<()> {
    fs::create_dir(bundle)?;
    while !packed.is_empty() {
        let mut kind = [0];
        packed.read_exact(&mut kind)?;
        let name = PathBuf::from(std::ffi::OsString::from_vec(field(&mut packed)?.to_vec()));
        let contents = field(&mut packed)?;
        if !name.components().all(|part| matches!(part, Component::Normal(_))) {
            return Err(ErrorKind::InvalidData.into());
        }
        let path = bundle.join(name);
        fs::create_dir_all(path.parent().ok_or(ErrorKind::InvalidData)?)?;
        if kind[0] == LINK {
            symlink(std::ffi::OsStr::from_bytes(contents), &path)?;
            continue;
        }
        fs::write(&path, contents)?;
        let mode = if kind[0] == EXECUTABLE { 0o755 } else { 0o644 };
        fs::set_permissions(&path, fs::Permissions::from_mode(mode))?;
    }
    Ok(())
}

fn field<'a>(packed: &mut &'a [u8]) -> io::Result<&'a [u8]> {
    let mut length = [0; 8];
    packed.read_exact(&mut length)?;
    let length = usize::try_from(u64::from_le_bytes(length)).map_err(|_| ErrorKind::InvalidData)?;
    if length > packed.len() {
        return Err(ErrorKind::UnexpectedEof.into());
    }
    let (field, rest) = packed.split_at(length);
    *packed = rest;
    Ok(field)
}

/// Rebuilds the new app at `new` from the installed app and a patch.
pub fn apply(old: &Path, patch: impl Read, new: &Path) -> io::Result<()> {
    let mut packed = Vec::new();
    crate::apply(&mut io::Cursor::new(pack(old)?), patch, &mut packed)?;
    unpack(&packed, new)
}

#[cfg(all(test, feature = "create"))]
mod tests {
    use super::*;

    #[test]
    fn patches_a_bundle_keeping_links_and_executable_bits() {
        let root = std::env::temp_dir().join(format!("balance-update-patch-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let [old, new, rebuilt] = ["old.app", "new.app", "rebuilt.app"].map(|name| root.join(name));
        for (app, version) in [(&old, "1"), (&new, "2")] {
            let programs = app.join("Contents/MacOS");
            fs::create_dir_all(&programs).unwrap();
            fs::write(programs.join("Balance"), version.repeat(5_000)).unwrap();
            fs::set_permissions(programs.join("Balance"), fs::Permissions::from_mode(0o755)).unwrap();
            fs::write(app.join("Contents/Info.plist"), version).unwrap();
            symlink("MacOS/Balance", app.join("Contents/Current")).unwrap();
        }
        fs::write(old.join("Contents/Removed"), "old").unwrap();
        fs::write(new.join("Contents/Added"), "new").unwrap();

        let patch = crate::create(&pack(&old).unwrap(), &pack(&new).unwrap()).unwrap();
        apply(&old, &patch[..], &rebuilt).unwrap();

        assert!(pack(&rebuilt).unwrap() == pack(&new).unwrap());
        assert!(!rebuilt.join("Contents/Removed").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn refuses_to_write_outside_the_bundle() {
        let mut packed = vec![FILE];
        for field in [&b"../escaped"[..], b"x"] {
            packed.extend_from_slice(&(field.len() as u64).to_le_bytes());
            packed.extend_from_slice(field);
        }
        let app = std::env::temp_dir().join(format!("balance-update-escape-{}.app", std::process::id()));
        let _ = fs::remove_dir_all(&app);
        assert!(unpack(&packed, &app).is_err());
        assert!(!app.with_file_name("escaped").exists());
        fs::remove_dir_all(&app).unwrap();
    }
}
