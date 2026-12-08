import { browserRequest } from '../platform/browserSession'
import { invoke } from '../platform/invoke'
import { isDesktop } from '../platform/runtime'

export type SearchEntityType = 'page' | 'block' | 'quest' | 'q_card' | 'calendar_event' | 'time_block'
export type SearchSourceModule = 'pages' | 'quests' | 'q_cards' | 'calendar'
export type SearchMatchField =
  | 'title'
  | 'block_content'
  | 'description'
  | 'body'
  | 'audio_transcription'
  | 'category'
  | 'subtask_title'
  | 'tag'
  | 'folder'
  | 'collection'
  | 'location'
  | 'recurrence_rule'

export type SearchResultParent = {
  entity_type: 'page' | 'quest' | 'folder' | 'quest_collection'
  entity_id: string
  title: string
  revision?: string | null
}

export type SearchResultMetadata = {
  folder_id?: string | null
  collection_id?: string | null
  status?: string | null
  priority?: string | null
  due_date?: string | null
  start_time?: string | null
  end_time?: string | null
  is_pinned?: boolean | null
  is_starred?: boolean | null
  is_triaged?: boolean | null
  exclude_from_ai?: boolean | null
  tags?: string[]
}

export type SearchResult = {
  entity_type: SearchEntityType
  entity_id: string
  vault_id: string
  source_module: SearchSourceModule
  title: string
  snippet: string
  score: number
  match_fields: SearchMatchField[]
  last_modified: string
  revision?: string | null
  parent?: SearchResultParent | null
  metadata: SearchResultMetadata
}

export type SearchResponse = {
  query: string
  total: number
  results: SearchResult[]
}

export type SearchVaultParams = {
  vaultId: string
  query: string
  entityTypes?: SearchEntityType[]
  tagId?: string | null
  status?: string | null
  start?: string | null
  end?: string | null
  limit?: number
  targetId?: string
  validateResults?: Pick<SearchResult, 'entity_type' | 'entity_id'>[]
}

export async function searchVault(params: SearchVaultParams, signal?: AbortSignal): Promise<SearchResponse> {
  if (!isDesktop()) {
    const query = new URLSearchParams({
      query: params.query,
      limit: String(params.limit ?? 30),
    })
    for (const entityType of params.entityTypes ?? []) query.append('entity_type', entityType)
    if (params.tagId) query.set('tag_id', params.tagId)
    if (params.status) query.set('status', params.status)
    if (params.start) query.set('start', params.start)
    if (params.end) query.set('end', params.end)
    if (params.targetId) query.set('target_id', params.targetId)
    for (const result of params.validateResults ?? []) {
      query.append('validate_result', result.entity_type + ':' + result.entity_id)
    }
    return browserRequest<SearchResponse>(
      `/vaults/${encodeURIComponent(params.vaultId)}/search?${query.toString()}`,
      { signal, cache: 'no-store' },
    )
  }
  return invoke<SearchResponse>('search_vault_remote', {
    vaultId: params.vaultId,
    query: params.query,
    entityTypes: params.entityTypes?.length ? params.entityTypes : null,
    tagId: params.tagId ?? null,
    status: params.status ?? null,
    start: params.start ?? null,
    end: params.end ?? null,
    limit: params.limit ?? null,
  })
}
