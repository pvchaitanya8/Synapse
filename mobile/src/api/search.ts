import { api } from './client'

export type SearchEntityType = 'page' | 'block' | 'quest' | 'q_card' | 'calendar_event'
export type SearchSourceModule = 'pages' | 'quests' | 'q_cards' | 'calendar'
export type SearchMatchField =
  | 'title'
  | 'block_content'
  | 'description'
  | 'body'
  | 'audio_transcription'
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
}

export async function searchVault(params: SearchVaultParams): Promise<SearchResponse> {
  const searchParams = new URLSearchParams()
  searchParams.append('query', params.query)
  params.entityTypes?.forEach((entityType) => searchParams.append('entity_type', entityType))
  if (params.tagId) searchParams.append('tag_id', params.tagId)
  if (params.status) searchParams.append('status', params.status)
  if (params.start) searchParams.append('start', params.start)
  if (params.end) searchParams.append('end', params.end)
  if (params.limit) searchParams.append('limit', String(params.limit))

  return api
    .get<SearchResponse>(`/vaults/${params.vaultId}/search`, { params: searchParams })
    .then((response) => response.data)
}
