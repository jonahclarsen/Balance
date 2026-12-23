//! Small patches that turn one Balance release into the next.
//!
//! A patch is a zstd stream holding the new release's SHA-256, then a bsdiff
//! body. The hash proves the result is byte for byte the published release, so
//! callers can fall back to the full download on any error. Trust still comes
//! from platform signing, exactly as for a full download.

use sha2::{Digest, Sha256};
use std::io::{self, ErrorKind, Read, Seek, SeekFrom, Write};

#[cfg(unix)]
pub mod bundle;

/// The release asset that updates `asset` from `installed_version`.
/// CI names patches the same way in `.github/scripts/make-update-patches.sh`.
pub fn asset_name(asset: &str, installed_version: &str) -> String {
    format!("{asset}.from-{installed_version}.patch")
}

/// Rebuilds the new release from `old`. Streams, so a phone never holds a whole
/// APK in memory. On error, `new` holds incomplete output to throw away.
pub fn apply(
    old: &mut (impl Read + Seek),
    patch: impl Read,
    new: &mut impl Write,
) -> io::Result<()> {
    let mut patch = zstd::Decoder::new(patch)?;
    let mut expected = [0; 32];
    patch.read_exact(&mut expected)?;

    let mut hash = Sha256::new();
    let mut old_position = 0_i64;
    let mut buffer = vec![0; 64 * 1024];
    let mut old_buffer = vec![0; 64 * 1024];
    let mut control = [0; 24];
    while read_control(&mut patch, &mut control)? {
        // Bytes to add to the old file's, bytes to copy as they are, then how
        // far to move in the old file.
        let mut mixed = u64::from_le_bytes(control[..8].try_into().unwrap());
        let mut copied = u64::from_le_bytes(control[8..16].try_into().unwrap());
        let seek = sign_magnitude(u64::from_le_bytes(control[16..].try_into().unwrap()));

        old.seek(SeekFrom::Start(
            u64::try_from(old_position).map_err(|_| ErrorKind::InvalidData)?,
        ))?;
        old_position = i64::try_from(mixed)
            .ok()
            .and_then(|mixed| old_position.checked_add(mixed)?.checked_add(seek))
            .ok_or(ErrorKind::InvalidData)?;
        while mixed > 0 {
            let length = mixed.min(buffer.len() as u64) as usize;
            patch.read_exact(&mut buffer[..length])?;
            old.read_exact(&mut old_buffer[..length])?;
            for (byte, old_byte) in buffer[..length].iter_mut().zip(&old_buffer[..length]) {
                *byte = byte.wrapping_add(*old_byte);
            }
            hash.update(&buffer[..length]);
            new.write_all(&buffer[..length])?;
            mixed -= length as u64;
        }
        while copied > 0 {
            let length = copied.min(buffer.len() as u64) as usize;
            patch.read_exact(&mut buffer[..length])?;
            hash.update(&buffer[..length]);
            new.write_all(&buffer[..length])?;
            copied -= length as u64;
        }
    }
    new.flush()?;
    if hash.finalize()[..] != expected {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            "the patched update doesn't match the release",
        ));
    }
    Ok(())
}

/// False at the end of the patch.
fn read_control(patch: &mut impl Read, control: &mut [u8; 24]) -> io::Result<bool> {
    if patch.read(&mut control[..1])? == 0 {
        return Ok(false);
    }
    patch.read_exact(&mut control[1..])?;
    Ok(true)
}

/// bsdiff stores signed numbers as a sign bit and a magnitude.
fn sign_magnitude(value: u64) -> i64 {
    let magnitude = (value & !(1 << 63)) as i64;
    if value >> 63 == 1 {
        -magnitude
    } else {
        magnitude
    }
}

#[cfg(feature = "create")]
pub fn create(old: &[u8], new: &[u8]) -> io::Result<Vec<u8>> {
    let mut patch = zstd::Encoder::new(Vec::new(), 19)?;
    patch.write_all(&Sha256::digest(new))?;
    if old == new {
        // The updater's CI test patches its own large debug APK to itself.
        patch.write_all(&(new.len() as u64).to_le_bytes())?;
        patch.write_all(&[0; 16])?;
        io::copy(&mut io::repeat(0).take(new.len() as u64), &mut patch)?;
    } else {
        bsdiff::diff(old, new, &mut patch)?;
    }
    patch.finish()
}

#[cfg(all(test, feature = "create"))]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn release(seed: u32) -> Vec<u8> {
        let mut value = seed;
        (0..300_000)
            .map(|_| {
                value = value.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (value >> 24) as u8
            })
            .collect()
    }

    fn patched(old: &[u8], patch: &[u8]) -> io::Result<Vec<u8>> {
        let mut new = Vec::new();
        apply(&mut Cursor::new(old), patch, &mut new).map(|()| new)
    }

    #[test]
    fn rebuilds_moved_changed_and_new_bytes_from_a_small_patch() {
        let old = release(1);
        let mut new = old[200_000..].to_vec();
        new.extend_from_slice(b"new code");
        new.extend_from_slice(&old[..200_000]);
        for index in (0..new.len()).step_by(5_000) {
            new[index] = new[index].wrapping_add(3);
        }
        let patch = create(&old, &new).unwrap();
        assert!(patch.len() < new.len() / 20, "patch is {} bytes", patch.len());
        assert!(patched(&old, &patch).unwrap() == new);
    }

    #[test]
    fn rebuilds_an_identical_release() {
        let old = release(1);
        let patch = create(&old, &old).unwrap();
        assert!(patch.len() < 200);
        assert!(patched(&old, &patch).unwrap() == old);
    }

    #[test]
    fn refuses_a_different_base_and_damaged_patches() {
        let old = release(1);
        let mut new = old.clone();
        new[1_000] ^= 1;
        let patch = create(&old, &new).unwrap();

        let mut other = old.clone();
        other[2_000] ^= 1;
        assert!(patched(&other, &patch).is_err());
        assert!(patched(&old[..100_000], &patch).is_err());
        assert!(patched(&old, &patch[..patch.len() / 2]).is_err());
        assert!(patched(&old, b"Not Found").is_err());
    }
}
