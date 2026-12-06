import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { isDesktop } from '../platform/runtime'
import { useAuthStore } from '../store/authStore'
import { useCaptureStore } from '../store/captureStore'
import { useWorkspaceStore } from '../store/workspaceStore'

/** Legacy desktop keeps its dashboard route; the shared Inbox owns capture details. */
export function useNativeCaptureNavigation() {
  const navigate = useNavigate()
  const location = useLocation()
  useEffect(() => {
    if (!isDesktop()) return
    const open = (event: Event) => {
      const route = (event as CustomEvent<{ route?: unknown }>).detail?.route
      if (typeof route !== 'string' || !route.startsWith('inbox?')) return
      const requested = new URLSearchParams(route.slice('inbox?'.length))
      const id = requested.get('capture')
      if (!id || requested.size !== 1) return
      const auth = useAuthStore.getState(), workspace = useWorkspaceStore.getState()
      const vault = workspace.vaults.find(item => item.id === workspace.activeVaultId && !item.is_deleted)
      const capture = useCaptureStore.getState().captures.find(item => item.id === id)
      if (!auth.isAuthenticated || auth.isLocked || !auth.user || !vault || vault.vault_type !== 'cloud'
        || vault.user_id !== auth.user.id || !capture || capture.is_deleted
        || capture.user_id !== auth.user.id || capture.vault_id !== vault.id || workspace.activeView !== 'inbox') return
      const search = new URLSearchParams(location.search)
      search.set('capture', id)
      navigate({ pathname: '/dashboard', search: search.toString(), hash: location.hash })
    }
    window.addEventListener('synapse-open-entity', open)
    return () => window.removeEventListener('synapse-open-entity', open)
  }, [location.search, location.hash, navigate])
}
