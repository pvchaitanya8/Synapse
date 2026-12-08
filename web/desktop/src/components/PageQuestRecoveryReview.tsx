import { useMemo } from 'react'
import type { RecoveryDraft } from '../platform/drafts'
import { inspectPageQuestOperation, readPageQuestForm } from '../platform/pageQuests'
import PageQuestEditor from './PageQuestEditor'

export default function PageQuestRecoveryReview({ draft, onBusyChange, onBeforeLeave, onDraftChange, onSaved, onDiscard, onClose }: {
  draft: RecoveryDraft; onBusyChange: (busy: boolean) => void
  onBeforeLeave: (keep: (() => Promise<void>) | null) => void; onDraftChange: (draft: RecoveryDraft) => void
  onSaved: () => Promise<void>; onDiscard: (draft: RecoveryDraft) => void; onClose: () => void
}) {
  const inspected = useMemo(() => {
    try { return { source: draft.workflow === 'page_quest_form' ? readPageQuestForm(draft).source : inspectPageQuestOperation(draft).source } }
    catch (error) { return { error: error instanceof Error ? error.message : 'Export this preview to preserve its input.' } }
  }, [draft])
  if (!inspected.source) return <p role="alert">{inspected.error}</p>
  return <>
    <PageQuestEditor vaultId={draft.vaultId} pageId={inspected.source.id} previous={draft} embedded
      onBusyChange={onBusyChange} onBeforeLeave={onBeforeLeave} onClose={onClose}
      onResumeDraft={onDraftChange} onSaved={onSaved} onDiscardDraft={onDiscard} />
  </>
}
