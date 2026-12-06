import { browserRequest } from './browserSession'

export type FiledRecord = {
  page_id: string
  page_title: string
  collection_id: string
  collection_name: string
}
export type CaptureLink = { id: string; title: string; disposition: 'keep' | 'archive'; archived: boolean }
export type RecordContext = FiledRecord & {
  source: CaptureLink | null
}
export type FiledRecords = { records: FiledRecord[]; after: string | null }
export type FilingKind = 'page' | 'quest'
export type DirectDestination = { id: string; title: string; kind: FilingKind }
export type DirectDestinations = { destinations: DirectDestination[]; after: string | null }

const root = (vault: string) => `/vaults/${encodeURIComponent(vault)}/databank/provenance`
const directRoot = (vault: string) => `/vaults/${encodeURIComponent(vault)}/filing-provenance`

export function readRecordContext(vault: string, page: string, signal: AbortSignal) {
  return browserRequest<RecordContext>(root(vault) + '/pages/' + encodeURIComponent(page), { signal, cache: 'no-store' })
}

export function readFiledRecords(vault: string, capture: string, signal: AbortSignal,
  options: { after?: string; pageId?: string } = {}) {
  const query = new URLSearchParams()
  if (options.after) query.set('after', options.after)
  if (options.pageId) query.set('page_id', options.pageId)
  return browserRequest<FiledRecords>(root(vault) + '/captures/' + encodeURIComponent(capture) + (query.size ? '?' + query : ''),
    { signal, cache: 'no-store' })
}

export function readDirectDestinations(vault: string, capture: string, signal: AbortSignal, after?: string) {
  const query = after ? `?after=${encodeURIComponent(after)}` : ''
  return browserRequest<DirectDestinations>(directRoot(vault) + '/captures/' + encodeURIComponent(capture) + query,
    { signal, cache: 'no-store' })
}

export function readDirectSource(vault: string, kind: FilingKind, target: string, signal: AbortSignal) {
  return browserRequest<CaptureLink | null>(directRoot(vault) + '/targets/' + kind + '/' + encodeURIComponent(target),
    { signal, cache: 'no-store' })
}
