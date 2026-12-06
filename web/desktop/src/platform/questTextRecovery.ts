import type { BrowserDraftLease } from './browserSession'
import { draftKey, readDraft, saveDraft, type RecoveryDraft } from './drafts'
import { EntityEditCheckpoints, type CheckpointEdit, type TrackedEdit } from './entityEditCheckpoints'
import { equalRecoveryValue } from './recoveryMerge'

export interface QuestTextEdit extends CheckpointEdit { entityType: 'quest' }
export type TrackedQuestText = TrackedEdit<QuestTextEdit>

export class QuestTextCheckpoints extends EntityEditCheckpoints<QuestTextEdit> {
  constructor(lease: BrowserDraftLease, vaultId: string, questId: string) {
    super(lease, 'task', async (edit, previous, current, ownerId) => {
      const { payload, baseline } = structuredClone(edit)
      if (payload.id !== questId || baseline.id !== questId || payload.vault_id !== vaultId || baseline.vault_id !== vaultId
        || payload.is_deleted || baseline.is_deleted || typeof baseline.hlc_timestamp !== 'string'
        || typeof payload.title !== 'string' || (payload.description !== null && typeof payload.description !== 'string')) {
        throw new Error('Reopen the original task before keeping its changes.')
      }
      const key = draftKey(lease.userId, vaultId, 'quest', questId, ownerId)
      if (previous && (previous.key !== key || previous.userId !== lease.userId || previous.vaultId !== vaultId
        || previous.workflow || previous.operationId || previous.pendingOperationId)) throw new Error('Review the pending save before replacing this draft.')
      const unchanged = previous && equalRecoveryValue(previous.payload, payload) && equalRecoveryValue(previous.baseline, baseline)
      const stored = previous ? await readDraft(key) : undefined
      if (stored && stored.generation === previous?.generation && !equalRecoveryValue(stored, previous)) {
        throw new Error('The retained task edit changed. Review Recovery drafts before replacing it.')
      }
      if (previous && !stored && unchanged) throw new Error('This retained edit was already resolved. Review the saved task before saving again.')
      const draft: RecoveryDraft = unchanged ? previous : {
        key, schemaVersion: 2, generation: crypto.randomUUID(), editorId: ownerId,
        userId: lease.userId, vaultId, entityType: 'quest', entityId: questId,
        title: payload.title.trim() || 'Task details', payload, baseline,
        baseRevision: baseline.hlc_timestamp, savedAt: new Date().toISOString(),
      }
      // A new edit may follow acknowledgment in another tab; never restage unchanged discarded input.
      await saveDraft(draft, stored ? previous?.generation ?? null : null, () => lease.isCurrent() && current())
      return draft
    })
  }
}
