import { invoke } from './invoke'
import { isDesktop } from './runtime'
import { useAuthStore } from '../store/authStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useSettingsStore } from '../store/settingsStore'
import { reportError } from '../utils/telemetry'

function selectedVault(): string | null {
  const auth = useAuthStore.getState()
  const workspace = useWorkspaceStore.getState()
  const vault = workspace.vaults.find(item => item.id === workspace.activeVaultId)
  return auth.isAuthenticated && !auth.isLocked && auth.user && !useSettingsStore.getState().isMinimalMode
    && vault?.vault_type === 'cloud' && !vault.is_deleted && vault.user_id === auth.user.id ? vault.id : null
}

/** Only context metadata crosses IPC here; native guards authorize every analysis. */
export function initializeNativeBackgroundAi(): () => void {
  if (!isDesktop()) return () => undefined
  let disposed = false
  let generation = 0
  let sequence = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let chain = Promise.resolve()
  let failures = 0

  const schedule = () => {
    const current = ++generation
    clearTimeout(retry)
    chain = chain.then(async () => {
      if (disposed || current !== generation) return
      try {
        await useSettingsStore.getState().synchronizeMinimalMode()
        if (disposed || current !== generation) return
        const remote = await invoke<number>('get_background_ai_sequence')
        if (disposed || current !== generation) return
        if (!Number.isSafeInteger(remote) || remote < 0) throw new Error('Invalid background context sequence')
        sequence = Math.max(sequence, remote) + 1
        await invoke('set_background_ai_workspace', { sequence, vaultId: selectedVault() })
        failures = 0
      } catch {
        if (!disposed && current === generation) {
          if (++failures < 3) retry = setTimeout(schedule, 2_000)
          else void reportError(new Error('Background suggestions could not verify the selected workspace.'), undefined, crypto.randomUUID())
        }
      }
    })
  }
  const retire = () => { void invoke('set_background_ai_workspace', { sequence: ++sequence, vaultId: null }).catch(() => undefined) }
  const changed = () => { retire(); failures = 0; schedule() }
  const auth = useAuthStore.subscribe((state, previous) => {
    if (state.user !== previous.user || state.isAuthenticated !== previous.isAuthenticated || state.isLocked !== previous.isLocked) changed()
  })
  const workspace = useWorkspaceStore.subscribe((state, previous) => {
    const vault = state.vaults.find(item => item.id === state.activeVaultId)
    const before = previous.vaults.find(item => item.id === previous.activeVaultId)
    if (state.activeVaultId !== previous.activeVaultId || vault?.user_id !== before?.user_id
      || vault?.vault_type !== before?.vault_type || vault?.is_deleted !== before?.is_deleted) changed()
  })
  const settings = useSettingsStore.subscribe((state, previous) => {
    if (state.isMinimalMode !== previous.isMinimalMode) {
      // Failure pauses presentation, but must not restart/reset bounded retries.
      if (state.error) retire()
      else changed()
    }
  })
  window.addEventListener('online', changed)
  schedule()
  return () => {
    disposed = true
    generation++
    clearTimeout(retry)
    auth(); workspace(); settings()
    window.removeEventListener('online', changed)
    // An old renderer can retire its own sequence, never a newer renderer's scope.
    retire()
  }
}
