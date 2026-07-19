// ─── Phase 16B.3.3: DEK Lifecycle Test Reference ────────────────────────────
//
// The DEK lifecycle tests live as #[cfg(test)] unit tests inside
// `src/crypto.rs` (appended to the existing tests block). Run them with:
//
//   cargo test -- crypto::tests
//
// Tests implemented (16B.3.3 — DEK Lifecycle, verifies the zeroize invariant):
//
//  1. init_then_unlock_roundtrip         — happy-path init → lock → unlock
//  2. unlock_fails_for_wrong_pin         — wrong PIN returns InvalidPin
//  3. writes_meta_files                  — meta JSON files are created atomically
//  4. change_pin_roundtrip               — PIN change preserves vault access
//  5. is_initialized_checks_meta_files   — is_initialized() requires both meta files
//  6. dek_accessible_after_unlock        — both DEKs are 32 bytes after unlock
//  7. dek_wiped_after_lock_local         — local DEK → AppLocked after lock_app()
//  8. dek_wiped_after_lock_cloud         — cloud DEK → AppLocked after lock_app()
//  9. dek_restored_after_relock_and_unlock — multiple lock/unlock cycles work
// 10. dek_bytes_are_nonzero_when_unlocked — DEK is real random material, not zeros
// 11. dek_preserved_across_pin_change     — DEK is preserved (re-wrapped) across
//                                           PIN change; old PIN rejected thereafter
//
// Security guarantee verified:
//   lock_app() calls zeroize::Zeroize::zeroize() on each DEK Vec before
//   dropping it via Option::take().  The zeroize crate guarantees the bytes
//   are overwritten with zeros before deallocation — preventing DEK leakage
//   from freed heap pages.  Tests 7 and 8 confirm the observable side-effect:
//   AppLocked is returned on any access attempt post-lock.
