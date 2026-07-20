use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use argon2::{Algorithm, Argon2, Params, Version};
use atomicwrites::{AtomicFile, Error as AtomicWriteError, OverwriteBehavior};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chrono::Utc;
use rand::{rngs::OsRng, TryRngCore};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use zeroize::Zeroize;

use crate::error::{AppError, AppResult};

const ARGON2_M_COST: u32 = 65_536;
const ARGON2_T_COST: u32 = 3;
const ARGON2_P_COST: u32 = 4;
const ARGON2_OUT_LEN: usize = 32;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
const TAG_LEN: usize = 16;
const DEK_LEN: usize = 32;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Argon2ParamsMeta {
    pub variant: String,
    pub version: u32,
    pub m_cost: u32,
    pub t_cost: u32,
    pub p_cost: u32,
    pub output_len: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultMeta {
    pub version: u32,
    pub vault_id: String,
    pub vault_type: String,
    pub argon2_salt: String,
    pub argon2_params: Argon2ParamsMeta,
    pub wrapped_dek: String,
    pub dek_nonce: String,
    pub dek_auth_tag: String,
    pub created_at: String,
    pub last_pin_change_at: String,
}

#[derive(Default)]
struct RuntimeKeyState {
    dek_local: Option<Vec<u8>>,
    dek_cloud_cache: Option<Vec<u8>>,
}

pub struct CryptoState {
    base_dir: PathBuf,
    key_state: Mutex<RuntimeKeyState>,
}

impl CryptoState {
    pub fn new(base_dir: PathBuf) -> AppResult<Self> {
        let state = Self {
            base_dir,
            key_state: Mutex::new(RuntimeKeyState::default()),
        };
        state.ensure_layout()?;
        Ok(state)
    }

    pub fn init_crypto(&self, pin: String, vault_id: String) -> AppResult<()> {
        self.ensure_layout()?;
        let now = Utc::now().to_rfc3339();

        let mut pin_buffer = pin.into_bytes();

        let mut salt_local = random_array::<SALT_LEN>()?;
        let mut salt_cloud = random_array::<SALT_LEN>()?;
        let mut kek_local = derive_kek(&pin_buffer, &salt_local)?;
        let mut kek_cloud = derive_kek(&pin_buffer, &salt_cloud)?;

        let dek_local = random_array::<DEK_LEN>()?.to_vec();
        let dek_cloud = random_array::<DEK_LEN>()?.to_vec();

        let wrapped_local = wrap_dek(&kek_local, &dek_local)?;
        let wrapped_cloud = wrap_dek(&kek_cloud, &dek_cloud)?;

        let local_meta = VaultMeta {
            version: 1,
            vault_id: vault_id.clone(),
            vault_type: "local".to_string(),
            argon2_salt: B64.encode(salt_local),
            argon2_params: argon2_meta(),
            wrapped_dek: B64.encode(wrapped_local.ciphertext),
            dek_nonce: B64.encode(wrapped_local.nonce),
            dek_auth_tag: B64.encode(wrapped_local.tag),
            created_at: now.clone(),
            last_pin_change_at: now.clone(),
        };

        let cloud_meta = VaultMeta {
            version: 1,
            vault_id,
            vault_type: "cloud_cache".to_string(),
            argon2_salt: B64.encode(salt_cloud),
            argon2_params: argon2_meta(),
            wrapped_dek: B64.encode(wrapped_cloud.ciphertext),
            dek_nonce: B64.encode(wrapped_cloud.nonce),
            dek_auth_tag: B64.encode(wrapped_cloud.tag),
            created_at: now.clone(),
            last_pin_change_at: now,
        };

        write_meta_atomic(&self.local_meta_path(), &local_meta)?;
        write_meta_atomic(&self.cloud_meta_path(), &cloud_meta)?;

        kek_local.zeroize();
        kek_cloud.zeroize();
        pin_buffer.zeroize();
        salt_local.zeroize();
        salt_cloud.zeroize();

        let mut guard = self.key_state.lock().map_err(|_| AppError::CryptoFailure)?;
        if let Some(existing) = guard.dek_local.as_mut() {
            existing.zeroize();
        }
        if let Some(existing) = guard.dek_cloud_cache.as_mut() {
            existing.zeroize();
        }
        guard.dek_local = Some(dek_local);
        guard.dek_cloud_cache = Some(dek_cloud);
        Ok(())
    }

    pub fn unlock_app(&self, pin: String) -> AppResult<()> {
        let local_meta = read_meta(&self.local_meta_path())?;
        let cloud_meta = read_meta(&self.cloud_meta_path())?;

        let mut pin_buffer = pin.into_bytes();
        let mut kek_local = derive_kek(&pin_buffer, &decode_meta_salt(&local_meta)?)?;
        let mut kek_cloud = derive_kek(&pin_buffer, &decode_meta_salt(&cloud_meta)?)?;

        let local_dek = unwrap_dek(
            &kek_local,
            &B64.decode(local_meta.dek_nonce)?,
            &B64.decode(local_meta.wrapped_dek)?,
            &B64.decode(local_meta.dek_auth_tag)?,
        )?;

        let cloud_dek = unwrap_dek(
            &kek_cloud,
            &B64.decode(cloud_meta.dek_nonce)?,
            &B64.decode(cloud_meta.wrapped_dek)?,
            &B64.decode(cloud_meta.dek_auth_tag)?,
        )?;

        kek_local.zeroize();
        kek_cloud.zeroize();
        pin_buffer.zeroize();

        let mut guard = self.key_state.lock().map_err(|_| AppError::CryptoFailure)?;
        if let Some(existing) = guard.dek_local.as_mut() {
            existing.zeroize();
        }
        if let Some(existing) = guard.dek_cloud_cache.as_mut() {
            existing.zeroize();
        }
        guard.dek_local = Some(local_dek);
        guard.dek_cloud_cache = Some(cloud_dek);
        Ok(())
    }

    pub fn lock_app(&self) -> AppResult<()> {
        let mut guard = self.key_state.lock().map_err(|_| AppError::CryptoFailure)?;
        if let Some(mut dek) = guard.dek_local.take() {
            dek.zeroize();
        }
        if let Some(mut dek) = guard.dek_cloud_cache.take() {
            dek.zeroize();
        }
        Ok(())
    }

    pub fn with_local_dek<F, T>(&self, op: F) -> AppResult<T>
    where
        F: FnOnce(&[u8]) -> AppResult<T>,
    {
        let guard = self.key_state.lock().map_err(|_| AppError::CryptoFailure)?;
        let dek = guard.dek_local.as_ref().ok_or(AppError::AppLocked)?;
        op(dek.as_slice())
    }

    /// Provide read access to the cloud cache DEK for SQLCipher key derivation.
    pub fn with_cloud_dek<F, T>(&self, op: F) -> AppResult<T>
    where
        F: FnOnce(&[u8]) -> AppResult<T>,
    {
        let guard = self.key_state.lock().map_err(|_| AppError::CryptoFailure)?;
        let dek = guard.dek_cloud_cache.as_ref().ok_or(AppError::AppLocked)?;
        op(dek.as_slice())
    }

    pub fn change_pin(&self, old_pin: String, new_pin: String) -> AppResult<()> {
        // 1. Read existing meta files
        let local_meta = read_meta(&self.local_meta_path())?;
        let cloud_meta = read_meta(&self.cloud_meta_path())?;

        // 2. Derive old KEKs and unwrap DEKs
        let mut old_pin_bytes = old_pin.into_bytes();
        let mut old_kek_local = derive_kek(&old_pin_bytes, &decode_meta_salt(&local_meta)?)?;
        let mut old_kek_cloud = derive_kek(&old_pin_bytes, &decode_meta_salt(&cloud_meta)?)?;

        let dek_local = unwrap_dek(
            &old_kek_local,
            &B64.decode(&local_meta.dek_nonce)?,
            &B64.decode(&local_meta.wrapped_dek)?,
            &B64.decode(&local_meta.dek_auth_tag)?,
        )?;
        let dek_cloud = unwrap_dek(
            &old_kek_cloud,
            &B64.decode(&cloud_meta.dek_nonce)?,
            &B64.decode(&cloud_meta.wrapped_dek)?,
            &B64.decode(&cloud_meta.dek_auth_tag)?,
        )?;

        // Zeroize old KEKs immediately
        old_kek_local.zeroize();
        old_kek_cloud.zeroize();
        old_pin_bytes.zeroize();

        // 3. Derive new KEKs and re-wrap DEKs
        let mut new_pin_bytes = new_pin.into_bytes();
        let mut new_salt_local = random_array::<SALT_LEN>()?;
        let mut new_salt_cloud = random_array::<SALT_LEN>()?;
        let mut new_kek_local = derive_kek(&new_pin_bytes, &new_salt_local)?;
        let mut new_kek_cloud = derive_kek(&new_pin_bytes, &new_salt_cloud)?;

        let new_wrapped_local = wrap_dek(&new_kek_local, &dek_local)?;
        let new_wrapped_cloud = wrap_dek(&new_kek_cloud, &dek_cloud)?;

        let now = Utc::now().to_rfc3339();

        // 4. Build updated meta (preserve vault_id and created_at)
        let updated_local = VaultMeta {
            version: local_meta.version,
            vault_id: local_meta.vault_id,
            vault_type: local_meta.vault_type,
            argon2_salt: B64.encode(new_salt_local),
            argon2_params: argon2_meta(),
            wrapped_dek: B64.encode(new_wrapped_local.ciphertext),
            dek_nonce: B64.encode(new_wrapped_local.nonce),
            dek_auth_tag: B64.encode(new_wrapped_local.tag),
            created_at: local_meta.created_at,
            last_pin_change_at: now.clone(),
        };

        let updated_cloud = VaultMeta {
            version: cloud_meta.version,
            vault_id: cloud_meta.vault_id,
            vault_type: cloud_meta.vault_type,
            argon2_salt: B64.encode(new_salt_cloud),
            argon2_params: argon2_meta(),
            wrapped_dek: B64.encode(new_wrapped_cloud.ciphertext),
            dek_nonce: B64.encode(new_wrapped_cloud.nonce),
            dek_auth_tag: B64.encode(new_wrapped_cloud.tag),
            created_at: cloud_meta.created_at,
            last_pin_change_at: now,
        };

        // 5. Atomic write both meta files
        write_meta_atomic(&self.local_meta_path(), &updated_local)?;
        write_meta_atomic(&self.cloud_meta_path(), &updated_cloud)?;

        // 6. Update runtime key state (DEKs are unchanged, just re-wrapped)
        let mut guard = self.key_state.lock().map_err(|_| AppError::CryptoFailure)?;
        if let Some(existing) = guard.dek_local.as_mut() {
            existing.zeroize();
        }
        if let Some(existing) = guard.dek_cloud_cache.as_mut() {
            existing.zeroize();
        }
        guard.dek_local = Some(dek_local);
        guard.dek_cloud_cache = Some(dek_cloud);

        // 7. Zeroize temporaries
        new_kek_local.zeroize();
        new_kek_cloud.zeroize();
        new_pin_bytes.zeroize();
        new_salt_local.zeroize();
        new_salt_cloud.zeroize();

        Ok(())
    }

    pub fn is_initialized(&self) -> bool {
        self.local_meta_path().exists() && self.cloud_meta_path().exists()
    }

    fn ensure_layout(&self) -> AppResult<()> {
        fs::create_dir_all(self.base_dir.join("data"))?;
        fs::create_dir_all(self.base_dir.join("data").join("chroma_data"))?;
        fs::create_dir_all(self.base_dir.join("tmp"))?;
        Ok(())
    }

    fn local_meta_path(&self) -> PathBuf {
        self.base_dir.join("data").join("local_vault.meta")
    }

    fn cloud_meta_path(&self) -> PathBuf {
        self.base_dir.join("data").join("cloud_cache.meta")
    }
}

#[derive(Debug)]
struct WrappedDek {
    nonce: [u8; NONCE_LEN],
    ciphertext: Vec<u8>,
    tag: [u8; TAG_LEN],
}

fn random_array<const N: usize>() -> AppResult<[u8; N]> {
    let mut out = [0_u8; N];
    OsRng
        .try_fill_bytes(&mut out)
        .map_err(|_| AppError::CryptoFailure)?;
    Ok(out)
}

fn decode_meta_salt(meta: &VaultMeta) -> AppResult<[u8; SALT_LEN]> {
    let salt = B64.decode(&meta.argon2_salt)?;
    let salt_arr: [u8; SALT_LEN] = salt.try_into().map_err(|_| {
        AppError::InvalidMetadata("argon2_salt must be 16 bytes after base64 decode".to_string())
    })?;
    Ok(salt_arr)
}

fn argon2_meta() -> Argon2ParamsMeta {
    Argon2ParamsMeta {
        variant: "argon2id".to_string(),
        version: 19,
        m_cost: ARGON2_M_COST,
        t_cost: ARGON2_T_COST,
        p_cost: ARGON2_P_COST,
        output_len: ARGON2_OUT_LEN as u32,
    }
}

fn derive_kek(pin: &[u8], salt: &[u8; SALT_LEN]) -> AppResult<[u8; ARGON2_OUT_LEN]> {
    let params = Params::new(
        ARGON2_M_COST,
        ARGON2_T_COST,
        ARGON2_P_COST,
        Some(ARGON2_OUT_LEN),
    )
    .map_err(|_| AppError::CryptoFailure)?;

    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0_u8; ARGON2_OUT_LEN];
    argon
        .hash_password_into(pin, salt, &mut out)
        .map_err(|_| AppError::CryptoFailure)?;
    Ok(out)
}

fn wrap_dek(kek: &[u8; ARGON2_OUT_LEN], dek: &[u8]) -> AppResult<WrappedDek> {
    if dek.len() != DEK_LEN {
        return Err(AppError::InvalidMetadata(
            "DEK must be 32 bytes".to_string(),
        ));
    }

    let cipher = Aes256Gcm::new_from_slice(kek).map_err(|_| AppError::CryptoFailure)?;
    let nonce = random_array::<NONCE_LEN>()?;
    let ciphertext_plus_tag = cipher
        .encrypt(Nonce::from_slice(&nonce), dek)
        .map_err(|_| AppError::CryptoFailure)?;
    if ciphertext_plus_tag.len() < TAG_LEN {
        return Err(AppError::CryptoFailure);
    }

    let split = ciphertext_plus_tag.len() - TAG_LEN;
    let ciphertext = ciphertext_plus_tag[..split].to_vec();
    let tag: [u8; TAG_LEN] = ciphertext_plus_tag[split..]
        .try_into()
        .map_err(|_| AppError::CryptoFailure)?;
    Ok(WrappedDek {
        nonce,
        ciphertext,
        tag,
    })
}

fn unwrap_dek(
    kek: &[u8; ARGON2_OUT_LEN],
    nonce: &[u8],
    ciphertext: &[u8],
    tag: &[u8],
) -> AppResult<Vec<u8>> {
    if nonce.len() != NONCE_LEN || tag.len() != TAG_LEN {
        return Err(AppError::InvalidMetadata(
            "nonce/tag lengths are invalid".to_string(),
        ));
    }

    let cipher = Aes256Gcm::new_from_slice(kek).map_err(|_| AppError::CryptoFailure)?;
    let mut ciphertext_plus_tag = Vec::with_capacity(ciphertext.len() + tag.len());
    ciphertext_plus_tag.extend_from_slice(ciphertext);
    ciphertext_plus_tag.extend_from_slice(tag);

    let dek = cipher
        .decrypt(Nonce::from_slice(nonce), ciphertext_plus_tag.as_ref())
        .map_err(|_| AppError::InvalidPin)?;
    if dek.len() != DEK_LEN {
        return Err(AppError::CryptoFailure);
    }
    Ok(dek)
}

fn write_meta_atomic(path: &Path, meta: &VaultMeta) -> AppResult<()> {
    let parent = path.parent().ok_or(AppError::PathResolution)?;
    fs::create_dir_all(parent)?;

    let atomic = AtomicFile::new(path, OverwriteBehavior::AllowOverwrite);
    atomic
        .write(|f| -> io::Result<()> {
            serde_json::to_writer_pretty(&mut *f, meta).map_err(io::Error::other)?;
            f.write_all(b"\n")?;
            f.sync_all()?;
            Ok(())
        })
        .map_err(|err| match err {
            AtomicWriteError::Internal(ioe) | AtomicWriteError::User(ioe) => AppError::Io(ioe),
        })?;
    Ok(())
}

fn read_meta(path: &Path) -> AppResult<VaultMeta> {
    if !path.exists() {
        return Err(AppError::VaultMetaMissing(path.display().to_string()));
    }
    let bytes = fs::read(path)?;
    let meta = serde_json::from_slice(&bytes)?;
    Ok(meta)
}

pub fn resolve_app_data_dir(app: &AppHandle) -> AppResult<PathBuf> {
    app.path()
        .app_data_dir()
        .map_err(|_| AppError::PathResolution)
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::{CryptoState, DEK_LEN};
    use crate::error::AppError;

    #[test]
    fn init_then_unlock_roundtrip() {
        let dir = tempdir().expect("tempdir");
        let state = CryptoState::new(dir.path().to_path_buf()).expect("state");
        state
            .init_crypto("SynapsePin123".to_string(), "vault-123".to_string())
            .expect("init");
        state.lock_app().expect("lock");
        state
            .unlock_app("SynapsePin123".to_string())
            .expect("unlock");

        let got = state.with_local_dek(|dek| Ok(dek.len())).expect("dek");
        assert_eq!(got, 32);
    }

    #[test]
    fn unlock_fails_for_wrong_pin() {
        let dir = tempdir().expect("tempdir");
        let state = CryptoState::new(dir.path().to_path_buf()).expect("state");
        state
            .init_crypto("SynapsePin123".to_string(), "vault-abc".to_string())
            .expect("init");
        state.lock_app().expect("lock");

        let err = state
            .unlock_app("WrongPin000".to_string())
            .expect_err("must fail");
        assert!(matches!(err, AppError::InvalidPin));
    }

    #[test]
    fn writes_meta_files() {
        let dir = tempdir().expect("tempdir");
        let state = CryptoState::new(dir.path().to_path_buf()).expect("state");
        state
            .init_crypto("SynapsePin123".to_string(), "vault-meta".to_string())
            .expect("init");

        assert!(dir.path().join("data").join("local_vault.meta").exists());
        assert!(dir.path().join("data").join("cloud_cache.meta").exists());
    }

    #[test]
    fn change_pin_roundtrip() {
        let dir = tempdir().expect("tempdir");
        let state = CryptoState::new(dir.path().to_path_buf()).expect("state");
        state
            .init_crypto("OldPin123".to_string(), "vault-change".to_string())
            .expect("init");

        // Change PIN
        state
            .change_pin("OldPin123".to_string(), "NewPin456".to_string())
            .expect("change_pin");

        // Lock and unlock with new PIN
        state.lock_app().expect("lock");
        state
            .unlock_app("NewPin456".to_string())
            .expect("unlock with new pin");

        let got = state.with_local_dek(|dek| Ok(dek.len())).expect("dek");
        assert_eq!(got, 32);

        // Old PIN must fail
        state.lock_app().expect("lock again");
        let err = state
            .unlock_app("OldPin123".to_string())
            .expect_err("old pin must fail");
        assert!(matches!(err, AppError::InvalidPin));
    }

    #[test]
    fn is_initialized_checks_meta_files() {
        let dir = tempdir().expect("tempdir");
        let state = CryptoState::new(dir.path().to_path_buf()).expect("state");
        assert!(!state.is_initialized());

        state
            .init_crypto("TestPin".to_string(), "vault-init-check".to_string())
            .expect("init");
        assert!(state.is_initialized());
    }

    // ─── 16B.3.3 DEK Lifecycle Tests ─────────────────────────────────────────

    #[test]
    fn dek_accessible_after_unlock() {
        let dir = tempdir().expect("tempdir");
        let state = CryptoState::new(dir.path().to_path_buf()).expect("state");
        state
            .init_crypto("LifecyclePin1".to_string(), "vault-lc1".to_string())
            .expect("init");
        state.lock_app().expect("lock");
        state
            .unlock_app("LifecyclePin1".to_string())
            .expect("unlock");

        let local_len = state
            .with_local_dek(|dek| Ok(dek.len()))
            .expect("local dek");
        let cloud_len = state
            .with_cloud_dek(|dek| Ok(dek.len()))
            .expect("cloud dek");

        assert_eq!(local_len, DEK_LEN, "local DEK must be 32 bytes");
        assert_eq!(cloud_len, DEK_LEN, "cloud DEK must be 32 bytes");
    }

    #[test]
    fn dek_wiped_after_lock_local() {
        let dir = tempdir().expect("tempdir");
        let state = CryptoState::new(dir.path().to_path_buf()).expect("state");
        state
            .init_crypto("LifecyclePin2".to_string(), "vault-lc2".to_string())
            .expect("init");

        // Confirm DEK is in memory after init
        let pre_lock = state.with_local_dek(|dek| Ok(dek.len()));
        assert!(pre_lock.is_ok(), "DEK must be present before lock");
        assert_eq!(pre_lock.unwrap(), DEK_LEN);

        state.lock_app().expect("lock");

        // After lock, with_local_dek must return AppLocked — DEK is gone
        let post_lock = state.with_local_dek(|dek| Ok(dek.len()));
        assert!(
            matches!(post_lock, Err(AppError::AppLocked)),
            "Expected AppLocked after lock_app, got: {:?}",
            post_lock
        );
    }

    #[test]
    fn dek_wiped_after_lock_cloud() {
        let dir = tempdir().expect("tempdir");
        let state = CryptoState::new(dir.path().to_path_buf()).expect("state");
        state
            .init_crypto("LifecyclePin3".to_string(), "vault-lc3".to_string())
            .expect("init");

        // Confirm cloud DEK is in memory after init
        let pre_lock = state.with_cloud_dek(|dek| Ok(dek.len()));
        assert!(pre_lock.is_ok(), "Cloud DEK must be present before lock");
        assert_eq!(pre_lock.unwrap(), DEK_LEN);

        state.lock_app().expect("lock");

        let post_lock = state.with_cloud_dek(|dek| Ok(dek.len()));
        assert!(
            matches!(post_lock, Err(AppError::AppLocked)),
            "Expected AppLocked for cloud DEK after lock_app, got: {:?}",
            post_lock
        );
    }

    #[test]
    fn dek_restored_after_relock_and_unlock() {
        let dir = tempdir().expect("tempdir");
        let state = CryptoState::new(dir.path().to_path_buf()).expect("state");
        state
            .init_crypto("LifecyclePin4".to_string(), "vault-lc4".to_string())
            .expect("init");

        // Lock then unlock — DEK must come back
        state.lock_app().expect("first lock");
        let locked = state.with_local_dek(|dek| Ok(dek.len()));
        assert!(
            matches!(locked, Err(AppError::AppLocked)),
            "Should be locked"
        );

        state
            .unlock_app("LifecyclePin4".to_string())
            .expect("re-unlock");
        let unlocked_len = state
            .with_local_dek(|dek| Ok(dek.len()))
            .expect("DEK must be back");
        assert_eq!(unlocked_len, DEK_LEN);

        // Lock again — must be gone once more
        state.lock_app().expect("second lock");
        let locked_again = state.with_local_dek(|dek| Ok(dek.len()));
        assert!(
            matches!(locked_again, Err(AppError::AppLocked)),
            "Must be locked again"
        );
    }

    #[test]
    fn dek_bytes_are_nonzero_when_unlocked() {
        // Verifies the DEK is real random material, not an all-zero placeholder.
        // An all-zero DEK would provide no encryption security.
        let dir = tempdir().expect("tempdir");
        let state = CryptoState::new(dir.path().to_path_buf()).expect("state");
        state
            .init_crypto("LifecyclePin5".to_string(), "vault-lc5".to_string())
            .expect("init");

        let all_zero = state
            .with_local_dek(|dek| Ok(dek.iter().all(|&b| b == 0)))
            .expect("dek check");
        assert!(!all_zero, "DEK must not be all-zero bytes");
    }

    #[test]
    fn dek_preserved_across_pin_change() {
        // The DEK itself does NOT change on a PIN change — only its wrapping key does.
        // The same DEK should decrypt the same ciphertext before and after PIN change.
        let dir = tempdir().expect("tempdir");
        let state = CryptoState::new(dir.path().to_path_buf()).expect("state");
        state
            .init_crypto("OldPin!".to_string(), "vault-pinchange".to_string())
            .expect("init");

        let dek_before: Vec<u8> = state
            .with_local_dek(|dek| Ok(dek.to_vec()))
            .expect("get dek before");

        state
            .change_pin("OldPin!".to_string(), "NewPin!".to_string())
            .expect("change_pin");

        let dek_after: Vec<u8> = state
            .with_local_dek(|dek| Ok(dek.to_vec()))
            .expect("get dek after");

        // DEK must be preserved across PIN change (re-wrapped, not re-generated)
        assert_eq!(
            dek_before, dek_after,
            "DEK must be identical after PIN change"
        );

        // Old PIN must not unlock
        state.lock_app().expect("lock");
        let err = state
            .unlock_app("OldPin!".to_string())
            .expect_err("old pin must fail");
        assert!(matches!(err, AppError::InvalidPin));

        // New PIN restores the same DEK
        state
            .unlock_app("NewPin!".to_string())
            .expect("new pin unlocks");
        let dek_restored: Vec<u8> = state
            .with_local_dek(|dek| Ok(dek.to_vec()))
            .expect("restored dek");
        assert_eq!(
            dek_before, dek_restored,
            "DEK must survive lock/unlock cycle after PIN change"
        );
    }
}
