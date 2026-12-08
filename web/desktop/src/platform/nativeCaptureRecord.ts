import type { CaptureItem } from '../types/workspace'

export type NativeCaptureRecord = Omit<CaptureItem, 'kind'>

/** UI-only kind is derived from source; unfamiliar persisted fields require inspection. */
export function nativeCaptureSnapshot(input: CaptureItem): NativeCaptureRecord {
  const record = structuredClone(input)
  const allowed = new Set(['id', 'user_id', 'vault_id', 'title', 'body', 'source', 'is_triaged', 'triaged_to_type',
    'triaged_to_id', 'kind', 'color', 'is_pinned', 'reminder_at', 'audio_url', 'audio_transcription',
    'hlc_timestamp', 'is_deleted', 'created_at', 'updated_at'])
  if (Object.keys(record).some(key => !allowed.has(key))) throw new Error('Unfamiliar Capture properties require inspection before continuing.')
  delete record.kind
  return { ...record, color: record.color ?? 'default', is_pinned: record.is_pinned ?? false,
    reminder_at: record.reminder_at ?? null, audio_url: record.audio_url ?? null,
    audio_transcription: record.audio_transcription ?? null }
}
