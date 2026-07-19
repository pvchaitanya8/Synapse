// ─── Phase 16B.4: Sync Offline/Online Integration Test Reference ─────────────
//
// The sync unit tests live in `src/sync_db.rs` (appended to the #[cfg(test)]
// mod tests block).  Run them with:
//
//   cargo test -- sync_db::tests
//
// Tests implemented (16B.4 — Sync Stress & Edge Cases):
//
//  1. outbox_enqueued_on_upsert_vault
//       upsert_vault() atomically writes the vault row AND enqueues a
//       pending outbox entry; verifies entity_type="vault", operation="UPSERT".
//
//  2. outbox_batch_limit_enforced
//       Insert 60 vaults via upsert_vault(); get_pending_outbox_batch(50)
//       must return exactly 50 entries — limit is strictly honoured.
//
//  3. mark_synced_removes_from_pending
//       After mark_outbox_synced() the previously-pending entry no longer
//       appears in get_pending_outbox_batch(); confirms the sync worker's
//       acknowledge-and-drain loop is correct.
//
//  4. apply_pull_batch_writes_tombstone
//       apply_pull_batch() with a vault whose is_deleted=true replaces the
//       live row; get_vaults() (which filters WHERE is_deleted = 0) returns
//       empty — tombstone propagation from server to local cache is verified.
//
//  5. apply_pull_batch_multiple_entity_types
//       A single apply_pull_batch() call containing both folders and pages
//       writes both entity types atomically; get_folders_by_vault() and
//       get_pages_by_vault() confirm both are stored.
//
// Architectural invariants verified:
//
//   INV-2 (Atomic Outbox Pattern):
//     upsert_vault uses BEGIN → vault INSERT → outbox INSERT → COMMIT.
//     Tests 1-3 confirm the outbox entry is always present when the entity
//     write succeeds, and absent once the sync worker marks it synced.
//
//   INV-3 (Soft-Delete Only):
//     Test 4 confirms tombstones are stored as is_deleted=1 rows rather than
//     hard DELETEs.  The row persists in the database; only the application
//     query filter hides it from callers.
