import { useCallback, useEffect, useId, useRef, useState } from 'react'
import ConfirmDialog from './ConfirmDialog'
import SynixResearchQuestion from './SynixResearchQuestion'
import SynixCalendarScopePreview from './SynixCalendarScopePreview'
import SynixConnectedHistory from './SynixConnectedHistory'
import { Button } from './ui/Button'
import { browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import {
  changeSynixConsent, changeSynixGrant, readConnectedProvider, readSynixScope,
  type SourceGrant, type SynixCalendarPreview, type SynixCategory, type SynixScope,
} from '../platform/synixConnected'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useSettingsStore } from '../store/settingsStore'

const categories: { id: SynixCategory; name: string }[] = [
  { id: 'page', name: 'Pages' },
  { id: 'collection_record', name: 'Collection records' },
  { id: 'calendar', name: 'Calendar context' },
  { id: 'smart_memo', name: 'Smart Memos' },
]

type Decision = { trigger: HTMLElement; action: 'provider' } | {
  trigger: HTMLElement
  action: 'grant'
  category: typeof categories[number]
  grant: SourceGrant | null
}

export default function SynixScopeControls({ vaultId, previous }: { vaultId: string; previous: RecoveryDraft | null }) {
  const titleId = useId()
  const [scope, setScope] = useState<SynixScope | null>(null)
  const [calendar, setCalendar] = useState<SynixCalendarPreview | null>(null)
  const [providerAvailable, setProviderAvailable] = useState(false)
  const mode = useSettingsStore(state => state.browserMode)
  const modeChanging = useSettingsStore(state => state.isLoading)
  const [revision, reload] = useState(0)
  const [decision, setDecision] = useState<Decision | null>(null)
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState('')
  const [failure, setFailure] = useState('')
  const [requests, setRequests] = useState('10')
  const [outputTokens, setOutputTokens] = useState('1500')
  const operation = useRef<AbortController | null>(null)
  const numberOfRequests = Number(requests), tokenLimit = Number(outputTokens)
  const validLimits = Number.isInteger(numberOfRequests) && numberOfRequests >= 1 && numberOfRequests <= 100
    && Number.isInteger(tokenLimit) && tokenLimit >= 1 && tokenLimit <= 8192

  useEffect(() => {
    const controller = new AbortController()
    const guard = browserSessionGuard()
    void Promise.all([readSynixScope(vaultId, controller.signal), useSettingsStore.getState().refreshBrowserMode(controller.signal),
      readConnectedProvider(vaultId, controller.signal).catch(() => null)]).then(
      ([nextScope, , provider]) => {
        if (controller.signal.aborted) return
        try { guard(); setScope(nextScope); setProviderAvailable(provider?.available === true) } catch { /* Session retired. */ }
      },
      () => { if (!controller.signal.aborted) setFailure('Synix access could not be read.') },
    )
    return () => controller.abort()
  }, [revision, vaultId])
  useEffect(() => () => operation.current?.abort(), [vaultId])

  const save = async (action: (signal: AbortSignal) => Promise<string>) => {
    if (operation.current) return
    const controller = new AbortController(), guard = browserSessionGuard()
    operation.current = controller
    const current = () => {
      guard()
      return !controller.signal.aborted && useWorkspaceStore.getState().activeVaultId === vaultId
    }
    setWorking(true)
    setFailure('')
    setMessage('')
    let acknowledged = ''
    try {
      acknowledged = await action(controller.signal)
      if (!current()) return
      setMessage(acknowledged)
      const nextScope = await readSynixScope(vaultId, controller.signal)
      if (!current()) return
      setScope(nextScope)
      setDecision(null)
    } catch {
      try {
        if (current()) {
          setDecision(null)
          setScope(null)
          setFailure(acknowledged ? 'The settings could not be refreshed. Read the current settings before making further changes.'
            : 'The change could not be verified. Read the current settings before trying again.')
        }
      } catch { /* A retired session cannot show private results. */ }
    } finally {
      operation.current = null
      if (!controller.signal.aborted) setWorking(false)
    }
  }

  const confirm = () => {
    if (!scope || !decision) return
    if (decision.action === 'grant') {
      void save(async signal => {
        const result = await changeSynixGrant(vaultId, decision.category.id, decision.grant, signal)
        return result.enabled ? 'Source access granted.' : 'Source access revoked.'
      })
    } else if (scope.consent?.enabled || validLimits) {
      void save(async signal => {
        const prior = scope.consent
        const result = await changeSynixConsent(vaultId, prior, {
          requests: prior?.enabled ? prior.request_limit : numberOfRequests,
          outputTokens: prior?.enabled ? prior.max_output_tokens : tokenLimit,
        }, signal)
        return result.enabled ? 'Simulation approved.' : 'Simulation consent revoked.'
      })
    }
  }

  const refreshUsage = useCallback(async (signal: AbortSignal) => {
    const guard = browserSessionGuard()
    const consent = (await readSynixScope(vaultId, signal)).consent
    guard()
    if (!consent || signal.aborted || useWorkspaceStore.getState().activeVaultId !== vaultId) return
    setScope(current => current?.consent?.revision === consent.revision
      && current.consent.requests_used < consent.requests_used
      ? { ...current, consent: { ...current.consent, requests_used: consent.requests_used } }
      : current)
  }, [vaultId])

  const activeConsent = scope?.consent?.enabled === true
  const calendarEligible = activeConsent && mode && !mode.minimal && !modeChanging && !working
    && scope?.grants.some(grant => grant.category === 'calendar' && grant.enabled)
  const dialogVerb = decision?.action === 'grant'
    ? decision.grant?.enabled ? 'Revoke source access' : 'Grant source access'
    : activeConsent ? 'Revoke provider consent' : 'Approve simulation'

  return (
    <section aria-labelledby={titleId} className="synix-scope-panel" aria-busy={working || undefined}>
      <header>
        <div><h2 id={titleId}>Research access</h2><p>OpenAI Responses simulation · ₹0</p></div>
        {mode && <Button size="sm" variant="ghost" disabled={working || modeChanging} aria-pressed={mode.minimal}
          onClick={() => void save(async () => {
            await useSettingsStore.getState().setMinimalMode(!mode.minimal)
            const confirmed = useSettingsStore.getState().browserMode
            if (!confirmed || confirmed.minimal === mode.minimal) throw new Error('Current AI mode could not be confirmed.')
            return confirmed.minimal ? 'AI is paused in this browser session.' : 'Full Mode is available for new requests.'
          })}>{mode.minimal ? 'Return to Full' : 'Enter Minimal Mode'}</Button>}
      </header>
      {scope ? <>
        <ul className="synix-scope-list" aria-label="Cloud sources permitted for Synix">
          {categories.map(category => {
            const grant = scope.grants.find(item => item.category === category.id) ?? null
            return <li key={category.id}>
              <div><strong>{category.name}</strong><small>{grant?.enabled ? 'Authorized in this Vault' : 'Access off'}</small></div>
              <Button size="sm" variant="ghost" disabled={working}
                onClick={event => setDecision({ action: 'grant', trigger: event.currentTarget, category, grant })}>
                {grant?.enabled ? `Revoke ${category.name}` : `Allow ${category.name}`}
              </Button>
            </li>
          })}
        </ul>
        <div className="synix-scope-consent">
          <div><strong>Provider consent</strong><p>{activeConsent && scope.consent
            ? `${scope.consent.requests_used} of ${scope.consent.request_limit} requests used`
            : 'Confirm the destination and request limit before asking Synix.'}</p></div>
          <Button size="sm" variant={activeConsent ? 'ghost' : 'primary'} disabled={working}
            onClick={event => setDecision({ action: 'provider', trigger: event.currentTarget })}>
            {activeConsent ? 'Revoke consent' : 'Review simulation'}
          </Button>
        </div>
      </> : !failure && <p role="status">Checking research access…</p>}
      {failure && <div className="synix-errors" role="alert"><span>{failure}</span>
        <Button size="sm" variant="ghost" onClick={() => { setFailure(''); reload(value => value + 1) }}>Read current settings</Button>
      </div>}
      <div className="synix-scope-status" role="status">{message}</div>
      {calendarEligible && <SynixCalendarScopePreview key={vaultId + ':' + mode.generation} vaultId={vaultId}
        modeGeneration={mode.generation} onPreview={setCalendar} />}
      {scope && <SynixResearchQuestion key={previous?.generation ?? 'new'} vaultId={vaultId} scope={scope}
        providerAvailable={providerAvailable} previous={previous} calendar={calendarEligible ? calendar : null}
        mode={mode ? { ...mode, minimal: mode.minimal || modeChanging } : null} refreshUsage={refreshUsage} />}
      {scope && mode?.minimal === false && !modeChanging && !working && <SynixConnectedHistory
        key={JSON.stringify([vaultId, mode.generation, scope.grants])} vaultId={vaultId} generation={mode.generation} />}
      {decision && <ConfirmDialog workspace title={dialogVerb}
        body={decision.action === 'grant'
          ? `${decision.category.name} in this Cloud Vault. Excluded or unavailable sources stay outside retrieval.`
          : 'OpenAI Responses simulation uses an in-process provider. This review allows zero-cost simulated requests within the limits you choose.'}
        confirmLabel={dialogVerb} isBusy={working} returnFocus={decision.trigger}
        confirmDisabled={decision.action === 'provider' && !activeConsent && !validLimits}
        onCancel={() => setDecision(null)} onConfirm={confirm}>
        {decision.action === 'provider' && !activeConsent && <div className="synix-scope-limits">
          <label>Request limit<input type="number" min={1} max={100} value={requests} onChange={event => setRequests(event.target.value)} /></label>
          <label>Output tokens per request<input type="number" min={1} max={8192} value={outputTokens} onChange={event => setOutputTokens(event.target.value)} /></label>
        </div>}
      </ConfirmDialog>}
    </section>
  )
}
