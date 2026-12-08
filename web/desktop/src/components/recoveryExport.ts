import type { RecoveryDraft } from '../platform/drafts'

export function exportRecoveryDrafts(drafts: RecoveryDraft[]): void {
  const content = drafts.length === 1 ? drafts[0] : { schemaVersion: 2, drafts }
  exportRecoveryValue(content, `synapse-${drafts.length > 1 ? 'change-set' : 'draft'}-${drafts[0].entityId}.json`)
}

/** User-triggered export; callers revalidate their account and exact record first. */
export function exportRecoveryValue(content: unknown, filename: string): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  try { anchor.click() }
  finally { setTimeout(() => URL.revokeObjectURL(url), 1000) }
}
