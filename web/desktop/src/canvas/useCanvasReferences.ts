import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { browserRequest, browserSessionGuard, watchBrowserLock } from '../platform/browserSession'
import { invalidateBrowserEntities } from '../platform/browserRepository'
import { useWorkspaceStore } from '../store/workspaceStore'

interface CanvasReference {
  canvas_id: string
  canvas_title: string
  node_id: string
  page_id: string
  page_title: string
}

interface ReferenceList {
  items: CanvasReference[]
  partial: boolean
}

export function canvasReferencesPath(vaultId: string, canvasId: string): string {
  return `/api/v1/vaults/${encodeURIComponent(vaultId)}/canvases/${encodeURIComponent(canvasId)}/page-references`
}

export function useCanvasReferences(path: string | null, revision = '') {
  const scope = useMemo(() => ({ path, revision }), [path, revision])
  const [result, setResult] = useState<{ scope: typeof scope; data: ReferenceList | null } | null>(null)
  const [requestVersion, setRequestVersion] = useState(0)
  const request = useRef<AbortController | null>(null)
  const refresh = useCallback(() => {
    request.current?.abort()
    setResult(null)
    setRequestVersion(version => version + 1)
  }, [])

  useEffect(() => {
    if (!scope.path) return
    const controller = new AbortController()
    request.current = controller
    const guard = browserSessionGuard()
    const publish = (data: ReferenceList | null) => {
      if (controller.signal.aborted) return
      try { guard(); setResult({ scope, data }) } catch { /* Retired authority cannot publish. */ }
    }
    const conceal = () => {
      controller.abort()
      setResult(null)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refresh()
      else conceal()
    }
    if (document.visibilityState === 'visible') {
      void browserRequest<ReferenceList>(scope.path, { signal: controller.signal, cache: 'no-store' })
        .then(publish, () => publish(null))
    }
    window.addEventListener('online', refresh)
    window.addEventListener('synapse-session-expired', conceal)
    window.addEventListener('synapse-browser-authority-changed', conceal)
    document.addEventListener('visibilitychange', onVisibilityChange)
    const unwatchLock = watchBrowserLock(conceal)
    return () => {
      controller.abort()
      unwatchLock()
      window.removeEventListener('online', refresh)
      window.removeEventListener('synapse-session-expired', conceal)
      window.removeEventListener('synapse-browser-authority-changed', conceal)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [refresh, requestVersion, scope])

  const current = result?.scope === scope ? result : null
  return { data: current?.data, loading: current === null, refresh }
}

export async function resolveCanvasDestination(
  vaultId: string, canvasId: string, nodeId: string, pageId: string,
  destination: 'page' | 'canvas', signal: AbortSignal,
): Promise<string> {
  const guard = browserSessionGuard()
  const sourceRoute = window.location.pathname
  const checkScope = () => {
    signal.throwIfAborted()
    guard()
    if (useWorkspaceStore.getState().activeVaultId !== vaultId || window.location.pathname !== sourceRoute) {
      throw new DOMException('The workspace changed.', 'AbortError')
    }
  }
  checkScope()
  invalidateBrowserEntities()
  const store = useWorkspaceStore.getState()
  if (destination === 'page') await Promise.all([store.loadPages(vaultId), store.loadBlocks()])
  else await store.loadCanvases(vaultId)
  checkScope()
  const reference = await browserRequest<CanvasReference>(
    `${canvasReferencesPath(vaultId, canvasId)}/${encodeURIComponent(nodeId)}`, { signal, cache: 'no-store' },
  )
  checkScope()
  if (reference.page_id !== pageId || reference.canvas_id !== canvasId || reference.node_id !== nodeId) {
    throw new Error('The reference has changed.')
  }
  const current = useWorkspaceStore.getState()
  const id = destination === 'page' ? pageId : canvasId
  const items = destination === 'page' ? current.pages : current.canvases
  if (!items.some(item => item.id === id && item.vault_id === vaultId && !item.is_deleted)) {
    throw new Error('The linked item is unavailable.')
  }
  return `/workspace/${vaultId}/${destination}/${id}`
}
