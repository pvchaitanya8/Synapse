import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate, type NavigateFunction } from 'react-router-dom'
import { BrowserRequestError, browserLockPending, browserSessionGuard } from '../platform/browserSession'
import { invalidateBrowserEntities } from '../platform/browserRepository'
import {
  readDirectDestinations, readDirectSource, readFiledRecords, readRecordContext,
  type CaptureLink, type DirectDestination, type FiledRecord, type FilingKind,
} from '../platform/databankProvenance'
import { useNavigationWork } from '../platform/navigationContext'
import { useCaptureStore } from '../store/captureStore'
import { useQuestStore } from '../store/questStore'
import { workspaceNavigationGuard } from '../store/workspaceMutation'
import { useWorkspaceStore } from '../store/workspaceStore'
import { Button } from './ui/Button'

function useFilingLookup<T>(vaultId: string, read: (signal: AbortSignal) => Promise<T>) {
  const [value, setValue] = useState<T | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)

  const run = useCallback(async (action: (signal: AbortSignal, current: () => boolean) => Promise<void>, failure: string) => {
    if (request.current || document.hidden || browserLockPending()) return
    const active = new AbortController(), session = browserSessionGuard(), navigation = workspaceNavigationGuard()
    request.current = active
    const current = () => {
      if (request.current !== active || active.signal.aborted || document.hidden || browserLockPending()
        || !navigation() || useWorkspaceStore.getState().activeVaultId !== vaultId) return false
      try { session(); return true } catch { return false }
    }
    setBusy(true)
    setError('')
    try { await action(active.signal, current) }
    catch { if (current()) setError(failure) }
    finally {
      if (request.current === active) {
        request.current = null
        setBusy(false)
      }
    }
  }, [vaultId])

  const refresh = useCallback(() => void run(async (signal, current) => {
    setValue(null)
    try {
      const result = await read(signal)
      if (current()) setValue(result)
    } catch (failure) {
      if (!(failure instanceof BrowserRequestError) || failure.status !== 404) throw failure
    }
  }, 'The current filing link could not be checked. Try again.'), [read, run])

  useEffect(() => {
    let disposed = false
    const visibility = () => {
      if (!document.hidden) { refresh(); return }
      request.current?.abort()
      request.current = null
      setValue(null)
      setError('')
      setBusy(false)
    }
    document.addEventListener('visibilitychange', visibility)
    // A route can update workspace selection in the parent effect of this same commit.
    queueMicrotask(() => { if (!disposed) refresh() })
    return () => {
      disposed = true
      request.current?.abort()
      request.current = null
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [refresh])

  return { value, setValue, busy, error, setError, run, refresh }
}

function useCommittedDisabled(disabled: boolean) {
  const state = useRef(disabled)
  useLayoutEffect(() => { state.current = disabled }, [disabled])
  return state
}

function openSource(vaultId: string, link: CaptureLink, navigate: NavigateFunction) {
  const source = useCaptureStore.getState().captures.find(item => item.id === link.id
    && item.vault_id === vaultId && !item.is_deleted)
  if (!source) return 'The source Capture is no longer available.'
  if (Boolean(source.archived_at) !== link.archived) return 'The source Capture changed while opening. Try the link again.'
  navigate(`/workspace/${vaultId}/inbox?capture=${encodeURIComponent(source.id)}`)
  return ''
}

export function CollectionPageContext({ vaultId, pageId }: { vaultId: string; pageId: string }) {
  const read = useCallback((signal: AbortSignal) => readRecordContext(vaultId, pageId, signal), [vaultId, pageId])
  const { value, setValue, busy, error, setError, run, refresh } = useFilingLookup(vaultId, read)
  const navigate = useNavigate()
  const navigation = useNavigationWork()

  const follow = (destination: 'source' | 'collection', trigger: HTMLElement) => {
    if (!value) return
    void run(async (signal, current) => {
      const approved = await (navigation?.requestLeave(trigger) ?? Promise.resolve(true))
      if (!approved || !current()) return
      if (destination === 'source') {
        invalidateBrowserEntities()
        await useCaptureStore.getState().loadCaptures()
        if (!current()) return
      }
      const latest = await read(signal).catch(failure => {
        if (failure instanceof BrowserRequestError && failure.status === 404) return null
        throw failure
      })
      if (!current()) return
      setValue(latest)
      if (!latest || latest.collection_id !== value.collection_id
        || (destination === 'source' && (!latest.source || latest.source.id !== value.source?.id))) {
        setError('This filing link is no longer available.')
        return
      }
      if (destination === 'source' && latest.source) {
        setError(openSource(vaultId, latest.source, navigate))
      } else navigate(`/workspace/${vaultId}/databank/${latest.collection_id}`)
    }, 'The filing destination could not be opened. Refresh the link and try again.')
  }

  if (!value && !error) return null
  return <section className="databank-provenance" aria-label="Collection context" aria-busy={busy}>
    <h3>Collection record</h3>
    {error && <div role="alert"><p>{error}</p><Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>Refresh link</Button></div>}
    {value && <>
      <div className="databank-provenance-row">
        <div><strong>{value.collection_name}</strong><span>Collection</span></div>
        <Button size="sm" variant="ghost" disabled={busy}
          onClick={event => follow('collection', event.currentTarget)}>Open Collection</Button>
      </div>
      {value.source && <div className="databank-provenance-row">
        <div><strong>{value.source.title.trim() || 'Untitled Capture'}</strong>
          <span>{value.source.archived ? 'Archived Capture'
            : value.source.disposition === 'archive' ? 'Archived when filed' : 'Kept when filed'}</span></div>
        <Button size="sm" variant="ghost" disabled={busy}
          onClick={event => follow('source', event.currentTarget)}>Open source Capture</Button>
      </div>}
    </>}
  </section>
}

export function DirectFilingSource({ vaultId, targetId, kind }: { vaultId: string; targetId: string; kind: FilingKind }) {
  const read = useCallback((signal: AbortSignal) => readDirectSource(vaultId, kind, targetId, signal), [vaultId, kind, targetId])
  const { value, setValue, busy, error, setError, run, refresh } = useFilingLookup(vaultId, read)
  const navigate = useNavigate()
  const navigation = useNavigationWork()

  const follow = (trigger: HTMLElement) => void run(async (signal, current) => {
    if (!value || !(await (navigation?.requestLeave(trigger) ?? Promise.resolve(true))) || !current()) return
    invalidateBrowserEntities()
    await useCaptureStore.getState().loadCaptures()
    if (!current()) return
    const latest = await read(signal)
    if (!current()) return
    setValue(latest)
    setError(latest?.id === value.id ? openSource(vaultId, latest, navigate) : 'This filing link is no longer available.')
  }, 'The source Capture could not be opened. Check the link again.')

  if (!value && !error) return null
  return <section className="databank-provenance" aria-label="Original Capture" aria-busy={busy}>
    <h3>Original Capture</h3>
    {error && <div role="alert"><p>{error}</p><Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>Refresh link</Button></div>}
    {value && <div className="databank-provenance-row">
      <div><strong>{value.title.trim() || 'Untitled Capture'}</strong>
        <span>{value.archived ? 'Archived Capture' : 'Kept when filed'}</span></div>
      <Button size="sm" variant="ghost" disabled={busy} onClick={event => follow(event.currentTarget)}>Open source Capture</Button>
    </div>}
  </section>
}

export function CaptureDirectDestinations({ vaultId, captureId, disabled, onOpen }: {
  vaultId: string
  captureId: string
  disabled: boolean
  onOpen: (kind: FilingKind, id: string) => void
}) {
  const read = useCallback((signal: AbortSignal) => readDirectDestinations(vaultId, captureId, signal), [vaultId, captureId])
  const { value, setValue, busy, error, setError, run, refresh } = useFilingLookup(vaultId, read)
  const disabledNow = useCommittedDisabled(disabled)

  const next = () => {
    if (!value?.after) return
    const after = value.after
    void run(async (signal, current) => {
      const page = await readDirectDestinations(vaultId, captureId, signal, after)
      if (current()) setValue(previous => ({ ...page, destinations: [...(previous?.destinations ?? []), ...page.destinations] }))
    }, 'More filed destinations could not be checked.')
  }

  const follow = (target: DirectDestination) => void run(async (signal, current) => {
    if (disabledNow.current) return
    invalidateBrowserEntities()
    if (target.kind === 'page') await useWorkspaceStore.getState().loadPages(vaultId)
    else await useQuestStore.getState().loadQuests(vaultId)
    if (!current() || disabledNow.current) return
    const latest = await readDirectSource(vaultId, target.kind, target.id, signal)
    if (!current() || disabledNow.current) return
    const rows = target.kind === 'page' ? useWorkspaceStore.getState().pages : useQuestStore.getState().quests
    if (latest?.id !== captureId || !rows.some(row => row.id === target.id && row.vault_id === vaultId && !row.is_deleted)) {
      setValue(previous => previous && { ...previous, destinations: previous.destinations.filter(item => item.id !== target.id
        || item.kind !== target.kind) })
      setError('This filing link is no longer available.')
      return
    }
    onOpen(target.kind, target.id)
  }, 'The filed destination could not be opened. Check the link again.')

  if (!value?.destinations.length && !value?.after && !error) return null
  return <section className="databank-provenance" aria-label="Direct filings" aria-busy={busy}>
    <h3>Direct filings</h3>
    {error && <div role="alert"><p>{error}</p><Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>Refresh link</Button></div>}
    {value?.destinations.length ? <ul>
      {value.destinations.map(target => <li key={`${target.kind}:${target.id}`} className="databank-provenance-row">
        <div><strong>{target.title}</strong><span>{target.kind === 'page' ? 'Page' : 'Quest'}</span></div>
        <Button size="sm" variant="ghost" disabled={disabled || busy}
          aria-label={`Open ${target.kind === 'page' ? 'filed Page' : 'filed Quest'} ${target.title}`} onClick={() => follow(target)}>
          {target.kind === 'page' ? 'Open filed Page' : 'Open filed Quest'}
        </Button>
      </li>)}
    </ul> : null}
    {value?.after && <Button size="sm" variant="ghost" disabled={busy} onClick={next}>More filings</Button>}
  </section>
}

export function CaptureFiledRecords({ vaultId, captureId, disabled, onOpen }: {
  vaultId: string
  captureId: string
  disabled: boolean
  onOpen: (pageId: string) => void
}) {
  const read = useCallback((signal: AbortSignal) => readFiledRecords(vaultId, captureId, signal), [vaultId, captureId])
  const { value, setValue, busy, error, setError, run, refresh } = useFilingLookup(vaultId, read)
  const disabledNow = useCommittedDisabled(disabled)

  const next = () => {
    if (!value?.after) return
    const after = value.after
    void run(async (signal, current) => {
      const page = await readFiledRecords(vaultId, captureId, signal, { after })
      if (current()) setValue(previous => ({ ...page, records: [...(previous?.records ?? []), ...page.records] }))
    }, 'More filed records could not be checked.')
  }

  const follow = (record: FiledRecord) => void run(async (signal, current) => {
    invalidateBrowserEntities()
    await useWorkspaceStore.getState().loadPages(vaultId)
    if (!current() || disabledNow.current) return
    const latest = await readFiledRecords(vaultId, captureId, signal, { pageId: record.page_id })
    if (!current() || disabledNow.current) return
    if (latest.records.length !== 1 || latest.records[0].page_id !== record.page_id) {
      setValue(currentValue => currentValue && {
        ...currentValue, records: currentValue.records.filter(item => item.page_id !== record.page_id),
      })
      setError('This filed record is no longer available.')
      return
    }
    const page = useWorkspaceStore.getState().pages.find(row => row.id === record.page_id
      && row.vault_id === vaultId && !row.is_deleted)
    if (page) onOpen(page.id)
    else setError('This filed record is no longer available.')
  }, 'The filed record could not be opened. Try again.')

  if (!error && !value?.records.length && !value?.after) return null
  return <section className="databank-provenance" aria-label="Filed Databank records" aria-busy={busy}>
    <h3>Filed Databank records</h3>
    {error && <div role="alert"><p>{error}</p><Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>Refresh links</Button></div>}
    {value?.records.length ? <ul>
      {value.records.map(record => <li className="databank-provenance-row" key={record.page_id}>
        <div><strong>{record.page_title}</strong><span>{record.collection_name}</span></div>
        <Button size="sm" variant="ghost" disabled={disabled || busy} aria-label={`Open ${record.page_title}`}
          onClick={() => follow(record)}>Open record</Button>
      </li>)}
    </ul> : null}
    {value?.after && <Button size="sm" variant="ghost" disabled={busy} onClick={next}>More records</Button>}
  </section>
}
