import { useLayoutEffect, useId, useRef, useState } from 'react'
import { BrowserRequestError, browserDraftAuthority, browserRequest } from '../platform/browserSession'
import { useWorkspaceStore } from '../store/workspaceStore'
import { Button } from './ui/Button'
import { RefreshCw, RotateCcw } from './ui/icons'

type RecoverySummary = { state: 'checking' | 'unavailable' } | {
  state: 'ready'; itemCount: number; originalRequestCount: number
}

export type BrowserSyncScope = {
  accountId: string
  vaultId: string
  recovery: RecoverySummary
  onOpenRecovery: (trigger: HTMLElement) => void
}

type CloudCheck = {
  state: 'unchecked' | 'checking' | 'verified' | 'unavailable' | 'denied'
  lastVerified: number | null
}

export default function BrowserSyncStatus({ accountId, vaultId, recovery, onOpenRecovery }: BrowserSyncScope) {
  const heading = useId()
  const [online, setOnline] = useState(() => navigator.onLine)
  const [cloud, setCloud] = useState<CloudCheck>({ state: 'unchecked', lastVerified: null })
  const request = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    const retire = () => {
      request.current?.abort()
      request.current = null
    }
    const connectionChanged = () => {
      retire()
      setOnline(navigator.onLine)
      setCloud(previous => previous.state === 'denied' ? previous : { ...previous, state: 'unchecked' })
    }
    const visibilityChanged = () => {
      if (document.visibilityState === 'visible') return
      retire()
      setCloud(previous => previous.state === 'checking' ? { ...previous, state: 'unchecked' } : previous)
    }
    window.addEventListener('offline', connectionChanged)
    window.addEventListener('online', connectionChanged)
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => {
      retire()
      window.removeEventListener('offline', connectionChanged)
      window.removeEventListener('online', connectionChanged)
      document.removeEventListener('visibilitychange', visibilityChanged)
    }
  }, [])

  const check = async () => {
    if (!navigator.onLine || request.current) return
    const active = new AbortController()
    const { assertCurrent } = browserDraftAuthority(accountId)
    const current = () => {
      active.signal.throwIfAborted()
      assertCurrent()
      return navigator.onLine && document.visibilityState === 'visible'
        && useWorkspaceStore.getState().activeVaultId === vaultId
    }
    try { if (!current()) return } catch { return }
    request.current = active
    setCloud(previous => ({ ...previous, state: 'checking' }))
    try {
      const vaults = await browserRequest<{ id: string; vault_type: string }[]>('/vaults/',
        { signal: active.signal, cache: 'no-store' })
      if (!current()) return
      setCloud(vaults.some(row => row.id === vaultId && row.vault_type === 'cloud')
        ? { state: 'verified', lastVerified: Date.now() }
        : { state: 'denied', lastVerified: null })
    } catch (error) {
      try {
        if (current()) {
          const denied = error instanceof BrowserRequestError && (error.status === 403 || error.status === 404)
          setCloud(previous => ({ state: denied ? 'denied' : 'unavailable', lastVerified: denied ? null : previous.lastVerified }))
        }
      } catch { /* Retired sessions cannot publish their previous scope. */ }
    } finally {
      if (request.current === active) {
        request.current = null
        setCloud(previous => previous.state === 'checking' ? { ...previous, state: 'unchecked' } : previous)
      }
    }
  }

  const canShowRecovery = cloud.lastVerified !== null && (!online || cloud.state === 'verified')
  const access = !online ? 'Offline' : {
    unchecked: 'Check required', checking: 'Checking…', verified: 'Access confirmed',
    unavailable: 'Could not verify access', denied: 'Vault access unavailable',
  }[cloud.state]

  const recoveryStatus = !canShowRecovery ? 'Cloud check required'
    : recovery.state === 'ready' ? (recovery.itemCount === 0 ? 'No retained items'
      : recovery.itemCount + (recovery.itemCount === 1 ? ' retained item' : ' retained items'))
    : recovery.state === 'checking' ? 'Checking this browser…' : 'Could not read recovery'

  return <section aria-labelledby={heading} className="settings-section">
    <div className="mb-4">
      <h2 id={heading} className="text-sm font-semibold text-[var(--text-primary)]">Browser sync and recovery</h2>
      <p className="mt-1 text-sm leading-6 text-[var(--text-muted)]">Status for this browser and the selected Cloud Vault.</p>
    </div>
    <dl className="grid gap-3 sm:grid-cols-2">
      <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4">
        <dt className="text-sm text-[var(--text-muted)]">Cloud access</dt>
        <dd className="mt-1 font-semibold text-[var(--text-primary)]"><span role="status">{access}</span></dd>
        {cloud.lastVerified !== null && <dd className="mt-1 text-sm text-[var(--text-muted)]">
          Last verified <time dateTime={new Date(cloud.lastVerified).toISOString()}>{new Date(cloud.lastVerified).toLocaleString()}</time>
        </dd>}
      </div>
      <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4">
        <dt className="text-sm text-[var(--text-muted)]">Protected recovery</dt>
        <dd className="mt-1 font-semibold text-[var(--text-primary)]">
          <span role="status">{recoveryStatus}</span>
        </dd>
        {canShowRecovery && recovery.state === 'ready' && recovery.originalRequestCount > 0 &&
          <dd className="mt-1 text-sm text-[var(--text-muted)]">{recovery.originalRequestCount}
            {recovery.originalRequestCount === 1 ? ' item has an original request to review.' : ' items have original requests to review.'}
          </dd>}
      </div>
    </dl>
    <div className="mt-4 flex flex-wrap gap-2">
      <Button variant="ghost" disabled={!online || cloud.state === 'checking'} onClick={() => void check()}>
        <RefreshCw size={16} aria-hidden="true" />Check Cloud access
      </Button>
      {canShowRecovery && recovery.state === 'ready' && recovery.itemCount > 0 &&
        <Button variant="primary" onClick={event => {
          try { browserDraftAuthority(accountId).assertCurrent() } catch { return }
          if (useWorkspaceStore.getState().activeVaultId === vaultId) onOpenRecovery(event.currentTarget)
        }}><RotateCcw size={16} aria-hidden="true" />Review recovery</Button>}
    </div>
  </section>
}
