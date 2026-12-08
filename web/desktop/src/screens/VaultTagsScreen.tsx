import { useCallback, useEffect, useRef, useState } from 'react'
import ConfirmDialog from '../components/ConfirmDialog'
import { Button } from '../components/ui/Button'
import { Plus, RefreshCw, Search, SquarePen, Tag as TagIcon, Trash2, X } from '../components/ui/icons'
import { invalidateBrowserEntities } from '../platform/browserRepository'
import { BrowserRequestError, browserSessionGuard } from '../platform/browserSession'
import { removeDraft } from '../platform/drafts'
import { keepVaultTag, refreshVaultTagList, submitVaultTag, type VaultTagChange } from '../platform/vaultTagRecovery'
import { useTagStore } from '../store/tagStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { Tag } from '../types/workspace'

type Props = { vaultId: string; onSearch: (tagId: string, origin: HTMLElement) => void }
type Editor = { id: string; original: Tag | null; name: string }

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'The Vault tag could not be saved.'
}

export default function VaultTagsScreen({ vaultId, onSearch }: Props) {
  const tags = useTagStore(state => state.tags)
  const current = tags.filter(tag => tag.vault_id === vaultId && !tag.is_deleted)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [deletion, setDeletion] = useState<Tag | null>(null)
  const [readState, setReadState] = useState<'pending' | 'ready' | 'unavailable'>('pending')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const reading = useRef(0)
  const writing = useRef<AbortController | null>(null)
  const editorInput = useRef<HTMLInputElement | null>(null)
  const newButton = useRef<HTMLButtonElement | null>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const focusAfterSave = useRef(false)
  const editorId = editor?.id
  useEffect(() => { if (editorId) editorInput.current?.focus() }, [editorId])
  useEffect(() => {
    if (focusAfterSave.current && !busy && readState === 'ready') {
      focusAfterSave.current = false
      newButton.current?.focus()
    }
  }, [busy, readState])

  const refresh = useCallback(async () => {
    const guard = browserSessionGuard()
    const sequence = ++reading.current
    setReadState('pending')
    invalidateBrowserEntities()
    let state: 'ready' | 'unavailable' = 'ready'
    try { await refreshVaultTagList(vaultId) }
    catch { state = 'unavailable' }
    try {
      guard()
      if (reading.current === sequence && useWorkspaceStore.getState().activeVaultId === vaultId) setReadState(state)
    } catch { /* The original workspace closed. */ }
  }, [vaultId])

  useEffect(() => {
    void refresh()
    return () => {
      reading.current++
      writing.current?.abort()
    }
  }, [refresh])

  const startEditor = (tag: Tag | null, origin: HTMLElement) => {
    trigger.current = origin
    setError(''); setNotice('')
    setEditor({ id: tag?.id ?? crypto.randomUUID(), original: tag, name: tag?.name ?? '' })
  }

  const restoreFocus = () => {
    if (trigger.current?.isConnected) trigger.current.focus()
    else newButton.current?.focus()
  }

  const change = async (id: string, choice: VaultTagChange, label: string) => {
    if (writing.current || readState !== 'ready') return
    const guard = browserSessionGuard(), active = new AbortController()
    const stillCurrent = () => {
      guard(); active.signal.throwIfAborted()
      if (useWorkspaceStore.getState().activeVaultId !== vaultId) throw new Error('The Vault changed.')
    }
    writing.current = active
    setBusy(true); setError(''); setNotice('')
    try {
      const draft = await keepVaultTag(vaultId, id, choice, label, active.signal)
      await submitVaultTag(draft, active.signal)
      stillCurrent()
      const cleared = await removeDraft(draft.key, draft.generation).catch(() => false)
      stillCurrent()
      setEditor(null); setDeletion(null)
      setNotice((choice.action === 'delete' ? 'Tag deleted.' : choice.action === 'rename' ? 'Tag renamed.' : 'Tag created.')
        + (cleared ? '' : ' The receipt is available in Recovery.'))
      await refresh()
      stillCurrent()
      focusAfterSave.current = true
    } catch (failure) {
      try {
        stillCurrent()
        setError(message(failure))
        if (failure instanceof BrowserRequestError && (failure.status === 409 || failure.status === 404)) await refresh()
      } catch { /* The original workspace closed. */ }
    } finally {
      if (writing.current === active) {
        writing.current = null
        if (!active.signal.aborted) setBusy(false)
      }
    }
  }

  const name = editor?.name.trim().replace(/\s+/g, ' ') ?? ''
  const duplicate = current.some(tag => tag.id !== editor?.id
    && tag.name.trim().replace(/\s+/g, ' ').toLocaleLowerCase() === name.toLocaleLowerCase())
  const displayedTag = editor?.original && current.find(tag => tag.id === editor.id)
  const editorStale = Boolean(editor?.original && displayedTag?.hlc_timestamp !== editor.original.hlc_timestamp)
  const deletionStale = Boolean(deletion && current.find(tag => tag.id === deletion.id)?.hlc_timestamp !== deletion.hlc_timestamp)
  const matches = current.filter(tag => tag.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))

  return <section className="research-library vault-tags" aria-labelledby="vault-tags-heading">
    <div className="research-heading">
      <div><h1 id="vault-tags-heading">Vault tags</h1>
        <p className="research-subtitle">Organize items across this Vault with shared labels.</p></div>
      <div className="vault-tag-actions">
        <Button variant="ghost" disabled={busy || readState === 'pending'} onClick={() => void refresh()}>
          <RefreshCw size={16} />Refresh tags
        </Button>
        <Button ref={newButton} disabled={busy || readState !== 'ready'}
          onClick={event => startEditor(null, event.currentTarget)}><Plus size={16} />New tag</Button>
      </div>
    </div>
    <div className="research-search">
      <Search size={17} aria-hidden="true" />
      <input aria-label="Filter Vault tags" placeholder="Find a tag…" value={query} onChange={event => setQuery(event.target.value)} />
      {query && <button type="button" aria-label="Clear tag filter" onClick={() => setQuery('')}><X size={16} /></button>}
    </div>
    {notice && <p role="status" className="research-subtitle">{notice}</p>}
    {error && !deletion && <p role="alert" className="capture-error">{error}</p>}
    {readState === 'pending' && <p role="status" className="research-subtitle">Loading Vault tags…</p>}
    {readState === 'unavailable' && <div className="vault-tag-read-error" role="alert">
      <p>Vault tags could not be loaded.</p><Button variant="ghost" onClick={() => void refresh()}>Retry tags</Button>
    </div>}
    {editor && <form className="vault-tag-editor" onSubmit={event => {
      event.preventDefault()
      if (!name || duplicate || busy || editorStale || readState !== 'ready') return
      void change(editor.id, editor.original
        ? { action: 'rename', name, expected_revision: editor.original.hlc_timestamp }
        : { action: 'create', name, expected_revision: null }, editor.original?.name ?? name)
    }}>
      <label htmlFor="vault-tag-name">{editor.original ? 'Rename tag' : 'Tag name'}</label>
      <input ref={editorInput} id="vault-tag-name" maxLength={60} value={editor.name} disabled={busy}
        aria-describedby={duplicate ? 'vault-tag-duplicate' : undefined}
        onChange={event => { setEditor({ ...editor, name: event.target.value }); setError('') }} />
      {duplicate && <p id="vault-tag-duplicate">A tag with this name already exists in this Vault.</p>}
      {editorStale && readState === 'ready' && (displayedTag
        ? <div role="status">
          <p>Current saved name is {displayedTag.name}.</p>
          <Button variant="ghost" onClick={() => { setEditor({ ...editor, original: displayedTag }); setError('') }}>
            Review latest revision
          </Button>
        </div>
        : <p role="status">This tag is no longer available.</p>)}
      <div className="vault-tag-actions">
        <Button type="submit" disabled={!name || duplicate || busy || editorStale || readState !== 'ready'} aria-busy={busy}>
          {editor.original ? 'Save name' : 'Create tag'}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => { setEditor(null); setError(''); restoreFocus() }}>Cancel</Button>
      </div>
    </form>}
    {readState === 'ready' && (matches.length ? <ul aria-label="Tags in this Vault" className="vault-tag-list">
      {matches.map(tag => <li key={tag.id}>
        <div className="vault-tag-name">
          <span className="vault-tag-swatch" aria-hidden="true" style={tag.color && /^#[0-9a-fA-F]{6}$/.test(tag.color)
            ? { backgroundColor: tag.color } : undefined}><TagIcon size={13} /></span>
          <strong>{tag.icon_emoji ? tag.icon_emoji + ' ' : ''}{tag.name}</strong>
        </div>
        <div className="vault-tag-actions">
          <Button variant="ghost" aria-label={'Search items tagged ' + tag.name} onClick={event => onSearch(tag.id, event.currentTarget)}><Search size={16} />Search items</Button>
          <Button variant="ghost" aria-label={'Rename ' + tag.name} disabled={busy}
            onClick={event => startEditor(tag, event.currentTarget)}><SquarePen size={16} />Rename</Button>
          <Button variant="ghost" aria-label={'Delete ' + tag.name} disabled={busy} onClick={event => {
            trigger.current = event.currentTarget; setError(''); setNotice(''); setDeletion(tag)
          }}><Trash2 size={16} />Delete</Button>
        </div>
      </li>)}
    </ul> : <p className="research-subtitle">{query.trim() ? 'No tags match this filter.' : 'This Vault has no tags yet.'}</p>)}
    {deletion && <ConfirmDialog workspace isDanger title={'Delete tag “' + deletion.name + '”?'} body="Items and Captures will stay in the Vault. This label will disappear from filters and current tag lists."
      confirmLabel="Delete tag" isBusy={busy} confirmDisabled={readState !== 'ready' || deletionStale}
      error={error || (deletionStale ? 'This tag changed. Reopen its delete confirmation.' : null)} returnFocus={trigger.current}
      resolveReturnFocus={() => trigger.current?.isConnected ? trigger.current : newButton.current}
      onCancel={() => { setDeletion(null); setError('') }}
      onConfirm={() => void change(deletion.id, { action: 'delete', expected_revision: deletion.hlc_timestamp }, deletion.name)} />}
  </section>
}
