//! CI's side of incremental updates. `OLD` and `NEW` are two APKs or two
//! macOS app bundles.
//!
//!     update-patch create OLD NEW PATCH
//!     update-patch apply OLD PATCH NEW

use std::error::Error;
use std::fs::{self, File};
use std::path::Path;

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        ["create", old, new, patch] => {
            let (old_bytes, new_bytes) = (read(old)?, read(new)?);
            let bytes = update_patch::create(&old_bytes, &new_bytes)?;
            // Never publish a patch that doesn't rebuild the release.
            let mut rebuilt = Vec::new();
            update_patch::apply(&mut std::io::Cursor::new(old_bytes), &bytes[..], &mut rebuilt)?;
            if rebuilt != new_bytes {
                return Err("the patch does not rebuild the new release".into());
            }
            fs::write(patch, &bytes)?;
            println!("{patch}: {} bytes for {}", bytes.len(), new_bytes.len());
        }
        ["apply", old, patch, new] if Path::new(old).is_dir() => {
            update_patch::bundle::apply(Path::new(old), File::open(patch)?, Path::new(new))?
        }
        ["apply", old, patch, new] => {
            update_patch::apply(&mut File::open(old)?, File::open(patch)?, &mut File::create(new)?)?
        }
        _ => return Err("usage: update-patch create OLD NEW PATCH | apply OLD PATCH NEW".into()),
    }
    Ok(())
}

fn read(path: &str) -> std::io::Result<Vec<u8>> {
    let path = Path::new(path);
    if path.is_dir() {
        update_patch::bundle::pack(path)
    } else {
        fs::read(path)
    }
}
