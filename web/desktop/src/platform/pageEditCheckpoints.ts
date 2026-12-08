import { type BrowserDraftLease } from './browserSession'
import { checkpointPageEdit, type PendingPageEdit } from './pageEditRecovery'
import { EntityEditCheckpoints, type TrackedEdit } from './entityEditCheckpoints'

export type TrackedPageEdit = TrackedEdit<PendingPageEdit>

/** One local-only owner per open Page, with independent whole-field checkpoints. */
export class PageEditCheckpoints extends EntityEditCheckpoints<PendingPageEdit> {
  constructor(lease: BrowserDraftLease, vaultId: string, pageId: string) {
    super(lease, 'page', (edit, previous, current, ownerId) =>
      checkpointPageEdit(lease, vaultId, pageId, ownerId, edit, previous, current))
  }
}
