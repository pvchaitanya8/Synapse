import { browserDownload, browserRequest, browserSessionGuard } from './browserSession'

export type ExportItem = { kind: 'page' | 'collection' | 'canvas'; id: string }
export type ExportSelection = { scope: 'vault' } | { scope: 'items'; items: ExportItem[] }

const countLabels = {
  pages: 'Pages', blocks: 'Blocks', canvases: 'Canvases', nodes: 'Canvas nodes', edges: 'Canvas edges',
  collections: 'Collections', records: 'Records', folders: 'Folders', views: 'Saved views',
} as const
export const exportCounters = Object.entries(countLabels) as [keyof typeof countLabels, string][]

export interface ExportPreview {
  format: 'synapse.cloud-selection.v1'
  snapshot_digest: string
  filename: string
  size_bytes: number
  content_sha256: string
  notice: string
  omissions: string[]
  counts: Record<keyof typeof countLabels, number>
}

const endpoint = (vault: string) => '/api/v1/vaults/' + encodeURIComponent(vault) + '/exports/'

export async function previewCloudExport(vault: string, selection: ExportSelection, signal: AbortSignal): Promise<ExportPreview> {
  const result = await browserRequest<ExportPreview>(endpoint(vault) + 'preview', {
    method: 'POST', body: JSON.stringify(selection), cache: 'no-store', signal,
  })
  if (result?.format !== 'synapse.cloud-selection.v1' || !/^[0-9a-f]{64}$/.test(result.snapshot_digest)
    || !/^[0-9a-f]{64}$/.test(result.content_sha256)
    || result.filename !== 'synapse-cloud-' + vault + '-' + result.snapshot_digest.slice(0, 12) + '.json'
    || !Number.isSafeInteger(result.size_bytes) || result.size_bytes < 1 || result.size_bytes > 5 * 1024 * 1024
    || !Array.isArray(result.omissions) || result.omissions.some(item => typeof item !== 'string')
    || typeof result.notice !== 'string'
    || exportCounters.some(([key]) => !Number.isSafeInteger(result.counts?.[key]) || result.counts[key] < 0)) {
    throw new Error('The server returned an invalid export review.')
  }
  return result
}

export async function downloadCloudExport(vault: string, selection: ExportSelection, preview: ExportPreview, signal: AbortSignal) {
  const current = browserSessionGuard()
  const file = await browserDownload(endpoint(vault) + 'download', preview.size_bytes, {
    method: 'POST', cache: 'no-store', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...selection, snapshot_digest: preview.snapshot_digest }),
  })
  const bytes = await file.arrayBuffer()
  try {
    current()
    signal.throwIfAborted()
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    current()
    signal.throwIfAborted()
    const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    if (actual !== preview.content_sha256) throw new Error('The file did not match the reviewed export.')
    return file
  } finally {
    new Uint8Array(bytes).fill(0)
  }
}
