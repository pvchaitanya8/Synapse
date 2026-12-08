import { useLayoutEffect, useRef } from 'react'
import { useSynixStore } from '../store/synixStore'
import { useAuthStore } from '../store/authStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useSettingsStore } from '../store/settingsStore'
import { isDesktop } from '../platform/runtime'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { Check, Sparkles, X } from './ui/icons'
import './TagSuggestionBar.css'

export default function TagSuggestionBar({ pageId, vaultId }: { pageId: string; vaultId: string }) {
  const suggestions = useSynixStore(s => s.tagSuggestions)
  const status = useSynixStore(s => s.tagSuggestionStatus)
  const error = useSynixStore(s => s.tagSuggestionError)
  const notice = useSynixStore(s => s.tagSuggestionNotice)
  const pending = useSynixStore(s => s.tagSuggestionPending)
  const retries = useSynixStore(s => s.tagSuggestionRetries)
  const load = useSynixStore(s => s.loadTagSuggestions)
  const apply = useSynixStore(s => s.applyTagSuggestion)
  const dismiss = useSynixStore(s => s.dismissTagSuggestion)
  const auth = useAuthStore(s => s.user)
  const locked = useAuthStore(s => s.isLocked)
  const authenticated = useAuthStore(s => s.isAuthenticated)
  const pages = useWorkspaceStore(s => s.pages)
  const vaults = useWorkspaceStore(s => s.vaults)
  const activePage = useWorkspaceStore(s => s.activePageId)
  const activeVault = useWorkspaceStore(s => s.activeVaultId)
  const minimal = useSettingsStore(s => s.isMinimalMode)
  const trigger = useRef<HTMLButtonElement>(null)
  const origin = useRef<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    if (origin.current && !origin.current.isConnected) {
      if (document.activeElement === document.body) trigger.current?.focus()
      origin.current = null
    }
  }, [suggestions])
  const page = pages.find(p => p.id === pageId)
  const vault = vaults.find(v => v.id === vaultId)
  if (!auth || !authenticated || locked || !page || page.is_deleted || !vault || vault.is_deleted
    || vault.user_id !== auth.id || page.vault_id !== vaultId || activePage !== pageId || activeVault !== vaultId) return null
  const reason = vault.vault_type !== 'cloud' ? 'Tag analysis is unavailable for local vaults.'
    : page.exclude_from_ai ? 'This page is excluded from AI.'
    : minimal ? 'Tag analysis is paused in Minimal Mode.'
    : !isDesktop() ? 'Tag analysis is currently available in the desktop app.' : null
  const busy = status === 'loading' || Object.keys(pending).length > 0
  return <section className="page-tag-review" aria-label="Tag suggestions">
    <Button ref={trigger} variant="ghost" disabled={!!reason || busy} aria-busy={status === 'loading'}
      className="page-tag-review__suggest" onClick={() => void load(pageId, vaultId)}>
      <Sparkles size={16} aria-hidden="true" /><span>Suggest tags</span>
    </Button>
    {reason && <p className="page-tag-review__message">{reason}</p>}
    {!reason && <>
      {error && <p role="alert" className="page-tag-review__error">{error}</p>}
      <div role="status" className="page-tag-review__status">
        {status === 'loading' ? 'Analyzing saved page...' : notice ?? (status === 'ready' && !suggestions.length ? 'No further tag suggestions for this saved page.' : null)}
      </div>
      <ul className="page-tag-review__list">
        {suggestions.map(row => <li key={row.tag_id} className="page-tag-review__row">
          <span className="page-tag-review__name">
            {row.icon_emoji?.trim() && <span className="page-tag-review__icon" aria-hidden="true">{row.icon_emoji}</span>}
            <span>{row.tag_name}</span>
          </span>
          <div className="page-tag-review__actions">
            <Button variant="ghost" disabled={busy} className="page-tag-review__apply" aria-label={`Apply ${row.tag_name}`}
              onClick={event => { origin.current = event.currentTarget; void apply(pageId, row.tag_id, vaultId) }}>
              <Check size={16} aria-hidden="true" />{pending[row.tag_id] ? 'Applying...' : retries[row.tag_id] ? 'Retry Apply' : 'Apply'}
            </Button>
            <IconButton icon={X} label={`Dismiss ${row.tag_name}`} disabled={busy || retries[row.tag_id]}
              onClick={event => { origin.current = event.currentTarget; dismiss(row.tag_id) }} />
          </div>
        </li>)}
      </ul>
    </>}
  </section>
}
