import { create } from 'zustand'
import { searchVault, type SearchEntityType, type SearchResult } from '../api/search'

export type SearchFilters = {
  entityTypes: SearchEntityType[]
  tagId: string | null
  tagVaultId: string | null
  status: string | null
  start: string | null
  end: string | null
}

type SearchState = {
  query: string
  filters: SearchFilters
  results: SearchResult[]
  resultVaultId: string | null
  resultNeedsRefresh: boolean
  total: number
  isLoading: boolean
  error: string | null
  setQuery: (query: string) => void
  restoreSearch: (query: string, filters: SearchFilters) => void
  toggleEntityType: (entityType: SearchEntityType) => void
  setTagId: (tagId: string | null, vaultId: string | null) => void
  setStatus: (status: string | null) => void
  setDateRange: (start: string | null, end: string | null) => void
  clearFilters: () => void
  clearResults: () => void
  runSearch: (vaultId: string, publish?: () => boolean) => Promise<void>
}

const DEFAULT_FILTERS: SearchFilters = {
  entityTypes: [],
  tagId: null,
  tagVaultId: null,
  status: null,
  start: null,
  end: null,
}

const RESET_RESULTS = {
  results: [],
  resultVaultId: null,
  resultNeedsRefresh: false,
  total: 0,
  isLoading: false,
  error: null,
}

let searchRequestId = 0
let activeSearch: AbortController | null = null

function retireSearch() {
  searchRequestId++
  activeSearch?.abort()
  activeSearch = null
}

export function searchTagForVault(filters: SearchFilters, vaultId: string | null): string | null {
  return vaultId !== null && filters.tagVaultId === vaultId ? filters.tagId : null
}

function hasRunnableSearch(query: string, filters: SearchFilters, tagId: string | null): boolean {
  return (
    query.trim().length > 0 ||
    filters.entityTypes.length > 0 ||
    tagId !== null ||
    filters.status !== null ||
    filters.start !== null ||
    filters.end !== null
  )
}

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const useSearchStore = create<SearchState>((set, get) => ({
  query: '',
  filters: DEFAULT_FILTERS,
  ...RESET_RESULTS,

  setQuery: (query) => {
    retireSearch()
    set({ query, ...RESET_RESULTS })
  },

  restoreSearch: (query, filters) => {
    retireSearch()
    set({ query, filters, ...RESET_RESULTS })
  },

  toggleEntityType: (entityType) => {
    retireSearch()
    set((state) => {
      const entityTypes = state.filters.entityTypes.includes(entityType)
        ? state.filters.entityTypes.filter((item) => item !== entityType)
        : [...state.filters.entityTypes, entityType]
      return { filters: { ...state.filters, entityTypes }, ...RESET_RESULTS }
    })
  },

  setTagId: (tagId, vaultId) => {
    retireSearch()
    set(state => ({ filters: { ...state.filters, tagId, tagVaultId: tagId ? vaultId : null }, ...RESET_RESULTS }))
  },
  setStatus: (status) => { retireSearch(); set(state => ({ filters: { ...state.filters, status }, ...RESET_RESULTS })) },
  setDateRange: (start, end) => { retireSearch(); set(state => ({ filters: { ...state.filters, start, end }, ...RESET_RESULTS })) },
  clearFilters: () => { retireSearch(); set({ filters: DEFAULT_FILTERS, ...RESET_RESULTS }) },
  clearResults: () => { retireSearch(); set({ ...RESET_RESULTS }) },

  runSearch: async (vaultId, publish) => {
    retireSearch()
    const { query, filters } = get()
    const tagId = searchTagForVault(filters, vaultId)
    if (!hasRunnableSearch(query, filters, tagId)) {
      set({ ...RESET_RESULTS })
      return
    }

    const requestId = searchRequestId
    const controller = new AbortController()
    activeSearch = controller
    set({ ...RESET_RESULTS, isLoading: true, resultVaultId: vaultId })

    try {
      const criteria = { vaultId, query, entityTypes: filters.entityTypes, tagId,
        status: filters.status, start: filters.start, end: filters.end, limit: 30 }
      const response = await searchVault(criteria, controller.signal)
      if (requestId !== searchRequestId) return
      if (publish && !publish()) { get().clearResults(); return }
      const candidates = response.results.filter(result => result.vault_id === vaultId)
      if (!publish || candidates.length === 0) {
        const matchesVault = candidates.length === response.results.length
        set({ results: candidates, total: !publish && matchesVault ? response.total : candidates.length,
          resultNeedsRefresh: Boolean(publish && !matchesVault), isLoading: false })
        return
      }
      // The browser may receive a held response after a matching record was
      // retired elsewhere. Reopen only these bounded IDs, without a second
      // full-library search, and publish the fresh projection and count.
      const current = await searchVault({ ...criteria, validateResults: candidates }, controller.signal)
      if (requestId !== searchRequestId) return
      if (!publish()) { get().clearResults(); return }
      const keys = new Set(candidates.map(item => item.entity_type + ':' + item.entity_id))
      const visible = current.results.filter(item => item.vault_id === vaultId && keys.has(item.entity_type + ':' + item.entity_id))
      set({ results: visible, total: visible.length, isLoading: false,
        resultNeedsRefresh: visible.length < response.results.length })
    } catch (error) {
      if (requestId !== searchRequestId) return
      if (publish && !publish()) { get().clearResults(); return }
      set({ results: [], total: 0, isLoading: false, error: messageFromError(error) })
    } finally {
      if (activeSearch === controller) activeSearch = null
    }
  },
}))
