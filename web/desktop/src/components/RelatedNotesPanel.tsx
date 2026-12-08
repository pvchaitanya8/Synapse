import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useSynixStore } from '../store/synixStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useAuthStore } from '../store/authStore'
import { useSettingsStore } from '../store/settingsStore'
import { isDesktop } from '../platform/runtime'
import { useNavigationWork } from '../platform/navigationContext'
import { workspaceNavigationGuard, workspaceSessionGuard } from '../store/workspaceMutation'
import { openGraphEntity } from '../utils/graphNavigation'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { ChevronDown, ChevronRight, FileText, Link2, RefreshCw, Sparkles, X } from './ui/icons'
import './RelatedNotesPanel.css'

interface RelatedNotesPanelProps { pageId: string; vaultId: string }

export default function RelatedNotesPanel({ pageId, vaultId }: RelatedNotesPanelProps) {
  const links = useSynixStore(s => s.ghostLinks)
  const error = useSynixStore(s => s.ghostLinksError)
  const status = useSynixStore(s => s.ghostLinksStatus)
  const scanning = useSynixStore(s => s.ghostLinksScanning)
  const needsScan = useSynixStore(s => s.ghostLinksNeedScan)
  const notice = useSynixStore(s => s.ghostLinksNotice)
  const pending = useSynixStore(s => s.ghostLinkPending)
  const choices = useSynixStore(s => s.ghostLinkChoices)
  const load = useSynixStore(s => s.loadGhostLinks)
  const scan = useSynixStore(s => s.scanRelatedNotes)
  const promote = useSynixStore(s => s.promoteGhostLink)
  const dismiss = useSynixStore(s => s.updateGhostLinkStatus)
  const pages = useWorkspaceStore(s => s.pages)
  const vaults = useWorkspaceStore(s => s.vaults)
  const activePageId = useWorkspaceStore(s => s.activePageId)
  const activeVaultId = useWorkspaceStore(s => s.activeVaultId)
  const user = useAuthStore(s => s.user)
  const locked = useAuthStore(s => s.isLocked)
  const authenticated = useAuthStore(s => s.isAuthenticated)
  const minimal = useSettingsStore(s => s.isMinimalMode)
  const [expanded, setExpanded] = useState(true)
  const [navigationError, setNavigationError] = useState<string | null>(null)
  const openRequest = useRef(0)
  const navigate = useNavigate()
  const location = useLocation()
  const navigation = useNavigationWork()
  const heading = useRef<HTMLButtonElement>(null)
  const reviewOrigin = useRef<HTMLButtonElement | null>(null)
  const bodyId = useId()
  const page = pages.find(p => p.id === pageId)
  const vault = vaults.find(v => v.id === vaultId)
  const owned = authenticated && !locked && !!user && !!vault && vault.user_id === user.id && !vault.is_deleted
    && activeVaultId === vaultId && activePageId === pageId && !!page && page.vault_id === vaultId && !page.is_deleted
  const available = owned && isDesktop() && vault.vault_type === 'cloud' && !page.exclude_from_ai && !minimal
  const busy = scanning || Object.keys(pending).length > 0

  useEffect(() => { if (available) void load(pageId) }, [available, pageId, vaultId, user, pages, load])
  useEffect(() => () => { openRequest.current++ }, [pageId, vaultId, user, locked])
  useLayoutEffect(() => {
    if (reviewOrigin.current && !reviewOrigin.current.isConnected) {
      if (document.activeElement === document.body) heading.current?.focus()
      reviewOrigin.current = null
    }
  }, [links])
  if (!owned) return null

  const reason = vault.vault_type !== 'cloud' ? 'Related-note analysis is unavailable for local vaults.'
    : page.exclude_from_ai ? 'This page is excluded from AI.'
    : minimal ? 'Related-note analysis is paused in Minimal Mode.'
    : !isDesktop() ? 'Saved-note analysis is currently available in the desktop app.' : null
  const message = scanning ? 'Analyzing saved notes...'
    : status === 'loading' ? 'Checking related notes...'
    : notice ?? (needsScan ? 'Saved notes have changed. Analyze them again for current suggestions.'
      : status === 'ready' && links.length === 0 ? 'No related-note suggestions.' : null)

  const review = async (event: MouseEvent<HTMLButtonElement>, id: string, choice: 'promote' | 'dismiss') => {
    reviewOrigin.current = event.currentTarget
    if (choice === 'promote') await promote(id, vaultId)
    else await dismiss(id, 'dismissed')
  }
  const openPage = (targetId: string, origin: HTMLButtonElement) => {
    if (navigation?.blocked) return
    const request = ++openRequest.current
    const guard = workspaceSessionGuard(), selection = workspaceNavigationGuard()
    setNavigationError(null)
    void (async () => {
      if (navigation && !await navigation.requestLeave(origin)) return
      guard()
      if (request !== openRequest.current || !selection()) return
      navigate(openGraphEntity('page', targetId, vaultId, location))
    })().catch(() => {
      if (request !== openRequest.current || !selection()) return
      try { guard() } catch { return }
      setNavigationError('This saved page is unavailable in the current workspace. Refresh Pages or restore it from Trash before opening it.')
    })
  }

  return <section className="related-notes" aria-label="Related notes">
    <div className="related-notes__header">
      <h2><Button ref={heading} variant="ghost" className="related-notes__heading" style={{ paddingInline: 0 }}
        aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(value => !value)}>
        {expanded ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
        Related notes{available && links.length > 0 ? ` (${links.length})` : ''}
      </Button></h2>
      {available && <div className="related-notes__tools">
        <IconButton icon={RefreshCw} label="Refresh related notes" disabled={busy || status === 'loading'}
          onClick={() => { setExpanded(true); void load(pageId) }} />
        <Button variant="ghost" className="related-notes__scan" aria-busy={scanning} style={{ height: 'auto', paddingBlock: 8 }} disabled={busy || status === 'loading'}
          onClick={() => { setExpanded(true); void scan(pageId) }}>
          <Sparkles size={16} aria-hidden="true" /><span>Analyze saved notes</span>
        </Button>
      </div>}
    </div>
    <div id={bodyId} hidden={!expanded}>
      {!available ? <p className="related-notes__message">{reason}</p> : <>
        {error && <p className="related-notes__message related-notes__error" role="alert">{error}</p>}
        {navigationError && <p className="related-notes__message related-notes__error" role="alert">{navigationError}</p>}
        <div role="status" aria-live="polite" className="related-notes__status">
          {message && <p className="related-notes__message">{message}</p>}
        </div>
        <ul className="related-notes__list">
          {links.map(link => {
            const targetId = link.source_page_id === pageId ? link.target_page_id : link.source_page_id
            const title = (link.source_page_id === pageId ? link.target_title : link.source_title).trim() || 'Untitled page'
            const choice = choices[link.id]
            const running = pending[link.id]
            return <li key={link.id} className="related-notes__row">
              <Button variant="ghost" className="related-notes__target" aria-label={`Open ${title}`} aria-describedby={`${bodyId}-${link.id}`}
                style={{ justifyContent: 'flex-start', height: 'auto' }} onClick={event => openPage(targetId, event.currentTarget)} disabled={busy}>
                <FileText size={16} aria-hidden="true" />
                <span><span className="related-notes__title">{title}</span>
                  <span id={`${bodyId}-${link.id}`} className="related-notes__metadata">{link.similarity_score > 0.8 ? 'Closely related' : 'Related note'}</span></span>
              </Button>
              <div className="related-notes__actions">
                <Button variant="ghost" className="related-notes__link" disabled={busy || choice === 'dismiss'} onClick={event => void review(event, link.id, 'promote')}>
                  <Link2 size={16} aria-hidden="true" />{running === 'promote' ? 'Linking...' : choice === 'promote' ? 'Retry link' : 'Link'}
                </Button>
                <IconButton icon={X} label={`${choice === 'dismiss' ? 'Retry dismissing' : 'Dismiss'} ${title}`}
                  disabled={busy || choice === 'promote'} onClick={event => void review(event, link.id, 'dismiss')} />
              </div>
            </li>
          })}
        </ul>
      </>}
    </div>
  </section>
}
