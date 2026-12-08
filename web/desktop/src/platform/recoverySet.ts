import type { RecoveryDraft } from './drafts'

export function recoveryStatus(members: RecoveryDraft[]): string {
  const draft = members[0]
  if (!draft) return 'Unavailable draft'
  switch (draft.workflow) {
    case 'time_block_form': return 'Time-block schedule · Unsubmitted'
    case 'time_block_review': return 'Time-block save · Acknowledgment pending'
    case 'calendar_recurrence_edit': return 'Recurring schedule · Acknowledgment pending'
    case 'graph_checkpoint': return 'Graph checkpoint · Acknowledgment pending'
    case 'graph_view_save': return 'Graph view save · Acknowledgment pending'
    case 'page_template_insert': return 'Page template insertion · Acknowledgment pending'
    case 'habit_session_form': return 'Habit session input · Unsubmitted'
    case 'habit_session_operation': return `Habit change · ${draft.payload.outcome === 'rejected' ? 'Current review required' : 'Acknowledgment pending'}`
    case 'focus_session': return 'Completed Focus · Acknowledgment pending'
    case 'focus_effort': return 'Quest effort · Acknowledgment pending'
    case 'quest_undo': return `Undo completion · ${draft.payload.outcome === 'rejected' ? 'Current review required' : 'Acknowledgment pending'}`
    case 'quest_completion': return 'Completion · Review required'
    case 'capture_form': return 'Unsubmitted form'
    case 'vault_tag': return 'Vault tag · Acknowledgment pending'
    case 'capture_tag': return 'Capture tag · Acknowledgment pending'
    case 'capture_archive': return 'Capture Archive · Acknowledgment pending'
    case 'collection_form': return 'Collection form · Review required'
    case 'databank_schema_form': return 'Collection schema · Unsubmitted'
    case 'habit_form': return 'Habit form · Review required'
    case 'quest_step_form': return 'Task step form · Review required'
    case 'page_version_form': return 'Version title · Review required'
    case 'page_quest_form': return 'Private Quest preview · Unsubmitted'
    case 'page_quest_operation': return `Private Quest save · ${draft.payload.outcome === 'rejected' ? 'Source review required' : 'Acknowledgment pending'}`
    case 'page_restore': return 'Page restore · Review required'
    case 'quest_link_form': return 'Task link selection · Review required'
    case 'quest_capture': return 'Task capture · Review required'
    case 'synix_review': return 'AI decision · Review required'
    case 'synix_prompt': return 'Unsent question · Review required'
    case 'synix_connected_form': return 'Unsent research question · Protected'
    case 'synix_quest_decision': return 'Synix Quest decision · Acknowledgment pending'
    case 'synix_schedule_decision': return 'Synix schedule decision · Acknowledgment pending'
    case 'synix_connected_turn': return 'Synix research question · Acknowledgment pending'
    case 'synix_agent': return `AI request · ${draft.payload.outcome === 'rejected' ? 'Rejected' : 'Acknowledgment pending'}`
    case 'calendar_series_restore': return 'Series restore · Review required'
    case 'quest_collection_restore_form': return 'Collection restore · Unsubmitted choices'
    case 'quest_collection_restore_operation': return `Collection restore · ${draft.payload.outcome === 'rejected' ? 'Current review required' : 'Acknowledgment pending'}`
  }
  if (draft.pendingOperationId) return `${members.length} items · Change set`
  if (draft.schemaVersion !== 2) return 'Legacy draft'
  if (draft.entityType === 'page_version' && draft.operationId && draft.baseRevision === null) return 'Submitted snapshot · Acknowledgment pending'
  if (draft.entityType === 'capture_item' && draft.restore && draft.operationId) return 'Capture restore · Acknowledgment pending'
  if (draft.operationId) return `${draft.recovery ? 'Reviewed' : 'Submitted'} edits · Review required`
  return 'Unsubmitted edits'
}

export function groupRecoveryDrafts(drafts: RecoveryDraft[]): RecoveryDraft[][] {
  const groups = new Map<string, RecoveryDraft[]>()
  for (const draft of drafts) {
    const key = draft.pendingOperationId
      ? JSON.stringify([draft.userId, draft.pendingOperationId])
      : draft.key
    const members = groups.get(key) ?? []
    members.push(draft)
    groups.set(key, members)
  }
  return [...groups.values()].map(members => members.sort((a, b) =>
    (a.pendingOperationIndex ?? 0) - (b.pendingOperationIndex ?? 0)))
}

export function orderedAtomicDrafts(drafts: RecoveryDraft[]): RecoveryDraft[] {
  const first = drafts[0]
  const members = [...drafts].sort((a, b) => (a.pendingOperationIndex ?? 0) - (b.pendingOperationIndex ?? 0))
  if (!first?.pendingOperationId || first.pendingOperationSize !== drafts.length
    || new Set(drafts.map(draft => `${draft.entityType}:${draft.entityId}`)).size !== drafts.length
    || members.some((draft, index) => draft.userId !== first.userId || draft.vaultId !== first.vaultId
      || draft.pendingOperationId !== first.pendingOperationId || draft.pendingOperationSize !== drafts.length
      || draft.pendingOperationIndex !== index || !draft.generation)) {
    throw new Error('This change set has missing membership information. Export it to preserve all changes.')
  }
  return members
}
