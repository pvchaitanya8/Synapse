import { useCallback } from 'react'
import CaptureEditorDialog from './CaptureEditorDialog'
import { useToast } from './ui/toastContext'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useCaptureStore } from '../store/captureStore'
import { useAuthStore } from '../store/authStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { notifyCaptureSaved } from '../platform/captureNotification'
import { isDesktop } from '../platform/runtime'
import type { CaptureItem } from '../types/workspace'

export default function QuickCaptureOverlay() {
  const isOpen = useCaptureStore(state => state.isOverlayOpen)
  const setOpen = useCaptureStore(state => state.setOverlayOpen)
  const origin = useCaptureStore(state => state.overlayOrigin)
  const authenticated = useAuthStore(state => state.isAuthenticated)
  const locked = useAuthStore(state => state.isLocked)
  const userId = useAuthStore(state => state.user?.id)
  const activeVaultId = useWorkspaceStore(state => state.activeVaultId)
  const vaults = useWorkspaceStore(state => state.vaults)
  const { toast } = useToast()
  const eligible = isDesktop() && authenticated && !locked && Boolean(userId)
    && vaults.find(vault => vault.id === activeVaultId)?.vault_type !== 'local'

  const close = useCallback(() => setOpen(false), [setOpen])
  const saved = useCallback((capture: CaptureItem) => {
    const guard = workspaceSessionGuard()
    toast('Capture saved.', 'success')
    // OS feedback is optional and cannot turn an acknowledged save into a failed write.
    void notifyCaptureSaved(capture.title, guard).catch(() => {
      try { guard() } catch { return }
      toast('Capture saved. The system notification could not be shown.', 'info')
    })
  }, [toast])

  if (!eligible || !isOpen || !origin || origin.userId !== userId) return null
  return <CaptureEditorDialog open captureId={null} variant="native-quick" onClose={close}
    restoreFocus={() => { if (origin.returnFocus?.isConnected) origin.returnFocus.focus() }}
    onTriaged={close} onSaved={saved} />
}
