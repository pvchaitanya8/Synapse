import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SearchEntityType, SearchResult } from '../api/search'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { browserSearchVersion, watchBrowserSearchChanges } from '../platform/browserEntityChanges'
import { invalidateBrowserEntities } from '../platform/browserRepository'
import { confirmBrowserSearchTarget, searchResultKey, searchTarget } from '../platform/browserSearchTarget'
import { browserRequest, browserSessionGuard } from '../platform/browserSession'
import { useNavigationWork } from '../platform/navigationContext'
import { useAuthStore } from '../store/authStore'
import { useCalendarStore } from '../store/calendarStore'
import { useQuestStore } from '../store/questStore'
import { searchTagForVault, useSearchStore } from '../store/searchStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { Tag } from '../types/workspace'
import { CalendarDays, CheckSquare, Clock3, FileText, Inbox, Search, X } from './ui/icons'
import Select from './ui/Select'

type Props = {
  vaultId: string
  returnResultKey: string | null
  onClose: () => void
  onNavigate: (route: string, result: SearchResult) => void
}

const filters: Array<{ type: SearchEntityType; label: string }> = [
  { type: 'page', label: 'Pages' },
  { type: 'block', label: 'Page content' },
  { type: 'quest', label: 'Quests' },
  { type: 'q_card', label: 'Captures' },
  { type: 'calendar_event', label: 'Calendar' },
  { type: 'time_block', label: 'Time blocks' },
]

function ResultIcon({ type }: { type: SearchEntityType }) {
  if (type === 'quest') return <CheckSquare size={17} />
  if (type === 'q_card') return <Inbox size={17} />
  if (type === 'calendar_event') return <CalendarDays size={17} />
  if (type === 'time_block') return <Clock3 size={17} />
  return <FileText size={17} />
}

function resultContext(result: SearchResult, displayTimezone: string): string {
  const details = [result.parent?.title]
  if (result.metadata.status) details.push(result.metadata.status.replaceAll('_', ' '))
  if (result.metadata.due_date) details.push(new Date(result.metadata.due_date).toLocaleDateString())
  if (result.metadata.start_time) details.push(new Date(result.metadata.start_time).toLocaleDateString(undefined,
    result.entity_type === 'time_block' ? { timeZone: displayTimezone } : undefined))
  return details.filter(Boolean).join(' · ')
}

export default function ResearchSearchDialog({ vaultId, returnResultKey, onClose, onNavigate }: Props) {
  const query = useSearchStore(state => state.query)
  const searchFilters = useSearchStore(state => state.filters)
  const results = useSearchStore(state => state.results)
  const resultVaultId = useSearchStore(state => state.resultVaultId)
  const resultNeedsRefresh = useSearchStore(state => state.resultNeedsRefresh)
  const total = useSearchStore(state => state.total)
  const loading = useSearchStore(state => state.isLoading)
  const error = useSearchStore(state => state.error)
  const setQuery = useSearchStore(state => state.setQuery)
  const toggleEntityType = useSearchStore(state => state.toggleEntityType)
  const setStatus = useSearchStore(state => state.setStatus)
  const setTagId = useSearchStore(state => state.setTagId)
  const actor = useAuthStore(state => state.user?.id)
  const ownsTagScope = useWorkspaceStore(state => Boolean(actor && state.vaults.some(vault => vault.id === vaultId
    && vault.user_id === actor && vault.vault_type === 'cloud' && !vault.is_deleted)))
  const [connection, setConnection] = useState(() => ({ online: navigator.onLine }))
  const connected = connection.online
  const [labelState, setLabelState] = useState<{ status: 'pending' | 'unavailable' } | {
    status: 'ready'; vaultId: string; tags: Pick<Tag, 'id' | 'name'>[]
  }>({ status: 'pending' })
  const labelRequest = useRef<AbortController | null>(null)
  const labelsReady = connected && ownsTagScope && labelState.status === 'ready' && labelState.vaultId === vaultId
  const currentTags = labelsReady ? labelState.tags : []
  const selectedTagId = searchTagForVault(searchFilters, vaultId)
  const selectedTagUnavailable = Boolean(selectedTagId && labelsReady && !currentTags.some(tag => tag.id === selectedTagId))
  useEffect(() => {
    if (!connection.online || !ownsTagScope) return
    const load = async () => {
      labelRequest.current?.abort()
      setLabelState({ status: 'pending' })
      const version = browserSearchVersion()
      if (!navigator.onLine || version === null) return
      const active = new AbortController()
      labelRequest.current = active
      const guard = browserSessionGuard()
      const current = () => {
        try { guard() } catch { return false }
        return !active.signal.aborted && navigator.onLine && browserSearchVersion() === version
          && useWorkspaceStore.getState().activeVaultId === vaultId
      }
      try {
        const tags = await browserRequest<Tag[]>('/vaults/' + encodeURIComponent(vaultId) + '/tags',
          { cache: 'no-store', signal: active.signal })
        if (!current()) return
        setLabelState({ status: 'ready', vaultId, tags: tags
          .filter(tag => tag.vault_id === vaultId && !tag.is_deleted)
          .sort((left, right) => left.name.localeCompare(right.name))
          .map(({ id, name }) => ({ id, name })) })
      } catch {
        if (current()) setLabelState({ status: 'unavailable' })
      }
    }
    void load()
    const stop = watchBrowserSearchChanges(() => {
      invalidateBrowserEntities()
      void load()
    })
    return () => { labelRequest.current?.abort(); stop() }
  }, [connection, ownsTagScope, vaultId])
  const clearFilters = useSearchStore(state => state.clearFilters)
  const clearResults = useSearchStore(state => state.clearResults)
  const runSearch = useSearchStore(state => state.runSearch)
  const setActiveQuestId = useQuestStore(state => state.setActiveQuestId)
  const setActiveEventId = useCalendarStore(state => state.setActiveEventId)
  const displayTimezone = useCalendarStore(state => state.displayTimezone)
  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const returnTarget = useRef<HTMLButtonElement>(null)
  const pendingFocus = useRef(returnResultKey)
  const openRequest = useRef<AbortController | null>(null)
  const focusOfflineInput = useRef(false)
  const navigation = useNavigationWork()
  const [composing, setComposing] = useState(false)
  const [opening, setOpening] = useState(false)
  const [waitingForChanges, setWaitingForChanges] = useState(false)
  const [openError, setOpenError] = useState('')

  useFocusTrap(dialogRef, { active: true, onEscape: onClose, initialFocusRef: inputRef, restoreFocus: false })

  const hasIntent = query.trim().length > 0
    || searchFilters.entityTypes.length > 0
    || searchFilters.status !== null
    || selectedTagId !== null
    || searchFilters.start !== null
    || searchFilters.end !== null

  useLayoutEffect(() => {
    const cancelValidation = () => {
      openRequest.current?.abort()
      openRequest.current = null
    }
    const retire = () => {
      cancelValidation()
      clearResults()
    }
    // A navigation guard may keep this history entry open. Leave its results
    // available while cancelling the action that was bound to the old click.
    const historyChanged = () => { cancelValidation(); setOpening(false) }
    const visibility = () => { if (document.visibilityState !== 'visible') { retire(); setOpening(false) } }
    const connectionChanged = (event: Event) => {
      const online = event.type === 'online'
      labelRequest.current?.abort()
      setConnection({ online })
      setLabelState({ status: 'pending' })
      if (online) {
        invalidateBrowserEntities()
      } else {
        focusOfflineInput.current = Boolean(document.activeElement?.closest(
          '.research-search-result, .research-search-state, [aria-label="Search by Vault tag"]',
        ))
        retire()
        setOpening(false)
        setWaitingForChanges(false)
        setOpenError('')
      }
    }
    retire()
    setOpening(false)
    setOpenError('')
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('popstate', historyChanged)
    window.addEventListener('offline', connectionChanged)
    window.addEventListener('online', connectionChanged)
    return () => {
      retire()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('popstate', historyChanged)
      window.removeEventListener('offline', connectionChanged)
      window.removeEventListener('online', connectionChanged)
    }
  }, [clearResults, vaultId])

  useLayoutEffect(() => {
    if (connected || !focusOfflineInput.current) return
    focusOfflineInput.current = false
    inputRef.current?.focus()
  }, [connected])

  const runVisibleSearch = useCallback(() => {
    if (!navigator.onLine || document.visibilityState !== 'visible') return true
    const guard = browserSessionGuard()
    const entityVersion = browserSearchVersion()
    setWaitingForChanges(entityVersion === null)
    if (entityVersion === null) return false
    void runSearch(vaultId, () => {
      try {
        guard()
        return navigator.onLine && document.visibilityState === 'visible' && browserSearchVersion() === entityVersion
          && useWorkspaceStore.getState().activeVaultId === vaultId
      } catch { return false }
    })
    return true
  }, [runSearch, vaultId])

  useEffect(() => {
    if (composing) return
    if (!connection.online || !hasIntent) {
      clearResults()
      return
    }
    let timer = 0
    const runWhenSettled = () => {
      if (!runVisibleSearch()) timer = window.setTimeout(runWhenSettled, 1000)
    }
    const search = () => {
      window.clearTimeout(timer)
      if (document.visibilityState === 'visible') timer = window.setTimeout(runWhenSettled, 300)
      else clearResults()
    }
    const stopWatching = watchBrowserSearchChanges(() => {
      clearResults()
      search()
    })
    search()
    document.addEventListener('visibilitychange', search)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', search)
      stopWatching()
    }
  }, [clearResults, composing, connection, hasIntent, query, runVisibleSearch, searchFilters])

  const settled = connected && hasIntent && resultVaultId === vaultId && !error && !openError && !loading
  const orderedResults = useMemo(
    () => connected && resultVaultId === vaultId
      ? [...results].sort((left, right) => right.score - left.score || right.last_modified.localeCompare(left.last_modified)) : [],
    [connected, resultVaultId, results, vaultId],
  )
  useEffect(() => {
    if (!settled || resultNeedsRefresh || !pendingFocus.current) return
    pendingFocus.current = null
    if (document.activeElement === inputRef.current && document.visibilityState === 'visible') {
      returnTarget.current?.focus()
    }
  }, [orderedResults, resultNeedsRefresh, settled])

  const openResult = async (result: SearchResult, trigger: HTMLElement) => {
    if (!navigator.onLine || openRequest.current || result.vault_id !== vaultId) return
    const active = new AbortController(), guard = browserSessionGuard()
    const version = browserSearchVersion()
    const requireCurrentVersion = () => {
      if (version === null || browserSearchVersion() !== version) throw new Error('The workspace changed during navigation.')
    }
    const current = () => {
      guard()
      const state = useSearchStore.getState()
      return navigator.onLine && !active.signal.aborted && document.visibilityState === 'visible'
        && useWorkspaceStore.getState().activeVaultId === vaultId && state.resultVaultId === vaultId && state.results.includes(result)
    }
    try { if (!current()) return } catch { return }
    openRequest.current = active
    setOpening(true); setOpenError('')
    try {
      requireCurrentVersion()
      if (navigation && !await navigation.requestLeave(trigger)) return
      if (!current()) return
      requireCurrentVersion()
      const fresh = await confirmBrowserSearchTarget(searchTarget(result), query, searchFilters, active.signal, () => {
        if (!current()) throw new Error('Search navigation was retired.')
        requireCurrentVersion()
      })
      if (!current()) return
      requireCurrentVersion()
      if (fresh.title !== result.title || fresh.snippet !== result.snippet) throw new Error('Search result changed.')
      if (result.entity_type === 'page') onNavigate('page/' + result.entity_id, result)
      else if (result.entity_type === 'block' && result.parent?.entity_type === 'page') onNavigate('page/' + result.parent.entity_id, result)
      else if (result.entity_type === 'quest') {
        setActiveQuestId(result.entity_id)
        onNavigate('quests', result)
      } else if (result.entity_type === 'calendar_event') {
        setActiveEventId(result.entity_id)
        onNavigate('calendar', result)
      } else if (result.entity_type === 'time_block') {
        onNavigate('calendar?block=' + encodeURIComponent(result.entity_id), result)
      } else onNavigate('inbox?capture=' + encodeURIComponent(result.entity_id), result)
    } catch {
      try {
        if (current()) {
          clearResults()
          setOpenError('This result changed or is unavailable. Search again to see current records.')
          inputRef.current?.focus()
        }
      } catch { /* The original workspace closed. */ }
    } finally {
      if (openRequest.current === active) {
        openRequest.current = null
        setOpening(false)
      }
    }
  }

  return <div className="research-search-overlay" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="research-search-title" tabIndex={-1} className="research-search-dialog">
      <header>
        <Search size={19} aria-hidden="true" />
        <h2 id="research-search-title" className="sr-only">Search workspace</h2>
        <input ref={inputRef} aria-label="Search workspace" placeholder="Search pages, quests, captures, events and time blocks" value={query} onChange={event => { pendingFocus.current = null; setOpenError(''); setQuery(event.target.value) }} onCompositionStart={() => { pendingFocus.current = null; clearResults(); setComposing(true) }} onCompositionEnd={() => setComposing(false)} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && !composing) { setOpenError(''); runVisibleSearch() } }} />
        {query && <button type="button" aria-label="Clear workspace search" onClick={() => { setQuery(''); inputRef.current?.focus() }}><X size={15} /></button>}
        {connected && hasIntent && !composing && waitingForChanges && <span role="status">Waiting for workspace changes…</span>}
        {connected && loading && <span role="status">Searching...</span>}
        {connected && opening && <span role="status">Checking result…</span>}
        <button type="button" aria-label="Close search" onClick={onClose}><X size={17} /></button>
      </header>
      <div className="research-search-filters" aria-label="Search filters">
        {filters.map(filter => <button key={filter.type} type="button" aria-pressed={searchFilters.entityTypes.includes(filter.type)} onClick={() => toggleEntityType(filter.type)}>{filter.label}</button>)}
        <Select ariaLabel="Quest status" layer="command" value={searchFilters.status ?? 'all'} onValueChange={value => setStatus(value === 'all' ? null : value)} options={[{ value: 'all', label: 'Any quest status' }, { value: 'not_started', label: 'Not started' }, { value: 'in_progress', label: 'In progress' }, { value: 'completed', label: 'Completed' }]} />
        {connected && ownsTagScope && <Select ariaLabel="Search by Vault tag" layer="command" value={selectedTagId ?? 'all'}
          disabled={!labelsReady}
          onValueChange={value => { pendingFocus.current = null; setOpenError(''); setTagId(value === 'all' ? null : value, vaultId) }}
          options={[{ value: 'all', label: 'Any tag' }, ...currentTags.map(tag => ({ value: tag.id, label: tag.name })),
            ...(selectedTagId && !currentTags.some(tag => tag.id === selectedTagId)
              ? [{ value: selectedTagId, label: labelState.status === 'pending' ? 'Checking selected tag' : 'Unavailable tag' }] : [])]} />}
        {selectedTagUnavailable && <span role="status">The selected tag is unavailable in this Vault.</span>}
        {connected && ownsTagScope && labelState.status === 'unavailable' && <span role="status">Vault tags could not be loaded.</span>}
        {(searchFilters.entityTypes.length > 0 || searchFilters.status || selectedTagId || searchFilters.start || searchFilters.end) && <button type="button" className="research-search-clear" onClick={clearFilters}>Clear filters</button>}
      </div>
      <div className="research-search-results" aria-live="polite">
        {!connected && <div className="research-search-state"><strong>Search is offline</strong><span>Reconnect to check this Vault. It has no offline Search index.</span></div>}
        {connected && openError && <div className="research-search-state is-error" role="alert">{openError}</div>}
        {connected && !hasIntent && <div className="research-search-prompt"><Search size={24} /><strong>Find anything in this vault</strong><p>Search titles and content, or narrow results by type.</p></div>}
        {connected && hasIntent && error && <div className="research-search-state is-error" role="alert"><strong>Search unavailable</strong><span>{error}</span><button type="button" onClick={runVisibleSearch}>Try again</button></div>}
        {settled && resultNeedsRefresh && <div className="research-search-state"><span>Refresh to check for current matches.</span><button type="button" onClick={runVisibleSearch}>Refresh search</button></div>}
        {settled && !resultNeedsRefresh && orderedResults.length === 0 && <div className="research-search-state"><strong>No results</strong><span>Try another phrase or remove a filter.</span></div>}
        {!error && orderedResults.map(result => <button key={searchResultKey(result)} ref={searchResultKey(result) === returnResultKey ? returnTarget : undefined} type="button" className="research-search-result" disabled={opening} onClick={event => void openResult(result, event.currentTarget)}>
          <span className="research-search-result-icon"><ResultIcon type={result.entity_type} /></span>
          <span className="research-search-result-copy"><strong>{result.title || 'Untitled'}</strong>{resultContext(result, displayTimezone) && <small>{resultContext(result, displayTimezone)}</small>}<span>{result.snippet || result.match_fields.join(', ')}</span></span>
          <small>{result.source_module.replace('_', ' ')}</small>
        </button>)}
        {!error && orderedResults.length > 0 && <footer>{total} current result{total === 1 ? '' : 's'}{total === 30 ? ' · Narrow your search for more detail' : ''}</footer>}
      </div>
    </div>
  </div>
}
