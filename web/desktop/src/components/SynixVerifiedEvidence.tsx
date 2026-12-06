import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useNavigationWork } from '../platform/navigationContext'
import { invalidateBrowserEntities } from '../platform/browserRepository'
import { browserSessionGuard } from '../platform/browserSession'
import { SynixEvidenceEdits } from '../platform/synixEvidenceEdits'
import { currentSynixEvidenceVersion, readConnectedHistoryAnswer, revalidateConnectedAnswer, watchSynixEvidenceChanges, type ConnectedAnswer, type ConnectedQuestion } from '../platform/synixConnected'
import { useSettingsStore } from '../store/settingsStore'
import { useSynixStore } from '../store/synixStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { workspaceNavigationGuard } from '../store/workspaceMutation'
import { Button } from './ui/Button'

const RECHECK_MS = 60_000
const PENDING_WRITE_RECHECK_MS = 250
type Citation = ConnectedAnswer['citations'][number]

type EvidenceProof = { original: ConnectedQuestion; historyGeneration?: never } | { original?: never; historyGeneration: number }

export default function SynixVerifiedEvidence({ vaultId, value, original, historyGeneration, onUnavailable, children }: {
  vaultId: string; value: ConnectedAnswer; onUnavailable: () => void; children?: (answer: ConnectedAnswer) => ReactNode
} & EvidenceProof) {
  const navigate = useNavigate()
  const navigation = useNavigationWork()
  const [verified, setVerified] = useState<ConnectedAnswer | null>(null)
  const [opening, setOpening] = useState(false)
  const request = useRef<AbortController | null>(null)
  const retainedEdits = useRef(new Map<string, unknown>())
  const pages = useWorkspaceStore(state => state.pages)
  const blocks = useWorkspaceStore(state => state.blocks)
  const activeVault = useWorkspaceStore(state => state.activeVaultId)
  const mode = useSettingsStore(state => state.browserMode)
  const modeChanging = useSettingsStore(state => state.isLoading)
  const modeGeneration = original?.mode_generation ?? historyGeneration
  const claim = useCallback((signal: AbortSignal) => original
    ? revalidateConnectedAnswer(vaultId, original, signal)
    : readConnectedHistoryAnswer(vaultId, value.operation_id, signal), [original, value.operation_id, vaultId])
  const previous = useRef({ pages, blocks })
  const unavailable = useRef(onUnavailable)
  unavailable.current = onUnavailable

  const ownsCurrentVault = useCallback(() => {
    const settings = useSettingsStore.getState()
    return useWorkspaceStore.getState().activeVaultId === vaultId && !settings.isLoading
      && settings.browserMode?.generation === modeGeneration && settings.browserMode?.minimal === false
  }, [modeGeneration, vaultId])

  const verify = useCallback(async (hideWhileChecking: boolean) => {
    const version = currentSynixEvidenceVersion()
    if (hideWhileChecking || version === null || !ownsCurrentVault()) setVerified(null)
    if (document.visibilityState !== 'visible' || request.current || version === null || !ownsCurrentVault()) return
    const guard = browserSessionGuard()
    const active = new AbortController()
    request.current = active
    try {
      const answer = await claim(active.signal)
      guard(); active.signal.throwIfAborted()
      if (currentSynixEvidenceVersion() === version && ownsCurrentVault() && document.visibilityState === 'visible') setVerified(answer)
    } catch {
      try { guard(); active.signal.throwIfAborted(); unavailable.current() }
      catch { /* The original view has retired. */ }
    } finally {
      if (request.current === active) request.current = null
    }
  }, [claim, ownsCurrentVault])

  useEffect(() => {
    let settleTimer: number | undefined
    const retireEvidence = () => {
      window.clearTimeout(settleTimer)
      request.current?.abort()
      request.current = null
      setVerified(null)
      if (document.visibilityState !== 'visible' || !ownsCurrentVault()) return
      if (currentSynixEvidenceVersion() === null) {
        // A closed origin tab may leave a bounded pending marker with no final event.
        settleTimer = window.setTimeout(retireEvidence, PENDING_WRITE_RECHECK_MS)
      } else void verify(true)
    }
    const stopWatching = watchSynixEvidenceChanges(retireEvidence)
    retireEvidence()
    const timer = window.setInterval(() => void verify(false), RECHECK_MS)
    document.addEventListener('visibilitychange', retireEvidence)
    return () => {
      stopWatching()
      window.clearTimeout(settleTimer)
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', retireEvidence)
      request.current?.abort()
      request.current = null
    }
  }, [activeVault, mode?.generation, mode?.minimal, modeChanging, ownsCurrentVault, verify])

  useEffect(() => {
    if (previous.current.pages === pages && previous.current.blocks === blocks) return
    previous.current = { pages, blocks }
    void verify(true)
  }, [blocks, pages, verify])

  const open = async (citation: Citation, trigger: HTMLElement) => {
    const version = currentSynixEvidenceVersion()
    if (request.current || version === null || !ownsCurrentVault()) return
    const guard = browserSessionGuard(), ownsSelection = workspaceNavigationGuard()
    const active = new AbortController()
    request.current = active
    setOpening(true)
    try {
      if (navigation && !await navigation.requestLeave(trigger)) return
      guard(); active.signal.throwIfAborted()
      const answer = await claim(active.signal)
      const evidence = answer.citations.find(item => item.number === citation.number)?.evidence
      if (!evidence || evidence.id !== citation.evidence.id || evidence.page_revision !== citation.evidence.page_revision
        || evidence.block_id !== citation.evidence.block_id || evidence.block_revision !== citation.evidence.block_revision) {
        throw new Error('The cited revision changed.')
      }
      invalidateBrowserEntities()
      const workspace = useWorkspaceStore.getState()
      await workspace.loadPages(vaultId)
      if (evidence.block_id) await workspace.loadBlocks()
      guard(); active.signal.throwIfAborted()
      if (!ownsSelection() || !ownsCurrentVault() || currentSynixEvidenceVersion() !== version) return
      const current = useWorkspaceStore.getState()
      const page = current.pages.find(item => item.id === evidence.id && item.vault_id === vaultId)
      const block = evidence.block_id ? current.blocks.find(item => item.id === evidence.block_id && item.page_id === evidence.id) : null
      if (!page || page.is_deleted || page.exclude_from_ai || page.hlc_timestamp !== evidence.page_revision
        || (evidence.block_id && (!block || block.is_deleted || block.hlc_timestamp !== evidence.block_revision))) {
        throw new Error('The cited revision changed.')
      }
      useSynixStore.setState({ highlightBlockId: evidence.block_id })
      if (evidence.block_id) window.setTimeout(() => {
        try { guard() } catch { return }
        if (useSynixStore.getState().highlightBlockId === evidence.block_id) {
          useSynixStore.setState({ highlightBlockId: null })
        }
      }, 2500)
      navigate(`/workspace/${encodeURIComponent(vaultId)}/page/${encodeURIComponent(evidence.id)}`)
    } catch {
      try { guard(); active.signal.throwIfAborted(); unavailable.current() }
      catch { /* The original view has retired. */ }
    } finally {
      if (request.current === active) request.current = null
      setOpening(false)
    }
  }

  const execution = value.calendar_tool ?? value.source_tool
  const count = value.calendar_tool?.occurrence_count ?? value.source_tool?.source_count
  const evidenceLabel = value.calendar_tool ? 'eligible Calendar occurrence' : 'authorized source'

  if (!verified || activeVault !== vaultId || modeChanging || mode?.minimal !== false
    || mode.generation !== modeGeneration) return null
  return <SynixEvidenceEdits.Provider value={retainedEdits.current}><div className="synix-connected-answer">
    <h4>Simulated answer</h4>
    <p>{value.answer}</p>
    {execution && <details>
      <summary>Execution details</summary>
      <p>Synapse read {count} {evidenceLabel}{count === 1 ? '' : 's'} over local MCP {execution.protocol} in {execution.elapsed_ms} ms.</p>
      <p>{execution.transport === 'mcp_streamable_http_asgi' ? 'Private Streamable HTTP transport' : 'In-process SDK dispatch'}</p>
      <p>Tool <code>{execution.tool}</code></p>
    </details>}
    {value.citations.length > 0 && <ol aria-label="Evidence cited by Synix">
      {value.citations.map(citation => <li key={citation.number} value={citation.number}>
        <details><summary>{citation.evidence.title}</summary>
          <p>{citation.evidence.excerpt || 'Page title was the cited evidence.'}</p>
          <Button size="sm" variant="ghost" disabled={opening}
            onClick={event => void open(citation, event.currentTarget)}>Open cited revision</Button>
        </details>
      </li>)}
    </ol>}
    {children?.(verified)}
  </div></SynixEvidenceEdits.Provider>
}
