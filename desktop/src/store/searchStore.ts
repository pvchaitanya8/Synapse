import { create } from 'zustand'
import { searchVault, type SearchEntityType, type SearchResult } from '../api/search'

export type SearchFilters = {
  entityTypes: SearchEntityType[]
  tagId: string | null
  status: string | null
  start: string | null
  end: string | null
}

type SearchState = {
  query: string
  filters: SearchFilters
  results: SearchResult[]
  total: number
  isLoading: boolean
  error: string | null
  setQuery: (query: string) => void
  toggleEntityType: (entityType: SearchEntityType) => void
  setTagId: (tagId: string | null) => void
  setStatus: (status: string | null) => void
  setDateRange: (start: string | null, end: string | null) => void
  clearFilters: () => void
  clearResults: () => void
  runSearch: (vaultId: string) => Promise<void>
}

const DEFAULT_FILTERS: SearchFilters = {
  entityTypes: [],
  tagId: null,
  status: null,
  start: null,
  end: null,
}

let searchRequestId = 0

function hasRunnableSearch(query: string, filters: SearchFilters): boolean {
  return (
    query.trim().length > 0 ||
    filters.entityTypes.length > 0 ||
    filters.tagId !== null ||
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
  results: [],
  total: 0,
  isLoading: false,
  error: null,

  setQuery: (query) => set({ query }),

  toggleEntityType: (entityType) => {
    set((state) => {
      const entityTypes = state.filters.entityTypes.includes(entityType)
        ? state.filters.entityTypes.filter((item) => item !== entityType)
        : [...state.filters.entityTypes, entityType]
      return { filters: { ...state.filters, entityTypes } }
    })
  },

  setTagId: (tagId) => set((state) => ({ filters: { ...state.filters, tagId } })),
  setStatus: (status) => set((state) => ({ filters: { ...state.filters, status } })),
  setDateRange: (start, end) => set((state) => ({ filters: { ...state.filters, start, end } })),
  clearFilters: () => set({ filters: DEFAULT_FILTERS }),
  clearResults: () => set({ results: [], total: 0, isLoading: false, error: null }),

  runSearch: async (vaultId) => {
    const { query, filters } = get()
    if (!hasRunnableSearch(query, filters)) {
      set({ results: [], total: 0, isLoading: false, error: null })
      return
    }

    const requestId = searchRequestId + 1
    searchRequestId = requestId
    set({ isLoading: true, error: null })

    try {
      const response = await searchVault({
        vaultId,
        query,
        entityTypes: filters.entityTypes,
        tagId: filters.tagId,
        status: filters.status,
        start: filters.start,
        end: filters.end,
        limit: 30,
      })
      if (requestId !== searchRequestId) return
      set({ results: response.results, total: response.total, isLoading: false, error: null })
    } catch (error) {
      if (requestId !== searchRequestId) return
      set({ results: [], total: 0, isLoading: false, error: messageFromError(error) })
    }
  },
}))
