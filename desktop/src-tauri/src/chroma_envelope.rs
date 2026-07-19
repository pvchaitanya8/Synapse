use std::{
    fs::{self, OpenOptions},
    io::{Cursor, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hkdf::Hkdf;
use rand::{rngs::OsRng, TryRngCore};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use tar::{Archive, Builder};
use walkdir::WalkDir;
use zeroize::Zeroize;

use crate::error::{AppError, AppResult};

const CHROMA_NONCE_LEN: usize = 12;
const CHROMA_KEY_LEN: usize = 32;
const CHROMA_SALT: &[u8] = b"chromadb_enc";
const CHROMA_INFO: &[u8] = b"synapse_chroma_v1";

#[derive(Debug, Serialize, Deserialize)]
struct ChromaArchiveBlob {
    version: u32,
    nonce: String,
    ciphertext: String,
}

pub fn unlock_chroma(app_data_dir: &Path, vault_id: &str, dek: &[u8]) -> AppResult<PathBuf> {
    let archive_path = chroma_archive_path(app_data_dir, vault_id);
    let temp_dir = chroma_temp_dir(app_data_dir, vault_id);
    fs::create_dir_all(chroma_archive_root(app_data_dir))?;
    fs::create_dir_all(chroma_temp_root(app_data_dir))?;

    if temp_dir.exists() {
        secure_delete_dir(&temp_dir)?;
    }
    fs::create_dir_all(&temp_dir)?;

    if !archive_path.exists() {
        return Ok(temp_dir);
    }

    let mut chroma_key = derive_chroma_key(dek)?;
    let blob: ChromaArchiveBlob = serde_json::from_slice(&fs::read(&archive_path)?)?;
    let nonce = B64.decode(blob.nonce)?;
    if nonce.len() != CHROMA_NONCE_LEN {
        chroma_key.zeroize();
        return Err(AppError::InvalidMetadata(
            "chroma archive nonce length invalid".to_string(),
        ));
    }
    let ciphertext = B64.decode(blob.ciphertext)?;

    let cipher = Aes256Gcm::new_from_slice(&chroma_key).map_err(|_| AppError::CryptoFailure)?;
    let plaintext_archive = cipher
        .decrypt(Nonce::from_slice(&nonce), ciphertext.as_ref())
        .map_err(|_| AppError::CryptoFailure)?;
    chroma_key.zeroize();

    extract_archive_bytes_to_dir(&plaintext_archive, &temp_dir)?;
    Ok(temp_dir)
}

pub fn lock_chroma(app_data_dir: &Path, vault_id: &str, dek: &[u8]) -> AppResult<()> {
    let archive_root = chroma_archive_root(app_data_dir);
    let archive_path = chroma_archive_path(app_data_dir, vault_id);
    let temp_dir = chroma_temp_dir(app_data_dir, vault_id);

    if !temp_dir.exists() {
        return Ok(());
    }

    fs::create_dir_all(&archive_root)?;

    let mut chroma_key = derive_chroma_key(dek)?;
    let plaintext_archive = archive_dir_to_bytes(&temp_dir)?;
    let nonce = random_array::<CHROMA_NONCE_LEN>()?;
    let cipher = Aes256Gcm::new_from_slice(&chroma_key).map_err(|_| AppError::CryptoFailure)?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce), plaintext_archive.as_ref())
        .map_err(|_| AppError::CryptoFailure)?;

    let blob = ChromaArchiveBlob {
        version: 1,
        nonce: B64.encode(nonce),
        ciphertext: B64.encode(ciphertext),
    };

    let encoded = serde_json::to_vec_pretty(&blob)?;
    fs::write(&archive_path, encoded)?;

    secure_delete_dir(&temp_dir)?;
    chroma_key.zeroize();
    Ok(())
}

pub fn cleanup_stale_chroma_dirs(temp_root: &Path) -> AppResult<usize> {
    if !temp_root.exists() {
        return Ok(0);
    }

    let mut cleaned = 0usize;
    for entry in fs::read_dir(temp_root)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with("chroma_") {
            secure_delete_dir(&path)?;
            cleaned += 1;
        }
    }
    Ok(cleaned)
}

fn derive_chroma_key(dek: &[u8]) -> AppResult<[u8; CHROMA_KEY_LEN]> {
    let hk = Hkdf::<Sha256>::new(Some(CHROMA_SALT), dek);
    let mut out = [0u8; CHROMA_KEY_LEN];
    hk.expand(CHROMA_INFO, &mut out)
        .map_err(|_| AppError::CryptoFailure)?;
    Ok(out)
}

fn archive_dir_to_bytes(dir: &Path) -> AppResult<Vec<u8>> {
    let mut tar_builder = Builder::new(Vec::new());
    tar_builder.append_dir_all(".", dir)?;
    let bytes = tar_builder.into_inner()?;
    Ok(bytes)
}

fn extract_archive_bytes_to_dir(archive_bytes: &[u8], out_dir: &Path) -> AppResult<()> {
    let reader = Cursor::new(archive_bytes);
    let mut archive = Archive::new(reader);
    archive.unpack(out_dir)?;
    Ok(())
}

fn secure_overwrite_file(path: &Path) -> AppResult<()> {
    let mut file = OpenOptions::new().read(true).write(true).open(path)?;
    let len = file.metadata()?.len();
    file.seek(SeekFrom::Start(0))?;
    let mut remaining = len;
    let zeros = [0_u8; 8192];
    while remaining > 0 {
        let write_len = usize::try_from(remaining.min(zeros.len() as u64)).unwrap_or(0);
        if write_len == 0 {
            break;
        }
        file.write_all(&zeros[..write_len])?;
        remaining -= write_len as u64;
    }
    file.flush()?;
    file.sync_all()?;
    Ok(())
}

fn secure_delete_dir(path: &Path) -> AppResult<()> {
    if !path.exists() {
        return Ok(());
    }

    for entry in WalkDir::new(path).contents_first(true) {
        let entry = entry.map_err(|_| AppError::CryptoFailure)?;
        let entry_path = entry.path();
        if entry.file_type().is_file() {
            secure_overwrite_file(entry_path)?;
            fs::remove_file(entry_path)?;
        } else if entry.file_type().is_dir() {
            fs::remove_dir(entry_path)?;
        } else if entry.file_type().is_symlink() {
            fs::remove_file(entry_path)?;
        }
    }
    Ok(())
}

fn chroma_archive_root(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("data").join("chroma_data")
}

fn chroma_archive_path(app_data_dir: &Path, vault_id: &str) -> PathBuf {
    chroma_archive_root(app_data_dir).join(format!("{vault_id}.enc"))
}

fn chroma_temp_root(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("tmp")
}

fn chroma_temp_dir(app_data_dir: &Path, vault_id: &str) -> PathBuf {
    chroma_temp_root(app_data_dir).join(format!("chroma_{vault_id}"))
}

fn random_array<const N: usize>() -> AppResult<[u8; N]> {
    let mut out = [0_u8; N];
    OsRng
        .try_fill_bytes(&mut out)
        .map_err(|_| AppError::CryptoFailure)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use tempfile::tempdir;

    use super::{cleanup_stale_chroma_dirs, lock_chroma, unlock_chroma};

    #[test]
    fn lock_then_unlock_chroma_roundtrip() {
        let dir = tempdir().expect("tempdir");
        let app_data = dir.path();
        let vault_id = "vault_a";
        let dek = [7u8; 32];

        let temp_dir = app_data.join("tmp").join("chroma_vault_a");
        fs::create_dir_all(&temp_dir).expect("create temp");
        fs::write(temp_dir.join("segment.txt"), b"secret semantic index").expect("write");

        lock_chroma(app_data, vault_id, &dek).expect("lock");
        assert!(!temp_dir.exists());

        let unlocked_dir = unlock_chroma(app_data, vault_id, &dek).expect("unlock");
        let content = fs::read(unlocked_dir.join("segment.txt")).expect("read");
        assert_eq!(content, b"secret semantic index");
    }

    #[test]
    fn cleanup_only_targets_chroma_prefix_dirs() {
        let dir = tempdir().expect("tempdir");
        let temp_root = dir.path().join("tmp");
        let stale = temp_root.join("chroma_deadbeef");
        let keep = temp_root.join("not_chroma");
        fs::create_dir_all(&stale).expect("stale dir");
        fs::create_dir_all(&keep).expect("keep dir");
        fs::write(stale.join("raw.parquet"), b"plaintext").expect("write stale");
        fs::write(keep.join("keep.txt"), b"preserve").expect("write keep");

        let cleaned = cleanup_stale_chroma_dirs(&temp_root).expect("cleanup");
        assert_eq!(cleaned, 1);
        assert!(!stale.exists());
        assert!(keep.exists());
    }
}
