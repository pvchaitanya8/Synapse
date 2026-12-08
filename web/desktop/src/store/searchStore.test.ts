import { beforeEach, describe, expect, it, vi } from 'vitest'
import { searchVault, type SearchResponse } from '../api/search'
import { useSearchStore } from './searchStore'

vi.mock('../api/search', () => ({ searchVault: vi.fn() }))
const search = vi.mocked(searchVault)
const response: SearchResponse = { query: 'private', total: 1, results: [{ entity_type: 'page', entity_id: 'page-private', vault_id: 'vault-a', source_module: 'pages', title: 'Private notes', snippet: '', score: 1, match_fields: ['title'], last_modified: '', metadata: {} }] }

beforeEach(() => {
  useSearchStore.getState().clearResults()
  useSearchStore.setState(useSearchStore.getInitialState(), true)
  search.mockReset()
})

describe('search response ordering', () => {
  it('keeps an expired result window distinct from a completed search with no matches', async () => {
    const firstWindow = Array.from({ length: 30 }, (_, index) => ({ ...response.results[0], entity_id: String(index) }))
    search
      .mockResolvedValueOnce({ ...response, total: 31, results: firstWindow })
      .mockResolvedValueOnce({ ...response, total: 0, results: [] })
      .mockResolvedValueOnce({ ...response, total: 0, results: [] })
    const store = useSearchStore.getState()
    store.setQuery('private')
    await store.runSearch('vault-a', () => true)
    expect(useSearchStore.getState()).toMatchObject({ resultNeedsRefresh: true, results: [], total: 0 })

    await store.runSearch('vault-a', () => true)
    expect(useSearchStore.getState()).toMatchObject({ resultNeedsRefresh: false, results: [], total: 0 })
  })

  it('cancels a held confirmation when Search is edited, even if its transport delivers a reply', async () => {
    let resolveConfirmation!: (value: SearchResponse) => void
    let signal: AbortSignal | undefined
    search.mockResolvedValueOnce(response)
    search.mockImplementationOnce((_criteria, active) => {
      signal = active
      return new Promise(resolve => { resolveConfirmation = resolve })
    })
    const store = useSearchStore.getState()
    store.setQuery('private')
    const pending = store.runSearch('vault-a', () => true)
    await Promise.resolve()
    expect(signal?.aborted).toBe(false)
    store.setQuery('another Vault note')
    expect(signal?.aborted).toBe(true)
    resolveConfirmation(response)
    await pending
    expect(useSearchStore.getState()).toMatchObject({ query: 'another Vault note', results: [], error: null })
  })

  it('does not restore cleared results when an earlier request completes', async () => {
    let finish!: (value: SearchResponse) => void
    search.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    useSearchStore.getState().setQuery('private')
    const pending = useSearchStore.getState().runSearch('vault-a')
    useSearchStore.getState().setQuery('')
    finish(response)
    await pending
    expect(useSearchStore.getState().results).toEqual([])
    expect(useSearchStore.getState().isLoading).toBe(false)
  })

  it('ignores a previous status result before a new filtered request starts', async () => {
    let fail!: (reason: Error) => void
    search.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    useSearchStore.getState().setQuery('private')
    const pending = useSearchStore.getState().runSearch('vault-a')
    useSearchStore.getState().setStatus('completed')
    fail(new Error('Old search failed'))
    await pending
    expect(useSearchStore.getState().error).toBeNull()
    expect(useSearchStore.getState().filters.status).toBe('completed')
  })

  it('does not restore prior-account results after session cleanup', async () => {
    let finish!: (value: SearchResponse) => void
    search.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    useSearchStore.getState().setQuery('private')
    const pending = useSearchStore.getState().runSearch('vault-a')
    useSearchStore.getState().clearResults()
    useSearchStore.setState(useSearchStore.getInitialState(), true)
    finish(response)
    await pending
    expect(useSearchStore.getState().query).toBe('')
    expect(useSearchStore.getState().results).toEqual([])
  })
  it('sends a selected tag only within its original Vault, including on Back', async () => {
    search.mockResolvedValue(response)
    const store = useSearchStore.getState()
    store.setQuery('private')
    store.setTagId('tag-a', 'vault-a')
    const remembered = useSearchStore.getState().filters
    await store.runSearch('vault-a')
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ vaultId: 'vault-a', tagId: 'tag-a' }), expect.any(AbortSignal))
    await store.runSearch('vault-b')
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ vaultId: 'vault-b', tagId: null }), expect.any(AbortSignal))
    store.restoreSearch('private', remembered)
    await store.runSearch('vault-a')
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ vaultId: 'vault-a', tagId: 'tag-a' }), expect.any(AbortSignal))
  })

  it('binds results and totals to the new Vault when a prior response arrives late', async () => {
    let finish!: (value: SearchResponse) => void
    search.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    useSearchStore.getState().setQuery('private')
    const previous = useSearchStore.getState().runSearch('vault-a')
    search.mockResolvedValueOnce(response)
    await useSearchStore.getState().runSearch('vault-b')
    finish(response)
    await previous
    expect(useSearchStore.getState()).toMatchObject({ resultVaultId: 'vault-b', results: [], total: 0, isLoading: false })
  })
})
